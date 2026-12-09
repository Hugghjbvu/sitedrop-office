import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  BLUEPRINT_LIMITS,
  DEFAULT_OFFICE_NAME,
  SHARED_OFFICE_ID,
  type FileTransfer,
  type Office,
  type SenderRole,
  type TargetPc,
  type TaskTag,
  type TransferMode,
  type TransferStatus,
} from '../types';
import { reassembleChunksToBlob, sliceFileToBase64Chunks } from './fileChunks';
import { db, handleFirestoreError, OperationType } from './firebase';
import { getLocalWifiBlob } from './localWifiStore';
import {
  extractSafeExtension,
  generateTransferDocId,
  resolveSafeMimeType,
  sanitizeFileName,
  sanitizeNote,
  sanitizeOfficeName,
  sanitizeSenderName,
  sanitizeTargetPc,
  validateCloudFileSize,
  validateSelectedFile,
} from './validation';
import {
  DirectWifiPreconnector,
  findOnlineTargetPeers,
  type OnlineOfficePeer,
} from './webrtcP2P';

export async function ensureSharedOffice(): Promise<Office> {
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
    // Handle race condition if another device created the shared office simultaneously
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

export async function renameOffice(name: string): Promise<string> {
  const cleanName = sanitizeOfficeName(name);
  const path = `offices/${SHARED_OFFICE_ID}`;
  try {
    await updateDoc(doc(db, 'offices', SHARED_OFFICE_ID), {
      name: cleanName,
      updatedAt: serverTimestamp(),
    });
    return cleanName;
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export interface CreateTransferInput {
  file: File;
  senderRole: SenderRole;
  senderName: string;
  targetPc: TargetPc;
  taskTag: TaskTag;
  note: string;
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
}

export async function sendFileTransfer(
  input: CreateTransferInput,
  onProgress?: (progress: UploadProgress) => void
): Promise<SendTransferResult> {
  const validationError = validateSelectedFile(input.file);
  if (validationError) {
    throw new Error(validationError);
  }

  const cleanFileName = sanitizeFileName(input.file.name);
  const cleanFileExt = extractSafeExtension(cleanFileName);
  const cleanMimeType = resolveSafeMimeType(cleanFileExt).slice(
    0,
    BLUEPRINT_LIMITS.MIME_TYPE_MAX_LENGTH
  );
  const cleanSenderName = sanitizeSenderName(input.senderName);
  const cleanTargetPc = sanitizeTargetPc(input.targetPc);
  const cleanNote = sanitizeNote(input.note);

  const transferId = generateTransferDocId();

  // 1. Stream immediately over pre-connected Direct Wi-Fi DataChannel (0ms handshake & 0 Firestore reads!)
  const preconnector = input.preconnector ?? null;
  if (preconnector) {
    const linkStatus = preconnector.getStatus();
    const needsRetryForLargeFile = input.file.size > BLUEPRINT_LIMITS.CLOUD_FILE_SIZE_MAX_BYTES;

    if (linkStatus === 'connected' || linkStatus === 'checking' || needsRetryForLargeFile) {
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
          senderRole: input.senderRole,
          senderName: cleanSenderName,
          targetPc: cleanTargetPc,
          taskTag: input.taskTag,
          note: cleanNote,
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

      if (deliveredViaWifi) {
        return { transferId, mode: 'wifi' };
      }
    }
  } else {
    // Fallback on-demand Direct Wi-Fi if called without a preconnector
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
          senderRole: input.senderRole,
          senderName: cleanSenderName,
          targetPc: cleanTargetPc,
          taskTag: input.taskTag,
          note: cleanNote,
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
        if (delivered) {
          return { transferId, mode: 'wifi' };
        }
      } finally {
        tempPool.destroy();
      }
    }
  }

  // 2. Auto-fallback to Cloud Firestore (original uncompressed bytes, max 10 MB, batches of 5)
  const cloudSizeError = validateCloudFileSize(input.file);
  if (cloudSizeError) {
    throw new Error(cloudSizeError);
  }

  await ensureSharedOffice();

  const chunks = await sliceFileToBase64Chunks(input.file);
  if (chunks.length < 1 || chunks.length > BLUEPRINT_LIMITS.MAX_CHUNK_COUNT) {
    throw new Error('File exceeds the 10 MB Cloud fallback limit.');
  }

  const totalChunks = chunks.length;
  onProgress?.({
    mode: 'cloud',
    stage: 'transferring',
    completedChunks: 0,
    totalChunks,
    percent: 5,
  });

  const transferPath = `offices/${SHARED_OFFICE_ID}/transfers/${transferId}`;
  const transferRef = doc(db, 'offices', SHARED_OFFICE_ID, 'transfers', transferId);

  try {
    await setDoc(transferRef, {
      officeId: SHARED_OFFICE_ID,
      senderRole: input.senderRole,
      senderName: cleanSenderName,
      fileName: cleanFileName,
      fileExt: cleanFileExt,
      mimeType: cleanMimeType,
      fileSize: input.file.size,
      chunkCount: totalChunks,
      taskTag: input.taskTag,
      note: cleanNote,
      status: 'pending',
      targetPc: cleanTargetPc,
      transferMode: 'cloud',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, transferPath);
  }

  // 3. Upload Base64 chunks directly to Firestore subcollection (parallel batches of 5)
  const writtenChunkIds: string[] = [];
  let completedChunks = 0;
  const concurrency = 5;

  try {
    for (let start = 0; start < totalChunks; start += concurrency) {
      const sliceIndices: number[] = [];
      for (let i = start; i < Math.min(start + concurrency, totalChunks); i++) {
        sliceIndices.push(i);
      }

      await Promise.all(
        sliceIndices.map(async (index) => {
          const chunkId = `chunk_${String(index).padStart(3, '0')}`;
          const chunkPath = `${transferPath}/chunks/${chunkId}`;
          const chunkRef = doc(
            db,
            'offices',
            SHARED_OFFICE_ID,
            'transfers',
            transferId,
            'chunks',
            chunkId
          );

          try {
            await setDoc(chunkRef, {
              officeId: SHARED_OFFICE_ID,
              transferId,
              index,
              data: chunks[index],
              createdAt: serverTimestamp(),
            });
            writtenChunkIds.push(chunkId);
            completedChunks += 1;
            const percent = Math.min(99, Math.round((completedChunks / totalChunks) * 95) + 5);
            onProgress?.({
              mode: 'cloud',
              stage: 'transferring',
              completedChunks,
              totalChunks,
              percent,
            });
          } catch (error) {
            handleFirestoreError(error, OperationType.CREATE, chunkPath);
          }
        })
      );
    }
  } catch (error) {
    // Clean up partial transfer + chunks on failure
    try {
      const cleanupBatch = writeBatch(db);
      for (const chunkId of writtenChunkIds) {
        cleanupBatch.delete(
          doc(db, 'offices', SHARED_OFFICE_ID, 'transfers', transferId, 'chunks', chunkId)
        );
      }
      cleanupBatch.delete(transferRef);
      await cleanupBatch.commit();
    } catch {
      // Best-effort rollback
    }
    throw error;
  }

  onProgress?.({
    mode: 'cloud',
    stage: 'transferring',
    completedChunks: totalChunks,
    totalChunks,
    percent: 100,
  });
  return { transferId, mode: 'cloud' };
}

export async function downloadTransferBlob(
  transfer: FileTransfer,
  onStatus?: (message: string) => void
): Promise<Blob> {
  if (transfer.transferMode === 'wifi') {
    const localBlob = await getLocalWifiBlob(transfer.id);
    if (!localBlob) {
      throw new Error('This Direct Wi-Fi file is no longer in local browser storage.');
    }
    return localBlob;
  }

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
      onStatus?.(
        `Syncing file chunks (${chunks.length} of ${expectedCount})...`
      );
      await new Promise((resolve) => setTimeout(resolve, 900));
    } else if (chunks.length === 0) {
      throw new Error('File content is missing or was removed.');
    } else {
      throw new Error(
        `File is still uploading (${chunks.length} of ${expectedCount} parts received). Please try opening again in a moment.`
      );
    }
  }

  throw new Error('Unable to load file chunks from Firestore.');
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
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function removeTransfer(transfer: FileTransfer): Promise<void> {
  const transferPath = `offices/${SHARED_OFFICE_ID}/transfers/${transfer.id}`;
  const chunksPath = `${transferPath}/chunks`;

  let chunkDocs;
  try {
    const chunksQuery = query(
      collection(db, 'offices', SHARED_OFFICE_ID, 'transfers', transfer.id, 'chunks'),
      where('transferId', '==', transfer.id),
      limit(30)
    );
    const snap = await getDocs(chunksQuery);
    chunkDocs = snap.docs;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, chunksPath);
  }

  try {
    const batch = writeBatch(db);
    for (const chunkDoc of chunkDocs) {
      batch.delete(chunkDoc.ref);
    }
    batch.delete(doc(db, 'offices', SHARED_OFFICE_ID, 'transfers', transfer.id));
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, transferPath);
  }
}
