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
  type TransferStatus,
} from '../types';
import { reassembleChunksToBlob, sliceFileToBase64Chunks } from './fileChunks';
import { db, handleFirestoreError, OperationType } from './firebase';
import {
  extractSafeExtension,
  generateTransferDocId,
  resolveSafeMimeType,
  sanitizeFileName,
  sanitizeNote,
  sanitizeOfficeName,
  sanitizeSenderName,
  sanitizeTargetPc,
  validateSelectedFile,
} from './validation';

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
}

export interface UploadProgress {
  completedChunks: number;
  totalChunks: number;
  percent: number;
}

export async function sendFileTransfer(
  input: CreateTransferInput,
  onProgress?: (progress: UploadProgress) => void
): Promise<string> {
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

  // 1. Slice file into Base64 chunks strictly under 700 KB each
  const chunks = await sliceFileToBase64Chunks(input.file);
  if (chunks.length < 1 || chunks.length > BLUEPRINT_LIMITS.MAX_CHUNK_COUNT) {
    throw new Error('File exceeds the 10 MB upload limit.');
  }

  const totalChunks = chunks.length;
  onProgress?.({ completedChunks: 0, totalChunks, percent: 5 });

  // 2. Ensure parent shared office exists, then create transfer metadata document
  await ensureSharedOffice();

  const transferId = generateTransferDocId();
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
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, transferPath);
  }

  // 3. Upload Base64 chunks directly to Firestore subcollection (3 concurrent writes)
  const writtenChunkIds: string[] = [];
  let completedChunks = 0;
  const concurrency = 3;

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
            onProgress?.({ completedChunks, totalChunks, percent });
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

  onProgress?.({ completedChunks: totalChunks, totalChunks, percent: 100 });
  return transferId;
}

export async function downloadTransferBlob(
  transfer: FileTransfer,
  onStatus?: (message: string) => void
): Promise<Blob> {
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
