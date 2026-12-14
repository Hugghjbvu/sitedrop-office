import { Timestamp } from 'firebase/firestore';
import {
  SHARED_OFFICE_ID,
  type FileTransfer,
  type SenderRole,
  type TargetPc,
  type TaskTag,
  type TransferStatus,
} from '../types';

const DB_NAME = 'sitedrop_wifi_inbox_v1';
const STORE_NAME = 'wifi_transfers';
const DB_VERSION = 1;

interface StoredWifiTransfer {
  id: string;
  officeId: string;
  senderUid?: string;
  senderRole: SenderRole;
  senderName: string;
  senderAvatar?: string;
  senderDeviceId?: string;
  fileName: string;
  fileExt: string;
  mimeType: string;
  fileSize: number;
  taskTag: TaskTag;
  note: string;
  status: TransferStatus;
  targetPc: TargetPc;
  voiceNoteData?: string;
  voiceNoteMimeType?: string;
  voiceNoteDurationSec?: number;
  pcReply?: string;
  createdAtMs: number;
  updatedAtMs: number;
  blob: Blob;
}

// Fast in-memory cache so Open / Print / Download work instantly with zero latency
// and even if IndexedDB is unavailable in private browsing modes.
const memoryStore = new Map<string, StoredWifiTransfer>();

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

function toFileTransfer(rec: StoredWifiTransfer): FileTransfer {
  return {
    id: rec.id,
    officeId: rec.officeId || SHARED_OFFICE_ID,
    senderUid: rec.senderUid || undefined,
    senderRole: rec.senderRole,
    senderName: rec.senderName,
    senderAvatar: rec.senderAvatar || '',
    senderDeviceId: rec.senderDeviceId || '',
    fileName: rec.fileName,
    fileExt: rec.fileExt,
    mimeType: rec.mimeType,
    fileSize: rec.fileSize,
    chunkCount: 0,
    taskTag: rec.taskTag,
    note: rec.note,
    status: rec.status,
    targetPc: rec.targetPc,
    transferMode: 'wifi',
    voiceNoteData: rec.voiceNoteData || '',
    voiceNoteMimeType: rec.voiceNoteMimeType || '',
    voiceNoteDurationSec: rec.voiceNoteDurationSec || 0,
    pcReply: rec.pcReply || '',
    createdAt: Timestamp.fromMillis(rec.createdAtMs),
    updatedAt: Timestamp.fromMillis(rec.updatedAtMs),
  };
}

export interface NewLocalWifiTransfer {
  id: string;
  senderUid?: string;
  senderRole: SenderRole;
  senderName: string;
  senderAvatar?: string;
  senderDeviceId?: string;
  fileName: string;
  fileExt: string;
  mimeType: string;
  fileSize: number;
  taskTag: TaskTag;
  note: string;
  targetPc: TargetPc;
  voiceNoteData?: string;
  voiceNoteMimeType?: string;
  voiceNoteDurationSec?: number;
  blob: Blob;
}

export async function saveLocalWifiTransfer(
  input: NewLocalWifiTransfer
): Promise<FileTransfer> {
  const now = Date.now();
  const record: StoredWifiTransfer = {
    id: input.id,
    officeId: SHARED_OFFICE_ID,
    senderUid: input.senderUid || '',
    senderRole: input.senderRole,
    senderName: input.senderName,
    senderAvatar: input.senderAvatar || '',
    senderDeviceId: input.senderDeviceId || '',
    fileName: input.fileName,
    fileExt: input.fileExt,
    mimeType: input.mimeType,
    fileSize: input.fileSize,
    taskTag: input.taskTag,
    note: input.note,
    status: 'pending',
    targetPc: input.targetPc,
    voiceNoteData: input.voiceNoteData || '',
    voiceNoteMimeType: input.voiceNoteMimeType || '',
    voiceNoteDurationSec: input.voiceNoteDurationSec || 0,
    pcReply: '',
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

  return toFileTransfer(record);
}

export async function loadLocalWifiTransfers(): Promise<FileTransfer[]> {
  const db = await openDb();
  if (db) {
    const records = await new Promise<StoredWifiTransfer[]>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).getAll();
        req.onsuccess = () => resolve((req.result as StoredWifiTransfer[]) || []);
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
    .map(toFileTransfer);
}

export async function getLocalWifiBlob(transferId: string): Promise<Blob | null> {
  const mem = memoryStore.get(transferId);
  if (mem?.blob) return mem.blob;

  const db = await openDb();
  if (!db) return null;

  const record = await new Promise<StoredWifiTransfer | null>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(transferId);
      req.onsuccess = () => resolve((req.result as StoredWifiTransfer) || null);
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

export async function updateLocalWifiStatus(
  transferId: string,
  status: TransferStatus
): Promise<FileTransfer | null> {
  const existing = memoryStore.get(transferId);
  const now = Date.now();

  if (existing) {
    const updated: StoredWifiTransfer = {
      ...existing,
      status,
      updatedAtMs: now,
    };
    memoryStore.set(transferId, updated);

    const db = await openDb();
    if (db) {
      await new Promise<void>((resolve) => {
        try {
          const tx = db.transaction(STORE_NAME, 'readwrite');
          tx.objectStore(STORE_NAME).put(updated);
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
        } catch {
          resolve();
        }
      });
      db.close();
    }
    return toFileTransfer(updated);
  }

  return null;
}

export async function updateLocalWifiReply(
  transferId: string,
  pcReply: string,
  markDone = false
): Promise<FileTransfer | null> {
  const existing = memoryStore.get(transferId);
  if (!existing) return null;

  const now = Date.now();
  const updated: StoredWifiTransfer = {
    ...existing,
    pcReply,
    status: markDone ? 'done' : existing.status,
    updatedAtMs: now,
  };
  memoryStore.set(transferId, updated);

  const db = await openDb();
  if (db) {
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(updated);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
    db.close();
  }
  return toFileTransfer(updated);
}

export async function deleteLocalWifiTransfer(transferId: string): Promise<void> {
  memoryStore.delete(transferId);

  const db = await openDb();
  if (db) {
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).delete(transferId);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
    db.close();
  }
}
