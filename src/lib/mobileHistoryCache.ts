import { Timestamp } from 'firebase/firestore';
import {
  SHARED_OFFICE_ID,
  type MessageVisibility,
  type OfficeReturn,
  type SenderRole,
  type SentReceipt,
  type StorageAccessMode,
  type TaskTag,
} from '../types';
import {
  isValidUid,
  sanitizeRecipientRole,
  sanitizeSenderRole,
  sanitizeTargetPc,
  sanitizeTransferMode,
  sanitizeUid,
} from './validation';

const RECEIPTS_CACHE_KEY_BASE = 'sitedrop_mobile_sent_receipts_cache_v1';
const RETURNS_CACHE_KEY_BASE = 'sitedrop_mobile_office_returns_cache_v1';
const MAX_CACHED_RECEIPTS = 250;
const MAX_CACHED_RETURNS = 150;

interface StoredSentReceipt {
  id: string;
  officeId: string;
  transferId: string;
  senderUid: string;
  senderDeviceId: string;
  senderRole: SenderRole;
  fileName: string;
  taskTag: TaskTag;
  targetPc: string;
  transferMode: 'wifi' | 'cloud';
  status: 'pending' | 'done';
  pcReply: string;
  createdAtMs: number;
  updatedAtMs: number;
}

interface StoredOfficeReturn {
  id: string;
  officeId: string;
  fromPc: string;
  senderUid?: string;
  recipientUid?: string;
  recipientName?: string;
  recipientRole: string;
  visibility?: MessageVisibility;
  fileName: string;
  fileExt: string;
  mimeType: string;
  fileSize: number;
  chunkCount: number;
  fileUrl?: string;
  storagePath?: string;
  storageAccess?: StorageAccessMode;
  voiceNoteData?: string;
  voiceNoteMimeType?: string;
  voiceNoteDurationSec?: number;
  note: string;
  forwarded?: boolean;
  createdAtMs: number;
  updatedAtMs: number;
}

function scopedKey(base: string, uid?: string): string | null {
  const cleanUid = sanitizeUid(uid);
  if (!cleanUid || !isValidUid(cleanUid)) return null;
  return `${base}__${cleanUid}`;
}

function toTimestamp(ms: number | undefined): Timestamp | null {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return null;
  return Timestamp.fromMillis(ms);
}

function fromTimestamp(ts: Timestamp | null | undefined): number {
  if (!ts || typeof ts.toMillis !== 'function') return 0;
  try {
    const ms = ts.toMillis();
    return Number.isFinite(ms) && ms > 0 ? ms : 0;
  } catch {
    return 0;
  }
}

export function loadCachedSentReceipts(uid?: string): SentReceipt[] {
  if (typeof localStorage === 'undefined') return [];
  const key = scopedKey(RECEIPTS_CACHE_KEY_BASE, uid);
  if (!key) return [];
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const cleanUid = sanitizeUid(uid)!;
    const items: SentReceipt[] = [];
    for (const entry of parsed) {
      if (!entry || typeof entry !== 'object') continue;
      const rec = entry as Partial<StoredSentReceipt>;
      if (typeof rec.id !== 'string' || !rec.id.trim()) continue;
      const recUid = sanitizeUid(rec.senderUid);
      if (recUid && recUid !== cleanUid) continue;
      items.push({
        id: rec.id,
        officeId: typeof rec.officeId === 'string' && rec.officeId ? rec.officeId : SHARED_OFFICE_ID,
        transferId: typeof rec.transferId === 'string' && rec.transferId ? rec.transferId : rec.id,
        senderUid: cleanUid,
        senderDeviceId: typeof rec.senderDeviceId === 'string' ? rec.senderDeviceId : '',
        senderRole: sanitizeSenderRole(rec.senderRole),
        fileName: typeof rec.fileName === 'string' && rec.fileName ? rec.fileName : 'Item',
        taskTag: rec.taskTag === 'Print' || rec.taskTag === 'Email' ? rec.taskTag : 'Save',
        targetPc: sanitizeTargetPc(rec.targetPc),
        transferMode: sanitizeTransferMode(rec.transferMode),
        status: rec.status === 'done' ? 'done' : 'pending',
        pcReply: typeof rec.pcReply === 'string' ? rec.pcReply : '',
        createdAt: toTimestamp(rec.createdAtMs),
        updatedAt: toTimestamp(rec.updatedAtMs),
      });
    }
    return items;
  } catch {
    return [];
  }
}

export function saveCachedSentReceipts(uid: string | undefined, receipts: readonly SentReceipt[]): void {
  if (typeof localStorage === 'undefined') return;
  const key = scopedKey(RECEIPTS_CACHE_KEY_BASE, uid);
  if (!key) return;
  const cleanUid = sanitizeUid(uid)!;
  const serialized: StoredSentReceipt[] = receipts
    .filter((r) => !r.senderUid || r.senderUid === cleanUid)
    .slice(0, MAX_CACHED_RECEIPTS)
    .map((r) => ({
      id: r.id,
      officeId: r.officeId || SHARED_OFFICE_ID,
      transferId: r.transferId || r.id,
      senderUid: cleanUid,
      senderDeviceId: r.senderDeviceId || '',
      senderRole: sanitizeSenderRole(r.senderRole),
      fileName: r.fileName || 'Item',
      taskTag: r.taskTag,
      targetPc: sanitizeTargetPc(r.targetPc),
      transferMode: sanitizeTransferMode(r.transferMode),
      status: r.status === 'done' ? 'done' : 'pending',
      pcReply: r.pcReply || '',
      createdAtMs: fromTimestamp(r.createdAt) || Date.now(),
      updatedAtMs: fromTimestamp(r.updatedAt) || Date.now(),
    }));

  try {
    localStorage.setItem(key, JSON.stringify(serialized));
  } catch {
    try {
      localStorage.setItem(key, JSON.stringify(serialized.slice(0, 80)));
    } catch {
      // Ignore storage quota failure
    }
  }
}

export function loadCachedOfficeReturns(uid?: string): OfficeReturn[] {
  if (typeof localStorage === 'undefined') return [];
  const key = scopedKey(RETURNS_CACHE_KEY_BASE, uid);
  if (!key) return [];
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const cleanUid = sanitizeUid(uid)!;
    const items: OfficeReturn[] = [];
    for (const entry of parsed) {
      if (!entry || typeof entry !== 'object') continue;
      const rec = entry as Partial<StoredOfficeReturn>;
      if (typeof rec.id !== 'string' || !rec.id.trim()) continue;
      const recRecipientUid = sanitizeUid(rec.recipientUid);
      if (recRecipientUid !== cleanUid) continue;
      items.push({
        id: rec.id,
        officeId: typeof rec.officeId === 'string' && rec.officeId ? rec.officeId : SHARED_OFFICE_ID,
        fromPc: sanitizeTargetPc(rec.fromPc),
        senderUid: sanitizeUid(rec.senderUid) || undefined,
        recipientUid: cleanUid,
        recipientName: typeof rec.recipientName === 'string' ? rec.recipientName : undefined,
        recipientRole: sanitizeRecipientRole(rec.recipientRole),
        visibility:
          rec.visibility === 'private' || rec.visibility === 'legacy-shared'
            ? rec.visibility
            : undefined,
        fileName: typeof rec.fileName === 'string' && rec.fileName ? rec.fileName : 'File',
        fileExt: typeof rec.fileExt === 'string' && rec.fileExt ? rec.fileExt : 'bin',
        mimeType:
          typeof rec.mimeType === 'string' && rec.mimeType
            ? rec.mimeType
            : 'application/octet-stream',
        fileSize: typeof rec.fileSize === 'number' && Number.isFinite(rec.fileSize) ? rec.fileSize : 0,
        chunkCount:
          typeof rec.chunkCount === 'number' && Number.isFinite(rec.chunkCount) ? rec.chunkCount : 0,
        fileUrl: typeof rec.fileUrl === 'string' ? rec.fileUrl : undefined,
        storagePath: typeof rec.storagePath === 'string' ? rec.storagePath : undefined,
        storageAccess:
          rec.storageAccess === 'private' || rec.storageAccess === 'legacy-public'
            ? rec.storageAccess
            : undefined,
        voiceNoteData: typeof rec.voiceNoteData === 'string' ? rec.voiceNoteData : undefined,
        voiceNoteMimeType:
          typeof rec.voiceNoteMimeType === 'string' ? rec.voiceNoteMimeType : undefined,
        voiceNoteDurationSec:
          typeof rec.voiceNoteDurationSec === 'number' ? rec.voiceNoteDurationSec : undefined,
        note: typeof rec.note === 'string' ? rec.note : '',
        forwarded: rec.forwarded === true ? true : undefined,
        createdAt: toTimestamp(rec.createdAtMs),
        updatedAt: toTimestamp(rec.updatedAtMs),
      });
    }
    return items;
  } catch {
    return [];
  }
}

export function saveCachedOfficeReturns(uid: string | undefined, returns: readonly OfficeReturn[]): void {
  if (typeof localStorage === 'undefined') return;
  const key = scopedKey(RETURNS_CACHE_KEY_BASE, uid);
  if (!key) return;
  const cleanUid = sanitizeUid(uid)!;
  const serialized: StoredOfficeReturn[] = returns
    .filter((r) => sanitizeUid(r.recipientUid) === cleanUid)
    .slice(0, MAX_CACHED_RETURNS)
    .map((r, idx) => ({
      id: r.id,
      officeId: r.officeId || SHARED_OFFICE_ID,
      fromPc: sanitizeTargetPc(r.fromPc),
      senderUid: sanitizeUid(r.senderUid) || undefined,
      recipientUid: cleanUid,
      recipientName: r.recipientName,
      recipientRole: sanitizeRecipientRole(r.recipientRole),
      visibility: r.visibility,
      fileName: r.fileName || 'File',
      fileExt: r.fileExt || 'bin',
      mimeType: r.mimeType || 'application/octet-stream',
      fileSize: r.fileSize,
      chunkCount: r.chunkCount,
      fileUrl: r.fileUrl,
      storagePath: r.storagePath,
      storageAccess: r.storageAccess,
      // Keep recent inline voice notes cached while preventing localStorage quota blowup
      voiceNoteData: idx < 15 ? r.voiceNoteData : undefined,
      voiceNoteMimeType: idx < 15 ? r.voiceNoteMimeType : undefined,
      voiceNoteDurationSec: r.voiceNoteDurationSec,
      note: r.note || '',
      forwarded: r.forwarded === true ? true : undefined,
      createdAtMs: fromTimestamp(r.createdAt) || Date.now(),
      updatedAtMs: fromTimestamp(r.updatedAt) || Date.now(),
    }));

  try {
    localStorage.setItem(key, JSON.stringify(serialized));
  } catch {
    try {
      const lighter = serialized.map((entry) => ({
        ...entry,
        voiceNoteData: undefined,
      }));
      localStorage.setItem(key, JSON.stringify(lighter.slice(0, 60)));
    } catch {
      // Ignore storage quota failure
    }
  }
}

export function clearMobileHistoryCacheForUid(uid?: string): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const receiptsKey = scopedKey(RECEIPTS_CACHE_KEY_BASE, uid);
    if (receiptsKey) localStorage.removeItem(receiptsKey);
    const returnsKey = scopedKey(RETURNS_CACHE_KEY_BASE, uid);
    if (returnsKey) localStorage.removeItem(returnsKey);
  } catch {
    // Ignore storage errors
  }
}
