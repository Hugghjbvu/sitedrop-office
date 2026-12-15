import type { LocalSentItem } from '../types';
import { buildCanonicalConversationId, sanitizeDestinationPcId } from './sitedropIdentity';
import { isValidUid, sanitizeUid } from './validation';

const STORAGE_KEY_BASE = 'sitedrop_mobile_sent_v1';
export const MAX_STORED_LOCAL_SENT_ITEMS = 65;
const FLUSH_DEBOUNCE_MS = 150;

let activeUid: string | undefined;
let activeStorageKey = STORAGE_KEY_BASE;
let cachedItems: LocalSentItem[] | null = null;
let dirty = false;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let lifecycleListenersRegistered = false;

function resolveStorageKey(uid?: string): string {
  if (uid && isValidUid(uid)) {
    return `${STORAGE_KEY_BASE}__${uid}`;
  }
  return STORAGE_KEY_BASE;
}

/**
 * Binds local sent history storage strictly to the authenticated user's UID
 * so switching accounts on a shared device never exposes another user's private history.
 */
export function setLocalSentStoreUid(uid?: string): void {
  const cleanUid = sanitizeUid(uid) || undefined;
  const nextKey = resolveStorageKey(cleanUid);
  if (nextKey === activeStorageKey && cleanUid === activeUid) return;
  flushLocalSentStore();
  activeUid = cleanUid;
  activeStorageKey = nextKey;
  cachedItems = null;
  dirty = false;
}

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

function readFromStorage(key: string): LocalSentItem[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is LocalSentItem => {
      if (!item || typeof item !== 'object' || typeof (item as LocalSentItem).id !== 'string') {
        return false;
      }
      const itemUid = sanitizeUid((item as LocalSentItem).senderUid);
      if (activeUid && itemUid && itemUid !== activeUid) {
        return false;
      }
      return true;
    });
  } catch {
    return [];
  }
}

function ensureCache(): LocalSentItem[] {
  registerLifecycleFlush();
  if (cachedItems === null) {
    cachedItems = readFromStorage(activeStorageKey);
  }
  return cachedItems;
}

function persistItemsNow(key: string, items: LocalSentItem[]): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(key, JSON.stringify(items));
  } catch {
    try {
      const lighter = items.map((entry, idx) =>
        idx < items.length - 10
          ? { ...entry, imageThumbDataUrl: undefined, voiceNoteData: undefined }
          : entry
      );
      localStorage.setItem(key, JSON.stringify(lighter));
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
  persistItemsNow(activeStorageKey, cachedItems);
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
  activeUid = undefined;
  activeStorageKey = STORAGE_KEY_BASE;
  cachedItems = null;
  dirty = false;
}

/**
 * Clears in-memory and localStorage sent-item caches for the signed-out account
 * (and legacy un-scoped key) so another account on this device cannot view prior history.
 */
export function clearLocalSentStoreForUid(uid?: string): void {
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  cachedItems = null;
  dirty = false;
  activeUid = undefined;
  activeStorageKey = STORAGE_KEY_BASE;

  if (typeof localStorage === 'undefined') return;
  try {
    if (uid && isValidUid(uid)) {
      localStorage.removeItem(resolveStorageKey(uid));
    }
    localStorage.removeItem(STORAGE_KEY_BASE);
  } catch {
    // Ignore storage errors
  }
}

export function loadLocalSentItems(uid?: string): LocalSentItem[] {
  if (uid !== undefined) {
    setLocalSentStoreUid(uid);
  }
  return [...ensureCache()];
}

export function saveLocalSentItem(
  item: LocalSentItem,
  options?: { immediate?: boolean }
): LocalSentItem[] {
  const cleanSenderUid = sanitizeUid(item.senderUid) || activeUid;
  const cleanTargetPcId = sanitizeDestinationPcId(item.targetPcId) || undefined;
  const conversationId =
    (cleanSenderUid && cleanTargetPcId
      ? buildCanonicalConversationId(cleanSenderUid, cleanTargetPcId)
      : '') || item.conversationId;
  const normalized: LocalSentItem = {
    ...item,
    ...(cleanSenderUid ? { senderUid: cleanSenderUid } : {}),
    ...(cleanTargetPcId ? { targetPcId: cleanTargetPcId } : {}),
    ...(conversationId ? { conversationId } : {}),
  };
  const existing = ensureCache().filter((x) => x.id !== normalized.id);
  const next = [...existing, normalized].slice(-MAX_STORED_LOCAL_SENT_ITEMS);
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

export function enqueueChatThumbDataUrl(file: File): Promise<string | undefined> {
  const next = thumbQueueChain.then(
    () => createChatThumbDataUrl(file),
    () => createChatThumbDataUrl(file)
  );
  thumbQueueChain = next.catch(() => undefined);
  return next;
}
