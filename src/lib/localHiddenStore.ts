import { isValidUid } from './validation';

const STORAGE_KEY_BASE = 'sitedrop_hidden_ids_v1';
const MAX_HIDDEN_IDS = 2000;

function resolveKey(uid?: string): string {
  return uid && isValidUid(uid) ? `${STORAGE_KEY_BASE}__${uid}` : STORAGE_KEY_BASE;
}

export function loadHiddenMessageIds(uid?: string): Set<string> {
  try {
    const raw = localStorage.getItem(resolveKey(uid));
    if (!raw) return new Set();
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((item): item is string => typeof item === 'string' && item.length > 0));
  } catch {
    return new Set();
  }
}

export function hideMessageIdsLocally(ids: string[], uid?: string): Set<string> {
  const key = resolveKey(uid);
  const existing = loadHiddenMessageIds(uid);
  let changed = false;
  for (const id of ids) {
    if (typeof id === 'string' && id.length > 0 && !existing.has(id)) {
      existing.add(id);
      changed = true;
    }
  }
  if (!changed) return existing;

  const list = Array.from(existing);
  const trimmed = list.length > MAX_HIDDEN_IDS ? list.slice(-MAX_HIDDEN_IDS) : list;
  try {
    localStorage.setItem(key, JSON.stringify(trimmed));
  } catch {
    try {
      localStorage.setItem(key, JSON.stringify(trimmed.slice(-500)));
    } catch {
      // Ignore storage quota errors
    }
  }
  return new Set(trimmed);
}

export function removeHiddenMessageIdsLocally(ids: readonly string[], uid?: string): Set<string> {
  const key = resolveKey(uid);
  const existing = loadHiddenMessageIds(uid);
  let changed = false;
  for (const id of ids) {
    if (existing.delete(id)) {
      changed = true;
    }
  }
  if (!changed) return existing;

  const list = Array.from(existing);
  try {
    if (list.length === 0) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, JSON.stringify(list));
    }
  } catch {
    // Ignore storage errors
  }
  return existing;
}

export function clearHiddenMessageIdsForUid(uid?: string): void {
  if (typeof localStorage === 'undefined') return;
  try {
    if (uid && isValidUid(uid)) {
      localStorage.removeItem(resolveKey(uid));
    }
    localStorage.removeItem(STORAGE_KEY_BASE);
  } catch {
    // Ignore storage errors
  }
}
