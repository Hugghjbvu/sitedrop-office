import type { LocalSentItem } from '../types';

const STORAGE_KEY = 'sitedrop_mobile_sent_v1';
export const MAX_STORED_LOCAL_SENT_ITEMS = 65;
const FLUSH_DEBOUNCE_MS = 150;

let cachedItems: LocalSentItem[] | null = null;
let dirty = false;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let lifecycleListenersRegistered = false;

function registerLifecycleFlush(): void {
  if (lifecycleListenersRegistered || typeof window === 'undefined') return;
  lifecycleListenersRegistered = true;
  window.addEventListener('pagehide', () => {
    flushLocalSentStore();
  });
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        flushLocalSentStore();
      }
    });
  }
}

function readFromStorage(): LocalSentItem[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is LocalSentItem =>
        Boolean(item) && typeof item === 'object' && typeof (item as LocalSentItem).id === 'string'
    );
  } catch {
    return [];
  }
}

function ensureCache(): LocalSentItem[] {
  registerLifecycleFlush();
  if (cachedItems === null) {
    cachedItems = readFromStorage();
  }
  return cachedItems;
}

function persistItemsNow(items: LocalSentItem[]): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
  } catch {
    // If localStorage is near quota, trim older thumbnails/audio first so recent items always fit
    try {
      const lighter = items.map((entry, idx) =>
        idx < items.length - 10
          ? { ...entry, imageThumbDataUrl: undefined, voiceNoteData: undefined }
          : entry
      );
      localStorage.setItem(STORAGE_KEY, JSON.stringify(lighter));
    } catch {
      // Ignore quota failure
    }
  }
}

export function flushLocalSentStore(): void {
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (!dirty || cachedItems === null) return;
  dirty = false;
  persistItemsNow(cachedItems);
}

function scheduleFlush(immediate = false): void {
  dirty = true;
  if (immediate) {
    flushLocalSentStore();
    return;
  }
  if (flushTimer === null) {
    flushTimer = setTimeout(() => {
      flushTimer = null;
      flushLocalSentStore();
    }, FLUSH_DEBOUNCE_MS);
  }
}

export function resetLocalSentStoreCacheForTests(): void {
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  cachedItems = null;
  dirty = false;
}

export function loadLocalSentItems(): LocalSentItem[] {
  return [...ensureCache()];
}

export function saveLocalSentItem(
  item: LocalSentItem,
  options?: { immediate?: boolean }
): LocalSentItem[] {
  const existing = ensureCache().filter((x) => x.id !== item.id);
  const next = [...existing, item].slice(-MAX_STORED_LOCAL_SENT_ITEMS);
  cachedItems = next;
  scheduleFlush(Boolean(options?.immediate));
  return [...next];
}

export function updateLocalSentItemThumb(
  id: string,
  imageThumbDataUrl: string
): LocalSentItem[] {
  const existing = ensureCache();
  let changed = false;
  const next = existing.map((entry) => {
    if (entry.id === id) {
      changed = true;
      return { ...entry, imageThumbDataUrl };
    }
    return entry;
  });
  if (changed) {
    cachedItems = next;
    scheduleFlush(false);
  }
  return [...next];
}

export function removeLocalSentItems(ids: string[]): LocalSentItem[] {
  if (ids.length === 0) return loadLocalSentItems();
  const removeSet = new Set(ids);
  const next = ensureCache().filter((x) => !removeSet.has(x.id));
  cachedItems = next;
  scheduleFlush(true);
  return [...next];
}

// Serial 1-at-a-time queue for background chat thumbnail generation so bulk sends never spike CPU/RAM
let thumbQueueChain: Promise<unknown> = Promise.resolve();

/**
 * Creates a small local-only preview thumbnail for displaying sent photos inside
 * the sender's own chat bubble history. The actual file transferred to PC is NEVER compressed.
 */
export async function createChatThumbDataUrl(file: File): Promise<string | undefined> {
  if (!file.type.startsWith('image/') || file.name.toLowerCase().endsWith('.heic')) {
    return undefined;
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('load failed'));
      el.src = objectUrl;
    });

    const maxDim = 280;
    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    const scale = Math.min(1, maxDim / Math.max(w, h));
    const targetW = Math.max(1, Math.round(w * scale));
    const targetH = Math.max(1, Math.round(h * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;
    ctx.drawImage(img, 0, 0, targetW, targetH);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.68);
    return dataUrl.length <= 45_000 ? dataUrl : undefined;
  } catch {
    return undefined;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/**
 * Runs createChatThumbDataUrl through a bounded 1-at-a-time queue so background
 * thumbnail decoding never competes with active transfers or freezes the UI thread.
 */
export function enqueueChatThumbDataUrl(file: File): Promise<string | undefined> {
  const next = thumbQueueChain.then(
    () => createChatThumbDataUrl(file),
    () => createChatThumbDataUrl(file)
  );
  thumbQueueChain = next.catch(() => undefined);
  return next;
}
