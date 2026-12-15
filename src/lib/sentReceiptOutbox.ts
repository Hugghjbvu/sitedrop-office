import {
  DEFAULT_OFFICE_PC_NAMES,
  type SenderRole,
  type TargetPc,
  type TaskTag,
  type TransferMode,
} from '../types';
import { sanitizeDestinationPcId } from './sitedropIdentity';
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
export const SENT_RECEIPT_RETRY_BACKOFF_MS = [1_500, 4_000, 10_000, 25_000, 60_000] as const;

export interface PendingSentReceiptRecord {
  transferId: string;
  senderUid: string;
  senderDeviceId: string;
  senderRole: SenderRole;
  displayLabel: string;
  taskTag: TaskTag;
  targetPc: TargetPc;
  targetPcId?: string;
  mode: TransferMode;
  queuedAtMs: number;
  attempts?: number;
  nextRetryAtMs?: number;
}

export interface SentReceiptWriteInput {
  transferId: string;
  senderUid: string;
  senderDeviceId?: string;
  senderRole: SenderRole;
  displayLabel: string;
  taskTag: TaskTag;
  targetPc: TargetPc;
  targetPcId?: string;
  mode: TransferMode;
}

function resolveOutboxKey(uid: string): string | null {
  const cleanUid = sanitizeUid(uid);
  if (!cleanUid || !isValidUid(cleanUid)) return null;
  return `${PENDING_RECEIPTS_KEY_BASE}__${cleanUid}`;
}

export function normalizeSentReceiptInput(
  input: SentReceiptWriteInput,
  nowMs = Date.now(),
  retryMeta?: { attempts?: number; nextRetryAtMs?: number }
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

  const attempts =
    typeof retryMeta?.attempts === 'number' &&
    Number.isFinite(retryMeta.attempts) &&
    retryMeta.attempts >= 0
      ? Math.floor(retryMeta.attempts)
      : 0;
  const nextRetryAtMs =
    typeof retryMeta?.nextRetryAtMs === 'number' && Number.isFinite(retryMeta.nextRetryAtMs)
      ? retryMeta.nextRetryAtMs
      : 0;

  const targetPcId = sanitizeDestinationPcId(input.targetPcId) || undefined;

  return {
    transferId: cleanTransferId,
    senderUid: cleanUid,
    senderDeviceId,
    senderRole: sanitizeSenderRole(input.senderRole),
    displayLabel: sanitizeFileName(input.displayLabel || 'Item'),
    taskTag,
    targetPc,
    ...(targetPcId ? { targetPcId } : {}),
    mode: sanitizeTransferMode(input.mode),
    queuedAtMs: nowMs,
    ...(attempts > 0 ? { attempts } : {}),
    ...(nextRetryAtMs > 0 ? { nextRetryAtMs } : {}),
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
          targetPcId: typeof rec.targetPcId === 'string' ? rec.targetPcId : undefined,
          mode: sanitizeTransferMode(rec.mode),
        },
        typeof rec.queuedAtMs === 'number' && Number.isFinite(rec.queuedAtMs)
          ? rec.queuedAtMs
          : Date.now(),
        {
          attempts: rec.attempts,
          nextRetryAtMs: rec.nextRetryAtMs,
        }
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
  const cleanUid = sanitizeUid(input.senderUid);
  const cleanTransferId = typeof input.transferId === 'string' ? input.transferId.trim() : '';
  const existingList = cleanUid ? loadPendingSentReceipts(cleanUid) : [];
  const prev = existingList.find((entry) => entry.transferId === cleanTransferId);

  const normalized = normalizeSentReceiptInput(
    input,
    prev?.queuedAtMs ?? nowMs,
    prev ? { attempts: prev.attempts, nextRetryAtMs: prev.nextRetryAtMs } : undefined
  );
  if (!normalized) return null;

  const rest = existingList.filter((entry) => entry.transferId !== normalized.transferId);
  persistPendingSentReceipts(normalized.senderUid, [...rest, normalized]);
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

/**
 * Records a failed write attempt for a queued receipt and schedules exponential backoff.
 */
export function markPendingSentReceiptRetry(
  uid: string,
  transferId: string,
  nowMs = Date.now(),
  backoffScheduleMs: readonly number[] = SENT_RECEIPT_RETRY_BACKOFF_MS
): { attempts: number; delayMs: number } | null {
  const cleanUid = sanitizeUid(uid);
  const cleanId = typeof transferId === 'string' ? transferId.trim() : '';
  if (!cleanUid || !cleanId) return null;

  const existing = loadPendingSentReceipts(cleanUid);
  const idx = existing.findIndex((entry) => entry.transferId === cleanId);
  if (idx === -1) return null;

  const schedule = backoffScheduleMs.length > 0 ? backoffScheduleMs : SENT_RECEIPT_RETRY_BACKOFF_MS;
  const nextAttempts = (existing[idx].attempts ?? 0) + 1;
  const delayMs = schedule[Math.min(nextAttempts - 1, schedule.length - 1)];

  const updated = existing.slice();
  updated[idx] = {
    ...existing[idx],
    attempts: nextAttempts,
    nextRetryAtMs: nowMs + delayMs,
  };
  persistPendingSentReceipts(cleanUid, updated);
  return { attempts: nextAttempts, delayMs };
}

/**
 * Resets exponential backoff timers on reconnect (`online`), app resume, or network switch
 * so queued receipts retry immediately.
 */
export function resetPendingSentReceiptsBackoff(uid: string, nowMs = Date.now()): number {
  const cleanUid = sanitizeUid(uid);
  if (!cleanUid) return 0;
  const existing = loadPendingSentReceipts(cleanUid);
  if (existing.length === 0) return 0;

  let changed = false;
  const updated = existing.map((entry) => {
    if ((entry.attempts ?? 0) > 0 || (entry.nextRetryAtMs ?? 0) > nowMs) {
      changed = true;
      return {
        ...entry,
        attempts: 0,
        nextRetryAtMs: nowMs,
      };
    }
    return entry;
  });

  if (changed) {
    persistPendingSentReceipts(cleanUid, updated);
  }
  return updated.length;
}

/**
 * Selects queued receipts whose backoff timer has elapsed, plus the soonest remaining delay
 * (in ms) for any entries still waiting on backoff.
 */
export function selectDuePendingSentReceipts(
  uid: string,
  nowMs = Date.now()
): { due: PendingSentReceiptRecord[]; nextRetryInMs: number | null; totalCount: number } {
  const all = loadPendingSentReceipts(uid);
  const due: PendingSentReceiptRecord[] = [];
  let soonestDelayMs: number | null = null;

  for (const entry of all) {
    const nextAt = entry.nextRetryAtMs ?? 0;
    if (nextAt > nowMs) {
      const remaining = nextAt - nowMs;
      if (soonestDelayMs === null || remaining < soonestDelayMs) {
        soonestDelayMs = remaining;
      }
      continue;
    }
    due.push(entry);
  }

  return {
    due,
    nextRetryInMs: soonestDelayMs,
    totalCount: all.length,
  };
}

/**
 * Returns the delay in ms until the next queued receipt should be retried (0 if due now,
 * or null if the outbox is empty).
 */
export function getNextPendingSentReceiptDelayMs(uid: string, nowMs = Date.now()): number | null {
  const all = loadPendingSentReceipts(uid);
  if (all.length === 0) return null;
  let soonestDelayMs: number | null = null;
  for (const entry of all) {
    const remaining = Math.max(0, (entry.nextRetryAtMs ?? 0) - nowMs);
    if (soonestDelayMs === null || remaining < soonestDelayMs) {
      soonestDelayMs = remaining;
    }
  }
  return soonestDelayMs;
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
