import { ACCEPTED_FILE_EXTENSIONS, extractSafeExtension } from './validation';

const SHARE_CACHE_NAME = 'sitedrop-share-target-v1';
const SHARE_FILE_PREFIX = '/__sitedrop_shared_file_';
const LEGACY_SHARE_FILE_SUFFIX = '/__sitedrop_shared_file';
const SHARE_META_SUFFIX = '/__sitedrop_shared_meta';

const MIME_TO_EXT: Record<string, string> = {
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
};

interface SharedFileEntryMeta {
  index?: number;
  name?: string;
  type?: string;
  size?: number;
}

interface SharedBatchMeta {
  count?: number;
  sharedAt?: number;
  files?: SharedFileEntryMeta[];
  // Legacy single-file metadata fallback
  name?: string;
  type?: string;
  size?: number;
}

function normalizeSharedFileName(rawName: string, mimeType: string): string {
  const baseName = rawName.trim() || 'shared_file';
  const currentExt = extractSafeExtension(baseName);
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
  return new URLSearchParams(window.location.search).get('shared') === '1';
}

export function clearSharedQueryParam(): void {
  if (typeof window === 'undefined') return;
  const url = new URL(window.location.href);
  if (!url.searchParams.has('shared')) return;
  url.searchParams.delete('shared');
  const nextSearch = url.searchParams.toString();
  const cleanUrl = `${url.pathname}${nextSearch ? `?${nextSearch}` : ''}${url.hash}`;
  window.history.replaceState(window.history.state, '', cleanUrl);
}

let pendingConsumePromise: Promise<File[]> | null = null;

/**
 * Reads ALL temporarily cached files saved by the Service Worker's Web Share Target handler,
 * preserves 100% original bytes, and clears the temporary cache storage immediately.
 */
export function consumeSharedFiles(): Promise<File[]> {
  if (pendingConsumePromise) return pendingConsumePromise;

  pendingConsumePromise = (async () => {
    if (typeof window === 'undefined' || !('caches' in window)) {
      return [];
    }

    try {
      const hasCache = await caches.has(SHARE_CACHE_NAME);
      if (!hasCache) return [];

      const cache = await caches.open(SHARE_CACHE_NAME);
      const keys = await cache.keys();

      const metaReq = keys.find((req) => new URL(req.url).pathname.endsWith(SHARE_META_SUFFIX));
      let meta: SharedBatchMeta = {};
      if (metaReq) {
        const metaRes = await cache.match(metaReq);
        if (metaRes) {
          try {
            meta = (await metaRes.json()) as SharedBatchMeta;
          } catch {
            meta = {};
          }
        }
      }

      const sharedAt = typeof meta.sharedAt === 'number' ? meta.sharedAt : Date.now();
      const result: File[] = [];

      // Collect indexed multi-file cache entries sorted by index
      const indexedEntries = keys
        .map((req) => {
          const pathname = new URL(req.url).pathname;
          const markerPos = pathname.lastIndexOf(SHARE_FILE_PREFIX);
          if (markerPos === -1) return null;
          const indexStr = pathname.slice(markerPos + SHARE_FILE_PREFIX.length);
          const index = Number.parseInt(indexStr, 10);
          if (!Number.isFinite(index) || index < 0) return null;
          return { index, req };
        })
        .filter((item): item is { index: number; req: Request } => item !== null)
        .sort((a, b) => a.index - b.index);

      if (indexedEntries.length > 0) {
        const metaByIndex = new Map<number, SharedFileEntryMeta>();
        if (Array.isArray(meta.files)) {
          for (const entry of meta.files) {
            if (typeof entry.index === 'number') {
              metaByIndex.set(entry.index, entry);
            }
          }
        }

        const PWA_READ_BATCH_SIZE = 16;
        for (let start = 0; start < indexedEntries.length; start += PWA_READ_BATCH_SIZE) {
          const slice = indexedEntries.slice(start, start + PWA_READ_BATCH_SIZE);
          const batchFiles = await Promise.all(
            slice.map(async ({ index, req }) => {
              const fileRes = await cache.match(req);
              if (!fileRes) return null;
              const blob = await fileRes.blob();
              if (blob.size < 1) return null;

              const entryMeta = metaByIndex.get(index);
              const mimeType =
                (typeof entryMeta?.type === 'string' && entryMeta.type.trim()) ||
                blob.type ||
                fileRes.headers.get('Content-Type') ||
                'application/octet-stream';
              const fileName = normalizeSharedFileName(
                entryMeta?.name || `shared_file_${index + 1}`,
                mimeType
              );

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
      } else {
        // Legacy single-file cache entry fallback
        const legacyFileReq = keys.find((req) =>
          new URL(req.url).pathname.endsWith(LEGACY_SHARE_FILE_SUFFIX)
        );
        if (legacyFileReq) {
          const fileRes = await cache.match(legacyFileReq);
          if (fileRes) {
            const blob = await fileRes.blob();
            if (blob.size > 0) {
              const mimeType =
                (typeof meta.type === 'string' && meta.type.trim()) ||
                blob.type ||
                fileRes.headers.get('Content-Type') ||
                'application/octet-stream';
              const fileName = normalizeSharedFileName(meta.name || 'shared_file', mimeType);
              result.push(
                new File([blob], fileName, {
                  type: mimeType,
                  lastModified: sharedAt,
                })
              );
            }
          }
        }
      }

      // Clear temporary storage right after reading
      await caches.delete(SHARE_CACHE_NAME);
      return result;
    } catch {
      return [];
    } finally {
      pendingConsumePromise = null;
    }
  })();

  return pendingConsumePromise;
}

export type NativeLazySharedFile = File & {
  __nativeShareId?: string;
  __nativeIsLarge?: boolean;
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
        const mimeType =
          typeof entry.mimeType === 'string' && entry.mimeType.trim()
            ? entry.mimeType.trim()
            : 'application/octet-stream';
        const normalizedName = normalizeSharedFileName(entry.name || 'shared_file', mimeType);
        const file = new File([], normalizedName, {
          type: mimeType,
          lastModified: now,
        }) as NativeLazySharedFile;
        Object.defineProperty(file, 'size', {
          value: Math.max(1, Number(entry.size) || 0),
          configurable: true,
        });
        file.__nativeShareId = typeof entry.shareId === 'string' ? entry.shareId : '';
        file.__nativeIsLarge = Boolean(entry.isLarge);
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
