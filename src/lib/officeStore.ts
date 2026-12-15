import { wifiReceipt, returnDimensions, tryDirectReturn, isDirectReturn, localReturn, removeDirectReturn } from './directReturns';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type DocumentReference,
} from 'firebase/firestore';
import {
  BLUEPRINT_LIMITS,
  DEFAULT_OFFICE_NAME,
  DEFAULT_OFFICE_PC_NAMES,
  SHARED_OFFICE_ID,
  type FileTransfer,
  type Office,
  type OfficeReturn,
  type OfficeReturnRecipient,
  type SenderRole,
  type SentReceipt,
  type TargetPc,
  type TaskTag,
  type TransferMode,
  type TransferStatus,
  type VoiceNoteAttachment,
} from '../types';
import { reassembleChunksToBlob } from './fileChunks';
import { auth, db, handleFirestoreError, OperationType } from './firebase';
import type { SentReceiptLookupOutcome } from './lanIdentityVerification';
import { isDirectWifiBlockedByNetwork } from './networkMode';
import { getLocalPcWifiBlob } from './localPcWifiStore';
import { deleteLocalWifiTransfer, getLocalWifiBlob } from './localWifiStore';
import { getPrivateTransferThreadKey } from './privateChatModel';
import {
  dequeuePendingSentReceipt,
  enqueuePendingSentReceipt,
  getNextPendingSentReceiptDelayMs,
  loadPendingSentReceipts,
  markPendingSentReceiptRetry,
  resetPendingSentReceiptsBackoff,
  selectDuePendingSentReceipts,
  type PendingSentReceiptRecord,
  type SentReceiptWriteInput,
} from './sentReceiptOutbox';
import {
  collectDeletableSupabasePaths,
  deleteFilesFromSupabaseStorage,
  deletePrivateStorageObjects,
  downloadPrivateFileBlob,
  fetchFileBlobFromUrl,
  isValidStorageFileUrl,
  sanitizeStoragePath,
  uploadPrivateFileToStorage,
} from './supabaseStorage';
import {
  extractSafeExtension,
  generateTransferDocId,
  getOrCreateSenderDeviceId,
  inferExtensionFromMimeType,
  inferMimeTypeFromFile,
  isValidUid,
  resolveSafeMimeType,
  resolveSchemaSafeFileMeta,
  sanitizeFileName,
  sanitizeNote,
  sanitizePcReply,
  sanitizeRecipientRole,
  sanitizeSenderAvatar,
  sanitizeSenderName,
  sanitizeSenderRole,
  sanitizeTargetPc,
  sanitizeTransferMode,
  sanitizeUid,
  validateCloudFileSize,
  validateSelectedFile,
} from './validation';
import { getAudioExtForMime } from './voiceNote';
import {
  DirectWifiPreconnector,
  findOnlineTargetPeers,
  type OnlineOfficePeer,
} from './webrtcP2P';
import { TransferCanceledError } from './lanTransfer';

let cachedSharedOffice: Office | null = null;
let ensureSharedOfficePromise: Promise<Office> | null = null;

async function fetchOrCreateSharedOffice(): Promise<Office> {
  const officePath = `offices/${SHARED_OFFICE_ID}`;
  const officeRef = doc(db, 'offices', SHARED_OFFICE_ID);

  let existingSnap;
  try {
    existingSnap = await getDoc(officeRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, officePath);
  }

  if (existingSnap.exists()) {
    const data = existingSnap.data();
    return {
      id: existingSnap.id,
      name: String(data.name || DEFAULT_OFFICE_NAME),
      createdAt: data.createdAt ?? null,
      updatedAt: data.updatedAt ?? null,
    };
  }

  try {
    await setDoc(officeRef, {
      name: DEFAULT_OFFICE_NAME,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    try {
      const retrySnap = await getDoc(officeRef);
      if (retrySnap.exists()) {
        const data = retrySnap.data();
        return {
          id: retrySnap.id,
          name: String(data.name || DEFAULT_OFFICE_NAME),
          createdAt: data.createdAt ?? null,
          updatedAt: data.updatedAt ?? null,
        };
      }
    } catch {
      // Fall through to report original error
    }
    handleFirestoreError(error, OperationType.CREATE, officePath);
  }

  return {
    id: SHARED_OFFICE_ID,
    name: DEFAULT_OFFICE_NAME,
    createdAt: null,
    updatedAt: null,
  };
}

export async function ensureSharedOffice(): Promise<Office> {
  if (cachedSharedOffice) {
    return cachedSharedOffice;
  }
  if (!ensureSharedOfficePromise) {
    ensureSharedOfficePromise = fetchOrCreateSharedOffice()
      .then((office) => {
        cachedSharedOffice = office;
        return office;
      })
      .finally(() => {
        ensureSharedOfficePromise = null;
      });
  }
  return ensureSharedOfficePromise;
}


export interface CreateTransferInput {
  file: File;
  transferId?: string;
  senderUid?: string;
  senderRole: SenderRole;
  senderName: string;
  senderAvatar?: string;
  targetPc: TargetPc;
  taskTag: TaskTag;
  note: string;
  voiceNote?: VoiceNoteAttachment | null;
  knownPeers?: OnlineOfficePeer[];
  preconnector?: DirectWifiPreconnector | null;
  signal?: AbortSignal;
  forwarded?: boolean;
  preCopiedStorage?: { storagePath: string; storageAccess: 'private' };
  fileSizeOverride?: number;
}

export interface CreateTextMessageInput {
  note: string;
  transferId?: string;
  senderUid?: string;
  senderRole: SenderRole;
  senderName: string;
  senderAvatar?: string;
  targetPc: TargetPc;
  taskTag: TaskTag;
  voiceNote?: VoiceNoteAttachment | null;
  knownPeers?: OnlineOfficePeer[];
  preconnector?: DirectWifiPreconnector | null;
  forwarded?: boolean;
}

export interface CreateVoiceNoteInput {
  voiceNote: VoiceNoteAttachment;
  note: string;
  transferId?: string;
  senderUid?: string;
  senderRole: SenderRole;
  senderName: string;
  senderAvatar?: string;
  targetPc: TargetPc;
  taskTag: TaskTag;
  knownPeers?: OnlineOfficePeer[];
  preconnector?: DirectWifiPreconnector | null;
  forwarded?: boolean;
}

export interface UploadProgress {
  mode: TransferMode;
  stage: 'connecting' | 'transferring';
  completedChunks: number;
  totalChunks: number;
  percent: number;
  uploadedBytes?: number;
}

export interface SendTransferResult {
  transferId: string;
  mode: TransferMode;
  fileUrl?: string;
  storagePath?: string;
  storageAccess?: 'private';
}

function extractFirestoreErrorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    return String((error as { code?: unknown }).code || '')
      .trim()
      .toLowerCase();
  }
  if (error instanceof Error) {
    const match = error.message.match(
      /(permission-denied|already-exists|unavailable|deadline-exceeded|failed-precondition|unauthenticated|network-request-failed)/i
    );
    if (match) return match[1].toLowerCase();
  }
  return '';
}

const RECEIPT_FIRESTORE_OP_TIMEOUT_MS = 12_000;
const inFlightReceiptWrites = new Map<string, Promise<'confirmed' | 'queued'>>();

function withOperationTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      const err = new Error(`${label} timed out`) as Error & { code?: string };
      err.code = 'deadline-exceeded';
      reject(err);
    }, timeoutMs);

    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

/**
 * Validates a server-confirmed Firestore `sentReceipts/{transferId}` document payload.
 * Strictly requires:
 * - matching `officeId` (when present),
 * - exact matching `transferId === expectedTransferId` (when `transferId` is present),
 * - valid server-enforced `senderUid`.
 */
export function validateServerSentReceiptData(
  expectedTransferId: string,
  data: Record<string, unknown> | undefined
): SentReceiptLookupOutcome {
  const cleanId = typeof expectedTransferId === 'string' ? expectedTransferId.trim() : '';
  if (!cleanId || cleanId.includes('/') || cleanId.length > 128 || !data) {
    return { status: 'missing' };
  }
  const officeId = typeof data.officeId === 'string' ? data.officeId.trim() : '';
  if (officeId && officeId !== SHARED_OFFICE_ID) {
    return { status: 'missing' };
  }
  const receiptTransferId = typeof data.transferId === 'string' ? data.transferId.trim() : '';
  if (receiptTransferId && receiptTransferId !== cleanId) {
    return { status: 'missing' };
  }
  const verifiedUid = sanitizeUid(data.senderUid);
  if (!verifiedUid || !isValidUid(verifiedUid)) {
    return { status: 'missing' };
  }
  return { status: 'verified', senderUid: verifiedUid };
}

/**
 * Creates a deduplicated async runner keyed by `uid:transferId` so concurrent writes
 * (e.g. parallel LAN pre-write + onItemConfirmed + periodic outbox flush) share one
 * single in-flight write and always clean up in `finally`.
 */
export function createDeduplicatedReceiptWriter<T>(
  execute: (record: PendingSentReceiptRecord) => Promise<T>
): (record: PendingSentReceiptRecord) => Promise<T> {
  const active = new Map<string, Promise<T>>();
  return (record: PendingSentReceiptRecord): Promise<T> => {
    const key = `${record.senderUid}:${record.transferId}`;
    const existing = active.get(key);
    if (existing) return existing;

    const run = Promise.resolve()
      .then(() => execute(record))
      .finally(() => {
        if (active.get(key) === run) {
          active.delete(key);
        }
      });
    active.set(key, run);
    return run;
  };
}

async function performSentReceiptWriteToFirestore(
  record: PendingSentReceiptRecord
): Promise<'confirmed' | 'queued'> {
  const authedUid = sanitizeUid(auth.currentUser?.uid);
  if (!authedUid || authedUid !== record.senderUid) {
    return 'queued';
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return 'queued';
  }

  const receiptRef = doc(db, 'offices', SHARED_OFFICE_ID, 'sentReceipts', record.transferId);
  const payload = {
    officeId: SHARED_OFFICE_ID,
    transferId: record.transferId,
    senderUid: record.senderUid,
    senderDeviceId: record.senderDeviceId,
    senderRole: record.senderRole,
    fileName: record.displayLabel,
    taskTag: record.taskTag,
    targetPc: record.targetPc,
    transferMode: record.mode,
    status: 'pending' as const,
    pcReply: '',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    // Fast path: write directly without an extra ensureSharedOffice() round-trip
    await withOperationTimeout(
      setDoc(receiptRef, payload),
      RECEIPT_FIRESTORE_OP_TIMEOUT_MS,
      'sentReceipt setDoc'
    );
    dequeuePendingSentReceipt(record.senderUid, record.transferId);
    return 'confirmed';
  } catch (firstErr) {
    const code = extractFirestoreErrorCode(firstErr);
    // Staff rules allow `create` only (operators update). If LAN pre-write already created
    // this receipt (e.g. before Cloud fallback on the same transferId), verify server-confirmed
    // ownership via getDocFromServer and treat as confirmed.
    if (
      code === 'permission-denied' ||
      code.endsWith('/permission-denied') ||
      code === 'already-exists' ||
      code.endsWith('/already-exists')
    ) {
      try {
        const existingSnap = await withOperationTimeout(
          getDocFromServer(receiptRef),
          RECEIPT_FIRESTORE_OP_TIMEOUT_MS,
          'sentReceipt verify'
        );
        if (existingSnap.exists()) {
          const validated = validateServerSentReceiptData(
            record.transferId,
            existingSnap.data() as Record<string, unknown>
          );
          if (validated.status === 'verified' && validated.senderUid === record.senderUid) {
            dequeuePendingSentReceipt(record.senderUid, record.transferId);
            return 'confirmed';
          }
        }
      } catch {
        // Fall through to ensureSharedOffice retry
      }

      try {
        await withOperationTimeout(
          ensureSharedOffice(),
          RECEIPT_FIRESTORE_OP_TIMEOUT_MS,
          'ensureSharedOffice'
        );
        await withOperationTimeout(
          setDoc(receiptRef, payload),
          RECEIPT_FIRESTORE_OP_TIMEOUT_MS,
          'sentReceipt retry setDoc'
        );
        dequeuePendingSentReceipt(record.senderUid, record.transferId);
        return 'confirmed';
      } catch {
        markPendingSentReceiptRetry(record.senderUid, record.transferId);
        return 'queued';
      }
    }

    // Transient/network/timeout error — keep durably queued in outbox with exponential backoff
    markPendingSentReceiptRetry(record.senderUid, record.transferId);
    return 'queued';
  }
}

function writeNormalizedSentReceiptToFirestore(
  record: PendingSentReceiptRecord
): Promise<'confirmed' | 'queued'> {
  const key = `${record.senderUid}:${record.transferId}`;
  const existing = inFlightReceiptWrites.get(key);
  if (existing) {
    return existing;
  }

  const run = performSentReceiptWriteToFirestore(record).finally(() => {
    if (inFlightReceiptWrites.get(key) === run) {
      inFlightReceiptWrites.delete(key);
    }
  });
  inFlightReceiptWrites.set(key, run);
  return run;
}

/**
 * Durably records a TLS-protected Firestore `sentReceipts/{transferId}` (where Security Rules
 * enforce `senderUid == request.auth.uid`). Persists into a UID-scoped local outbox first,
 * deduplicates concurrent writes per transferId, and schedules exponential backoff on failure
 * so offline LAN sends or transient mobile network drops automatically sync.
 */
export async function writeSentReceiptBestEffort(
  params: SentReceiptWriteInput
): Promise<'confirmed' | 'queued'> {
  const normalized = enqueuePendingSentReceipt(params);
  if (!normalized) return 'confirmed';
  try {
    return await writeNormalizedSentReceiptToFirestore(normalized);
  } catch {
    markPendingSentReceiptRetry(normalized.senderUid, normalized.transferId);
    return 'queued';
  }
}

/**
 * Flushes due queued UID-scoped `sentReceipts` created while offline on LAN, during
 * Wi-Fi <-> Cellular transitions, or after transient write failures.
 * Pass `{ forceAll: true }` on reconnect/resume/network switch to reset backoff immediately.
 */
export async function flushPendingSentReceipts(
  uid: string,
  options?: { forceAll?: boolean }
): Promise<{ confirmedIds: string[]; remainingCount: number; nextRetryInMs: number | null }> {
  const cleanUid = sanitizeUid(uid);
  if (!cleanUid) return { confirmedIds: [], remainingCount: 0, nextRetryInMs: null };

  if (options?.forceAll) {
    resetPendingSentReceiptsBackoff(cleanUid);
  }

  const { due, nextRetryInMs: initialNextRetryInMs, totalCount } =
    selectDuePendingSentReceipts(cleanUid);
  if (totalCount === 0) {
    return { confirmedIds: [], remainingCount: 0, nextRetryInMs: null };
  }

  const authedUid = sanitizeUid(auth.currentUser?.uid);
  if (!authedUid || authedUid !== cleanUid) {
    return {
      confirmedIds: [],
      remainingCount: totalCount,
      nextRetryInMs: getNextPendingSentReceiptDelayMs(cleanUid),
    };
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return {
      confirmedIds: [],
      remainingCount: totalCount,
      nextRetryInMs: getNextPendingSentReceiptDelayMs(cleanUid),
    };
  }
  if (due.length === 0) {
    return {
      confirmedIds: [],
      remainingCount: totalCount,
      nextRetryInMs: initialNextRetryInMs,
    };
  }

  const confirmedIds: string[] = [];
  const batchSize = 4;
  for (let i = 0; i < due.length; i += batchSize) {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) break;
    const slice = due.slice(i, i + batchSize);
    const results = await Promise.all(
      slice.map(async (record) => ({
        transferId: record.transferId,
        outcome: await writeNormalizedSentReceiptToFirestore(record),
      }))
    );
    for (const res of results) {
      if (res.outcome === 'confirmed') {
        confirmedIds.push(res.transferId);
      }
    }
  }

  const remainingCount = loadPendingSentReceipts(cleanUid).length;
  const nextRetryInMs = getNextPendingSentReceiptDelayMs(cleanUid);
  return { confirmedIds, remainingCount, nextRetryInMs };
}

/**
 * Structured, server-confirmed lookup of the verified sender UID from Firestore
 * `sentReceipts/{transferId}` where Security Rules strictly enforce `senderUid == request.auth.uid`.
 * Uses `getDocFromServer` with a finite timeout and strict `transferId` matching so stale cache
 * misses, mismatched IDs, or offline errors can never poison identity reconciliation.
 */
export async function fetchVerifiedSentReceiptStatus(
  transferId: string
): Promise<SentReceiptLookupOutcome> {
  const cleanId = typeof transferId === 'string' ? transferId.trim() : '';
  if (!cleanId || cleanId.includes('/') || cleanId.length > 128) {
    return { status: 'missing' };
  }
  if (!auth.currentUser) {
    return { status: 'error', errorCode: 'unauthenticated' };
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { status: 'error', errorCode: 'offline' };
  }
  try {
    const receiptRef = doc(db, 'offices', SHARED_OFFICE_ID, 'sentReceipts', cleanId);
    const snap = await withOperationTimeout(
      getDocFromServer(receiptRef),
      RECEIPT_FIRESTORE_OP_TIMEOUT_MS,
      'sentReceipt getDocFromServer'
    );
    if (!snap.exists()) return { status: 'missing' };
    if (snap.id !== cleanId) return { status: 'missing' };
    return validateServerSentReceiptData(cleanId, snap.data() as Record<string, unknown>);
  } catch (err) {
    return {
      status: 'error',
      errorCode: extractFirestoreErrorCode(err) || 'unavailable',
    };
  }
}

/**
 * Looks up the server-verified sender UID from Firestore `sentReceipts/{transferId}`
 * where Security Rules strictly enforce `senderUid == request.auth.uid` over TLS.
 * Returns null if no verified receipt exists or if offline.
 */
export async function fetchVerifiedSentReceiptSenderUid(
  transferId: string
): Promise<string | null> {
  const outcome = await fetchVerifiedSentReceiptStatus(transferId);
  return outcome.status === 'verified' ? outcome.senderUid : null;
}

/**
 * Office PC operator real-time subscription to recent server-verified `sentReceipts`
 * (protected by `isOfficeOperator()` in firestore.rules) so Fast LAN transfers arriving
 * before the mobile receipt write completes are automatically reconciled the instant
 * the verified receipt lands in Firestore.
 * Strictly validates `docSnap.id`, matching `transferId`, and skips unconfirmed local writes.
 */
export function subscribeRecentOfficeSentReceipts(
  onChange: (ownerByTransferId: Map<string, string>) => void
): () => void {
  const receiptsQuery = query(
    collection(db, 'offices', SHARED_OFFICE_ID, 'sentReceipts'),
    orderBy('createdAt', 'desc'),
    limit(100)
  );

  return onSnapshot(
    receiptsQuery,
    (snapshot) => {
      if (snapshot.metadata.fromCache && snapshot.empty) return;
      const owners = new Map<string, string>();
      for (const docSnap of snapshot.docs) {
        if (docSnap.metadata.hasPendingWrites) continue;
        const validated = validateServerSentReceiptData(
          docSnap.id,
          docSnap.data() as Record<string, unknown>
        );
        if (validated.status !== 'verified') continue;
        owners.set(docSnap.id, validated.senderUid);
      }
      onChange(owners);
    },
    () => {
      // Non-fatal: periodic/reconnect verification retries remain active
    }
  );
}

export async function sendTextMessageTransfer(
  input: CreateTextMessageInput,
  onProgress?: (progress: UploadProgress) => void
): Promise<SendTransferResult> {
  const cleanNote = sanitizeNote(input.note);
  if (!cleanNote) {
    throw new Error('Type a message or select a file first.');
  }
  const textFile = new File([cleanNote], 'Quick Message.txt', {
    type: 'text/plain',
    lastModified: Date.now(),
  });
  return sendTransferCore(
    {
      ...input,
      note: cleanNote,
      file: textFile,
    },
    'text',
    cleanNote,
    onProgress
  );
}

export async function sendVoiceNoteTransfer(
  input: CreateVoiceNoteInput,
  onProgress?: (progress: UploadProgress) => void
): Promise<SendTransferResult> {
  const ext = getAudioExtForMime(input.voiceNote.mimeType);
  const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, '');
  const binary = atob(input.voiceNote.data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const voiceFile = new File([bytes], `Voice_Note_${stamp}.${ext}`, {
    type: input.voiceNote.mimeType,
    lastModified: Date.now(),
  });
  const displayLabel = input.note.trim()
    ? `Voice Note (${input.voiceNote.durationSec}s) · ${input.note.trim()}`
    : `Voice Note (${input.voiceNote.durationSec}s)`;

  return sendTransferCore(
    {
      file: voiceFile,
      transferId: input.transferId,
      senderUid: input.senderUid,
      senderRole: input.senderRole,
      senderName: input.senderName,
      senderAvatar: input.senderAvatar,
      targetPc: input.targetPc,
      taskTag: input.taskTag,
      note: input.note,
      voiceNote: input.voiceNote,
      knownPeers: input.knownPeers,
      preconnector: input.preconnector,
      forwarded: input.forwarded,
    },
    'voice',
    displayLabel,
    onProgress
  );
}

export async function sendFileTransfer(
  input: CreateTransferInput,
  onProgress?: (progress: UploadProgress) => void
): Promise<SendTransferResult> {
  return sendTransferCore(input, 'file', input.file.name, onProgress);
}

async function sendTransferCore(
  input: CreateTransferInput,
  kind: 'file' | 'text' | 'voice',
  receiptDisplayLabel: string,
  onProgress?: (progress: UploadProgress) => void
): Promise<SendTransferResult> {
  if (input.signal?.aborted) {
    throw new TransferCanceledError();
  }
  if (kind === 'file' && !input.preCopiedStorage) {
    const validationError = validateSelectedFile(input.file);
    if (validationError) {
      throw new Error(validationError);
    }
  }

  const cleanFileName = sanitizeFileName(input.file.name);
  const cleanFileExt =
    kind === 'text'
      ? 'txt'
      : kind === 'voice'
        ? getAudioExtForMime(input.voiceNote?.mimeType || 'audio/webm')
        : extractSafeExtension(cleanFileName) || inferExtensionFromMimeType(input.file.type) || 'bin';
  const cleanMimeType = (
    kind === 'file'
      ? inferMimeTypeFromFile(cleanFileName, input.file.type) || resolveSafeMimeType(cleanFileExt)
      : resolveSafeMimeType(cleanFileExt)
  ).slice(0, BLUEPRINT_LIMITS.MIME_TYPE_MAX_LENGTH);
  const cleanSenderRole = sanitizeSenderRole(input.senderRole);
  const cleanSenderName = sanitizeSenderName(input.senderName);
  const cleanSenderAvatar = sanitizeSenderAvatar(input.senderAvatar);
  const cleanTargetPc = sanitizeTargetPc(input.targetPc, DEFAULT_OFFICE_PC_NAMES[0]);
  const cleanNote = sanitizeNote(input.note);
  const senderDeviceId = getOrCreateSenderDeviceId();
  const resolvedSenderUid =
    sanitizeUid(auth.currentUser?.uid) || sanitizeUid(input.senderUid);

  const voiceData =
    input.voiceNote &&
    input.voiceNote.data.length > 0 &&
    input.voiceNote.data.length <= BLUEPRINT_LIMITS.VOICE_NOTE_MAX_BASE64_LENGTH
      ? input.voiceNote.data
      : '';
  const voiceMime = voiceData
    ? input.voiceNote!.mimeType.slice(0, BLUEPRINT_LIMITS.VOICE_NOTE_MIME_MAX_LENGTH)
    : '';
  const voiceDurationSec = voiceData
    ? Math.max(1, Math.min(35, Math.round(input.voiceNote!.durationSec)))
    : 0;

  const transferId =
    typeof input.transferId === 'string' && input.transferId.trim().length > 0
      ? input.transferId.trim()
      : generateTransferDocId();

  // 1. Stream immediately over pre-connected Direct Wi-Fi DataChannel (0ms handshake!)
  //    On cellular SIM data (or offline), skip WebRTC checks completely and go straight to Cloud Mode.
  const preconnector = input.preconnector ?? null;
  if (!isDirectWifiBlockedByNetwork()) {
    if (preconnector) {
      if (!preconnector.isDisabledByNetwork()) {
        const needsRetryForLargeFile = input.file.size > BLUEPRINT_LIMITS.CLOUD_FILE_SIZE_MAX_BYTES;
        const canTryWifi =
          preconnector.hasOpenChannel() || preconnector.isConnecting() || needsRetryForLargeFile;

        if (canTryWifi) {
          if (!preconnector.hasOpenChannel()) {
            await ensureSharedOffice();
          }
          onProgress?.({
            mode: 'wifi',
            stage: preconnector.hasOpenChannel() ? 'transferring' : 'connecting',
            completedChunks: 0,
            totalChunks: 1,
            percent: preconnector.hasOpenChannel() ? 1 : 5,
          });

          const deliveredViaWifi = await preconnector.sendFile(
            {
              file: input.file,
              transferId,
              senderUid: resolvedSenderUid,
              senderRole: cleanSenderRole,
              senderName: cleanSenderName,
              senderAvatar: cleanSenderAvatar,
              senderDeviceId,
              targetPc: cleanTargetPc,
              taskTag: input.taskTag,
              note: cleanNote,
              voiceNoteData: voiceData,
              voiceNoteMimeType: voiceMime,
              voiceNoteDurationSec: voiceDurationSec,
              signal: input.signal,
              onProgress: (percent) => {
                const safePct = Math.min(99, Math.max(0, Math.round(percent)));
                onProgress?.({
                  mode: 'wifi',
                  stage: 'transferring',
                  completedChunks: 0,
                  totalChunks: 1,
                  percent: safePct,
                  uploadedBytes: Math.round((safePct / 100) * input.file.size),
                });
              },
            },
            { retryIfFailed: needsRetryForLargeFile }
          );

          if (input.signal?.aborted) {
            throw new TransferCanceledError();
          }

          if (deliveredViaWifi) {
            if (resolvedSenderUid) {
              void writeSentReceiptBestEffort({
                transferId,
                senderUid: resolvedSenderUid,
                senderDeviceId,
                senderRole: cleanSenderRole,
                displayLabel: receiptDisplayLabel,
                taskTag: input.taskTag,
                targetPc: cleanTargetPc,
                mode: 'wifi',
              });
            }
            return { transferId, mode: 'wifi' };
          }
        }
      }
    } else {
      await ensureSharedOffice();
      const onlinePeers =
        input.knownPeers && input.knownPeers.length > 0
          ? input.knownPeers
          : await findOnlineTargetPeers(cleanTargetPc);
      if (onlinePeers.length > 0) {
        const tempPool = new DirectWifiPreconnector(() => {});
        try {
          tempPool.syncTargetPeers(onlinePeers, true);
          onProgress?.({
            mode: 'wifi',
            stage: 'connecting',
            completedChunks: 0,
            totalChunks: 1,
            percent: 5,
          });
          const delivered = await tempPool.sendFile({
            file: input.file,
            transferId,
            senderUid: resolvedSenderUid,
            senderRole: cleanSenderRole,
            senderName: cleanSenderName,
            senderAvatar: cleanSenderAvatar,
            senderDeviceId,
            targetPc: cleanTargetPc,
            taskTag: input.taskTag,
            note: cleanNote,
            voiceNoteData: voiceData,
            voiceNoteMimeType: voiceMime,
            voiceNoteDurationSec: voiceDurationSec,
            signal: input.signal,
            onProgress: (percent) => {
              onProgress?.({
                mode: 'wifi',
                stage: 'transferring',
                completedChunks: percent === 100 ? 1 : 0,
                totalChunks: 1,
                percent,
              });
            },
          });
          if (input.signal?.aborted) {
            throw new TransferCanceledError();
          }
          if (delivered) {
            if (resolvedSenderUid) {
              void writeSentReceiptBestEffort({
                transferId,
                senderUid: resolvedSenderUid,
                senderDeviceId,
                senderRole: cleanSenderRole,
                displayLabel: receiptDisplayLabel,
                taskTag: input.taskTag,
                targetPc: cleanTargetPc,
                mode: 'wifi',
              });
            }
            return { transferId, mode: 'wifi' };
          }
        } finally {
          tempPool.destroy();
        }
      }
    }
  }

  if (input.signal?.aborted) {
    throw new TransferCanceledError();
  }

  // 2. Cloud Mode: Require authenticated Firebase UID + private signed storage upload (max 50 MB, ZERO compression)
  const authenticatedUid = sanitizeUid(auth.currentUser?.uid);
  if (!authenticatedUid) {
    throw new Error('Please sign in to send files over Cloud.');
  }

  const effectiveFileSize =
    typeof input.fileSizeOverride === 'number' && input.fileSizeOverride > 0
      ? Math.min(BLUEPRINT_LIMITS.CLOUD_FILE_SIZE_MAX_BYTES, Math.round(input.fileSizeOverride))
      : input.file.size;

  if (!input.preCopiedStorage) {
    const cloudSizeError = validateCloudFileSize(input.file);
    if (cloudSizeError) {
      throw new Error(cloudSizeError);
    }
  } else if (effectiveFileSize < 1 || effectiveFileSize > BLUEPRINT_LIMITS.CLOUD_FILE_SIZE_MAX_BYTES) {
    throw new Error('Files over 50 MB require Office Wi-Fi with the PC app open.');
  }

  await ensureSharedOffice();
  if (input.signal?.aborted) {
    throw new TransferCanceledError();
  }

  onProgress?.({
    mode: 'cloud',
    stage: 'transferring',
    completedChunks: 0,
    totalChunks: 1,
    percent: 2,
  });

  let uploadedStoragePath = '';

  if (kind === 'file') {
    if (input.preCopiedStorage?.storagePath) {
      uploadedStoragePath = input.preCopiedStorage.storagePath;
      onProgress?.({
        mode: 'cloud',
        stage: 'transferring',
        completedChunks: 0,
        totalChunks: 1,
        percent: 90,
        uploadedBytes: effectiveFileSize,
      });
    } else {
      const uploaded = await uploadPrivateFileToStorage({
        file: input.file,
        kind: 'transfer',
        resourceId: transferId,
        fileName: cleanFileName,
        mimeType: cleanMimeType,
        onProgress: (percent, uploadedBytes) => {
          onProgress?.({
            mode: 'cloud',
            stage: 'transferring',
            completedChunks: 0,
            totalChunks: 1,
            percent: Math.min(96, Math.max(2, Math.round(percent * 0.96))),
            uploadedBytes:
              typeof uploadedBytes === 'number'
                ? Math.min(input.file.size, uploadedBytes)
                : Math.round((Math.min(96, percent) / 100) * input.file.size),
          });
        },
        signal: input.signal,
      });
      if (input.signal?.aborted) {
        void deletePrivateStorageObjects([
          { kind: 'transfer', resourceId: transferId, storagePath: uploaded.storagePath },
        ]);
        throw new TransferCanceledError();
      }
      uploadedStoragePath = uploaded.storagePath;
    }
  }

  const transferPath = `offices/${SHARED_OFFICE_ID}/transfers/${transferId}`;
  const transferRef = doc(db, 'offices', SHARED_OFFICE_ID, 'transfers', transferId);

  const transferPayload: Record<string, unknown> = {
    officeId: SHARED_OFFICE_ID,
    senderUid: authenticatedUid,
    senderRole: cleanSenderRole,
    senderName: cleanSenderName,
    senderDeviceId,
    visibility: 'private',
    fileName: cleanFileName,
    fileExt: cleanFileExt,
    mimeType: cleanMimeType,
    fileSize: Math.max(1, effectiveFileSize),
    chunkCount: 0,
    taskTag: input.taskTag,
    note: cleanNote,
    status: 'pending',
    targetPc: cleanTargetPc,
    transferMode: 'cloud',
    pcReply: '',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  if (input.forwarded === true) {
    transferPayload.forwarded = true;
  }

  if (uploadedStoragePath) {
    transferPayload.storagePath = uploadedStoragePath;
    transferPayload.storageAccess = 'private';
  }

  if (cleanSenderAvatar) {
    transferPayload.senderAvatar = cleanSenderAvatar;
  }

  if (voiceData) {
    transferPayload.voiceNoteData = voiceData;
    transferPayload.voiceNoteMimeType = voiceMime;
    transferPayload.voiceNoteDurationSec = voiceDurationSec;
  }

  try {
    await setDoc(transferRef, transferPayload);
  } catch (error) {
    if (uploadedStoragePath) {
      void deletePrivateStorageObjects([
        { kind: 'transfer', resourceId: transferId, storagePath: uploadedStoragePath },
      ]);
    }
    handleFirestoreError(error, OperationType.CREATE, transferPath);
  }

  void writeSentReceiptBestEffort({
    transferId,
    senderUid: authenticatedUid,
    senderDeviceId,
    senderRole: cleanSenderRole,
    displayLabel: receiptDisplayLabel,
    taskTag: input.taskTag,
    targetPc: cleanTargetPc,
    mode: 'cloud',
  });

  onProgress?.({
    mode: 'cloud',
    stage: 'transferring',
    completedChunks: 1,
    totalChunks: 1,
    percent: 100,
  });
  return {
    transferId,
    mode: 'cloud',
    storagePath: uploadedStoragePath || undefined,
    storageAccess: uploadedStoragePath ? 'private' : undefined,
  };
}

export async function downloadTransferBlob(
  transfer: FileTransfer,
  onStatus?: (message: string) => void
): Promise<Blob> {
  if (transfer.transferMode === 'wifi') {
    const localBlob =
      (await getLocalWifiBlob(transfer.id)) ?? (await getLocalPcWifiBlob(transfer.id));
    if (localBlob) {
      return localBlob;
    }
    if (transfer.fileUrl && /^https?:\/\//i.test(transfer.fileUrl)) {
      return fetchFileBlobFromUrl(transfer.fileUrl, transfer.mimeType);
    }
    throw new Error('This Direct Wi-Fi file is no longer in local browser storage.');
  }

  // Primary path: authenticated private storage download (short-lived signed URL)
  if (
    transfer.storagePath &&
    (transfer.storageAccess === 'private' || !transfer.fileUrl)
  ) {
    onStatus?.('Downloading private file...');
    return downloadPrivateFileBlob({
      kind: 'transfer',
      resourceId: transfer.id,
      storagePath: transfer.storagePath,
      fallbackMimeType: transfer.mimeType,
    });
  }

  // Legacy fallback: pre-upgrade transfers stored with direct URL
  if (transfer.fileUrl && isValidStorageFileUrl(transfer.fileUrl)) {
    onStatus?.('Downloading file from Cloud...');
    return fetchFileBlobFromUrl(transfer.fileUrl, transfer.mimeType);
  }

  // Inline text fallback when chunkCount is 0
  if (transfer.chunkCount === 0 && (transfer.fileExt === 'txt' || transfer.mimeType === 'text/plain')) {
    return new Blob([transfer.note || transfer.fileName], { type: 'text/plain' });
  }

  // Backward compatibility: older chunked messages stored in Firestore subcollection
  const chunksPath = `offices/${SHARED_OFFICE_ID}/transfers/${transfer.id}/chunks`;
  const expectedCount = Math.max(1, transfer.chunkCount);
  const maxAttempts = 5;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let snap;
    try {
      const chunksQuery = query(
        collection(db, 'offices', SHARED_OFFICE_ID, 'transfers', transfer.id, 'chunks'),
        where('transferId', '==', transfer.id),
        limit(30)
      );
      snap = await getDocs(chunksQuery);
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, chunksPath);
    }

    const chunks = snap.docs
      .map((docSnap) => {
        const data = docSnap.data();
        return {
          index: typeof data.index === 'number' ? data.index : 0,
          data: typeof data.data === 'string' ? data.data : '',
        };
      })
      .filter((chunk) => chunk.data.length > 0);

    if (chunks.length >= expectedCount) {
      return reassembleChunksToBlob(chunks, transfer.mimeType);
    }

    if (attempt < maxAttempts) {
      onStatus?.(`Syncing file chunks (${chunks.length} of ${expectedCount})...`);
      await new Promise((resolve) => setTimeout(resolve, 900));
    } else if (chunks.length === 0) {
      throw new Error('File content is missing or was removed.');
    } else {
      throw new Error(
        `File is still uploading (${chunks.length} of ${expectedCount} parts received). Please try opening again in a moment.`
      );
    }
  }

  throw new Error('Unable to load file from Cloud storage.');
}

async function syncSentReceiptUpdateBestEffort(
  transferId: string,
  fields: { status?: TransferStatus; pcReply?: string }
): Promise<void> {
  try {
    const receiptRef = doc(db, 'offices', SHARED_OFFICE_ID, 'sentReceipts', transferId);
    const snap = await getDoc(receiptRef);
    if (!snap.exists()) return;
    await updateDoc(receiptRef, {
      ...fields,
      updatedAt: serverTimestamp(),
    });
  } catch {
    // Non-fatal if sender receipt was already pruned or doesn't exist
  }
}

function isFirestoreNotFoundError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = (error as { code?: unknown }).code;
  if (typeof code === 'string' && code.toLowerCase().includes('not-found')) return true;
  const msg = (error as { message?: unknown }).message;
  return typeof msg === 'string' && msg.toLowerCase().includes('no document to update');
}

export async function setTransferStatus(
  transferId: string,
  status: TransferStatus
): Promise<void> {
  const path = `offices/${SHARED_OFFICE_ID}/transfers/${transferId}`;
  try {
    await updateDoc(doc(db, 'offices', SHARED_OFFICE_ID, 'transfers', transferId), {
      status,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    // Transfer doc may already have been auto-deleted from Firestore after PC local save (relay mode)
    if (!isFirestoreNotFoundError(error)) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
  }
  void syncSentReceiptUpdateBestEffort(transferId, { status });
}

export async function syncLocalWifiReceiptStatus(
  transferId: string,
  status: TransferStatus
): Promise<void> {
  await syncSentReceiptUpdateBestEffort(transferId, { status });
}

export async function sendCloudTransferReply(
  transferId: string,
  rawReply: string,
  markDone = false
): Promise<string> {
  const cleanReply = sanitizePcReply(rawReply);
  if (!cleanReply) return '';

  const path = `offices/${SHARED_OFFICE_ID}/transfers/${transferId}`;
  const updateFields: Record<string, unknown> = {
    pcReply: cleanReply,
    updatedAt: serverTimestamp(),
  };
  if (markDone) {
    updateFields.status = 'done';
  }

  try {
    await updateDoc(doc(db, 'offices', SHARED_OFFICE_ID, 'transfers', transferId), updateFields);
  } catch (error) {
    // Transfer doc may already have been auto-deleted from Firestore after PC local save (relay mode)
    if (!isFirestoreNotFoundError(error)) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
  }

  void syncSentReceiptUpdateBestEffort(transferId, {
    pcReply: cleanReply,
    ...(markDone ? { status: 'done' as TransferStatus } : {}),
  });
  return cleanReply;
}

export async function syncLocalWifiReceiptReply(
  transferId: string,
  rawReply: string,
  markDone = false
): Promise<string> {
  const cleanReply = sanitizePcReply(rawReply);
  if (!cleanReply) return '';
  await syncSentReceiptUpdateBestEffort(transferId, {
    pcReply: cleanReply,
    ...(markDone ? { status: 'done' as TransferStatus } : {}),
  });
  return cleanReply;
}


const SAFE_FIRESTORE_DOC_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;
const FIRESTORE_DELETE_BATCH_CHUNK_SIZE = 400;

function isSafeFirestoreDocId(id: string): boolean {
  return SAFE_FIRESTORE_DOC_ID_RE.test(id);
}

async function commitChunkedFirestoreDeletes(
  refs: readonly DocumentReference[],
  errorPath: string
): Promise<void> {
  const uniqueByPath = new Map<string, DocumentReference>();
  for (const ref of refs) {
    uniqueByPath.set(ref.path, ref);
  }
  const list = Array.from(uniqueByPath.values());
  if (list.length === 0) return;

  if (list.length === 1) {
    try {
      await deleteDoc(list[0]);
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, list[0].path);
    }
    return;
  }

  for (let i = 0; i < list.length; i += FIRESTORE_DELETE_BATCH_CHUNK_SIZE) {
    const chunk = list.slice(i, i + FIRESTORE_DELETE_BATCH_CHUNK_SIZE);
    const batch = writeBatch(db);
    for (const ref of chunk) {
      batch.delete(ref);
    }
    try {
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, errorPath);
    }
  }
}

export function getStaffSenderThreadKey(item: {
  senderUid?: string;
  senderRole: SenderRole;
  senderName?: string;
  senderDeviceId?: string;
}): string {
  return getPrivateTransferThreadKey({
    senderUid: item.senderUid,
    senderRole: item.senderRole,
    senderName: item.senderName || '',
  });
}

export interface ClearStaffChatScope {
  receivingPc: string;
  /** Either 'ALL' (All Inbox) or a specific thread key from getPrivateTransferThreadKey */
  threadKey: string;
  /** Authenticated recipient UID when clearing a private user thread */
  recipientUid?: string;
  /** Optional senderRole when clearing a legacy shared thread */
  senderRole?: SenderRole;
  /** True when clearing a legacy shared thread (never touches private UID threads) */
  isLegacyThread?: boolean;
  /** Set true when the live transfers listener hit its limit(100) window */
  maybeTruncatedTransfers?: boolean;
  /** Set true when the live returns listener hit its limit(50) window */
  maybeTruncatedReturns?: boolean;
}

/**
 * Permanently deletes one or more Staff transfers and/or Office PC returns from Firestore
 * (using deleteDoc / writeBatch in chunks of up to 400), removes associated Cloud files
 * from private/legacy storage (strictly skipping "avatars/"), and cleans browser
 * IndexedDB for Direct Wi-Fi transfers.
 * NEVER touches any files saved in the PC's local Auto-Save folder (D:\Site Drop).
 */
export async function permanentlyDeleteStaffMessages(params: {
  transfers: readonly FileTransfer[];
  returns: readonly OfficeReturn[];
  clearScope?: ClearStaffChatScope;
}): Promise<void> {
  const transfersById = new Map<string, FileTransfer>();
  for (const t of params.transfers) {
    if (t?.id) transfersById.set(t.id, t);
  }

  const returnsById = new Map<string, OfficeReturn>();
  for (const r of params.returns) {
    if (r?.id) returnsById.set(r.id, r);
  }

  if (params.clearScope?.maybeTruncatedTransfers) {
    try {
      const olderTransfersSnap = await getDocs(
        query(
          collection(db, 'offices', SHARED_OFFICE_ID, 'transfers'),
          orderBy('createdAt', 'desc'),
          limit(500)
        )
      );
      for (const docSnap of olderTransfersSnap.docs) {
        if (transfersById.has(docSnap.id)) continue;
        const data = docSnap.data();
        const targetPc = sanitizeTargetPc(data.targetPc);
        if (
          !targetPc ||
          targetPc.trim().toLowerCase() !== params.clearScope.receivingPc.trim().toLowerCase()
        ) {
          continue;
        }

        const senderUid = sanitizeUid(data.senderUid) || undefined;
        const senderRole = sanitizeSenderRole(data.senderRole);
        const senderName = String(data.senderName || '');
        const senderDeviceId =
          typeof data.senderDeviceId === 'string' ? data.senderDeviceId : undefined;
        if (
          params.clearScope.threadKey !== 'ALL' &&
          getPrivateTransferThreadKey({ senderUid, senderRole, senderName }) !==
            params.clearScope.threadKey
        ) {
          continue;
        }

        transfersById.set(docSnap.id, {
          id: docSnap.id,
          officeId: SHARED_OFFICE_ID,
          senderUid,
          senderRole,
          senderName,
          senderDeviceId,
          fileName: String(data.fileName || 'Untitled file'),
          fileExt: String(data.fileExt || 'bin'),
          mimeType: String(data.mimeType || 'application/octet-stream'),
          fileSize: typeof data.fileSize === 'number' ? data.fileSize : 0,
          chunkCount: typeof data.chunkCount === 'number' ? data.chunkCount : 0,
          fileUrl: isValidStorageFileUrl(data.fileUrl) ? data.fileUrl : undefined,
          storagePath: sanitizeStoragePath(data.storagePath),
          storageAccess: data.storageAccess === 'private' ? 'private' : undefined,
          taskTag:
            data.taskTag === 'Print' || data.taskTag === 'Email' ? data.taskTag : 'Save',
          note: String(data.note || ''),
          status: data.status === 'done' ? 'done' : 'pending',
          targetPc,
          transferMode: sanitizeTransferMode(data.transferMode),
          createdAt: data.createdAt ?? null,
          updatedAt: data.updatedAt ?? null,
        });
      }
    } catch {
      // Proceed with the items already loaded in memory
    }
  }

  if (params.clearScope) {
    try {
      const allReturnsSnap = await getDocs(
        query(
          collection(db, 'offices', SHARED_OFFICE_ID, 'officeReturns'),
          orderBy('createdAt', 'desc'),
          limit(200)
        )
      );
      for (const docSnap of allReturnsSnap.docs) {
        if (returnsById.has(docSnap.id)) continue;
        const data = docSnap.data();
        const recipientUid = sanitizeUid(data.recipientUid) || undefined;
        const recipientRole = sanitizeRecipientRole(data.recipientRole);

        if (params.clearScope.threadKey !== 'ALL') {
          if (params.clearScope.recipientUid) {
            if (recipientUid !== params.clearScope.recipientUid) continue;
          } else if (params.clearScope.isLegacyThread) {
            if (recipientUid) continue;
            if (params.clearScope.senderRole && recipientRole !== params.clearScope.senderRole) {
              continue;
            }
          } else {
            continue;
          }
        }

        returnsById.set(docSnap.id, {
          id: docSnap.id,
          officeId: SHARED_OFFICE_ID,
          fromPc: sanitizeTargetPc(data.fromPc),
          senderUid: sanitizeUid(data.senderUid) || undefined,
          recipientUid,
          recipientName: typeof data.recipientName === 'string' ? data.recipientName : undefined,
          recipientRole,
          visibility: data.visibility === 'private' ? 'private' : undefined,
          fileName: String(data.fileName || 'File'),
          fileExt: String(data.fileExt || 'bin'),
          mimeType: String(data.mimeType || 'application/octet-stream'),
          ...returnDimensions(docSnap.id, data),
          fileUrl: isValidStorageFileUrl(data.fileUrl) ? data.fileUrl : undefined,
          storagePath: sanitizeStoragePath(data.storagePath),
          storageAccess: data.storageAccess === 'private' ? 'private' : undefined,
          note: String(data.note || ''),
          createdAt: data.createdAt ?? null,
          updatedAt: data.updatedAt ?? null,
        });
      }
    } catch {
      // Proceed with the returns already loaded in memory
    }
  }

  const allTransfers = Array.from(transfersById.values());
  const allReturns = Array.from(returnsById.values());

  // 1. Collect private storage entries and legacy public paths separately (strictly skipping "avatars/")
  const privateStorageEntries: Array<{
    kind: 'transfer' | 'office-return';
    resourceId: string;
    storagePath: string;
  }> = [];
  const legacyItems: Array<{ storagePath?: string; fileUrl?: string }> = [];

  for (const t of allTransfers) {
    if (t.storagePath && (t.storageAccess === 'private' || !t.fileUrl)) {
      privateStorageEntries.push({
        kind: 'transfer',
        resourceId: t.id,
        storagePath: t.storagePath,
      });
    } else if (t.storagePath || t.fileUrl) {
      legacyItems.push(t);
    }
  }
  for (const r of allReturns) {
    if (r.storagePath && (r.storageAccess === 'private' || !r.fileUrl)) {
      privateStorageEntries.push({
        kind: 'office-return',
        resourceId: r.id,
        storagePath: r.storagePath,
      });
    } else if (r.storagePath || r.fileUrl) {
      legacyItems.push(r);
    }
  }
  const legacySupabasePaths = collectDeletableSupabasePaths(legacyItems);

  // 2. Clean browser IndexedDB blobs for any Direct Wi-Fi transfers (never touches D:\Site Drop)
  const wifiDeleteTasks: Promise<void>[] = [];
  for (const t of allTransfers) {
    if (t.transferMode === 'wifi') {
      wifiDeleteTasks.push(deleteLocalWifiTransfer(t.id));
    }
  }

  // 3. Build Firestore DocumentReferences to permanently delete (including legacy chunk subcollections)
  const refsToDelete: DocumentReference[] = [];
  const legacyChunkFetches: Promise<void>[] = [];

  for (const t of allTransfers) {
    if (!isSafeFirestoreDocId(t.id)) continue;
    if (t.transferMode === 'cloud') {
      refsToDelete.push(doc(db, 'offices', SHARED_OFFICE_ID, 'transfers', t.id));
      if (t.chunkCount > 0) {
        legacyChunkFetches.push(
          getDocs(
            query(
              collection(db, 'offices', SHARED_OFFICE_ID, 'transfers', t.id, 'chunks'),
              where('transferId', '==', t.id),
              limit(30)
            )
          )
            .then((snap) => {
              for (const d of snap.docs) refsToDelete.push(d.ref);
            })
            .catch(() => {
              // Best-effort legacy chunk cleanup
            })
        );
      }
    }
    refsToDelete.push(doc(db, 'offices', SHARED_OFFICE_ID, 'sentReceipts', t.id));
  }

  for (const r of allReturns) {
    if (!isSafeFirestoreDocId(r.id)) continue;
    refsToDelete.push(doc(db, 'offices', SHARED_OFFICE_ID, 'officeReturns', r.id));
    if (r.chunkCount > 0) {
      legacyChunkFetches.push(
        getDocs(
          query(
            collection(db, 'offices', SHARED_OFFICE_ID, 'officeReturns', r.id, 'chunks'),
            where('returnId', '==', r.id),
            limit(30)
          )
        )
          .then((snap) => {
            for (const d of snap.docs) refsToDelete.push(d.ref);
          })
          .catch(() => {
            // Best-effort legacy chunk cleanup
          })
      );
    }
  }

  if (legacyChunkFetches.length > 0) {
    await Promise.allSettled(legacyChunkFetches);
  }

  // 4. Delete private storage BEFORE deleting Firestore docs (so server-side auth check can still read metadata)
  const privateStoragePromise =
    privateStorageEntries.length > 0
      ? deletePrivateStorageObjects(privateStorageEntries)
      : Promise.resolve();
  const legacyStoragePromise =
    legacySupabasePaths.length > 0
      ? deleteFilesFromSupabaseStorage(legacySupabasePaths)
      : Promise.resolve();
  const wifiPromise =
    wifiDeleteTasks.length > 0 ? Promise.allSettled(wifiDeleteTasks) : Promise.resolve();

  await Promise.allSettled([privateStoragePromise]);

  try {
    await commitChunkedFirestoreDeletes(
      refsToDelete,
      `offices/${SHARED_OFFICE_ID}/transfers`
    );
    const uid = auth.currentUser?.uid;
    if (uid) await Promise.allSettled(allReturns.map(r => removeDirectReturn(uid, r.id)));
  } finally {
    await Promise.allSettled([legacyStoragePromise, wifiPromise]);
  }
}

/**
 * Zero-storage relay cleanup: called ONLY AFTER a Cloud transfer addressed to the active
 * Office PC has been saved safely to local disk and persisted into the PC's localStorage chat history.
 */
export async function relayDeleteDeliveredTransfer(transfer: FileTransfer): Promise<void> {
  if (!transfer?.id || !isSafeFirestoreDocId(transfer.id)) return;

  if (transfer.storagePath && (transfer.storageAccess === 'private' || !transfer.fileUrl)) {
    await deletePrivateStorageObjects([
      {
        kind: 'transfer',
        resourceId: transfer.id,
        storagePath: transfer.storagePath,
      },
    ]);
  }

  const refsToDelete: DocumentReference[] = [
    doc(db, 'offices', SHARED_OFFICE_ID, 'transfers', transfer.id),
  ];

  if (transfer.chunkCount > 0) {
    try {
      const snap = await getDocs(
        query(
          collection(db, 'offices', SHARED_OFFICE_ID, 'transfers', transfer.id, 'chunks'),
          where('transferId', '==', transfer.id),
          limit(30)
        )
      );
      for (const d of snap.docs) {
        refsToDelete.push(d.ref);
      }
    } catch {
      // Best-effort legacy chunk cleanup
    }
  }

  const legacyPaths =
    transfer.storageAccess === 'private' ? [] : collectDeletableSupabasePaths([transfer]);

  await commitChunkedFirestoreDeletes(
    refsToDelete,
    `offices/${SHARED_OFFICE_ID}/transfers/${transfer.id}`
  );

  if (legacyPaths.length > 0) {
    await deleteFilesFromSupabaseStorage(legacyPaths);
  }
}

const SENT_RECEIPT_PRUNE_AGE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

/**
 * Subscribes an authenticated mobile user strictly to their own sent receipts
 * via where('senderUid', '==', senderUid) (enforced server-side by firestore.rules).
 */
export function subscribeMySentReceipts(
  senderUid: string,
  onChange: (receipts: SentReceipt[]) => void
): () => void {
  const cleanUid = sanitizeUid(senderUid);
  if (!cleanUid) {
    onChange([]);
    return () => {};
  }

  const receiptsQuery = query(
    collection(db, 'offices', SHARED_OFFICE_ID, 'sentReceipts'),
    where('senderUid', '==', cleanUid)
  );

  let hasPrunedOldReceipts = false;

  return onSnapshot(
    receiptsQuery,
    (snapshot) => {
      // Never wipe hydrated mobile history when an offline/switching cache snapshot is empty
      if (snapshot.metadata.fromCache && snapshot.empty) {
        return;
      }
      const staleRefs: DocumentReference[] = [];
      const cutoffMs = Date.now() - SENT_RECEIPT_PRUNE_AGE_MS;

      const items: SentReceipt[] = snapshot.docs.map((docSnap): SentReceipt => {
        const data = docSnap.data();
        const senderRole: SenderRole = sanitizeSenderRole(data.senderRole);
        const taskTag: TaskTag =
          data.taskTag === 'Print' || data.taskTag === 'Email' ? data.taskTag : 'Save';
        const status: TransferStatus = data.status === 'done' ? 'done' : 'pending';
        const createdAt = data.createdAt ?? null;

        if (!hasPrunedOldReceipts && status === 'done' && createdAt) {
          const createdMs = typeof createdAt.toMillis === 'function' ? createdAt.toMillis() : null;
          if (createdMs !== null && createdMs < cutoffMs) {
            staleRefs.push(docSnap.ref);
          }
        }

        return {
          id: docSnap.id,
          officeId: String(data.officeId || SHARED_OFFICE_ID),
          transferId: String(data.transferId || docSnap.id),
          senderUid: sanitizeUid(data.senderUid) || cleanUid,
          senderDeviceId: String(data.senderDeviceId || ''),
          senderRole,
          fileName: String(data.fileName || 'Item'),
          taskTag,
          targetPc: sanitizeTargetPc(data.targetPc),
          transferMode: sanitizeTransferMode(data.transferMode),
          status,
          pcReply: String(data.pcReply || ''),
          createdAt,
          updatedAt: data.updatedAt ?? null,
        };
      });

      if (!hasPrunedOldReceipts) {
        hasPrunedOldReceipts = true;
        if (staleRefs.length > 0) {
          void commitChunkedFirestoreDeletes(
            staleRefs,
            `offices/${SHARED_OFFICE_ID}/sentReceipts`
          ).catch(() => {
            // Best-effort background pruning of old delivered receipts
          });
        }
      }

      items.sort((a, b) => {
        const timeA = a.createdAt ? a.createdAt.toMillis() : Number.MAX_SAFE_INTEGER;
        const timeB = b.createdAt ? b.createdAt.toMillis() : Number.MAX_SAFE_INTEGER;
        if (timeB !== timeA) return timeB - timeA;
        return a.id.localeCompare(b.id);
      });

      onChange(items);
    },
    () => {
      // Non-fatal: keep UI smooth if rules are still syncing
    }
  );
}

// =============================================================================
// PC -> Mobile Private 1-to-1 Delivery (OfficeReturns)
// =============================================================================

export interface SendOfficeReturnInput {
  file: File;
  returnId?: string;
  fromPc: TargetPc;
  recipientUid: string;
  recipientName: string;
  recipientRole: OfficeReturnRecipient;
  note: string;
  voiceNote?: VoiceNoteAttachment | null;
  signal?: AbortSignal;
  forwarded?: boolean;
  preCopiedStorage?: { storagePath: string; storageAccess: 'private' };
  fileSizeOverride?: number;
}

export function parseVoiceDurationFromFileName(fileName: string): number {
  const match = fileName.match(/^Voice_Note_(\d+)s_/i);
  if (!match) return 0;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

export async function sendOfficeReturnVoiceNote(input: {
  returnId?: string;
  fromPc: TargetPc;
  recipientUid: string;
  recipientName: string;
  recipientRole: OfficeReturnRecipient;
  voiceNote: VoiceNoteAttachment;
  note?: string;
  forwarded?: boolean;
}): Promise<string> {
  const ext = getAudioExtForMime(input.voiceNote.mimeType);
  const durationSec = Math.max(1, Math.min(35, Math.round(input.voiceNote.durationSec)));
  const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, '');
  const approxBytes = Math.max(1, Math.round((input.voiceNote.data.length * 3) / 4));
  const voiceFile = new File(
    [new Uint8Array(Math.min(16, approxBytes))],
    `Voice_Note_${durationSec}s_${stamp}.${ext}`,
    {
      type: input.voiceNote.mimeType || 'audio/webm',
      lastModified: Date.now(),
    }
  );
  return sendOfficeReturnCore(
    {
      file: voiceFile,
      returnId: input.returnId,
      fromPc: input.fromPc,
      recipientUid: input.recipientUid,
      recipientName: input.recipientName,
      recipientRole: input.recipientRole,
      note: input.note || '',
      voiceNote: input.voiceNote,
      forwarded: input.forwarded,
    },
    'voice'
  );
}

export async function sendOfficeReturnTextMessage(input: {
  returnId?: string;
  fromPc: TargetPc;
  recipientUid: string;
  recipientName: string;
  recipientRole: OfficeReturnRecipient;
  note: string;
  forwarded?: boolean;
}): Promise<string> {
  const cleanNote = sanitizeNote(input.note);
  if (!cleanNote) {
    throw new Error('Type a message first.');
  }
  const textFile = new File([cleanNote], 'Office_Message.txt', {
    type: 'text/plain',
    lastModified: Date.now(),
  });
  return sendOfficeReturnCore(
    {
      file: textFile,
      returnId: input.returnId,
      fromPc: input.fromPc,
      recipientUid: input.recipientUid,
      recipientName: input.recipientName,
      recipientRole: input.recipientRole,
      note: cleanNote,
      forwarded: input.forwarded,
    },
    'text'
  );
}

export async function sendOfficeReturnFile(
  input: SendOfficeReturnInput,
  onProgress?: (percent: number) => void
): Promise<string> {
  return sendOfficeReturnCore(input, 'file', onProgress);
}

async function sendOfficeReturnCore(
  input: SendOfficeReturnInput,
  kind: 'file' | 'text' | 'voice',
  onProgress?: (percent: number) => void
): Promise<string> {
  if (input.signal?.aborted) {
    throw new TransferCanceledError();
  }

  const senderUid = sanitizeUid(auth.currentUser?.uid);
  if (!senderUid) {
    throw new Error('Office operator sign-in is required to send private replies.');
  }

  const cleanRecipientUid = sanitizeUid(input.recipientUid);
  if (!cleanRecipientUid || cleanRecipientUid.toLowerCase() === 'all') {
    throw new Error('Select a specific person first before sending privately.');
  }

  const cleanRecipientName = sanitizeSenderName(input.recipientName);
  const cleanRecipientRole = sanitizeRecipientRole(input.recipientRole);

  const effectiveFileSize =
    typeof input.fileSizeOverride === 'number' && input.fileSizeOverride > 0
      ? Math.min(BLUEPRINT_LIMITS.CLOUD_FILE_SIZE_MAX_BYTES, Math.round(input.fileSizeOverride))
      : input.file.size;

  if (kind === 'file' && !input.preCopiedStorage) {
    const validationError = validateSelectedFile(input.file, {
      allowAnyDesktopFile: true,
      allowLargeLan: true,
    });
    if (validationError) {
      throw new Error(validationError);
    }
  } else if (
    kind === 'file' &&
    (effectiveFileSize < 1 || effectiveFileSize > BLUEPRINT_LIMITS.CLOUD_FILE_SIZE_MAX_BYTES)
  ) {
    throw new Error('Files sent to mobile via Cloud can be up to 50 MB.');
  }

  const voiceData =
    kind === 'voice' &&
    input.voiceNote &&
    input.voiceNote.data.length > 0 &&
    input.voiceNote.data.length <= BLUEPRINT_LIMITS.VOICE_NOTE_MAX_BASE64_LENGTH
      ? input.voiceNote.data
      : '';
  if (kind === 'voice' && !voiceData) {
    throw new Error('Voice note is empty or too long. Please record a shorter message.');
  }
  const voiceMime = voiceData
    ? (input.voiceNote?.mimeType || 'audio/webm').slice(0, BLUEPRINT_LIMITS.VOICE_NOTE_MIME_MAX_LENGTH)
    : '';
  const voiceDurationSec = voiceData
    ? Math.max(1, Math.min(35, Math.round(input.voiceNote?.durationSec || 1)))
    : 0;

  await ensureSharedOffice();
  if (input.signal?.aborted) {
    throw new TransferCanceledError();
  }

  let cleanFileName: string;
  let cleanFileExt: string;
  let cleanMimeType: string;

  if (kind === 'file') {
    const meta = resolveSchemaSafeFileMeta(input.file);
    cleanFileName = meta.fileName;
    cleanFileExt = meta.fileExt;
    cleanMimeType = meta.mimeType;
  } else if (kind === 'text') {
    cleanFileName = sanitizeFileName(input.file.name);
    cleanFileExt = 'txt';
    cleanMimeType = 'text/plain';
  } else {
    cleanFileName = sanitizeFileName(input.file.name);
    cleanFileExt = getAudioExtForMime(voiceMime || 'audio/webm');
    cleanMimeType = (voiceMime || resolveSafeMimeType(cleanFileExt)).slice(
      0,
      BLUEPRINT_LIMITS.MIME_TYPE_MAX_LENGTH
    );
  }
  const cleanNote = sanitizeNote(input.note);
  const cleanFromPc = sanitizeTargetPc(input.fromPc, DEFAULT_OFFICE_PC_NAMES[0]);

  const requestedId =
    typeof input.returnId === 'string' && isSafeFirestoreDocId(input.returnId.trim())
      ? input.returnId.trim()
      : generateTransferDocId();
  onProgress?.(2);

  // Server-side copies and pre-assigned forwarding IDs retain their original path.
  let wifiIssue = 'Transfer interrupted. Keep both apps open and retry.';
  const directId = kind === 'file' && !input.preCopiedStorage && !input.returnId
    ? await tryDirectReturn({
        uid: senderUid, recipient: cleanRecipientUid, id: requestedId, file: input.file,
        waitMs: input.file.size > BLUEPRINT_LIMITS.CLOUD_FILE_SIZE_MAX_BYTES ? 20000 : 0,
        onIssue: reason => { wifiIssue = reason; },
        signal: input.signal, progress: onProgress, active: () => auth.currentUser?.uid === senderUid,
      })
    : null;
  if (input.signal?.aborted || auth.currentUser?.uid !== senderUid) {
    if (directId) void removeDirectReturn(senderUid, directId).catch(() => {});
    throw new TransferCanceledError();
  }
  if (!directId && kind === 'file' && input.file.size > BLUEPRINT_LIMITS.CLOUD_FILE_SIZE_MAX_BYTES) {
    throw new Error('Direct Wi-Fi: ' + wifiIssue);
  }
  const returnId = directId || requestedId;
  const returnPath = `offices/${SHARED_OFFICE_ID}/officeReturns/${returnId}`;
  const returnRef = doc(db, 'offices', SHARED_OFFICE_ID, 'officeReturns', returnId);
  let uploadedStoragePath = '';

  if (kind === 'file' && !directId) {
    if (input.preCopiedStorage?.storagePath) {
      uploadedStoragePath = input.preCopiedStorage.storagePath;
      onProgress?.(92);
    } else {
      const uploaded = await uploadPrivateFileToStorage({
        file: input.file,
        kind: 'office-return',
        resourceId: returnId,
        fileName: cleanFileName,
        mimeType: cleanMimeType,
        recipientUid: cleanRecipientUid,
        onProgress: (percent) => {
          onProgress?.(Math.min(96, Math.max(2, Math.round(percent * 0.96))));
        },
        signal: input.signal,
      });
      if (input.signal?.aborted) {
        void deletePrivateStorageObjects([
          { kind: 'office-return', resourceId: returnId, storagePath: uploaded.storagePath },
        ]);
        throw new TransferCanceledError();
      }
      uploadedStoragePath = uploaded.storagePath;
    }
  }

  const returnPayload: Record<string, unknown> = {
    officeId: SHARED_OFFICE_ID,
    fromPc: cleanFromPc,
    senderUid,
    recipientUid: cleanRecipientUid,
    recipientName: cleanRecipientName,
    recipientRole: cleanRecipientRole,
    visibility: 'private',
    fileName: cleanFileName,
    fileExt: cleanFileExt,
    mimeType: cleanMimeType,
    ...(directId ? wifiReceipt(input.file.size) : {
      fileSize: kind === 'voice' ? Math.max(1, Math.round((voiceData.length * 3) / 4)) : Math.max(1, effectiveFileSize),
      chunkCount: 0,
    }),
    note: cleanNote,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  if (input.forwarded === true) {
    returnPayload.forwarded = true;
  }

  if (uploadedStoragePath) {
    returnPayload.storagePath = uploadedStoragePath;
    returnPayload.storageAccess = 'private';
  }

  if (voiceData) {
    returnPayload.voiceNoteData = voiceData;
    returnPayload.voiceNoteMimeType = voiceMime;
    returnPayload.voiceNoteDurationSec = voiceDurationSec;
  }

  try {
    await setDoc(returnRef, returnPayload);
  } catch (error) {
    if (directId) void removeDirectReturn(senderUid, directId).catch(() => {});
    if (uploadedStoragePath) {
      void deletePrivateStorageObjects([
        { kind: 'office-return', resourceId: returnId, storagePath: uploadedStoragePath },
      ]);
    }
    handleFirestoreError(error, OperationType.CREATE, returnPath);
  }

  onProgress?.(100);
  return returnId;
}

function mapOfficeReturnDoc(docSnap: { id: string; data: () => Record<string, unknown> }): OfficeReturn {
  const data = docSnap.data();
  const role = sanitizeRecipientRole(data.recipientRole);
  return {
    id: docSnap.id,
    officeId: String(data.officeId || SHARED_OFFICE_ID),
    fromPc: sanitizeTargetPc(data.fromPc),
    senderUid: sanitizeUid(data.senderUid) || undefined,
    recipientUid: sanitizeUid(data.recipientUid) || undefined,
    recipientName:
      typeof data.recipientName === 'string' && data.recipientName.trim().length > 0
        ? data.recipientName.trim()
        : undefined,
    recipientRole: role,
    visibility: data.visibility === 'private' ? 'private' : undefined,
    fileName: String(data.fileName || 'File'),
    fileExt: String(data.fileExt || 'bin'),
    mimeType: String(data.mimeType || 'application/octet-stream'),
    ...returnDimensions(docSnap.id, data),
    fileUrl: isValidStorageFileUrl(data.fileUrl) ? data.fileUrl : undefined,
    storagePath: sanitizeStoragePath(data.storagePath),
    storageAccess: data.storageAccess === 'private' ? 'private' : undefined,
    voiceNoteData:
      typeof data.voiceNoteData === 'string' && data.voiceNoteData.length > 0
        ? data.voiceNoteData
        : undefined,
    voiceNoteMimeType:
      typeof data.voiceNoteMimeType === 'string' && data.voiceNoteMimeType.length > 0
        ? data.voiceNoteMimeType
        : undefined,
    voiceNoteDurationSec:
      typeof data.voiceNoteDurationSec === 'number' ? data.voiceNoteDurationSec : undefined,
    note: String(data.note || ''),
    forwarded: data.forwarded === true ? true : undefined,
    createdAt: (data.createdAt as OfficeReturn['createdAt']) ?? null,
    updatedAt: (data.updatedAt as OfficeReturn['updatedAt']) ?? null,
  };
}

/**
 * Office PC operator subscription to all office returns (protected by isOfficeOperator() in firestore.rules).
 */
export function subscribeOfficeReturns(
  onChange: (items: OfficeReturn[]) => void
): () => void {
  const returnsQuery = query(
    collection(db, 'offices', SHARED_OFFICE_ID, 'officeReturns'),
    orderBy('createdAt', 'desc'),
    limit(100)
  );

  return onSnapshot(
    returnsQuery,
    (snapshot) => {
      const list = snapshot.docs.map((docSnap) => mapOfficeReturnDoc(docSnap));
      list.sort((a, b) => {
        const timeA = a.createdAt ? a.createdAt.toMillis() : Number.MAX_SAFE_INTEGER;
        const timeB = b.createdAt ? b.createdAt.toMillis() : Number.MAX_SAFE_INTEGER;
        if (timeB !== timeA) return timeB - timeA;
        return a.id.localeCompare(b.id);
      });
      onChange(list);
    },
    () => {
      // Non-fatal
    }
  );
}

/**
 * Authenticated mobile staff subscription to ONLY their own private office returns
 * via where('recipientUid', '==', myUid) (enforced server-side by firestore.rules).
 */
export function subscribeMyPrivateOfficeReturns(
  recipientUid: string,
  onChange: (items: OfficeReturn[]) => void
): () => void {
  const cleanUid = sanitizeUid(recipientUid);
  if (!cleanUid) {
    onChange([]);
    return () => {};
  }

  const returnsQuery = query(
    collection(db, 'offices', SHARED_OFFICE_ID, 'officeReturns'),
    where('recipientUid', '==', cleanUid)
  );

  return onSnapshot(
    returnsQuery,
    (snapshot) => {
      // Never wipe hydrated office returns when an offline/switching cache snapshot is empty
      if (snapshot.metadata.fromCache && snapshot.empty) {
        return;
      }
      const list = snapshot.docs
        .map((docSnap) => mapOfficeReturnDoc(docSnap))
        .filter((item) => item.recipientUid === cleanUid);
      list.sort((a, b) => {
        const timeA = a.createdAt ? a.createdAt.toMillis() : Number.MAX_SAFE_INTEGER;
        const timeB = b.createdAt ? b.createdAt.toMillis() : Number.MAX_SAFE_INTEGER;
        if (timeB !== timeA) return timeB - timeA;
        return a.id.localeCompare(b.id);
      });
      onChange(list);
    },
    () => {
      // Non-fatal
    }
  );
}

export async function downloadOfficeReturnBlob(item: OfficeReturn): Promise<Blob> {
  if (isDirectReturn(item.id) && !item.storagePath && !item.fileUrl) {
    const uid = auth.currentUser?.uid;
    if (!uid || (uid !== item.recipientUid && uid !== item.senderUid)) {
      throw new Error('Sign in with the original account to access this file.');
    }
    return localReturn(uid, item.id, item.fileSize, item.mimeType);
  }
  // Primary path: authenticated private storage download (short-lived signed URL)
  if (item.storagePath && (item.storageAccess === 'private' || !item.fileUrl)) {
    return downloadPrivateFileBlob({
      kind: 'office-return',
      resourceId: item.id,
      storagePath: item.storagePath,
      fallbackMimeType: item.mimeType,
    });
  }

  // Private inline voice note stored in Firestore
  if (item.voiceNoteData && item.voiceNoteData.length > 0) {
    const binary = atob(item.voiceNoteData);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new Blob([bytes], { type: item.voiceNoteMimeType || item.mimeType || 'audio/webm' });
  }

  // Legacy fallback: pre-upgrade office returns stored with direct URL
  if (item.fileUrl && isValidStorageFileUrl(item.fileUrl)) {
    return fetchFileBlobFromUrl(item.fileUrl, item.mimeType);
  }

  if (item.chunkCount === 0 && (item.fileExt === 'txt' || item.mimeType === 'text/plain')) {
    return new Blob([item.note || item.fileName], { type: 'text/plain' });
  }

  // Backward compatibility: older chunked office returns in Firestore
  const chunksPath = `offices/${SHARED_OFFICE_ID}/officeReturns/${item.id}/chunks`;
  const expectedCount = Math.max(1, item.chunkCount);

  for (let attempt = 1; attempt <= 5; attempt++) {
    let snap;
    try {
      const chunksQuery = query(
        collection(db, 'offices', SHARED_OFFICE_ID, 'officeReturns', item.id, 'chunks'),
        where('returnId', '==', item.id),
        limit(30)
      );
      snap = await getDocs(chunksQuery);
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, chunksPath);
    }

    const chunks = snap.docs
      .map((docSnap) => {
        const data = docSnap.data();
        return {
          index: typeof data.index === 'number' ? data.index : 0,
          data: typeof data.data === 'string' ? data.data : '',
        };
      })
      .filter((c) => c.data.length > 0);

    if (chunks.length >= expectedCount) {
      return reassembleChunksToBlob(chunks, item.mimeType);
    }

    if (attempt < 5) {
      await new Promise((resolve) => setTimeout(resolve, 900));
    }
  }

  throw new Error('File is still uploading from the office PC. Please try again in a moment.');
}


