import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  BLUEPRINT_LIMITS,
  DEFAULT_OFFICE_PC_NAMES,
  SHARED_OFFICE_ID,
  type OfficePc,
} from '../types';
import { db, handleFirestoreError, OperationType } from './firebase';
import {
  DEFAULT_LAN_PORT,
  extractNonLoopbackIpv4s,
  normalizeLanPort,
} from './lanTransfer';
import { sanitizeOfficePcName } from './validation';

const OFFICE_PCS_COLLECTION = 'office_pcs';
export const CACHED_OFFICE_PCS_STORAGE_KEY = 'sitedrop_cached_office_pcs';

const DEFAULT_OFFICE_PCS: readonly { id: string; name: string; order: number }[] = [
  { id: 'pc_nisar_sahab', name: DEFAULT_OFFICE_PC_NAMES[0], order: 0 },
  { id: 'pc_subhan_ali', name: DEFAULT_OFFICE_PC_NAMES[1], order: 1 },
  { id: 'pc_waqar_ali', name: DEFAULT_OFFICE_PC_NAMES[2], order: 2 },
];

let seedAttemptedInSession = false;

function buildFallbackOfficePcs(): OfficePc[] {
  return DEFAULT_OFFICE_PCS.map((item) => ({
    id: item.id,
    officeId: SHARED_OFFICE_ID,
    name: item.name,
    order: item.order,
    createdAt: null,
    updatedAt: null,
  }));
}

export const FALLBACK_OFFICE_PCS: readonly OfficePc[] = buildFallbackOfficePcs();

interface SerializedCachedOfficePc {
  id?: string;
  name: string;
  order?: number;
  lanIp?: string;
  lanIps?: string[];
  lanPort?: number;
}

export function loadCachedOfficePcs(): OfficePc[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(CACHED_OFFICE_PCS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];

    const seenNames = new Set<string>();
    const list: OfficePc[] = [];

    for (let i = 0; i < parsed.length; i++) {
      const item = parsed[i];
      if (!item || typeof item !== 'object') continue;
      const rec = item as Partial<SerializedCachedOfficePc>;
      const cleanName = sanitizeOfficePcName(rec.name);
      if (!cleanName) continue;
      const key = cleanName.toLowerCase();
      if (seenNames.has(key)) continue;
      seenNames.add(key);

      const lanIps = extractNonLoopbackIpv4s([rec.lanIp, rec.lanIps]);
      const lanIp = lanIps[0] ?? '';
      const lanPort = normalizeLanPort(rec.lanPort);
      const id =
        typeof rec.id === 'string' && rec.id.trim()
          ? rec.id.trim().slice(0, BLUEPRINT_LIMITS.ID_MAX_LENGTH)
          : `cached_pc_${i}_${key.replace(/[^a-z0-9]+/g, '_')}`;

      list.push({
        id,
        officeId: SHARED_OFFICE_ID,
        name: cleanName,
        order: typeof rec.order === 'number' && Number.isFinite(rec.order) ? rec.order : i,
        lanIp: lanIp || undefined,
        lanIps: lanIps.length > 0 ? lanIps : undefined,
        lanPort,
        lanUpdatedAt: null,
        createdAt: null,
        updatedAt: null,
      });
    }

    list.sort((a, b) => {
      if (a.order !== b.order) return a.order - b.order;
      return a.name.localeCompare(b.name);
    });

    return list;
  } catch {
    return [];
  }
}

export function saveCachedOfficePcs(pcs: readonly OfficePc[]): void {
  if (typeof window === 'undefined' || pcs.length === 0) return;
  try {
    const compact: SerializedCachedOfficePc[] = [];
    for (const pc of pcs) {
      const cleanName = sanitizeOfficePcName(pc.name);
      if (!cleanName) continue;
      const lanIps = extractNonLoopbackIpv4s([pc.lanIp, pc.lanIps]);
      const lanIp = lanIps[0] ?? '';
      const lanPort = normalizeLanPort(pc.lanPort);
      compact.push({
        id: pc.id,
        name: cleanName,
        order: pc.order,
        lanIp: lanIp || undefined,
        lanIps: lanIps.length > 0 ? lanIps : undefined,
        lanPort,
      });
    }
    if (compact.length > 0) {
      localStorage.setItem(CACHED_OFFICE_PCS_STORAGE_KEY, JSON.stringify(compact));
    }
  } catch {
    // Ignore storage errors
  }
}

function generateOfficePcId(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 24);
  const rand = Math.random().toString(36).slice(2, 8);
  const raw = slug ? `pc_${slug}_${rand}` : `pc_${Date.now().toString(36)}_${rand}`;
  return raw.slice(0, BLUEPRINT_LIMITS.ID_MAX_LENGTH);
}

/**
 * Real-time subscription to the top-level `office_pcs` Firestore collection.
 * Readable by everyone (Staff mobiles + Office PCs).
 * Caches loaded PCs (including lanIp/lanIps/lanPort) into localStorage for offline Fast LAN.
 */
export function subscribeOfficePcs(
  onChange: (pcs: OfficePc[], loaded: boolean) => void
): () => void {
  const pcsQuery = query(
    collection(db, OFFICE_PCS_COLLECTION),
    where('officeId', '==', SHARED_OFFICE_ID),
    limit(50)
  );

  return onSnapshot(
    pcsQuery,
    (snapshot) => {
      const list: OfficePc[] = [];
      for (const docSnap of snapshot.docs) {
        const data = docSnap.data();
        const cleanName = sanitizeOfficePcName(data.name);
        if (!cleanName) continue;
        const lanIps = extractNonLoopbackIpv4s([data.lanIp, data.lanIps]);
        const lanIp = lanIps[0] ?? '';
        const lanPort =
          typeof data.lanPort === 'number' && Number.isFinite(data.lanPort)
            ? normalizeLanPort(data.lanPort)
            : DEFAULT_LAN_PORT;
        list.push({
          id: docSnap.id,
          officeId: typeof data.officeId === 'string' ? data.officeId : SHARED_OFFICE_ID,
          name: cleanName,
          order: typeof data.order === 'number' && Number.isFinite(data.order) ? data.order : 999,
          lanIp: lanIp || undefined,
          lanIps: lanIps.length > 0 ? lanIps : undefined,
          lanPort,
          lanUpdatedAt: data.lanUpdatedAt ?? null,
          createdAt: data.createdAt ?? null,
          updatedAt: data.updatedAt ?? null,
        });
      }

      list.sort((a, b) => {
        if (a.order !== b.order) return a.order - b.order;
        return a.name.localeCompare(b.name);
      });

      if (list.length > 0) {
        saveCachedOfficePcs(list);
        onChange(list, true);
      } else {
        const cached = loadCachedOfficePcs();
        onChange(cached.length > 0 ? cached : list, true);
      }
    },
    (error) => {
      // Keep app usable with cached LAN PCs if temporarily offline
      console.warn('office_pcs listener error:', error);
      onChange(loadCachedOfficePcs(), true);
    }
  );
}

/**
 * Seeds the 3 default PCs ("Nisar Sahab", "Subhan Ali", "Waqar Ali") into `office_pcs`
 * if the collection is currently empty. Only called by signed-in Office Dashboard sessions.
 * Uses deterministic document IDs so concurrent logins never create duplicates.
 */
export async function seedDefaultOfficePcsIfEmpty(): Promise<void> {
  if (seedAttemptedInSession) return;
  seedAttemptedInSession = true;

  try {
    const existing = await getDocs(
      query(
        collection(db, OFFICE_PCS_COLLECTION),
        where('officeId', '==', SHARED_OFFICE_ID),
        limit(1)
      )
    );
    if (!existing.empty) return;

    const batch = writeBatch(db);
    for (const item of DEFAULT_OFFICE_PCS) {
      batch.set(doc(db, OFFICE_PCS_COLLECTION, item.id), {
        officeId: SHARED_OFFICE_ID,
        name: item.name,
        order: item.order,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    await batch.commit();
  } catch (error) {
    seedAttemptedInSession = false;
    console.warn('Could not seed default office_pcs:', error);
  }
}

export async function addOfficePc(
  rawName: string,
  existingPcs: readonly OfficePc[]
): Promise<OfficePc> {
  const cleanName = sanitizeOfficePcName(rawName);
  if (!cleanName) {
    throw new Error('Enter a valid PC name (cannot be empty or "All PCs").');
  }

  const dup = existingPcs.find(
    (pc) => pc.name.trim().toLowerCase() === cleanName.toLowerCase()
  );
  if (dup) {
    throw new Error(`"${dup.name}" already exists.`);
  }

  const maxOrder = existingPcs.reduce((max, pc) => Math.max(max, pc.order), -1);
  const nextOrder = Math.min(9999, maxOrder + 1);
  const id = generateOfficePcId(cleanName);
  const path = `${OFFICE_PCS_COLLECTION}/${id}`;

  try {
    await setDoc(doc(db, OFFICE_PCS_COLLECTION, id), {
      officeId: SHARED_OFFICE_ID,
      name: cleanName,
      order: nextOrder,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }

  return {
    id,
    officeId: SHARED_OFFICE_ID,
    name: cleanName,
    order: nextOrder,
    createdAt: null,
    updatedAt: null,
  };
}

export async function renameOfficePc(
  pc: OfficePc,
  rawNewName: string,
  existingPcs: readonly OfficePc[]
): Promise<string> {
  const cleanName = sanitizeOfficePcName(rawNewName);
  if (!cleanName) {
    throw new Error('Enter a valid PC name (cannot be empty or "All PCs").');
  }

  if (cleanName === pc.name) {
    return cleanName;
  }

  const dup = existingPcs.find(
    (item) =>
      item.id !== pc.id && item.name.trim().toLowerCase() === cleanName.toLowerCase()
  );
  if (dup) {
    throw new Error(`"${dup.name}" already exists.`);
  }

  const path = `${OFFICE_PCS_COLLECTION}/${pc.id}`;
  try {
    await updateDoc(doc(db, OFFICE_PCS_COLLECTION, pc.id), {
      name: cleanName,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }

  return cleanName;
}

export async function updateOfficePcLanInfo(
  pcId: string,
  lanInfo: { lanIp: string; lanIps: string[]; lanPort: number }
): Promise<void> {
  if (!pcId) return;
  const sanitizedIps = extractNonLoopbackIpv4s([lanInfo.lanIp, lanInfo.lanIps]);
  if (sanitizedIps.length === 0) return;

  const primaryIp = sanitizedIps[0];
  const safePort = normalizeLanPort(lanInfo.lanPort);
  const path = `${OFFICE_PCS_COLLECTION}/${pcId}`;

  try {
    await updateDoc(doc(db, OFFICE_PCS_COLLECTION, pcId), {
      lanIp: primaryIp,
      lanIps: sanitizedIps,
      lanPort: safePort,
      lanUpdatedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    try {
      handleFirestoreError(error, OperationType.UPDATE, path);
    } catch (wrapped) {
      console.warn('[SiteDrop LAN] Could not publish PC LAN IP to Firestore:', wrapped);
    }
  }
}

export async function deleteOfficePc(pcId: string): Promise<void> {
  if (!pcId) return;
  const path = `${OFFICE_PCS_COLLECTION}/${pcId}`;
  try {
    await deleteDoc(doc(db, OFFICE_PCS_COLLECTION, pcId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}
