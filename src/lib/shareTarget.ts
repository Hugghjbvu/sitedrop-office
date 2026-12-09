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

        for (const { index, req } of indexedEntries) {
          const fileRes = await cache.match(req);
          if (!fileRes) continue;
          const blob = await fileRes.blob();
          if (blob.size < 1) continue;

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

          result.push(
            new File([blob], fileName, {
              type: mimeType,
              lastModified: sharedAt,
            })
          );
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
