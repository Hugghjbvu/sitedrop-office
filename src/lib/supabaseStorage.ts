import { BLUEPRINT_LIMITS } from '../types';
import { getCurrentFirebaseIdToken } from './officeAuth';
import { NativeShareUnavailableError, TransferCanceledError } from './lanTransfer';
import { isValidUid } from './validation';
import type { PrivateStorageResourceKind } from './privateStorageAuth';

const DEFAULT_SUPABASE_URL = 'https://xgnlaagceqliflzvhhge.supabase.co';
const DEFAULT_PRIVATE_STORAGE_ENDPOINT =
  'https://xgnlaagceqliflzvhhge.supabase.co/functions/v1/private-storage';
const DEFAULT_SUPABASE_BUCKET = 'files';

function normalizeEnvValue(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim() : '';
}

export function getSupabaseConfig(): {
  url: string;
  publishableKey: string;
  bucket: string;
  privateStorageEndpoint: string;
} {
  const envUrl = normalizeEnvValue(
    typeof import.meta.env !== 'undefined' ? import.meta.env.VITE_SUPABASE_URL : undefined
  );
  const envPublishableKey = normalizeEnvValue(
    typeof import.meta.env !== 'undefined' ? import.meta.env.VITE_SUPABASE_ANON_KEY : undefined
  );
  const envBucket = normalizeEnvValue(
    typeof import.meta.env !== 'undefined' ? import.meta.env.VITE_SUPABASE_BUCKET : undefined
  );
  const envPrivateEndpoint = normalizeEnvValue(
    typeof import.meta.env !== 'undefined'
      ? import.meta.env.VITE_PRIVATE_STORAGE_ENDPOINT
      : undefined
  );

  const url = (envUrl || DEFAULT_SUPABASE_URL).replace(/\/+$/, '');
  const publishableKey = envPublishableKey || '';
  const bucket = envBucket || DEFAULT_SUPABASE_BUCKET;
  const privateStorageEndpoint = (
    envPrivateEndpoint || DEFAULT_PRIVATE_STORAGE_ENDPOINT
  ).replace(/\/+$/, '');
  return { url, publishableKey, bucket, privateStorageEndpoint };
}

export function isPrivateStorageBackendConfigured(): boolean {
  const { privateStorageEndpoint } = getSupabaseConfig();
  return /^https?:\/\//i.test(privateStorageEndpoint);
}

export class PrivateStorageNotConfiguredError extends Error {
  constructor(
    message = 'Private cloud file storage is not configured yet. Deploy the private-storage Edge Function and set VITE_PRIVATE_STORAGE_ENDPOINT.'
  ) {
    super(message);
    this.name = 'PrivateStorageNotConfiguredError';
  }
}

export class PrivateStorageAccessDeniedError extends Error {
  readonly status: number;

  constructor(message = 'You are not authorized to access this private file.', status = 403) {
    super(message);
    this.name = 'PrivateStorageAccessDeniedError';
    this.status = status;
  }
}

export function isPublicSupabaseUrl(url: unknown): boolean {
  if (typeof url !== 'string') return false;
  return /\/storage\/v1\/object\/public\//i.test(url.trim());
}

function encodeStoragePath(storagePath: string): string {
  return storagePath
    .split('/')
    .filter((segment) => segment.length > 0)
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

function sanitizePathSegment(raw: string): string {
  const cleaned = raw
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[._]+/, '')
    .slice(0, 120);
  return cleaned.length > 0 ? cleaned : 'file';
}

export function buildStoragePath(
  folder: 'transfers' | 'returns' | 'pc-messages' | 'avatars',
  docId: string,
  fileName: string
): string {
  const safeId = sanitizePathSegment(docId);
  const safeName = sanitizePathSegment(fileName);
  return `${folder}/${safeId}_${safeName}`;
}

export function sanitizeStoragePath(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw.trim().replace(/^\/+/, '');
  if (!cleaned || cleaned.length > BLUEPRINT_LIMITS.STORAGE_PATH_MAX_LENGTH) {
    return undefined;
  }
  if (cleaned.includes('..')) return undefined;
  return cleaned;
}

export function extractSupabaseStoragePathFromUrl(rawUrl: unknown): string | undefined {
  if (typeof rawUrl !== 'string') return undefined;
  const trimmed = rawUrl.trim();
  if (!trimmed) return undefined;
  const { bucket } = getSupabaseConfig();
  try {
    const parsed = new URL(trimmed);
    const prefixes = [
      `/storage/v1/object/public/${bucket}/`,
      `/storage/v1/object/sign/${bucket}/`,
      `/storage/v1/object/${bucket}/`,
    ];
    for (const prefix of prefixes) {
      const idx = parsed.pathname.indexOf(prefix);
      if (idx !== -1) {
        const encoded = parsed.pathname.slice(idx + prefix.length);
        const decoded = encoded
          .split('/')
          .filter((seg) => seg.length > 0)
          .map((seg) => {
            try {
              return decodeURIComponent(seg);
            } catch {
              return seg;
            }
          })
          .join('/');
        return sanitizeStoragePath(decoded);
      }
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export function isValidStorageFileUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (trimmed.length < 10 || trimmed.length > BLUEPRINT_LIMITS.FILE_URL_MAX_LENGTH) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export interface PrivateUploadResult {
  storagePath: string;
  storageAccess: 'private';
}

async function callPrivateStorageEndpoint<T>(
  body: Record<string, unknown>,
  signal?: AbortSignal
): Promise<T> {
  const { privateStorageEndpoint } = getSupabaseConfig();
  if (!isPrivateStorageBackendConfigured()) {
    throw new PrivateStorageNotConfiguredError();
  }

  const idToken = await getCurrentFirebaseIdToken();
  if (!idToken) {
    throw new PrivateStorageAccessDeniedError('Please sign in to access private files.', 401);
  }

  const response = await fetch(privateStorageEndpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify(body),
    signal,
  });

  if (response.status === 401 || response.status === 403) {
    let reason = 'You are not authorized to access this private file.';
    try {
      const errJson = (await response.json()) as { error?: string; reason?: string };
      if (errJson?.error || errJson?.reason) {
        reason = errJson.error || errJson.reason || reason;
      }
    } catch {
      // Ignore parse error
    }
    throw new PrivateStorageAccessDeniedError(reason, response.status);
  }

  if (!response.ok) {
    throw new Error(`Private storage request failed (${response.status}).`);
  }

  return (await response.json()) as T;
}

/**
 * Uploads an uncompressed raw file to PRIVATE storage via a short-lived signed upload URL
 * minted ONLY after verifying the caller's Firebase ID token.
 * NEVER produces or stores a permanent public file URL.
 */
export async function uploadPrivateFileToStorage(params: {
  file: Blob;
  kind: PrivateStorageResourceKind;
  resourceId: string;
  fileName: string;
  mimeType: string;
  recipientUid?: string;
  onProgress?: (percent: number, uploadedBytes?: number) => void;
  signal?: AbortSignal;
}): Promise<PrivateUploadResult> {
  if (params.signal?.aborted) {
    throw new TransferCanceledError();
  }
  const maybeNativeShareId = (params.file as { __nativeShareId?: string }).__nativeShareId;
  if (typeof maybeNativeShareId === 'string' && maybeNativeShareId.trim().length > 0) {
    throw new NativeShareUnavailableError(
      'Shared file is no longer accessible from Android. Please share it again.'
    );
  }
  if (params.file.size < 1) {
    throw new Error('Selected file is empty.');
  }
  if (params.file.size > BLUEPRINT_LIMITS.CLOUD_FILE_SIZE_MAX_BYTES) {
    throw new Error('Files over 50 MB require Office Wi-Fi with the PC app open.');
  }
  if (params.kind === 'office-return' && !isValidUid(params.recipientUid)) {
    throw new Error('Private recipient identity is missing.');
  }

  const safeContentType =
    params.mimeType && params.mimeType.trim().length > 0
      ? params.mimeType.trim()
      : 'application/octet-stream';

  const signed = await callPrivateStorageEndpoint<{
    signedUploadUrl: string;
    storagePath: string;
  }>(
    {
      action: 'sign-upload',
      kind: params.kind,
      resourceId: params.resourceId,
      fileName: params.fileName,
      mimeType: safeContentType,
      fileSize: params.file.size,
      ...(params.recipientUid ? { recipientUid: params.recipientUid } : {}),
    },
    params.signal
  );

  if (!signed?.signedUploadUrl || !signed?.storagePath) {
    throw new Error('Private storage backend returned an invalid upload response.');
  }

  const storagePath = sanitizeStoragePath(signed.storagePath);
  if (!storagePath) {
    throw new Error('Private storage backend returned an invalid storagePath.');
  }

  await uploadBlobToSignedUrl(
    params.file,
    signed.signedUploadUrl,
    safeContentType,
    params.onProgress,
    params.signal
  );

  return {
    storagePath,
    storageAccess: 'private',
  };
}

function uploadBlobToSignedUrl(
  file: Blob,
  signedUploadUrl: string,
  contentType: string,
  onProgress?: (percent: number, uploadedBytes?: number) => void,
  signal?: AbortSignal
): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new TransferCanceledError());
  }

  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    let settled = false;

    const onAbort = () => {
      if (settled) return;
      settled = true;
      try {
        xhr.abort();
      } catch {
        // Ignore abort error
      }
      reject(new TransferCanceledError());
    };

    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
    };

    signal?.addEventListener('abort', onAbort, { once: true });

    xhr.open('PUT', signedUploadUrl, true);
    xhr.setRequestHeader('Content-Type', contentType);
    xhr.setRequestHeader('x-upsert', 'true');

    xhr.upload.onprogress = (event) => {
      if (settled) return;
      if (event.lengthComputable && event.total > 0) {
        const pct = Math.min(99, Math.max(1, Math.round((event.loaded / event.total) * 100)));
        onProgress?.(pct, event.loaded);
      }
    };

    xhr.onload = () => {
      if (settled) return;
      settled = true;
      cleanup();
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress?.(100, file.size);
        resolve();
        return;
      }
      reject(new Error(`Private cloud upload failed (${xhr.status}).`));
    };

    xhr.onerror = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('Network error while uploading private file.'));
    };

    xhr.onabort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new TransferCanceledError());
    };

    xhr.send(file);
  });
}

/**
 * Requests a short-lived signed download URL (60s TTL) from the Private Storage backend
 * after verifying the caller's Firebase ID Token and Firestore document ownership/recipientUid.
 */
export async function requestPrivateSignedDownloadUrl(params: {
  kind: PrivateStorageResourceKind;
  resourceId: string;
  storagePath: string;
  signal?: AbortSignal;
}): Promise<string> {
  const cleanPath = sanitizeStoragePath(params.storagePath);
  if (!cleanPath) {
    throw new Error('Invalid private storage path.');
  }

  const res = await callPrivateStorageEndpoint<{ signedDownloadUrl: string }>(
    {
      action: 'sign-download',
      kind: params.kind,
      resourceId: params.resourceId,
      storagePath: cleanPath,
    },
    params.signal
  );

  if (!res?.signedDownloadUrl || !isValidStorageFileUrl(res.signedDownloadUrl)) {
    throw new Error('Could not obtain authorized download URL.');
  }
  return res.signedDownloadUrl;
}

export async function downloadPrivateFileBlob(params: {
  kind: PrivateStorageResourceKind;
  resourceId: string;
  storagePath: string;
  fallbackMimeType?: string;
  signal?: AbortSignal;
}): Promise<Blob> {
  const signedUrl = await requestPrivateSignedDownloadUrl(params);
  return fetchFileBlobFromUrl(signedUrl, params.fallbackMimeType);
}

/**
 * Performs an authorized server-side copy inside the PRIVATE storage bucket so forwarded
 * files get brand-new independent storage paths and access permissions without loading
 * bytes into browser RAM or exposing original private storage URLs.
 */
export async function copyPrivateFileForForward(params: {
  sourceKind: PrivateStorageResourceKind;
  sourceResourceId: string;
  sourceStoragePath: string;
  targetKind: PrivateStorageResourceKind;
  targetResourceId: string;
  targetRecipientUid?: string;
  fileName: string;
  signal?: AbortSignal;
}): Promise<PrivateUploadResult> {
  if (params.signal?.aborted) {
    throw new TransferCanceledError();
  }
  const cleanSourcePath = sanitizeStoragePath(params.sourceStoragePath);
  if (!cleanSourcePath) {
    throw new Error('Original file storage reference is missing or unavailable.');
  }
  if (params.targetKind === 'office-return' && !isValidUid(params.targetRecipientUid)) {
    throw new Error('Private recipient identity is missing.');
  }

  const res = await callPrivateStorageEndpoint<{
    storagePath: string;
    storageAccess?: string;
  }>(
    {
      action: 'copy-forward',
      sourceKind: params.sourceKind,
      sourceResourceId: params.sourceResourceId,
      sourceStoragePath: cleanSourcePath,
      targetKind: params.targetKind,
      targetResourceId: params.targetResourceId,
      fileName: params.fileName,
      ...(params.targetRecipientUid ? { targetRecipientUid: params.targetRecipientUid } : {}),
    },
    params.signal
  );

  const destPath = sanitizeStoragePath(res?.storagePath);
  if (!destPath) {
    throw new Error('Private storage backend returned an invalid forwarded storagePath.');
  }
  return {
    storagePath: destPath,
    storageAccess: 'private',
  };
}

export async function deletePrivateStorageObjects(
  entries: readonly {
    kind: PrivateStorageResourceKind;
    resourceId: string;
    storagePath: string;
  }[]
): Promise<void> {
  const validEntries = entries
    .map((e) => ({
      kind: e.kind,
      resourceId: e.resourceId,
      storagePath: sanitizeStoragePath(e.storagePath) || '',
    }))
    .filter((e) => e.storagePath && !e.storagePath.startsWith('avatars/'));

  if (validEntries.length === 0 || !isPrivateStorageBackendConfigured()) return;

  try {
    await callPrivateStorageEndpoint({
      action: 'delete',
      entries: validEntries,
    });
  } catch (err) {
    console.warn('[SiteDrop Storage] Could not delete private storage objects:', err);
  }
}

/**
 * Legacy helper retained ONLY for deleting pre-upgrade public objects when publishable key is configured.
 * Never used to upload private files.
 */
export async function deleteFileFromSupabaseStorage(storagePath?: string): Promise<void> {
  const clean = sanitizeStoragePath(storagePath);
  if (!clean || clean.startsWith('avatars/')) return;
  const { url, publishableKey, bucket } = getSupabaseConfig();
  if (!publishableKey) return;

  const deleteUrl = `${url}/storage/v1/object/${encodeURIComponent(bucket)}/${encodeStoragePath(clean)}`;
  try {
    await fetch(deleteUrl, {
      method: 'DELETE',
      headers: {
        apikey: publishableKey,
        Authorization: `Bearer ${publishableKey}`,
      },
    });
  } catch (err) {
    console.warn('[SiteDrop Storage] Legacy storage cleanup skipped:', err);
  }
}

export async function deleteFilesFromSupabaseStorage(
  storagePaths: readonly (string | undefined)[]
): Promise<void> {
  const uniquePaths = Array.from(
    new Set(
      storagePaths
        .map((p) => sanitizeStoragePath(p))
        .filter((p): p is string => Boolean(p) && !p!.startsWith('avatars/'))
    )
  );
  if (uniquePaths.length === 0) return;

  const { url, publishableKey, bucket } = getSupabaseConfig();
  if (!publishableKey) return;

  const batchUrl = `${url}/storage/v1/object/${encodeURIComponent(bucket)}`;
  try {
    await fetch(batchUrl, {
      method: 'DELETE',
      headers: {
        apikey: publishableKey,
        Authorization: `Bearer ${publishableKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ prefixes: uniquePaths }),
    });
  } catch (err) {
    console.warn('[SiteDrop Storage] Batch legacy storage cleanup skipped:', err);
  }
}

export function collectDeletableSupabasePaths(
  items: readonly { storagePath?: string; fileUrl?: string }[]
): string[] {
  const paths = new Set<string>();
  for (const item of items) {
    const candidate =
      sanitizeStoragePath(item.storagePath) ?? extractSupabaseStoragePathFromUrl(item.fileUrl);
    if (candidate && !candidate.startsWith('avatars/')) {
      paths.add(candidate);
    }
  }
  return Array.from(paths);
}

/**
 * Downloads the exact original file bytes from a short-lived signed URL or legacy URL as a Blob.
 */
export async function fetchFileBlobFromUrl(
  fileUrl: string,
  fallbackMimeType?: string
): Promise<Blob> {
  const response = await fetch(fileUrl, { mode: 'cors', credentials: 'omit' });
  if (!response.ok) {
    throw new Error(`Could not download file (${response.status}).`);
  }
  const blob = await response.blob();
  if (blob.type || !fallbackMimeType) {
    return blob;
  }
  return new Blob([blob], { type: fallbackMimeType });
}
