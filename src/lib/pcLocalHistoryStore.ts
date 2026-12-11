import { Timestamp } from 'firebase/firestore';
import {
  SHARED_OFFICE_ID,
  type FileTransfer,
  type OfficePcName,
  type PcDirectMessage,
  type SenderRole,
  type TargetPc,
  type TaskTag,
  type TransferMode,
  type TransferStatus,
} from '../types';

const PC_TRANSFERS_HISTORY_KEY = 'sitedrop_pc_transfers_history_v1';
const PC_DIRECT_MESSAGES_HISTORY_KEY = 'sitedrop_pc_direct_history_v1';
const MAX_PC_HISTORY_ITEMS = 600;

interface StoredPcTransfer {
  id: string;
  officeId: string;
  senderRole: SenderRole;
  senderName: string;
  senderAvatar?: string;
  senderDeviceId?: string;
  fileName: string;
  fileExt: string;
  mimeType: string;
  fileSize: number;
  chunkCount: number;
  fileUrl?: string;
  storagePath?: string;
  savedPath?: string;
  savedLocally?: boolean;
  isLanDirect?: boolean;
  taskTag: TaskTag;
  note: string;
  status: TransferStatus;
  targetPc: TargetPc;
  transferMode: TransferMode;
  voiceNoteData?: string;
  voiceNoteMimeType?: string;
  voiceNoteDurationSec?: number;
  pcReply?: string;
  createdAtMs: number;
  updatedAtMs: number;
}

interface StoredPcDirectMessage {
  id: string;
  officeId: string;
  pairKey: string;
  fromPc: OfficePcName;
  toPc: OfficePcName;
  fileName: string;
  fileExt: string;
  mimeType: string;
  fileSize: number;
  fileUrl?: string;
  storagePath?: string;
  savedPath?: string;
  note: string;
  transferMode: TransferMode;
  voiceNoteData?: string;
  voiceNoteMimeType?: string;
  voiceNoteDurationSec?: number;
  createdAtMs: number;
  updatedAtMs: number;
}

function compactAvatarForStorage(avatar?: string): string | undefined {
  if (!avatar) return undefined;
  const trimmed = avatar.trim();
  // Live staff avatars are synced via Firestore staff_profiles; avoid duplicating large base64 strings per message.
  if (trimmed.startsWith('https://') && trimmed.length <= 2048) {
    return trimmed;
  }
  return undefined;
}

function serializeTransfer(t: FileTransfer): StoredPcTransfer {
  const now = Date.now();
  return {
    id: t.id,
    officeId: t.officeId || SHARED_OFFICE_ID,
    senderRole: t.senderRole,
    senderName: t.senderName,
    senderAvatar: compactAvatarForStorage(t.senderAvatar),
    senderDeviceId: t.senderDeviceId || undefined,
    fileName: t.fileName,
    fileExt: t.fileExt,
    mimeType: t.mimeType,
    fileSize: t.fileSize,
    chunkCount: t.chunkCount,
    fileUrl: t.fileUrl || undefined,
    storagePath: t.storagePath || undefined,
    savedPath: t.savedPath || undefined,
    savedLocally: Boolean(t.savedLocally || t.isLanDirect || t.savedPath),
    isLanDirect: t.isLanDirect ? true : undefined,
    taskTag: t.taskTag,
    note: t.note,
    status: t.status,
    targetPc: t.targetPc,
    transferMode: t.transferMode,
    voiceNoteData: t.voiceNoteData || undefined,
    voiceNoteMimeType: t.voiceNoteMimeType || undefined,
    voiceNoteDurationSec: t.voiceNoteDurationSec || undefined,
    pcReply: t.pcReply || '',
    createdAtMs: t.createdAt ? t.createdAt.toMillis() : now,
    updatedAtMs: t.updatedAt ? t.updatedAt.toMillis() : now,
  };
}

function deserializeTransfer(rec: StoredPcTransfer): FileTransfer {
  return {
    id: rec.id,
    officeId: rec.officeId || SHARED_OFFICE_ID,
    senderRole: rec.senderRole || 'Office Staff',
    senderName: rec.senderName || '',
    senderAvatar: rec.senderAvatar || '',
    senderDeviceId: rec.senderDeviceId || undefined,
    fileName: rec.fileName || 'Untitled file',
    fileExt: rec.fileExt || 'bin',
    mimeType: rec.mimeType || 'application/octet-stream',
    fileSize: typeof rec.fileSize === 'number' ? rec.fileSize : 0,
    chunkCount: typeof rec.chunkCount === 'number' ? rec.chunkCount : 0,
    fileUrl: rec.fileUrl || undefined,
    storagePath: rec.storagePath || undefined,
    savedPath: rec.savedPath || undefined,
    savedLocally: Boolean(rec.savedLocally || rec.isLanDirect || rec.savedPath),
    isLanDirect: rec.isLanDirect ? true : undefined,
    taskTag: rec.taskTag === 'Print' || rec.taskTag === 'Email' ? rec.taskTag : 'Save',
    note: rec.note || '',
    status: rec.status === 'done' ? 'done' : 'pending',
    targetPc: rec.targetPc || '',
    transferMode: rec.transferMode === 'wifi' ? 'wifi' : 'cloud',
    voiceNoteData: rec.voiceNoteData || undefined,
    voiceNoteMimeType: rec.voiceNoteMimeType || undefined,
    voiceNoteDurationSec: rec.voiceNoteDurationSec || undefined,
    pcReply: rec.pcReply || '',
    createdAt: Timestamp.fromMillis(
      typeof rec.createdAtMs === 'number' && Number.isFinite(rec.createdAtMs)
        ? rec.createdAtMs
        : Date.now()
    ),
    updatedAt: Timestamp.fromMillis(
      typeof rec.updatedAtMs === 'number' && Number.isFinite(rec.updatedAtMs)
        ? rec.updatedAtMs
        : Date.now()
    ),
  };
}

function serializePcMessage(m: PcDirectMessage): StoredPcDirectMessage {
  const now = Date.now();
  return {
    id: m.id,
    officeId: m.officeId || SHARED_OFFICE_ID,
    pairKey: m.pairKey,
    fromPc: m.fromPc,
    toPc: m.toPc,
    fileName: m.fileName,
    fileExt: m.fileExt,
    mimeType: m.mimeType,
    fileSize: m.fileSize,
    fileUrl: m.fileUrl || undefined,
    storagePath: m.storagePath || undefined,
    savedPath: m.savedPath || undefined,
    note: m.note,
    transferMode: m.transferMode,
    voiceNoteData: m.voiceNoteData || undefined,
    voiceNoteMimeType: m.voiceNoteMimeType || undefined,
    voiceNoteDurationSec: m.voiceNoteDurationSec || undefined,
    createdAtMs: m.createdAt ? m.createdAt.toMillis() : now,
    updatedAtMs: m.updatedAt ? m.updatedAt.toMillis() : now,
  };
}

function deserializePcMessage(rec: StoredPcDirectMessage): PcDirectMessage {
  return {
    id: rec.id,
    officeId: rec.officeId || SHARED_OFFICE_ID,
    pairKey: rec.pairKey,
    fromPc: rec.fromPc,
    toPc: rec.toPc,
    fileName: rec.fileName || 'File',
    fileExt: rec.fileExt || 'bin',
    mimeType: rec.mimeType || 'application/octet-stream',
    fileSize: typeof rec.fileSize === 'number' ? rec.fileSize : 0,
    fileUrl: rec.fileUrl || undefined,
    storagePath: rec.storagePath || undefined,
    savedPath: rec.savedPath || undefined,
    note: rec.note || '',
    transferMode: rec.transferMode === 'wifi' ? 'wifi' : 'cloud',
    voiceNoteData: rec.voiceNoteData || undefined,
    voiceNoteMimeType: rec.voiceNoteMimeType || undefined,
    voiceNoteDurationSec: rec.voiceNoteDurationSec || undefined,
    createdAt: Timestamp.fromMillis(
      typeof rec.createdAtMs === 'number' && Number.isFinite(rec.createdAtMs)
        ? rec.createdAtMs
        : Date.now()
    ),
    updatedAt: Timestamp.fromMillis(
      typeof rec.updatedAtMs === 'number' && Number.isFinite(rec.updatedAtMs)
        ? rec.updatedAtMs
        : Date.now()
    ),
  };
}

function writeJsonWithQuotaFallback<T extends { voiceNoteData?: string }>(
  key: string,
  items: T[]
): void {
  const capped = items.slice(0, MAX_PC_HISTORY_ITEMS);
  try {
    localStorage.setItem(key, JSON.stringify(capped));
    return;
  } catch {
    // Fall through to compact trimming
  }

  // Fallback 1: drop older voiceNoteData payloads beyond the 25 newest items
  const compactedVoice = capped.map((item, idx) =>
    idx >= 25 && item.voiceNoteData ? { ...item, voiceNoteData: undefined } : item
  );
  for (const limitCount of [MAX_PC_HISTORY_ITEMS, 250, 100, 40]) {
    try {
      localStorage.setItem(key, JSON.stringify(compactedVoice.slice(0, limitCount)));
      return;
    } catch {
      // Try smaller slice
    }
  }
}

function readStoredTransfers(): StoredPcTransfer[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(PC_TRANSFERS_HISTORY_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is StoredPcTransfer =>
        Boolean(item) && typeof item === 'object' && typeof (item as StoredPcTransfer).id === 'string'
    );
  } catch {
    return [];
  }
}

function readStoredPcMessages(): StoredPcDirectMessage[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(PC_DIRECT_MESSAGES_HISTORY_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is StoredPcDirectMessage =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as StoredPcDirectMessage).id === 'string'
    );
  } catch {
    return [];
  }
}

export function loadPcHistoryTransfers(): FileTransfer[] {
  return readStoredTransfers()
    .sort((a, b) => b.createdAtMs - a.createdAtMs)
    .map(deserializeTransfer);
}

export function upsertPcHistoryTransfer(transfer: FileTransfer): FileTransfer[] {
  const existing = readStoredTransfers();
  const nextRecord = serializeTransfer(transfer);
  const idx = existing.findIndex((item) => item.id === nextRecord.id);

  if (idx >= 0) {
    const prev = existing[idx];
    existing[idx] = {
      ...prev,
      ...nextRecord,
      savedPath: nextRecord.savedPath || prev.savedPath,
      savedLocally: Boolean(nextRecord.savedLocally || prev.savedLocally),
      isLanDirect: nextRecord.isLanDirect ?? prev.isLanDirect,
      pcReply: nextRecord.pcReply || prev.pcReply || '',
      status: nextRecord.status === 'done' || prev.status === 'done' ? 'done' : 'pending',
    };
  } else {
    existing.unshift(nextRecord);
  }

  existing.sort((a, b) => b.createdAtMs - a.createdAtMs);
  const trimmed = existing.slice(0, MAX_PC_HISTORY_ITEMS);
  writeJsonWithQuotaFallback(PC_TRANSFERS_HISTORY_KEY, trimmed);
  return trimmed.map(deserializeTransfer);
}

export function updatePcHistoryTransferFields(
  id: string,
  patch: Partial<
    Pick<
      FileTransfer,
      'status' | 'pcReply' | 'savedPath' | 'savedLocally' | 'fileUrl' | 'storagePath'
    >
  >
): FileTransfer[] {
  const existing = readStoredTransfers();
  const idx = existing.findIndex((item) => item.id === id);
  if (idx === -1) return existing.map(deserializeTransfer);

  existing[idx] = {
    ...existing[idx],
    ...patch,
    updatedAtMs: Date.now(),
  };
  writeJsonWithQuotaFallback(PC_TRANSFERS_HISTORY_KEY, existing);
  return existing.map(deserializeTransfer);
}

export function removePcHistoryTransfers(ids: readonly string[]): FileTransfer[] {
  if (ids.length === 0) return loadPcHistoryTransfers();
  const removeSet = new Set(ids);
  const filtered = readStoredTransfers().filter((item) => !removeSet.has(item.id));
  writeJsonWithQuotaFallback(PC_TRANSFERS_HISTORY_KEY, filtered);
  return filtered.map(deserializeTransfer);
}

export function loadPcDirectHistoryMessages(): PcDirectMessage[] {
  return readStoredPcMessages()
    .sort((a, b) => a.createdAtMs - b.createdAtMs)
    .map(deserializePcMessage);
}

export function upsertPcDirectHistoryMessage(msg: PcDirectMessage): PcDirectMessage[] {
  const existing = readStoredPcMessages();
  const nextRecord = serializePcMessage(msg);
  const idx = existing.findIndex((item) => item.id === nextRecord.id);

  if (idx >= 0) {
    const prev = existing[idx];
    existing[idx] = {
      ...prev,
      ...nextRecord,
      savedPath: nextRecord.savedPath || prev.savedPath,
    };
  } else {
    existing.unshift(nextRecord);
  }

  // Keep newest MAX_PC_HISTORY_ITEMS in storage, return chronological oldest-first for chat UI
  existing.sort((a, b) => b.createdAtMs - a.createdAtMs);
  const trimmed = existing.slice(0, MAX_PC_HISTORY_ITEMS);
  writeJsonWithQuotaFallback(PC_DIRECT_MESSAGES_HISTORY_KEY, trimmed);
  return trimmed
    .slice()
    .sort((a, b) => a.createdAtMs - b.createdAtMs)
    .map(deserializePcMessage);
}

export function removePcDirectHistoryMessages(ids: readonly string[]): PcDirectMessage[] {
  if (ids.length === 0) return loadPcDirectHistoryMessages();
  const removeSet = new Set(ids);
  const filtered = readStoredPcMessages().filter((item) => !removeSet.has(item.id));
  writeJsonWithQuotaFallback(PC_DIRECT_MESSAGES_HISTORY_KEY, filtered);
  return filtered
    .slice()
    .sort((a, b) => a.createdAtMs - b.createdAtMs)
    .map(deserializePcMessage);
}
