import {
  DEFAULT_OFFICE_PC_NAMES,
  type SenderRole,
  type TargetPc,
  type TaskTag,
  type TransferMode,
} from '../types';
import {
  getOrCreateSenderDeviceId,
  isValidId,
  isValidUid,
  sanitizeFileName,
  sanitizeSenderRole,
  sanitizeTargetPc,
  sanitizeTransferMode,
  sanitizeUid,
} from './validation';

const PENDING_RECEIPTS_KEY_BASE = 'sitedrop_pending_sent_receipts_v1';
const MAX_PENDING_SENT_RECEIPTS = 200;

export interface PendingSentReceiptRecord {
  transferId: string;
  senderUid: string;
  senderDeviceId: string;
  senderRole: SenderRole;
  displayLabel: string;
  taskTag: TaskTag;
  targetPc: TargetPc;
  mode: TransferMode;
  queuedAtMs: number;
}

export interface SentReceiptWriteInput {
  transferId: string;
  senderUid: string;
  senderDeviceId?: string;
  senderRole: SenderRole;
  displayLabel: string;
  taskTag: TaskTag;
  targetPc: TargetPc;
  mode: TransferMode;
}

function resolveOutboxKey(uid: string): string | null {
  const cleanUid = sanitizeUid(uid);
  if (!cleanUid || !isValidUid(cleanUid)) return null;
  return `${PENDING_RECEIPTS_KEY_BASE}__${cleanUid}`;
}

export function normalizeSentReceiptInput(
  input: SentReceiptWriteInput,
  nowMs = Date.now()
): PendingSentReceiptRecord | null {
  const cleanUid = sanitizeUid(input.senderUid);
  const cleanTransferId = typeof input.transferId === 'string' ? input.transferId.trim() : '';
  if (!cleanUid || !isValidUid(cleanUid) || !isValidId(cleanTransferId)) {
    return null;
  }

  const rawDeviceId = typeof input.senderDeviceId === 'string' ? input.senderDeviceId.trim() : '';
  const senderDeviceId =
    rawDeviceId && isValidId(rawDeviceId) ? rawDeviceId : getOrCreateSenderDeviceId();

  const taskTag: TaskTag =
    input.taskTag === 'Print' || input.taskTag === 'Email' ? input.taskTag : 'Save';
  const targetPc = sanitizeTargetPc(input.targetPc, DEFAULT_OFFICE_PC_NAMES[0]);
  if (!targetPc) return null;

  return {
    transferId: cleanTransferId,
    senderUid: cleanUid,
    senderDeviceId,
    senderRole: sanitizeSenderRole(input.senderRole),
    displayLabel: sanitizeFileName(input.displayLabel || 'Item'),
    taskTag,
    targetPc,
    mode: sanitizeTransferMode(input.mode),
    queuedAtMs: nowMs,
  };
}

export function loadPendingSentReceipts(uid: string): PendingSentReceiptRecord[] {
  if (typeof localStorage === 'undefined') return [];
  const key = resolveOutboxKey(uid);
  if (!key) return [];
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const cleanUid = sanitizeUid(uid)!;
    const valid: PendingSentReceiptRecord[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Partial<PendingSentReceiptRecord>;
      if (rec.senderUid !== cleanUid) continue;
      const normalized = normalizeSentReceiptInput(
        {
          transferId: String(rec.transferId || ''),
          senderUid: cleanUid,
          senderDeviceId: typeof rec.senderDeviceId === 'string' ? rec.senderDeviceId : undefined,
          senderRole: sanitizeSenderRole(rec.senderRole),
          displayLabel: typeof rec.displayLabel === 'string' ? rec.displayLabel : 'Item',
          taskTag: rec.taskTag === 'Print' || rec.taskTag === 'Email' ? rec.taskTag : 'Save',
          targetPc: sanitizeTargetPc(rec.targetPc, DEFAULT_OFFICE_PC_NAMES[0]),
          mode: sanitizeTransferMode(rec.mode),
        },
        typeof rec.queuedAtMs === 'number' && Number.isFinite(rec.queuedAtMs)
          ? rec.queuedAtMs
          : Date.now()
      );
      if (normalized) valid.push(normalized);
    }
    return valid;
  } catch {
    return [];
  }
}

function persistPendingSentReceipts(uid: string, items: readonly PendingSentReceiptRecord[]): void {
  if (typeof localStorage === 'undefined') return;
  const key = resolveOutboxKey(uid);
  if (!key) return;
  try {
    if (items.length === 0) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, JSON.stringify(items.slice(-MAX_PENDING_SENT_RECEIPTS)));
    }
  } catch {
    // Ignore storage quota errors
  }
}

export function enqueuePendingSentReceipt(
  input: SentReceiptWriteInput,
  nowMs = Date.now()
): PendingSentReceiptRecord | null {
  const normalized = normalizeSentReceiptInput(input, nowMs);
  if (!normalized) return null;
  const existing = loadPendingSentReceipts(normalized.senderUid).filter(
    (entry) => entry.transferId !== normalized.transferId
  );
  persistPendingSentReceipts(normalized.senderUid, [...existing, normalized]);
  return normalized;
}

export function dequeuePendingSentReceipt(uid: string, transferId: string): void {
  const cleanUid = sanitizeUid(uid);
  const cleanId = typeof transferId === 'string' ? transferId.trim() : '';
  if (!cleanUid || !cleanId) return;
  const existing = loadPendingSentReceipts(cleanUid);
  const next = existing.filter((entry) => entry.transferId !== cleanId);
  if (next.length !== existing.length) {
    persistPendingSentReceipts(cleanUid, next);
  }
}

export function clearPendingSentReceiptsForUid(uid?: string): void {
  if (typeof localStorage === 'undefined' || !uid) return;
  const key = resolveOutboxKey(uid);
  if (!key) return;
  try {
    localStorage.removeItem(key);
  } catch {
    // Ignore storage errors
  }
}
