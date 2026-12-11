import {
  collection,
  deleteDoc,
  doc,
  getDoc,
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
import { db, handleFirestoreError, OperationType } from './firebase';
import { isDirectWifiBlockedByNetwork } from './networkMode';
import { getLocalPcWifiBlob } from './localPcWifiStore';
import { deleteLocalWifiTransfer, getLocalWifiBlob } from './localWifiStore';
import {
  buildStoragePath,
  collectDeletableSupabasePaths,
  deleteFileFromSupabaseStorage,
  deleteFilesFromSupabaseStorage,
  fetchFileBlobFromUrl,
  isValidStorageFileUrl,
  sanitizeStoragePath,
  uploadFileToSupabaseStorage,
} from './supabaseStorage';
import {
  extractSafeExtension,
  generateTransferDocId,
  getOrCreateSenderDeviceId,
  resolveSafeMimeType,
  sanitizeFileName,
  sanitizeNote,
  sanitizeOfficeName,
  sanitizePcReply,
  sanitizeRecipientRole,
  sanitizeSenderAvatar,
  sanitizeSenderName,
  sanitizeSenderRole,
  sanitizeTargetPc,
  sanitizeTransferMode,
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

export async function renameOffice(name: string): Promise<string> {
  const cleanName = sanitizeOfficeName(name);
  const path = `offices/${SHARED_OFFICE_ID}`;
  try {
    await updateDoc(doc(db, 'offices', SHARED_OFFICE_ID), {
      name: cleanName,
      updatedAt: serverTimestamp(),
    });
    if (cachedSharedOffice) {
      cachedSharedOffice = { ...cachedSharedOffice, name: cleanName };
    }
    return cleanName;
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export interface CreateTransferInput {
  file: File;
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
}

export interface CreateTextMessageInput {
  note: string;
  senderRole: SenderRole;
  senderName: string;
  senderAvatar?: string;
  targetPc: TargetPc;
  taskTag: TaskTag;
  voiceNote?: VoiceNoteAttachment | null;
  knownPeers?: OnlineOfficePeer[];
  preconnector?: DirectWifiPreconnector | null;
}

export interface CreateVoiceNoteInput {
  voiceNote: VoiceNoteAttachment;
  note: string;
  senderRole: SenderRole;
  senderName: string;
  senderAvatar?: string;
  targetPc: TargetPc;
  taskTag: TaskTag;
  knownPeers?: OnlineOfficePeer[];
  preconnector?: DirectWifiPreconnector | null;
}

export interface UploadProgress {
  mode: TransferMode;
  stage: 'connecting' | 'transferring';
  completedChunks: number;
  totalChunks: number;
  percent: number;
}

export interface SendTransferResult {
  transferId: string;
  mode: TransferMode;
  fileUrl?: string;
}

async function writeSentReceiptBestEffort(params: {
  transferId: string;
  senderDeviceId: string;
  senderRole: SenderRole;
  displayLabel: string;
  taskTag: TaskTag;
  targetPc: TargetPc;
  mode: TransferMode;
}): Promise<void> {
  try {
    await ensureSharedOffice();
    const receiptRef = doc(db, 'offices', SHARED_OFFICE_ID, 'sentReceipts', params.transferId);
    await setDoc(receiptRef, {
      officeId: SHARED_OFFICE_ID,
      transferId: params.transferId,
      senderDeviceId: params.senderDeviceId,
      senderRole: params.senderRole,
      fileName: sanitizeFileName(params.displayLabel),
      taskTag: params.taskTag,
      targetPc: params.targetPc,
      transferMode: params.mode,
      status: 'pending',
      pcReply: '',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch {
    // Best-effort receipt sync; never fails a delivered file transfer
  }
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
      senderRole: input.senderRole,
      senderName: input.senderName,
      senderAvatar: input.senderAvatar,
      targetPc: input.targetPc,
      taskTag: input.taskTag,
      note: input.note,
      voiceNote: input.voiceNote,
      knownPeers: input.knownPeers,
      preconnector: input.preconnector,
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
  if (kind === 'file') {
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
        : extractSafeExtension(cleanFileName);
  const cleanMimeType = resolveSafeMimeType(cleanFileExt).slice(
    0,
    BLUEPRINT_LIMITS.MIME_TYPE_MAX_LENGTH
  );
  const cleanSenderRole = sanitizeSenderRole(input.senderRole);
  const cleanSenderName = sanitizeSenderName(input.senderName);
  const cleanSenderAvatar = sanitizeSenderAvatar(input.senderAvatar);
  const cleanTargetPc = sanitizeTargetPc(input.targetPc, DEFAULT_OFFICE_PC_NAMES[0]);
  const cleanNote = sanitizeNote(input.note);
  const senderDeviceId = getOrCreateSenderDeviceId();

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

  const transferId = generateTransferDocId();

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
            },
            { retryIfFailed: needsRetryForLargeFile }
          );

          if (input.signal?.aborted) {
            throw new TransferCanceledError();
          }

          if (deliveredViaWifi) {
            void writeSentReceiptBestEffort({
              transferId,
              senderDeviceId,
              senderRole: cleanSenderRole,
              displayLabel: receiptDisplayLabel,
              taskTag: input.taskTag,
              targetPc: cleanTargetPc,
              mode: 'wifi',
            });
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
            void writeSentReceiptBestEffort({
              transferId,
              senderDeviceId,
              senderRole: cleanSenderRole,
              displayLabel: receiptDisplayLabel,
              taskTag: input.taskTag,
              targetPc: cleanTargetPc,
              mode: 'wifi',
            });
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

  // 2. Cloud Mode: Direct binary upload to Supabase Storage (max 50 MB, ZERO compression, NO Base64/chunking)
  const cloudSizeError = validateCloudFileSize(input.file);
  if (cloudSizeError) {
    throw new Error(cloudSizeError);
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

  let uploadedFileUrl = '';
  let uploadedStoragePath = '';

  if (kind === 'file') {
    const targetStoragePath = buildStoragePath('transfers', transferId, cleanFileName);
    const uploaded = await uploadFileToSupabaseStorage(
      input.file,
      targetStoragePath,
      cleanMimeType,
      (percent) => {
        onProgress?.({
          mode: 'cloud',
          stage: 'transferring',
          completedChunks: percent === 100 ? 1 : 0,
          totalChunks: 1,
          percent: Math.min(96, Math.max(2, Math.round(percent * 0.96))),
        });
      },
      input.signal
    );
    if (input.signal?.aborted) {
      void deleteFileFromSupabaseStorage(uploaded.storagePath);
      throw new TransferCanceledError();
    }
    uploadedFileUrl = uploaded.fileUrl;
    uploadedStoragePath = uploaded.storagePath;
  }

  const transferPath = `offices/${SHARED_OFFICE_ID}/transfers/${transferId}`;
  const transferRef = doc(db, 'offices', SHARED_OFFICE_ID, 'transfers', transferId);

  const transferPayload: Record<string, unknown> = {
    officeId: SHARED_OFFICE_ID,
    senderRole: cleanSenderRole,
    senderName: cleanSenderName,
    senderDeviceId,
    fileName: cleanFileName,
    fileExt: cleanFileExt,
    mimeType: cleanMimeType,
    fileSize: input.file.size,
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

  if (uploadedFileUrl && uploadedStoragePath) {
    transferPayload.fileUrl = uploadedFileUrl;
    transferPayload.storagePath = uploadedStoragePath;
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
      void deleteFileFromSupabaseStorage(uploadedStoragePath);
    }
    handleFirestoreError(error, OperationType.CREATE, transferPath);
  }

  void writeSentReceiptBestEffort({
    transferId,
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
    fileUrl: uploadedFileUrl || undefined,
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

  // Primary path: direct binary download from Supabase Storage public URL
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

export async function deleteSentReceiptBestEffort(transferId: string): Promise<void> {
  if (!transferId) return;
  try {
    await deleteDoc(doc(db, 'offices', SHARED_OFFICE_ID, 'sentReceipts', transferId));
  } catch {
    // Non-fatal if receipt does not exist or was already deleted
  }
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
  senderRole: SenderRole;
  senderName?: string;
  senderDeviceId?: string;
}): string {
  const cleanName = (item.senderName || '').trim().toLowerCase();
  if (cleanName) return `${item.senderRole}:${cleanName}`;
  if (item.senderDeviceId) return `${item.senderRole}:${item.senderDeviceId}`;
  return `${item.senderRole}:unnamed`;
}

export interface ClearStaffChatScope {
  receivingPc: string;
  /** Either 'ALL' (All Inbox) or a specific staff thread key from getStaffSenderThreadKey */
  threadKey: string;
  /** Optional senderRole when clearing a specific staff thread so matching officeReturns are cleaned */
  senderRole?: SenderRole;
  /** Set true when the live transfers listener hit its limit(100) window */
  maybeTruncatedTransfers?: boolean;
  /** Set true when the live returns listener hit its limit(50) window */
  maybeTruncatedReturns?: boolean;
}

/**
 * Permanently deletes one or more Staff transfers and/or Office PC returns from Firestore
 * (using deleteDoc / writeBatch in chunks of up to 400), removes associated Cloud files
 * from Supabase Storage bucket "files" (strictly skipping "avatars/"), and cleans browser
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

  // If clearing a large conversation (100+ messages) where the live snapshot window may have truncated
  // older docs, perform a bounded one-time query so all matching Firestore docs & Cloud files are purged.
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

        const senderRole = sanitizeSenderRole(data.senderRole);
        const senderName = String(data.senderName || '');
        const senderDeviceId =
          typeof data.senderDeviceId === 'string' ? data.senderDeviceId : undefined;
        if (
          params.clearScope.threadKey !== 'ALL' &&
          getStaffSenderThreadKey({ senderRole, senderName, senderDeviceId }) !==
            params.clearScope.threadKey
        ) {
          continue;
        }

        transfersById.set(docSnap.id, {
          id: docSnap.id,
          officeId: SHARED_OFFICE_ID,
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
        const rawRole =
          typeof data.recipientRole === 'string' ? data.recipientRole.trim().toLowerCase() : '';
        const recipientRole = sanitizeRecipientRole(data.recipientRole);
        const isLegacyBroadcast = rawRole === 'all';
        if (
          params.clearScope.threadKey !== 'ALL' &&
          !isLegacyBroadcast &&
          (!params.clearScope.senderRole || recipientRole !== params.clearScope.senderRole)
        ) {
          continue;
        }
        returnsById.set(docSnap.id, {
          id: docSnap.id,
          officeId: SHARED_OFFICE_ID,
          fromPc: sanitizeTargetPc(data.fromPc),
          recipientRole,
          fileName: String(data.fileName || 'File'),
          fileExt: String(data.fileExt || 'bin'),
          mimeType: String(data.mimeType || 'application/octet-stream'),
          fileSize: typeof data.fileSize === 'number' ? data.fileSize : 0,
          chunkCount: typeof data.chunkCount === 'number' ? data.chunkCount : 0,
          fileUrl: isValidStorageFileUrl(data.fileUrl) ? data.fileUrl : undefined,
          storagePath: sanitizeStoragePath(data.storagePath),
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

  // 1. Collect all Supabase Cloud storage paths (strictly skipping "avatars/" and Fast LAN URLs)
  const supabasePaths = collectDeletableSupabasePaths([...allTransfers, ...allReturns]);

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
    // Clean up matching sentReceipts doc (safe no-op if absent)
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

  // 4. Execute Firestore chunked deletions (up to 400 per writeBatch), Supabase bucket removal, and IndexedDB cleanup
  const storagePromise =
    supabasePaths.length > 0
      ? deleteFilesFromSupabaseStorage(supabasePaths)
      : Promise.resolve();
  const wifiPromise =
    wifiDeleteTasks.length > 0 ? Promise.allSettled(wifiDeleteTasks) : Promise.resolve();

  try {
    await commitChunkedFirestoreDeletes(
      refsToDelete,
      `offices/${SHARED_OFFICE_ID}/transfers`
    );
  } finally {
    await Promise.allSettled([storagePromise, wifiPromise]);
  }
}

export async function removeTransfer(transfer: FileTransfer): Promise<void> {
  await permanentlyDeleteStaffMessages({ transfers: [transfer], returns: [] });
}

/**
 * Zero-storage relay cleanup: called ONLY AFTER a Cloud transfer addressed to the active
 * Office PC has been saved safely to local disk (or immediately for text/voice messages
 * with no external file) and persisted into the PC's localStorage chat history.
 * Deletes the Firestore transfer document (plus any legacy chunks) and removes the file
 * from Supabase Storage bucket "files" (strictly skipping "avatars/").
 */
export async function relayDeleteDeliveredTransfer(transfer: FileTransfer): Promise<void> {
  if (!transfer?.id || !isSafeFirestoreDocId(transfer.id)) return;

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

  const supabasePaths = collectDeletableSupabasePaths([transfer]);

  await commitChunkedFirestoreDeletes(
    refsToDelete,
    `offices/${SHARED_OFFICE_ID}/transfers/${transfer.id}`
  );

  if (supabasePaths.length > 0) {
    await deleteFilesFromSupabaseStorage(supabasePaths);
  }
}

/**
 * Deletes a transfer and its Supabase Storage file + legacy chunks + sent receipt
 * using only its transferId (used when Staff deletes a sent message for everyone).
 */
export async function removeTransferById(transferId: string): Promise<void> {
  if (!transferId) return;
  const transferRef = doc(db, 'offices', SHARED_OFFICE_ID, 'transfers', transferId);
  const transferPath = `offices/${SHARED_OFFICE_ID}/transfers/${transferId}`;

  let storagePath: string | undefined;
  let chunkCount = 0;
  let docExists = false;

  try {
    const snap = await getDoc(transferRef);
    if (snap.exists()) {
      docExists = true;
      const data = snap.data();
      storagePath = sanitizeStoragePath(data.storagePath);
      chunkCount = typeof data.chunkCount === 'number' ? data.chunkCount : 0;
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, transferPath);
  }

  if (storagePath) {
    await deleteFileFromSupabaseStorage(storagePath);
  }

  let chunkDocs: { ref: ReturnType<typeof doc> }[] = [];
  if (docExists && chunkCount > 0) {
    try {
      const chunksQuery = query(
        collection(db, 'offices', SHARED_OFFICE_ID, 'transfers', transferId, 'chunks'),
        where('transferId', '==', transferId),
        limit(30)
      );
      const snap = await getDocs(chunksQuery);
      chunkDocs = snap.docs;
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, `${transferPath}/chunks`);
    }
  }

  try {
    const batch = writeBatch(db);
    for (const chunkDoc of chunkDocs) {
      batch.delete(chunkDoc.ref);
    }
    if (docExists) {
      batch.delete(transferRef);
    }
    batch.delete(doc(db, 'offices', SHARED_OFFICE_ID, 'sentReceipts', transferId));
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, transferPath);
  }
}

const SENT_RECEIPT_PRUNE_AGE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

/**
 * Subscribes a mobile device to its own sent items with live Pending/Done status & PC quick replies.
 * Uses a single-field where('senderDeviceId', '==', ...) query (no composite index required),
 * prioritizes newest receipts client-side, and auto-prunes delivered receipts older than 7 days once per session.
 */
export function subscribeMySentReceipts(
  senderDeviceId: string,
  onChange: (receipts: SentReceipt[]) => void
): () => void {
  const receiptsQuery = query(
    collection(db, 'offices', SHARED_OFFICE_ID, 'sentReceipts'),
    where('senderDeviceId', '==', senderDeviceId)
  );

  let hasPrunedOldReceipts = false;

  return onSnapshot(
    receiptsQuery,
    (snapshot) => {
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
// PC -> Mobile Reverse File Send (OfficeReturns)
// =============================================================================

export interface SendOfficeReturnInput {
  file: File;
  fromPc: TargetPc;
  recipientRole: OfficeReturnRecipient;
  note: string;
}

export function parseVoiceDurationFromFileName(fileName: string): number {
  const match = fileName.match(/^Voice_Note_(\d+)s_/i);
  if (!match) return 0;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

export async function sendOfficeReturnVoiceNote(input: {
  fromPc: TargetPc;
  recipientRole: OfficeReturnRecipient;
  voiceNote: VoiceNoteAttachment;
}): Promise<string> {
  const ext = getAudioExtForMime(input.voiceNote.mimeType);
  const durationSec = Math.max(1, Math.min(35, Math.round(input.voiceNote.durationSec)));
  const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, '');
  const binary = atob(input.voiceNote.data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const voiceFile = new File([bytes], `Voice_Note_${durationSec}s_${stamp}.${ext}`, {
    type: input.voiceNote.mimeType || 'audio/webm',
    lastModified: Date.now(),
  });
  return sendOfficeReturnCore(
    {
      file: voiceFile,
      fromPc: input.fromPc,
      recipientRole: input.recipientRole,
      note: '',
    },
    'voice'
  );
}

export async function sendOfficeReturnTextMessage(input: {
  fromPc: TargetPc;
  recipientRole: OfficeReturnRecipient;
  note: string;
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
      fromPc: input.fromPc,
      recipientRole: input.recipientRole,
      note: cleanNote,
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
  if (kind === 'file') {
    const validationError = validateSelectedFile(input.file);
    if (validationError) {
      throw new Error(validationError);
    }
  }
  const cloudSizeError = validateCloudFileSize(input.file);
  if (cloudSizeError) {
    throw new Error('Files sent to mobile can be up to 50 MB.');
  }

  await ensureSharedOffice();

  const cleanFileName = sanitizeFileName(input.file.name);
  const cleanFileExt =
    kind === 'text'
      ? 'txt'
      : kind === 'voice'
        ? getAudioExtForMime(input.file.type || 'audio/webm')
        : extractSafeExtension(cleanFileName);
  const cleanMimeType = resolveSafeMimeType(cleanFileExt).slice(
    0,
    BLUEPRINT_LIMITS.MIME_TYPE_MAX_LENGTH
  );
  const cleanNote = sanitizeNote(input.note);
  const cleanFromPc = sanitizeTargetPc(input.fromPc, DEFAULT_OFFICE_PC_NAMES[0]);

  const returnId = generateTransferDocId();
  const returnPath = `offices/${SHARED_OFFICE_ID}/officeReturns/${returnId}`;
  const returnRef = doc(db, 'offices', SHARED_OFFICE_ID, 'officeReturns', returnId);

  onProgress?.(2);

  let uploadedFileUrl = '';
  let uploadedStoragePath = '';

  if (kind !== 'text') {
    const targetStoragePath = buildStoragePath('returns', returnId, cleanFileName);
    const uploaded = await uploadFileToSupabaseStorage(
      input.file,
      targetStoragePath,
      cleanMimeType,
      (percent) => {
        onProgress?.(Math.min(96, Math.max(2, Math.round(percent * 0.96))));
      }
    );
    uploadedFileUrl = uploaded.fileUrl;
    uploadedStoragePath = uploaded.storagePath;
  }

  const returnPayload: Record<string, unknown> = {
    officeId: SHARED_OFFICE_ID,
    fromPc: cleanFromPc,
    recipientRole: sanitizeRecipientRole(input.recipientRole),
    fileName: cleanFileName,
    fileExt: cleanFileExt,
    mimeType: cleanMimeType,
    fileSize: input.file.size,
    chunkCount: 0,
    note: cleanNote,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  if (uploadedFileUrl && uploadedStoragePath) {
    returnPayload.fileUrl = uploadedFileUrl;
    returnPayload.storagePath = uploadedStoragePath;
  }

  try {
    await setDoc(returnRef, returnPayload);
  } catch (error) {
    if (uploadedStoragePath) {
      void deleteFileFromSupabaseStorage(uploadedStoragePath);
    }
    handleFirestoreError(error, OperationType.CREATE, returnPath);
  }

  onProgress?.(100);
  return returnId;
}

export function subscribeOfficeReturns(
  onChange: (items: OfficeReturn[]) => void
): () => void {
  const returnsQuery = query(
    collection(db, 'offices', SHARED_OFFICE_ID, 'officeReturns'),
    orderBy('createdAt', 'desc'),
    limit(50)
  );

  return onSnapshot(
    returnsQuery,
    (snapshot) => {
      const list: OfficeReturn[] = snapshot.docs.map((docSnap) => {
        const data = docSnap.data();
        const role = sanitizeRecipientRole(data.recipientRole);
        return {
          id: docSnap.id,
          officeId: String(data.officeId || SHARED_OFFICE_ID),
          fromPc: sanitizeTargetPc(data.fromPc),
          recipientRole: role,
          fileName: String(data.fileName || 'File'),
          fileExt: String(data.fileExt || 'bin'),
          mimeType: String(data.mimeType || 'application/octet-stream'),
          fileSize: typeof data.fileSize === 'number' ? data.fileSize : 0,
          chunkCount: typeof data.chunkCount === 'number' ? data.chunkCount : 0,
          fileUrl: isValidStorageFileUrl(data.fileUrl) ? data.fileUrl : undefined,
          storagePath: sanitizeStoragePath(data.storagePath),
          note: String(data.note || ''),
          createdAt: data.createdAt ?? null,
          updatedAt: data.updatedAt ?? null,
        };
      });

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
  // Primary path: direct binary download from Supabase Storage public URL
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

export async function deleteOfficeReturn(item: OfficeReturn): Promise<void> {
  await permanentlyDeleteStaffMessages({ transfers: [], returns: [item] });
}
