/**
 * Direct binary Supabase Storage REST client for SiteDrop Cloud Mode.
 * Uploads original uncompressed files (up to 50 MB) directly to bucket "files"
 * with real-time XMLHttpRequest upload progress and supports clean deletion.
 */

import {
  DEFAULT_XHR_INACTIVITY_TIMEOUT_MS,
  NativeShareUnavailableError,
  TransferCanceledError,
  TransferTimeoutError,
} from './lanTransfer';

const DEFAULT_SUPABASE_URL = 'https://xgnlaagceqliflzvhhge.supabase.co';
const DEFAULT_SUPABASE_PUBLISHABLE_KEY =
  'sb_publishable_aCwjqCEv6DHOw-xll5ttqg_nL3bNX8q';
const DEFAULT_SUPABASE_BUCKET = 'files';

function readEnvOrDefault(raw: unknown, fallback: string): string {
  if (typeof raw === 'string' && raw.trim().length > 0) {
    return raw.trim();
  }
  return fallback;
}

export const SUPABASE_URL = readEnvOrDefault(
  import.meta.env?.VITE_SUPABASE_URL,
  DEFAULT_SUPABASE_URL
).replace(/\/+$/, '');

export const SUPABASE_KEY = readEnvOrDefault(
  import.meta.env?.VITE_SUPABASE_PUBLISHABLE_KEY || import.meta.env?.VITE_SUPABASE_ANON_KEY,
  DEFAULT_SUPABASE_PUBLISHABLE_KEY
);

export const SUPABASE_STORAGE_BUCKET = readEnvOrDefault(
  import.meta.env?.VITE_SUPABASE_STORAGE_BUCKET,
  DEFAULT_SUPABASE_BUCKET
);

/**
 * Legacy JWT anon keys ("eyJ...") require both `apikey` and `Authorization: Bearer`.
 * Modern `sb_publishable_*` keys must be sent in `apikey` only (sending a non-JWT
 * publishable key in `Authorization: Bearer` can be rejected by the Storage gateway).
 */
function isLegacyJwtKey(key: string): boolean {
  return key.startsWith('eyJ') && key.split('.').length === 3;
}

function encodeStoragePath(storagePath: string): string {
  return storagePath
    .split('/')
    .filter((segment) => segment.length > 0 && segment !== '.' && segment !== '..')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

export function buildStoragePath(
  folder: 'transfers' | 'returns' | 'pc-messages',
  docId: string,
  safeFileName: string
): string {
  // Keep path URL-safe and strictly free of spaces/special chars that trigger invalidKey
  const asciiName = safeFileName
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 120);
  const finalName = asciiName || 'file';
  return `${folder}/${docId}_${finalName}`;
}

export function getPublicFileUrl(storagePath: string): string {
  const encoded = encodeStoragePath(storagePath);
  return `${SUPABASE_URL}/storage/v1/object/public/${SUPABASE_STORAGE_BUCKET}/${encoded}`;
}

export function isValidStorageFileUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function sanitizeStoragePath(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim().replace(/^\/+/, '');
  if (!trimmed || trimmed.length > 512 || trimmed.includes('..')) return undefined;
  return trimmed;
}

export interface SupabaseUploadResult {
  storagePath: string;
  fileUrl: string;
}

function extractSupabaseErrorMessage(status: number, responseText: string): string {
  try {
    const parsed = JSON.parse(responseText) as {
      message?: string;
      error?: string;
      statusCode?: string | number;
    };
    const detail = parsed.message || parsed.error;
    if (detail) return `Cloud upload failed (${status}): ${detail}`;
  } catch {
    // Non-JSON response
  }
  return `Cloud upload failed (HTTP ${status}).`;
}

/**
 * Uploads an original binary File directly to Supabase Storage with live progress (0-100).
 * No Base64 encoding, no compression, no Firestore chunking.
 */
export function uploadFileToSupabaseStorage(
  file: File,
  storagePath: string,
  mimeType: string,
  onProgress?: (percent: number, uploadedBytes?: number) => void,
  signal?: AbortSignal,
  inactivityTimeoutMs = DEFAULT_XHR_INACTIVITY_TIMEOUT_MS
): Promise<SupabaseUploadResult> {
  if (signal?.aborted) {
    return Promise.reject(new TransferCanceledError());
  }

  // Never upload an unhydrated zero-byte native placeholder to Cloud storage
  const nativeMeta = file as File & { __nativeShareId?: string };
  if (nativeMeta.__nativeShareId) {
    return Promise.reject(
      new NativeShareUnavailableError('Shared file must be read from device before Cloud upload.')
    );
  }

  const encodedPath = encodeStoragePath(storagePath);
  const endpoint = `${SUPABASE_URL}/storage/v1/object/${SUPABASE_STORAGE_BUCKET}/${encodedPath}`;
  const contentType = mimeType || file.type || 'application/octet-stream';

  return new Promise<SupabaseUploadResult>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', endpoint, true);
    // Never impose a fixed total duration on a progressing upload
    xhr.timeout = 0;
    xhr.setRequestHeader('apikey', SUPABASE_KEY);
    if (isLegacyJwtKey(SUPABASE_KEY)) {
      xhr.setRequestHeader('Authorization', `Bearer ${SUPABASE_KEY}`);
    }
    xhr.setRequestHeader('Content-Type', contentType);
    xhr.setRequestHeader('x-upsert', 'true');
    xhr.setRequestHeader('cache-control', '3600');

    let settled = false;
    let abortedByWatchdog = false;
    let watchdogTimer: ReturnType<typeof setTimeout> | null = null;
    const timeoutMs =
      typeof inactivityTimeoutMs === 'number' && inactivityTimeoutMs > 0
        ? inactivityTimeoutMs
        : DEFAULT_XHR_INACTIVITY_TIMEOUT_MS;

    const clearWatchdog = () => {
      if (watchdogTimer !== null) {
        clearTimeout(watchdogTimer);
        watchdogTimer = null;
      }
    };

    const armWatchdog = () => {
      clearWatchdog();
      watchdogTimer = setTimeout(() => {
        if (settled) return;
        abortedByWatchdog = true;
        try {
          xhr.abort();
        } catch {
          // Ignore abort error
        }
        settleError(new TransferTimeoutError('Cloud upload stalled due to network inactivity.'));
      }, timeoutMs);
    };

    const onAbort = () => {
      if (settled) return;
      abortedByWatchdog = false;
      try {
        xhr.abort();
      } catch {
        // Ignore abort error
      }
      settleError(new TransferCanceledError());
    };

    const cleanup = () => {
      clearWatchdog();
      signal?.removeEventListener('abort', onAbort);
    };

    const settleOk = (result: SupabaseUploadResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      onProgress?.(100, file.size);
      resolve(result);
    };

    const settleError = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    signal?.addEventListener('abort', onAbort, { once: true });

    xhr.upload.onprogress = (event) => {
      armWatchdog();
      if (!event.lengthComputable || event.total <= 0) return;
      const pct = Math.max(1, Math.min(99, Math.round((event.loaded / event.total) * 100)));
      onProgress?.(pct, event.loaded);
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        settleOk({
          storagePath,
          fileUrl: getPublicFileUrl(storagePath),
        });
      } else {
        settleError(new Error(extractSupabaseErrorMessage(xhr.status, xhr.responseText || '')));
      }
    };

    xhr.onerror = () => {
      settleError(new Error('Network error while uploading file to Cloud storage.'));
    };

    xhr.ontimeout = () => {
      settleError(new TransferTimeoutError('Cloud upload timed out.'));
    };

    xhr.onabort = () => {
      if (abortedByWatchdog) {
        settleError(new TransferTimeoutError('Cloud upload stalled due to network inactivity.'));
      } else {
        settleError(new TransferCanceledError());
      }
    };

    armWatchdog();
    xhr.send(file);
  });
}

/**
 * Fetches a file directly from its public Supabase Storage URL as a Blob.
 */
export async function fetchFileBlobFromUrl(fileUrl: string, fallbackMimeType: string): Promise<Blob> {
  const response = await fetch(fileUrl, {
    method: 'GET',
    mode: 'cors',
    credentials: 'omit',
  });

  if (!response.ok) {
    if (response.status === 404) {
      throw new Error('This file is no longer available in Cloud storage.');
    }
    throw new Error(`Could not download file from Cloud storage (HTTP ${response.status}).`);
  }

  const blob = await response.blob();
  if (
    fallbackMimeType &&
    (!blob.type || blob.type === 'application/octet-stream') &&
    fallbackMimeType !== 'application/octet-stream'
  ) {
    return new Blob([blob], { type: fallbackMimeType });
  }
  return blob;
}

const PUBLIC_FILES_MARKER_DEFAULT = '/storage/v1/object/public/files/';
const SUPABASE_REMOVE_BATCH_SIZE = 100;

/**
 * Protects staff profile avatars stored under "avatars/" in Supabase bucket "files"
 * so deleting chat messages or clearing a conversation never removes profile photos.
 */
export function isProtectedAvatarStoragePath(storagePath: string): boolean {
  const normalized = storagePath.trim().replace(/^\/+/, '').toLowerCase();
  return normalized === 'avatars' || normalized.startsWith('avatars/');
}

/**
 * Extracts the relative storage path inside bucket "files" from a Supabase Cloud public URL
 * containing "/storage/v1/object/public/files/" (or the configured bucket).
 * Always returns undefined for non-Supabase URLs (e.g., Fast LAN URLs) and for anything under "avatars/".
 */
export function extractSupabaseStoragePathFromUrl(fileUrl: unknown): string | undefined {
  if (typeof fileUrl !== 'string') return undefined;
  const trimmed = fileUrl.trim();
  if (!trimmed) return undefined;

  const bucketMarker = `/storage/v1/object/public/${SUPABASE_STORAGE_BUCKET}/`;
  const markers =
    bucketMarker === PUBLIC_FILES_MARKER_DEFAULT
      ? [bucketMarker]
      : [bucketMarker, PUBLIC_FILES_MARKER_DEFAULT];

  let rawRelative = '';
  for (const marker of markers) {
    const idx = trimmed.indexOf(marker);
    if (idx !== -1) {
      rawRelative = trimmed.slice(idx + marker.length);
      break;
    }
  }
  if (!rawRelative) return undefined;

  // Strip query string and hash fragment if present
  const withoutQuery = rawRelative.split(/[?#]/, 1)[0] || '';
  if (!withoutQuery) return undefined;

  // Safely URI-decode each path segment
  const decodedSegments: string[] = [];
  for (const seg of withoutQuery.split('/')) {
    if (!seg) continue;
    try {
      decodedSegments.push(decodeURIComponent(seg));
    } catch {
      decodedSegments.push(seg);
    }
  }

  const clean = sanitizeStoragePath(decodedSegments.join('/'));
  if (!clean || isProtectedAvatarStoragePath(clean)) return undefined;
  return clean;
}

/**
 * Collects unique, non-avatar relative Supabase storage paths from a list of messages/transfers.
 * Extracts paths from Supabase public file URLs first, falling back to stored `storagePath` metadata.
 */
export function collectDeletableSupabasePaths(
  items: ReadonlyArray<{ fileUrl?: string | null; storagePath?: string | null }>
): string[] {
  const uniquePaths = new Set<string>();
  for (const item of items) {
    const fromUrl = extractSupabaseStoragePathFromUrl(item.fileUrl);
    if (fromUrl) {
      uniquePaths.add(fromUrl);
      continue;
    }
    const fallback = sanitizeStoragePath(item.storagePath);
    if (fallback && !isProtectedAvatarStoragePath(fallback)) {
      uniquePaths.add(fallback);
    }
  }
  return Array.from(uniquePaths);
}

/**
 * Removes one or more objects from Supabase Storage bucket "files" using the Storage REST API
 * (`DELETE /storage/v1/object/files` with `{ prefixes }`, identical to `supabase.storage.from("files").remove(paths)`).
 * Strictly skips any path under "avatars/". Best-effort so Firestore cleanup always completes.
 */
export async function deleteFilesFromSupabaseStorage(
  rawPaths: readonly string[]
): Promise<void> {
  const uniqueCleanPaths = new Set<string>();
  for (const raw of rawPaths) {
    const clean = sanitizeStoragePath(raw);
    if (clean && !isProtectedAvatarStoragePath(clean)) {
      uniqueCleanPaths.add(clean);
    }
  }
  const cleanPaths = Array.from(uniqueCleanPaths);
  if (cleanPaths.length === 0) return;

  const baseHeaders: Record<string, string> = {
    apikey: SUPABASE_KEY,
  };
  if (isLegacyJwtKey(SUPABASE_KEY)) {
    baseHeaders.Authorization = `Bearer ${SUPABASE_KEY}`;
  }

  const bulkHeaders: Record<string, string> = {
    ...baseHeaders,
    'Content-Type': 'application/json',
  };

  for (let i = 0; i < cleanPaths.length; i += SUPABASE_REMOVE_BATCH_SIZE) {
    const batch = cleanPaths.slice(i, i + SUPABASE_REMOVE_BATCH_SIZE);
    try {
      const res = await fetch(
        `${SUPABASE_URL}/storage/v1/object/${SUPABASE_STORAGE_BUCKET}`,
        {
          method: 'DELETE',
          headers: bulkHeaders,
          body: JSON.stringify({ prefixes: batch }),
        }
      );
      if (!res.ok) {
        const bulkErrBody = await res.text().catch(() => '');
        console.warn(
          `[SiteDrop Supabase] Bulk DELETE failed (HTTP ${res.status}):`,
          bulkErrBody || res.statusText,
          batch
        );

        // Fallback to direct single-object DELETE endpoint if bulk prefixes delete is restricted
        const concurrency = 5;
        for (let j = 0; j < batch.length; j += concurrency) {
          const slice = batch.slice(j, j + concurrency);
          await Promise.allSettled(
            slice.map(async (cleanPath) => {
              const encoded = encodeStoragePath(cleanPath);
              const singleRes = await fetch(
                `${SUPABASE_URL}/storage/v1/object/${SUPABASE_STORAGE_BUCKET}/${encoded}`,
                {
                  method: 'DELETE',
                  headers: baseHeaders,
                }
              );
              if (!singleRes.ok) {
                const singleErrBody = await singleRes.text().catch(() => '');
                console.warn(
                  `[SiteDrop Supabase] Single DELETE failed for "${cleanPath}" (HTTP ${singleRes.status}):`,
                  singleErrBody || singleRes.statusText
                );
              }
            })
          );
        }
      }
    } catch (err) {
      console.warn('[SiteDrop Supabase] Storage DELETE request threw an error:', err, batch);
    }
  }
}

/**
 * Removes a stored object from Supabase Storage bucket "files" when deleted from PC Inbox.
 * Best-effort so Firestore cleanup always succeeds even if the object was already deleted.
 */
export async function deleteFileFromSupabaseStorage(storagePath: string): Promise<void> {
  await deleteFilesFromSupabaseStorage([storagePath]);
}
