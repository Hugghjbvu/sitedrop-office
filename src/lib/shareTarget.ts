import {
  ACCEPTED_FILE_EXTENSIONS,
  extractSafeExtension,
  inferMimeTypeFromFile,
} from './validation';

export const SHARE_CACHE_NAME = 'sitedrop-share-target-v1';
const LEGACY_SHARE_FILE_PREFIX = '/__sitedrop_shared_file_';
const LEGACY_SHARE_FILE_SUFFIX = '/__sitedrop_shared_file';
const LEGACY_SHARE_META_SUFFIX = '/__sitedrop_shared_meta';
const BATCH_META_REGEX = /\/__sitedrop_shared_batch_([^/]+)_meta$/;
const BATCH_FILE_REGEX = /\/__sitedrop_shared_batch_([^/]+)_file_(\d+)$/;

export const MIME_TO_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/heic': 'heic',
  'image/heif': 'heic',
  'application/pdf': 'pdf',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'text/csv': 'csv',
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
  'video/3gpp': '3gp',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/ogg': 'ogg',
  'audio/wav': 'wav',
  'application/zip': 'zip',
  'application/vnd.android.package-archive': 'apk',
  'application/vnd.microsoft.portable-executable': 'exe',
  'application/x-msdownload': 'exe',
};

interface SharedFileEntryMeta {
  index?: number;
  name?: string;
  type?: string;
  size?: number;
}

interface SharedBatchMeta {
  batchId?: string;
  count?: number;
  sharedAt?: number;
  text?: string;
  files?: SharedFileEntryMeta[];
  // Legacy single-file metadata fallback
  name?: string;
  type?: string;
  size?: number;
}

export function normalizeSharedFileName(rawName: string, mimeType: string): string {
  const baseName = rawName.trim() || 'shared_file';
  const currentExt = extractSafeExtension(baseName);

  // Never rename or append another extension to an existing .apk or .exe (even when providers report application/zip)
  if (currentExt === 'apk' || currentExt === 'exe') {
    return baseName;
  }

  const isAcceptedExt = (ACCEPTED_FILE_EXTENSIONS as readonly string[]).includes(currentExt);
  if (currentExt && isAcceptedExt) {
    return baseName;
  }

  const normalizedMime = mimeType.toLowerCase().split(';')[0].trim();
  const inferredExt = MIME_TO_EXT[normalizedMime];
  if (inferredExt) {
    return `${baseName}.${inferredExt}`;
  }

  return baseName;
}

export function hasSharedQueryParam(): boolean {
  if (typeof window === 'undefined') return false;
  const params = new URLSearchParams(window.location.search);
  return params.get('shared') === '1' || params.has('shareBatch') || params.has('shareError');
}

export function getSharedBatchIdParam(): string | null {
  if (typeof window === 'undefined') return null;
  const val = new URLSearchParams(window.location.search).get('shareBatch');
  return val && val.trim() ? val.trim() : null;
}

export function getSharedErrorParam(): 'quota' | 'failed' | null {
  if (typeof window === 'undefined') return null;
  const val = new URLSearchParams(window.location.search).get('shareError');
  if (val === 'quota' || val === 'failed') return val;
  return null;
}

export function clearSharedQueryParam(): void {
  if (typeof window === 'undefined') return;
  const url = new URL(window.location.href);
  if (
    !url.searchParams.has('shared') &&
    !url.searchParams.has('shareBatch') &&
    !url.searchParams.has('shareError')
  ) {
    return;
  }
  url.searchParams.delete('shared');
  url.searchParams.delete('shareBatch');
  url.searchParams.delete('shareError');
  const nextSearch = url.searchParams.toString();
  const cleanUrl = `${url.pathname}${nextSearch ? `?${nextSearch}` : ''}${url.hash}`;
  window.history.replaceState(window.history.state, '', cleanUrl);
}

export interface ConsumeSharedFilesOptions {
  /** If provided, consume ONLY this specific batchId and leave other unread batches intact. */
  onlyBatchId?: string | null;
  /**
   * Called with the accepted files of each batch BEFORE that batch's cache keys are deleted.
   * If this throws, the batch remains in Cache Storage for retry.
   */
  onAccepted?: (
    files: File[],
    info: { batchId: string | null; text: string }
  ) => void | Promise<void>;
}

export interface ConsumedShareResult {
  files: File[];
  text: string;
  batchIds: string[];
}

// Single-consumer queue so concurrent calls never double-read or race on Cache Storage keys
let consumerChain: Promise<unknown> = Promise.resolve();

async function readIndexedBatchFiles(
  cache: Cache,
  entries: Array<{ index: number; req: Request }>,
  meta: SharedBatchMeta,
  sharedAt: number
): Promise<File[]> {
  const sorted = entries.slice().sort((a, b) => a.index - b.index);
  const metaByIndex = new Map<number, SharedFileEntryMeta>();
  if (Array.isArray(meta.files)) {
    for (const entry of meta.files) {
      if (typeof entry.index === 'number') {
        metaByIndex.set(entry.index, entry);
      }
    }
  }

  const result: File[] = [];
  const PWA_READ_BATCH_SIZE = 16;

  for (let start = 0; start < sorted.length; start += PWA_READ_BATCH_SIZE) {
    const slice = sorted.slice(start, start + PWA_READ_BATCH_SIZE);
    const batchFiles = await Promise.all(
      slice.map(async ({ index, req }) => {
        const fileRes = await cache.match(req);
        if (!fileRes) return null;
        const blob = await fileRes.blob();
        if (blob.size < 1) return null;

        const entryMeta = metaByIndex.get(index);
        const rawMimeType =
          (typeof entryMeta?.type === 'string' && entryMeta.type.trim()) ||
          blob.type ||
          fileRes.headers.get('Content-Type') ||
          'application/octet-stream';
        const fileName = normalizeSharedFileName(
          entryMeta?.name || `shared_file_${index + 1}`,
          rawMimeType
        );
        const mimeType = inferMimeTypeFromFile(fileName, rawMimeType);

        return new File([blob], fileName, {
          type: mimeType,
          lastModified: sharedAt,
        });
      })
    );

    for (const file of batchFiles) {
      if (file) result.push(file);
    }
  }

  return result;
}

async function consumeSharedFilesInternal(
  options?: ConsumeSharedFilesOptions
): Promise<ConsumedShareResult> {
  if (typeof globalThis === 'undefined' || !('caches' in globalThis)) {
    return { files: [], text: '', batchIds: [] };
  }

  try {
    const hasCache = await caches.has(SHARE_CACHE_NAME);
    if (!hasCache) return { files: [], text: '', batchIds: [] };

    const cache = await caches.open(SHARE_CACHE_NAME);
    const keys = await cache.keys();
    if (keys.length === 0) return { files: [], text: '', batchIds: [] };

    const allFiles: File[] = [];
    const textParts: string[] = [];
    const consumedBatchIds: string[] = [];

    // 1. Discover all committed namespaced batches (only batches whose _meta entry exists)
    const batchMetaReqs = new Map<string, Request>();
    const batchFileReqs = new Map<string, Array<{ index: number; req: Request }>>();

    for (const req of keys) {
      const pathname = new URL(req.url).pathname;
      const metaMatch = pathname.match(BATCH_META_REGEX);
      if (metaMatch) {
        batchMetaReqs.set(metaMatch[1], req);
        continue;
      }
      const fileMatch = pathname.match(BATCH_FILE_REGEX);
      if (fileMatch) {
        const batchId = fileMatch[1];
        const index = Number.parseInt(fileMatch[2], 10);
        if (Number.isFinite(index) && index >= 0) {
          let list = batchFileReqs.get(batchId);
          if (!list) {
            list = [];
            batchFileReqs.set(batchId, list);
          }
          list.push({ index, req });
        }
      }
    }

    const committedBatches: Array<{
      batchId: string;
      metaReq: Request;
      meta: SharedBatchMeta;
      sharedAt: number;
    }> = [];

    for (const [batchId, metaReq] of batchMetaReqs.entries()) {
      if (options?.onlyBatchId && batchId !== options.onlyBatchId) continue;
      const metaRes = await cache.match(metaReq);
      if (!metaRes) continue;
      let meta: SharedBatchMeta = {};
      try {
        meta = (await metaRes.json()) as SharedBatchMeta;
      } catch {
        meta = {};
      }
      const sharedAt = typeof meta.sharedAt === 'number' ? meta.sharedAt : Date.now();
      committedBatches.push({ batchId, metaReq, meta, sharedAt });
    }

    // Consume committed batches in chronological arrival order (oldest first)
    committedBatches.sort((a, b) => a.sharedAt - b.sharedAt);

    for (const batch of committedBatches) {
      const entries = batchFileReqs.get(batch.batchId) ?? [];
      const files = await readIndexedBatchFiles(cache, entries, batch.meta, batch.sharedAt);
      const batchText = typeof batch.meta.text === 'string' ? batch.meta.text.trim() : '';

      // Notify consumer BEFORE deleting ONLY this batch's keys
      if (options?.onAccepted) {
        await options.onAccepted(files, { batchId: batch.batchId, text: batchText });
      }

      const keysToDelete: Request[] = [batch.metaReq, ...entries.map((e) => e.req)];
      await Promise.allSettled(keysToDelete.map((req) => cache.delete(req)));

      for (const f of files) allFiles.push(f);
      if (batchText && !textParts.includes(batchText)) textParts.push(batchText);
      consumedBatchIds.push(batch.batchId);
    }

    // 2. Preserve legacy (un-namespaced) cache reads if no onlyBatchId filter is set
    if (!options?.onlyBatchId) {
      const legacyMetaReq = keys.find((req) =>
        new URL(req.url).pathname.endsWith(LEGACY_SHARE_META_SUFFIX)
      );
      const legacyIndexedEntries = keys
        .map((req) => {
          const pathname = new URL(req.url).pathname;
          const markerPos = pathname.lastIndexOf(LEGACY_SHARE_FILE_PREFIX);
          if (markerPos === -1) return null;
          const indexStr = pathname.slice(markerPos + LEGACY_SHARE_FILE_PREFIX.length);
          const index = Number.parseInt(indexStr, 10);
          if (!Number.isFinite(index) || index < 0) return null;
          return { index, req };
        })
        .filter((item): item is { index: number; req: Request } => item !== null)
        .sort((a, b) => a.index - b.index);
      const legacySingleReq = keys.find((req) =>
        new URL(req.url).pathname.endsWith(LEGACY_SHARE_FILE_SUFFIX)
      );

      if (legacyMetaReq || legacyIndexedEntries.length > 0 || legacySingleReq) {
        let meta: SharedBatchMeta = {};
        if (legacyMetaReq) {
          const metaRes = await cache.match(legacyMetaReq);
          if (metaRes) {
            try {
              meta = (await metaRes.json()) as SharedBatchMeta;
            } catch {
              meta = {};
            }
          }
        }
        const sharedAt = typeof meta.sharedAt === 'number' ? meta.sharedAt : Date.now();
        let legacyFiles: File[] = [];

        if (legacyIndexedEntries.length > 0) {
          legacyFiles = await readIndexedBatchFiles(cache, legacyIndexedEntries, meta, sharedAt);
        } else if (legacySingleReq) {
          const fileRes = await cache.match(legacySingleReq);
          if (fileRes) {
            const blob = await fileRes.blob();
            if (blob.size > 0) {
              const rawMimeType =
                (typeof meta.type === 'string' && meta.type.trim()) ||
                blob.type ||
                fileRes.headers.get('Content-Type') ||
                'application/octet-stream';
              const fileName = normalizeSharedFileName(meta.name || 'shared_file', rawMimeType);
              const mimeType = inferMimeTypeFromFile(fileName, rawMimeType);
              legacyFiles = [
                new File([blob], fileName, {
                  type: mimeType,
                  lastModified: sharedAt,
                }),
              ];
            }
          }
        }

        if (options?.onAccepted && legacyFiles.length > 0) {
          await options.onAccepted(legacyFiles, { batchId: null, text: '' });
        }

        const legacyKeysToDelete: Request[] = [
          ...(legacyMetaReq ? [legacyMetaReq] : []),
          ...legacyIndexedEntries.map((e) => e.req),
          ...(legacySingleReq ? [legacySingleReq] : []),
        ];
        await Promise.allSettled(legacyKeysToDelete.map((req) => cache.delete(req)));

        for (const f of legacyFiles) allFiles.push(f);
      }
    }

    return {
      files: allFiles,
      text: textParts.join('\n'),
      batchIds: consumedBatchIds,
    };
  } catch {
    return { files: [], text: '', batchIds: [] };
  }
}

/**
 * Single-consumer PWA share batch reader returning files, shared text, and consumed batch IDs.
 * Preserves unread or in-progress batches by deleting ONLY each consumed batch's own keys after acceptance.
 */
export function consumeSharedFilesWithDetails(
  options?: ConsumeSharedFilesOptions
): Promise<ConsumedShareResult> {
  const next = consumerChain.then(
    () => consumeSharedFilesInternal(options),
    () => consumeSharedFilesInternal(options)
  );
  consumerChain = next.catch(() => undefined);
  return next;
}

/**
 * Reads temporarily cached files saved by the Service Worker's Web Share Target handler,
 * preserves 100% original bytes, and removes ONLY consumed batch keys after acceptance.
 */
export async function consumeSharedFiles(
  options?: ConsumeSharedFilesOptions
): Promise<File[]> {
  const { files } = await consumeSharedFilesWithDetails(options);
  return files;
}

export type NativeLazySharedFile = File & {
  __nativeShareId?: string;
  __nativeIsLarge?: boolean;
  __nativeSizeUnknown?: boolean;
};

interface NativeSharedFileEntry {
  shareId: string;
  name: string;
  mimeType: string;
  size: number;
  isLarge?: boolean;
}

interface NativeSharedPayload {
  files?: NativeSharedFileEntry[];
  text?: string;
}

/**
 * Consumes pending files and text shared via the Android APK native Share intent bridge
 * as zero-RAM lightweight placeholder Files (never reads file bytes or Base64 here)
 * so 100-400+ mixed photos/videos load in <1s without OOM or UI freezes.
 */
export function consumeNativeAndroidShare(): { files: NativeLazySharedFile[]; text: string } {
  if (
    typeof window === 'undefined' ||
    typeof window.siteDropAndroid?.consumePendingSharedFiles !== 'function'
  ) {
    return { files: [], text: '' };
  }

  let rawJson = '';
  try {
    rawJson = window.siteDropAndroid.consumePendingSharedFiles();
  } catch {
    return { files: [], text: '' };
  }

  if (typeof rawJson !== 'string' || !rawJson.trim()) {
    return { files: [], text: '' };
  }

  let payload: NativeSharedPayload;
  try {
    const parsed: unknown = JSON.parse(rawJson);
    if (!parsed || typeof parsed !== 'object') {
      return { files: [], text: '' };
    }
    payload = parsed as NativeSharedPayload;
  } catch {
    return { files: [], text: '' };
  }

  const now = Date.now();
  const files: NativeLazySharedFile[] = [];
  if (Array.isArray(payload.files)) {
    for (const entry of payload.files) {
      if (!entry || typeof entry !== 'object') continue;
      try {
        const rawMimeType =
          typeof entry.mimeType === 'string' && entry.mimeType.trim()
            ? entry.mimeType.trim()
            : 'application/octet-stream';
        const normalizedName = normalizeSharedFileName(entry.name || 'shared_file', rawMimeType);
        const effectiveMimeType = inferMimeTypeFromFile(normalizedName, rawMimeType);
        const rawSize = Number(entry.size);
        const hasKnownSize = Number.isFinite(rawSize) && rawSize > 0;
        const file = new File([], normalizedName, {
          type: effectiveMimeType,
          lastModified: now,
        }) as NativeLazySharedFile;
        Object.defineProperty(file, 'size', {
          value: hasKnownSize ? rawSize : 0,
          configurable: true,
        });
        file.__nativeShareId = typeof entry.shareId === 'string' ? entry.shareId : '';
        file.__nativeIsLarge = Boolean(entry.isLarge);
        file.__nativeSizeUnknown = !hasKnownSize;
        files.push(file);
      } catch {
        // Skip malformed entry without breaking the rest of the shared batch
      }
    }
  }

  const text = typeof payload.text === 'string' ? payload.text.trim() : '';
  return { files, text };
}

/**
 * Lazily hydrates a single Android native shared placeholder File into its 100% original
 * uncompressed bytes right before a Cloud upload. Returns the original File directly
 * for standard picked/PWA files, or null if the file is >50 MB (must use Fast LAN) or unreadable.
 */
export function hydrateNativeSharedFile(file: NativeLazySharedFile): File | null {
  if (!file.__nativeShareId) {
    return file;
  }
  if (file.__nativeIsLarge === true) {
    return null;
  }

  let rawBase64: string | undefined;
  try {
    rawBase64 = window.siteDropAndroid?.readSharedFileBase64?.(file.__nativeShareId);
  } catch {
    return null;
  }

  if (typeof rawBase64 !== 'string' || rawBase64.length === 0) {
    return null;
  }

  try {
    const cleanBase64 = rawBase64.includes(',')
      ? rawBase64.slice(rawBase64.indexOf(',') + 1)
      : rawBase64;
    const binaryString = atob(cleanBase64.replace(/\s+/g, ''));
    const bytes = new Uint8Array(binaryString.length);
    for (let i = 0; i < binaryString.length; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }
    return new File([bytes], file.name, {
      type: file.type,
      lastModified: file.lastModified,
    });
  } catch {
    return null;
  }
}

/**
 * Releases the native Android cached file entry for a shared placeholder once uploaded or removed.
 */
export function releaseNativeSharedFile(file: NativeLazySharedFile): void {
  if (!file.__nativeShareId) return;
  try {
    window.siteDropAndroid?.releaseSharedFile?.(file.__nativeShareId);
  } catch {
    // Ignore bridge cleanup error
  }
}
