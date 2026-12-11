const STORAGE_KEY = 'sitedrop_hidden_ids_v1';
const MAX_HIDDEN_IDS = 2000;

export function loadHiddenMessageIds(): Set<string> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((item): item is string => typeof item === 'string' && item.length > 0));
  } catch {
    return new Set();
  }
}

export function hideMessageIdsLocally(ids: string[]): Set<string> {
  const existing = loadHiddenMessageIds();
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
    localStorage.setItem(STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(trimmed.slice(-500)));
    } catch {
      // Ignore storage quota errors
    }
  }
  return new Set(trimmed);
}

export function removeHiddenMessageIdsLocally(ids: readonly string[]): Set<string> {
  const existing = loadHiddenMessageIds();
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
      localStorage.removeItem(STORAGE_KEY);
    } else {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
    }
  } catch {
    // Ignore storage errors
  }
  return existing;
}
