import { Timestamp } from 'firebase/firestore';
import {
  SHARED_OFFICE_ID,
  type OfficePcName,
  type PcDirectMessage,
} from '../types';

const DB_NAME = 'sitedrop_pc_wifi_v1';
const STORE_NAME = 'pc_wifi_messages';
const DB_VERSION = 1;

interface StoredPcWifiMessage {
  id: string;
  officeId: string;
  senderUid?: string;
  pairKey: string;
  fromPc: OfficePcName;
  toPc: OfficePcName;
  fileName: string;
  fileExt: string;
  mimeType: string;
  fileSize: number;
  note: string;
  voiceNoteData?: string;
  voiceNoteMimeType?: string;
  voiceNoteDurationSec?: number;
  createdAtMs: number;
  updatedAtMs: number;
  blob: Blob;
}

const memoryStore = new Map<string, StoredPcWifiMessage>();

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function toPcDirectMessage(rec: StoredPcWifiMessage): PcDirectMessage {
  return {
    id: rec.id,
    officeId: rec.officeId || SHARED_OFFICE_ID,
    senderUid: rec.senderUid || undefined,
    pairKey: rec.pairKey,
    fromPc: rec.fromPc,
    toPc: rec.toPc,
    fileName: rec.fileName,
    fileExt: rec.fileExt,
    mimeType: rec.mimeType,
    fileSize: rec.fileSize,
    note: rec.note,
    transferMode: 'wifi',
    voiceNoteData: rec.voiceNoteData || '',
    voiceNoteMimeType: rec.voiceNoteMimeType || '',
    voiceNoteDurationSec: rec.voiceNoteDurationSec || 0,
    createdAt: Timestamp.fromMillis(rec.createdAtMs),
    updatedAt: Timestamp.fromMillis(rec.updatedAtMs),
  };
}

export interface NewLocalPcWifiMessage {
  id: string;
  senderUid?: string;
  pairKey: string;
  fromPc: OfficePcName;
  toPc: OfficePcName;
  fileName: string;
  fileExt: string;
  mimeType: string;
  fileSize: number;
  note: string;
  voiceNoteData?: string;
  voiceNoteMimeType?: string;
  voiceNoteDurationSec?: number;
  blob: Blob;
}

export async function saveLocalPcWifiMessage(
  input: NewLocalPcWifiMessage
): Promise<PcDirectMessage> {
  const now = Date.now();
  const record: StoredPcWifiMessage = {
    id: input.id,
    officeId: SHARED_OFFICE_ID,
    senderUid: input.senderUid || '',
    pairKey: input.pairKey,
    fromPc: input.fromPc,
    toPc: input.toPc,
    fileName: input.fileName,
    fileExt: input.fileExt,
    mimeType: input.mimeType,
    fileSize: input.fileSize,
    note: input.note,
    voiceNoteData: input.voiceNoteData || '',
    voiceNoteMimeType: input.voiceNoteMimeType || '',
    voiceNoteDurationSec: input.voiceNoteDurationSec || 0,
    createdAtMs: now,
    updatedAtMs: now,
    blob: input.blob,
  };

  memoryStore.set(record.id, record);

  const db = await openDb();
  if (db) {
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(record);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
    db.close();
  }

  return toPcDirectMessage(record);
}

export async function loadLocalPcWifiMessages(): Promise<PcDirectMessage[]> {
  const db = await openDb();
  if (db) {
    const records = await new Promise<StoredPcWifiMessage[]>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).getAll();
        req.onsuccess = () => resolve((req.result as StoredPcWifiMessage[]) || []);
        req.onerror = () => resolve([]);
      } catch {
        resolve([]);
      }
    });
    db.close();

    for (const rec of records) {
      if (rec && rec.id) {
        memoryStore.set(rec.id, rec);
      }
    }
  }

  return Array.from(memoryStore.values())
    .sort((a, b) => b.createdAtMs - a.createdAtMs)
    .map(toPcDirectMessage);
}

export async function getLocalPcWifiBlob(messageId: string): Promise<Blob | null> {
  const mem = memoryStore.get(messageId);
  if (mem?.blob) return mem.blob;

  const db = await openDb();
  if (!db) return null;

  const record = await new Promise<StoredPcWifiMessage | null>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(messageId);
      req.onsuccess = () => resolve((req.result as StoredPcWifiMessage) || null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  db.close();

  if (record?.blob) {
    memoryStore.set(record.id, record);
    return record.blob;
  }
  return null;
}

export async function deleteLocalPcWifiMessage(messageId: string): Promise<void> {
  memoryStore.delete(messageId);

  const db = await openDb();
  if (db) {
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).delete(messageId);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
    db.close();
  }
}
