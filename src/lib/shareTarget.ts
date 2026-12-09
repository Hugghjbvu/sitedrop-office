import { ACCEPTED_FILE_EXTENSIONS, extractSafeExtension } from './validation';

const SHARE_CACHE_NAME = 'sitedrop-share-target-v1';
const SHARE_FILE_SUFFIX = '/__sitedrop_shared_file';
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

interface SharedFileMeta {
  name?: string;
  type?: string;
  size?: number;
  sharedAt?: number;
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
    return currentExt ? `${baseName}.${inferredExt}` : `${baseName}.${inferredExt}`;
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

let pendingConsumePromise: Promise<File | null> | null = null;

/**
 * Reads the temporarily cached file saved by the Service Worker's Web Share Target handler,
 * preserves 100% original bytes, and clears the temporary cache storage immediately.
 */
export function consumeSharedFile(): Promise<File | null> {
  if (pendingConsumePromise) return pendingConsumePromise;

  pendingConsumePromise = (async () => {
    if (typeof window === 'undefined' || !('caches' in window)) {
      return null;
    }

    try {
      const hasCache = await caches.has(SHARE_CACHE_NAME);
      if (!hasCache) return null;

      const cache = await caches.open(SHARE_CACHE_NAME);
      const keys = await cache.keys();

      const fileReq = keys.find((req) => new URL(req.url).pathname.endsWith(SHARE_FILE_SUFFIX));
      const metaReq = keys.find((req) => new URL(req.url).pathname.endsWith(SHARE_META_SUFFIX));

      if (!fileReq) {
        await caches.delete(SHARE_CACHE_NAME);
        return null;
      }

      const [fileRes, metaRes] = await Promise.all([
        cache.match(fileReq),
        metaReq ? cache.match(metaReq) : Promise.resolve(undefined),
      ]);

      if (!fileRes) {
        await caches.delete(SHARE_CACHE_NAME);
        return null;
      }

      let meta: SharedFileMeta = {};
      if (metaRes) {
        try {
          meta = (await metaRes.json()) as SharedFileMeta;
        } catch {
          meta = {};
        }
      }

      const blob = await fileRes.blob();
      const mimeType =
        (typeof meta.type === 'string' && meta.type.trim()) ||
        blob.type ||
        fileRes.headers.get('Content-Type') ||
        'application/octet-stream';
      const fileName = normalizeSharedFileName(meta.name || 'shared_file', mimeType);

      // Clear temporary storage right after reading
      await caches.delete(SHARE_CACHE_NAME);

      if (blob.size < 1) return null;
      return new File([blob], fileName, {
        type: mimeType,
        lastModified: typeof meta.sharedAt === 'number' ? meta.sharedAt : Date.now(),
      });
    } catch {
      return null;
    } finally {
      pendingConsumePromise = null;
    }
  })();

  return pendingConsumePromise;
}
