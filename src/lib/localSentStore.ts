import type { LocalSentItem } from '../types';

const STORAGE_KEY = 'sitedrop_mobile_sent_v1';
const MAX_STORED_ITEMS = 65;

export function loadLocalSentItems(): LocalSentItem[] {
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

export function saveLocalSentItem(item: LocalSentItem): LocalSentItem[] {
  const existing = loadLocalSentItems().filter((x) => x.id !== item.id);
  const next = [...existing, item].slice(-MAX_STORED_ITEMS);
  persistItems(next);
  return next;
}

export function updateLocalSentItemThumb(
  id: string,
  imageThumbDataUrl: string
): LocalSentItem[] {
  const existing = loadLocalSentItems();
  let changed = false;
  const next = existing.map((entry) => {
    if (entry.id === id) {
      changed = true;
      return { ...entry, imageThumbDataUrl };
    }
    return entry;
  });
  if (changed) {
    persistItems(next);
  }
  return next;
}

export function removeLocalSentItems(ids: string[]): LocalSentItem[] {
  if (ids.length === 0) return loadLocalSentItems();
  const removeSet = new Set(ids);
  const next = loadLocalSentItems().filter((x) => !removeSet.has(x.id));
  persistItems(next);
  return next;
}

function persistItems(items: LocalSentItem[]): void {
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
