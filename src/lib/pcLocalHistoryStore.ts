import { Timestamp } from 'firebase/firestore';
import {
  SHARED_OFFICE_ID,
  type FileTransfer,
  type OfficePcName,
  type PcDirectMessage,
  type SenderRole,
  type TargetPc,
  type TaskTag,
  type TransferIdentityState,
  type TransferMode,
  type TransferStatus,
} from '../types';
import { preserveVerifiedSenderUid } from './lanIdentityVerification';
import {
  buildCanonicalConversationId,
  sanitizeDestinationPcId,
} from './sitedropIdentity';
import { isValidUid, sanitizeUid } from './validation';

const PC_TRANSFERS_HISTORY_KEY = 'sitedrop_pc_transfers_history_v1';
const PC_DIRECT_MESSAGES_HISTORY_KEY = 'sitedrop_pc_direct_history_v1';
export const MAX_PC_HISTORY_ITEMS = 600;
const FLUSH_DEBOUNCE_MS = 150;

interface StoredPcTransfer {
  id: string;
  officeId: string;
  senderUid?: string;
  identityVerificationState?: TransferIdentityState;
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
  targetPcId?: string;
  conversationId?: string;
  transferMode: TransferMode;
  voiceNoteData?: string;
  voiceNoteMimeType?: string;
  voiceNoteDurationSec?: number;
  pcReply?: string;
  forwarded?: boolean;
  createdAtMs: number;
  updatedAtMs: number;
}

interface StoredPcDirectMessage {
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
  fileUrl?: string;
  storagePath?: string;
  savedPath?: string;
  note: string;
  transferMode: TransferMode;
  voiceNoteData?: string;
  voiceNoteMimeType?: string;
  voiceNoteDurationSec?: number;
  forwarded?: boolean;
  createdAtMs: number;
  updatedAtMs: number;
}

let activeTransfersStorageKey = PC_TRANSFERS_HISTORY_KEY;
let activePcMessagesStorageKey = PC_DIRECT_MESSAGES_HISTORY_KEY;

let cachedTransfers: FileTransfer[] | null = null;
let transfersDirty = false;
let transfersFlushTimer: ReturnType<typeof setTimeout> | null = null;

let cachedPcMessages: PcDirectMessage[] | null = null;
let pcMessagesDirty = false;
let pcMessagesFlushTimer: ReturnType<typeof setTimeout> | null = null;

let lifecycleListenersRegistered = false;

function resolveScopedHistoryKey(baseKey: string, uid?: string): string {
  const cleanUid = sanitizeUid(uid);
  if (cleanUid && isValidUid(cleanUid)) {
    return `${baseKey}__${cleanUid}`;
  }
  return baseKey;
}

/**
 * Binds Desktop local history caches strictly to the signed-in operator's Firebase UID
 * so switching operator accounts on a shared Office PC never leaks history across accounts.
 * Performs a one-time non-destructive migration from the legacy un-scoped key when the
 * scoped store does not exist yet so existing files and chat history are preserved.
 */
export function setPcLocalHistoryStoreUid(uid?: string): void {
  const nextTransfersKey = resolveScopedHistoryKey(PC_TRANSFERS_HISTORY_KEY, uid);
  const nextPcMessagesKey = resolveScopedHistoryKey(PC_DIRECT_MESSAGES_HISTORY_KEY, uid);
  if (
    nextTransfersKey === activeTransfersStorageKey &&
    nextPcMessagesKey === activePcMessagesStorageKey
  ) {
    return;
  }

  flushPcLocalHistoryStore();

  if (typeof localStorage !== 'undefined') {
    try {
      if (
        nextTransfersKey !== PC_TRANSFERS_HISTORY_KEY &&
        !localStorage.getItem(nextTransfersKey)
      ) {
        const legacyRaw = localStorage.getItem(PC_TRANSFERS_HISTORY_KEY);
        if (legacyRaw) {
          localStorage.setItem(nextTransfersKey, legacyRaw);
        }
      }
      if (
        nextPcMessagesKey !== PC_DIRECT_MESSAGES_HISTORY_KEY &&
        !localStorage.getItem(nextPcMessagesKey)
      ) {
        const legacyPcRaw = localStorage.getItem(PC_DIRECT_MESSAGES_HISTORY_KEY);
        if (legacyPcRaw) {
          localStorage.setItem(nextPcMessagesKey, legacyPcRaw);
        }
      }
    } catch {
      // Ignore storage quota errors during non-destructive migration
    }
  }

  activeTransfersStorageKey = nextTransfersKey;
  activePcMessagesStorageKey = nextPcMessagesKey;
  cachedTransfers = null;
  transfersDirty = false;
  cachedPcMessages = null;
  pcMessagesDirty = false;
}

function registerLifecycleFlush(): void {
  if (lifecycleListenersRegistered || typeof window === 'undefined') return;
  lifecycleListenersRegistered = true;
  window.addEventListener('pagehide', () => {
    flushPcLocalHistoryStore();
  });
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        flushPcLocalHistoryStore();
      }
    });
  }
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

function getTransferCreatedMs(t: FileTransfer): number {
  return t.createdAt ? t.createdAt.toMillis() : 0;
}

function getPcMessageCreatedMs(m: PcDirectMessage): number {
  return m.createdAt ? m.createdAt.toMillis() : 0;
}

function resolveStoredIdentityState(
  senderUid: string | undefined,
  rawState: unknown
): TransferIdentityState | undefined {
  if (sanitizeUid(senderUid)) return 'verified';
  if (rawState === 'pending' || rawState === 'legacy') return rawState;
  return undefined;
}

function serializeTransfer(t: FileTransfer): StoredPcTransfer {
  const now = Date.now();
  const cleanSenderUid = sanitizeUid(t.senderUid);
  const cleanTargetPcId = sanitizeDestinationPcId(t.targetPcId) || undefined;
  const canonicalConversationId =
    (cleanSenderUid && cleanTargetPcId
      ? buildCanonicalConversationId(cleanSenderUid, cleanTargetPcId)
      : '') || (typeof t.conversationId === 'string' && t.conversationId.trim() ? t.conversationId.trim() : '');
  const identityVerificationState = resolveStoredIdentityState(
    cleanSenderUid || undefined,
    t.identityVerificationState
  );
  return {
    id: t.id,
    officeId: t.officeId || SHARED_OFFICE_ID,
    senderUid: cleanSenderUid || undefined,
    identityVerificationState,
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
    targetPcId: cleanTargetPcId,
    conversationId: canonicalConversationId || undefined,
    transferMode: t.transferMode,
    voiceNoteData: t.voiceNoteData || undefined,
    voiceNoteMimeType: t.voiceNoteMimeType || undefined,
    voiceNoteDurationSec: t.voiceNoteDurationSec || undefined,
    pcReply: t.pcReply || '',
    forwarded: t.forwarded === true ? true : undefined,
    createdAtMs: t.createdAt ? t.createdAt.toMillis() : now,
    updatedAtMs: t.updatedAt ? t.updatedAt.toMillis() : now,
  };
}

function deserializeTransfer(rec: StoredPcTransfer): FileTransfer {
  const cleanSenderUid = sanitizeUid(rec.senderUid);
  const cleanTargetPcId = sanitizeDestinationPcId(rec.targetPcId) || undefined;
  const canonicalConversationId =
    (cleanSenderUid && cleanTargetPcId
      ? buildCanonicalConversationId(cleanSenderUid, cleanTargetPcId)
      : '') || (typeof rec.conversationId === 'string' && rec.conversationId.trim() ? rec.conversationId.trim() : '');
  const identityVerificationState = resolveStoredIdentityState(
    cleanSenderUid || undefined,
    rec.identityVerificationState
  );
  return {
    id: rec.id,
    officeId: rec.officeId || SHARED_OFFICE_ID,
    senderUid: cleanSenderUid || undefined,
    identityVerificationState,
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
    targetPcId: cleanTargetPcId,
    conversationId: canonicalConversationId || undefined,
    transferMode: rec.transferMode === 'wifi' ? 'wifi' : 'cloud',
    voiceNoteData: rec.voiceNoteData || undefined,
    voiceNoteMimeType: rec.voiceNoteMimeType || undefined,
    voiceNoteDurationSec: rec.voiceNoteDurationSec || undefined,
    pcReply: rec.pcReply || '',
    forwarded: rec.forwarded === true ? true : undefined,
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
  const cleanSenderUid = sanitizeUid(m.senderUid);
  return {
    id: m.id,
    officeId: m.officeId || SHARED_OFFICE_ID,
    senderUid: cleanSenderUid || undefined,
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
    forwarded: m.forwarded === true ? true : undefined,
    createdAtMs: m.createdAt ? m.createdAt.toMillis() : now,
    updatedAtMs: m.updatedAt ? m.updatedAt.toMillis() : now,
  };
}

function deserializePcMessage(rec: StoredPcDirectMessage): PcDirectMessage {
  const cleanSenderUid = sanitizeUid(rec.senderUid);
  return {
    id: rec.id,
    officeId: rec.officeId || SHARED_OFFICE_ID,
    senderUid: cleanSenderUid || undefined,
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
    forwarded: rec.forwarded === true ? true : undefined,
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
  if (typeof localStorage === 'undefined') return;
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
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(activeTransfersStorageKey);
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
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(activePcMessagesStorageKey);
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

function ensureTransfersCache(): FileTransfer[] {
  registerLifecycleFlush();
  if (cachedTransfers === null) {
    cachedTransfers = readStoredTransfers()
      .sort((a, b) => b.createdAtMs - a.createdAtMs)
      .slice(0, MAX_PC_HISTORY_ITEMS)
      .map(deserializeTransfer);
  }
  return cachedTransfers;
}

function ensurePcMessagesCache(): PcDirectMessage[] {
  registerLifecycleFlush();
  if (cachedPcMessages === null) {
    cachedPcMessages = readStoredPcMessages()
      .sort((a, b) => b.createdAtMs - a.createdAtMs)
      .slice(0, MAX_PC_HISTORY_ITEMS)
      .sort((a, b) => a.createdAtMs - b.createdAtMs)
      .map(deserializePcMessage);
  }
  return cachedPcMessages;
}

function flushTransfersNow(): void {
  if (transfersFlushTimer !== null) {
    clearTimeout(transfersFlushTimer);
    transfersFlushTimer = null;
  }
  if (!transfersDirty || cachedTransfers === null) return;
  transfersDirty = false;
  writeJsonWithQuotaFallback(
    activeTransfersStorageKey,
    cachedTransfers.map(serializeTransfer)
  );
}

function flushPcMessagesNow(): void {
  if (pcMessagesFlushTimer !== null) {
    clearTimeout(pcMessagesFlushTimer);
    pcMessagesFlushTimer = null;
  }
  if (!pcMessagesDirty || cachedPcMessages === null) return;
  pcMessagesDirty = false;
  // Persist newest-first so quota trimming always keeps newest 25 voice notes & newest 600 items
  const newestFirst = cachedPcMessages
    .slice()
    .sort((a, b) => getPcMessageCreatedMs(b) - getPcMessageCreatedMs(a))
    .map(serializePcMessage);
  writeJsonWithQuotaFallback(activePcMessagesStorageKey, newestFirst);
}

function scheduleTransfersFlush(immediate = false): void {
  transfersDirty = true;
  if (immediate) {
    flushTransfersNow();
    return;
  }
  if (transfersFlushTimer === null) {
    transfersFlushTimer = setTimeout(() => {
      transfersFlushTimer = null;
      flushTransfersNow();
    }, FLUSH_DEBOUNCE_MS);
  }
}

function schedulePcMessagesFlush(immediate = false): void {
  pcMessagesDirty = true;
  if (immediate) {
    flushPcMessagesNow();
    return;
  }
  if (pcMessagesFlushTimer === null) {
    pcMessagesFlushTimer = setTimeout(() => {
      pcMessagesFlushTimer = null;
      flushPcMessagesNow();
    }, FLUSH_DEBOUNCE_MS);
  }
}

export function flushPcLocalHistoryStore(): void {
  flushTransfersNow();
  flushPcMessagesNow();
}

export function resetPcLocalHistoryStoreCacheForTests(): void {
  if (transfersFlushTimer !== null) {
    clearTimeout(transfersFlushTimer);
    transfersFlushTimer = null;
  }
  if (pcMessagesFlushTimer !== null) {
    clearTimeout(pcMessagesFlushTimer);
    pcMessagesFlushTimer = null;
  }
  activeTransfersStorageKey = PC_TRANSFERS_HISTORY_KEY;
  activePcMessagesStorageKey = PC_DIRECT_MESSAGES_HISTORY_KEY;
  cachedTransfers = null;
  transfersDirty = false;
  cachedPcMessages = null;
  pcMessagesDirty = false;
}

/**
 * Clears in-memory and localStorage PC history caches on logout so a different
 * operator logging in on the same machine starts cleanly. Never touches disk files or cloud data.
 */
export function clearPcLocalHistoryStore(uid?: string): void {
  const prevTransfersKey = activeTransfersStorageKey;
  const prevPcMessagesKey = activePcMessagesStorageKey;
  resetPcLocalHistoryStoreCacheForTests();
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(prevTransfersKey);
    localStorage.removeItem(prevPcMessagesKey);
    if (uid && isValidUid(uid)) {
      localStorage.removeItem(resolveScopedHistoryKey(PC_TRANSFERS_HISTORY_KEY, uid));
      localStorage.removeItem(resolveScopedHistoryKey(PC_DIRECT_MESSAGES_HISTORY_KEY, uid));
    }
    localStorage.removeItem(PC_TRANSFERS_HISTORY_KEY);
    localStorage.removeItem(PC_DIRECT_MESSAGES_HISTORY_KEY);
  } catch {
    // Ignore storage errors
  }
}

function mergeTransferRecord(prev: FileTransfer, incoming: FileTransfer): FileTransfer {
  const resolvedSenderUid = preserveVerifiedSenderUid(prev.senderUid, incoming.senderUid);
  const resolvedTargetPcId =
    sanitizeDestinationPcId(incoming.targetPcId) ||
    sanitizeDestinationPcId(prev.targetPcId) ||
    undefined;
  const resolvedConversationId =
    (resolvedSenderUid && resolvedTargetPcId
      ? buildCanonicalConversationId(resolvedSenderUid, resolvedTargetPcId)
      : '') ||
    incoming.conversationId ||
    prev.conversationId ||
    undefined;
  const resolvedIdentityState = resolveStoredIdentityState(
    resolvedSenderUid,
    incoming.identityVerificationState ?? prev.identityVerificationState
  );
  return {
    ...prev,
    ...incoming,
    // Never overwrite an existing verified senderUid with an empty or missing value.
    senderUid: resolvedSenderUid,
    targetPcId: resolvedTargetPcId,
    conversationId: resolvedConversationId,
    identityVerificationState: resolvedIdentityState,
    savedPath: incoming.savedPath || prev.savedPath,
    savedLocally: Boolean(
      incoming.savedLocally || incoming.isLanDirect || incoming.savedPath || prev.savedLocally
    ),
    isLanDirect: incoming.isLanDirect ?? prev.isLanDirect,
    pcReply: incoming.pcReply || prev.pcReply || '',
    forwarded: incoming.forwarded || prev.forwarded ? true : undefined,
    status: incoming.status === 'done' || prev.status === 'done' ? 'done' : 'pending',
  };
}

function mergePcMessageRecord(prev: PcDirectMessage, incoming: PcDirectMessage): PcDirectMessage {
  return {
    ...prev,
    ...incoming,
    senderUid: preserveVerifiedSenderUid(prev.senderUid, incoming.senderUid),
    savedPath: incoming.savedPath || prev.savedPath,
    forwarded: incoming.forwarded || prev.forwarded ? true : undefined,
  };
}

export function loadPcHistoryTransfers(): FileTransfer[] {
  return [...ensureTransfersCache()];
}

export function upsertPcHistoryTransfersBatch(
  transfers: readonly FileTransfer[],
  options?: { immediate?: boolean }
): FileTransfer[] {
  if (transfers.length === 0) return loadPcHistoryTransfers();
  const byId = new Map<string, FileTransfer>();
  for (const existing of ensureTransfersCache()) {
    byId.set(existing.id, existing);
  }
  for (const incoming of transfers) {
    const prev = byId.get(incoming.id);
    const normalized: FileTransfer = {
      ...incoming,
      savedLocally: Boolean(incoming.savedLocally || incoming.isLanDirect || incoming.savedPath),
      pcReply: incoming.pcReply || '',
    };
    byId.set(incoming.id, prev ? mergeTransferRecord(prev, normalized) : normalized);
  }

  const next = Array.from(byId.values())
    .sort((a, b) => getTransferCreatedMs(b) - getTransferCreatedMs(a))
    .slice(0, MAX_PC_HISTORY_ITEMS);

  cachedTransfers = next;
  scheduleTransfersFlush(Boolean(options?.immediate));
  return [...next];
}

export function upsertPcHistoryTransfer(
  transfer: FileTransfer,
  options?: { immediate?: boolean }
): FileTransfer[] {
  return upsertPcHistoryTransfersBatch([transfer], options);
}

export function updatePcHistoryTransferFields(
  id: string,
  patch: Partial<
    Pick<
      FileTransfer,
      | 'senderUid'
      | 'targetPcId'
      | 'conversationId'
      | 'identityVerificationState'
      | 'status'
      | 'pcReply'
      | 'savedPath'
      | 'savedLocally'
      | 'fileUrl'
      | 'storagePath'
    >
  >
): FileTransfer[] {
  const existing = ensureTransfersCache();
  const idx = existing.findIndex((item) => item.id === id);
  if (idx === -1) return [...existing];

  const prev = existing[idx];
  const nextSenderUid =
    'senderUid' in patch
      ? preserveVerifiedSenderUid(patch.senderUid, prev.senderUid)
      : prev.senderUid;
  const nextTargetPcId =
    sanitizeDestinationPcId(patch.targetPcId) ||
    sanitizeDestinationPcId(prev.targetPcId) ||
    undefined;
  const nextConversationId =
    (nextSenderUid && nextTargetPcId
      ? buildCanonicalConversationId(nextSenderUid, nextTargetPcId)
      : '') ||
    patch.conversationId ||
    prev.conversationId ||
    undefined;
  const nextIdentityState = resolveStoredIdentityState(
    nextSenderUid,
    'identityVerificationState' in patch
      ? patch.identityVerificationState
      : prev.identityVerificationState
  );

  const next = [...existing];
  next[idx] = {
    ...prev,
    ...patch,
    senderUid: nextSenderUid,
    targetPcId: nextTargetPcId,
    conversationId: nextConversationId,
    identityVerificationState: nextIdentityState,
    updatedAt: Timestamp.now(),
  };
  cachedTransfers = next;
  scheduleTransfersFlush(true);
  return [...next];
}

export function removePcHistoryTransfers(ids: readonly string[]): FileTransfer[] {
  if (ids.length === 0) return loadPcHistoryTransfers();
  const removeSet = new Set(ids);
  const filtered = ensureTransfersCache().filter((item) => !removeSet.has(item.id));
  cachedTransfers = filtered;
  scheduleTransfersFlush(true);
  return [...filtered];
}

export function loadPcDirectHistoryMessages(): PcDirectMessage[] {
  return [...ensurePcMessagesCache()];
}

export function upsertPcDirectHistoryMessagesBatch(
  messages: readonly PcDirectMessage[],
  options?: { immediate?: boolean }
): PcDirectMessage[] {
  if (messages.length === 0) return loadPcDirectHistoryMessages();
  const byId = new Map<string, PcDirectMessage>();
  for (const existing of ensurePcMessagesCache()) {
    byId.set(existing.id, existing);
  }
  for (const incoming of messages) {
    const prev = byId.get(incoming.id);
    byId.set(incoming.id, prev ? mergePcMessageRecord(prev, incoming) : incoming);
  }

  // Keep newest MAX_PC_HISTORY_ITEMS, return chronological oldest-first for chat UI
  const next = Array.from(byId.values())
    .sort((a, b) => getPcMessageCreatedMs(b) - getPcMessageCreatedMs(a))
    .slice(0, MAX_PC_HISTORY_ITEMS)
    .sort((a, b) => getPcMessageCreatedMs(a) - getPcMessageCreatedMs(b));

  cachedPcMessages = next;
  schedulePcMessagesFlush(Boolean(options?.immediate));
  return [...next];
}

export function upsertPcDirectHistoryMessage(
  msg: PcDirectMessage,
  options?: { immediate?: boolean }
): PcDirectMessage[] {
  return upsertPcDirectHistoryMessagesBatch([msg], options);
}

export function removePcDirectHistoryMessages(ids: readonly string[]): PcDirectMessage[] {
  if (ids.length === 0) return loadPcDirectHistoryMessages();
  const removeSet = new Set(ids);
  const filtered = ensurePcMessagesCache().filter((item) => !removeSet.has(item.id));
  cachedPcMessages = filtered;
  schedulePcMessagesFlush(true);
  return [...filtered];
}
