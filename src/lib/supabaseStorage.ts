/**
 * Direct binary Supabase Storage REST client for SiteDrop Cloud Mode.
 * Uploads original uncompressed files (up to 50 MB) directly to bucket "files"
 * with real-time XMLHttpRequest upload progress and supports clean deletion.
 */

import { TransferCanceledError } from './lanTransfer';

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
  import.meta.env.VITE_SUPABASE_URL,
  DEFAULT_SUPABASE_URL
).replace(/\/+$/, '');

export const SUPABASE_KEY = readEnvOrDefault(
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || import.meta.env.VITE_SUPABASE_ANON_KEY,
  DEFAULT_SUPABASE_PUBLISHABLE_KEY
);

export const SUPABASE_STORAGE_BUCKET = readEnvOrDefault(
  import.meta.env.VITE_SUPABASE_STORAGE_BUCKET,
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
  onProgress?: (percent: number) => void,
  signal?: AbortSignal
): Promise<SupabaseUploadResult> {
  if (signal?.aborted) {
    return Promise.reject(new TransferCanceledError());
  }

  const encodedPath = encodeStoragePath(storagePath);
  const endpoint = `${SUPABASE_URL}/storage/v1/object/${SUPABASE_STORAGE_BUCKET}/${encodedPath}`;
  const contentType = mimeType || file.type || 'application/octet-stream';

  return new Promise<SupabaseUploadResult>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', endpoint, true);
    xhr.setRequestHeader('apikey', SUPABASE_KEY);
    if (isLegacyJwtKey(SUPABASE_KEY)) {
      xhr.setRequestHeader('Authorization', `Bearer ${SUPABASE_KEY}`);
    }
    xhr.setRequestHeader('Content-Type', contentType);
    xhr.setRequestHeader('x-upsert', 'true');
    xhr.setRequestHeader('cache-control', '3600');

    const onAbort = () => {
      xhr.abort();
    };
    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    xhr.upload.onprogress = (event) => {
      if (!event.lengthComputable || event.total <= 0) return;
      const pct = Math.max(1, Math.min(99, Math.round((event.loaded / event.total) * 100)));
      onProgress?.(pct);
    };

    xhr.onload = () => {
      cleanup();
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress?.(100);
        resolve({
          storagePath,
          fileUrl: getPublicFileUrl(storagePath),
        });
      } else {
        reject(new Error(extractSupabaseErrorMessage(xhr.status, xhr.responseText || '')));
      }
    };

    xhr.onerror = () => {
      cleanup();
      reject(new Error('Network error while uploading file to Cloud storage.'));
    };

    xhr.onabort = () => {
      cleanup();
      reject(new TransferCanceledError());
    };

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

/**
 * Removes a stored object from Supabase Storage bucket "files" when deleted from PC Inbox.
 * Best-effort so Firestore cleanup always succeeds even if the object was already deleted.
 */
export async function deleteFileFromSupabaseStorage(storagePath: string): Promise<void> {
  const cleanPath = sanitizeStoragePath(storagePath);
  if (!cleanPath) return;

  const headers: Record<string, string> = {
    apikey: SUPABASE_KEY,
    'Content-Type': 'application/json',
  };
  if (isLegacyJwtKey(SUPABASE_KEY)) {
    headers.Authorization = `Bearer ${SUPABASE_KEY}`;
  }

  try {
    const res = await fetch(
      `${SUPABASE_URL}/storage/v1/object/${SUPABASE_STORAGE_BUCKET}`,
      {
        method: 'DELETE',
        headers,
        body: JSON.stringify({ prefixes: [cleanPath] }),
      }
    );
    if (!res.ok) {
      // Fallback to direct single-object DELETE endpoint if bulk prefixes delete is restricted
      const encoded = encodeStoragePath(cleanPath);
      await fetch(
        `${SUPABASE_URL}/storage/v1/object/${SUPABASE_STORAGE_BUCKET}/${encoded}`,
        {
          method: 'DELETE',
          headers: {
            apikey: SUPABASE_KEY,
            ...(isLegacyJwtKey(SUPABASE_KEY) ? { Authorization: `Bearer ${SUPABASE_KEY}` } : {}),
          },
        }
      );
    }
  } catch {
    // Best-effort storage cleanup
  }
}
