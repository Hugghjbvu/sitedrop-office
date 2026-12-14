import { BLUEPRINT_LIMITS, SHARED_OFFICE_ID } from '../types';
import { isValidUid } from './validation';

export type PrivateStorageResourceKind = 'transfer' | 'office-return' | 'pc-message';

export type PrivateStorageAction = 'sign-upload' | 'sign-download' | 'delete' | 'copy-forward';

export interface VerifiedCallerIdentity {
  uid: string;
  email?: string;
  emailVerified?: boolean;
  isOperator: boolean;
}

export interface FirestoreResourceRecord {
  officeId?: string;
  senderUid?: string;
  recipientUid?: string;
  storagePath?: string;
  storageAccess?: string;
}

export interface StorageAuthDecision {
  allowed: boolean;
  status: 200 | 400 | 401 | 403 | 404;
  reason?: string;
  scopedStoragePath?: string;
}

const SAFE_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

function sanitizeObjectFileName(fileName: string): string {
  const cleaned = (fileName || 'file')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[._]+/, '')
    .slice(0, 120);
  return cleaned || 'file';
}

export function buildPrivateScopedStoragePath(params: {
  kind: PrivateStorageResourceKind;
  senderUid: string;
  recipientUid?: string;
  resourceId: string;
  fileName: string;
}): string {
  const safeName = sanitizeObjectFileName(params.fileName);
  if (params.kind === 'office-return') {
    if (!isValidUid(params.recipientUid)) {
      throw new Error('Private office-return path requires a valid recipientUid.');
    }
    return `private/returns/${params.senderUid}/${params.recipientUid}/${params.resourceId}_${safeName}`;
  }
  if (params.kind === 'pc-message') {
    return `private/pc-messages/${params.senderUid}/${params.resourceId}_${safeName}`;
  }
  return `private/transfers/${params.senderUid}/${params.resourceId}_${safeName}`;
}

export function isBootstrappedAdminIdentity(
  email?: string,
  emailVerified?: boolean
): boolean {
  return (email || '').trim().toLowerCase() === 'shehzadrajri@gmail.com' && emailVerified === true;
}

/**
 * Pure server-side authorization evaluator mirrored by `supabase/functions/private-storage/index.ts`.
 * Enforces strict Firebase-UID participant isolation for uploads, downloads, and deletions.
 */
export function evaluatePrivateStorageAuthorization(input: {
  action: PrivateStorageAction;
  kind: PrivateStorageResourceKind;
  caller: VerifiedCallerIdentity | null;
  resourceId: string;
  fileName?: string;
  fileSize?: number;
  recipientUid?: string;
  requestedStoragePath?: string;
  firestoreDoc?: FirestoreResourceRecord | null;
}): StorageAuthDecision {
  const { caller, action, kind, resourceId } = input;

  if (!caller || !isValidUid(caller.uid)) {
    return { allowed: false, status: 401, reason: 'Authentication required.' };
  }

  if (!SAFE_ID_RE.test(resourceId || '')) {
    return { allowed: false, status: 400, reason: 'Invalid resourceId.' };
  }

  if (action === 'sign-upload') {
    const fileSize = typeof input.fileSize === 'number' ? input.fileSize : 0;
    if (!Number.isFinite(fileSize) || fileSize < 1 || fileSize > BLUEPRINT_LIMITS.CLOUD_FILE_SIZE_MAX_BYTES) {
      return { allowed: false, status: 400, reason: 'File size outside allowed private cloud limit.' };
    }

    if (kind === 'office-return') {
      if (!caller.isOperator) {
        return { allowed: false, status: 403, reason: 'Only authorized Office PC operators can send office returns.' };
      }
      if (!isValidUid(input.recipientUid) || input.recipientUid.toLowerCase() === 'all') {
        return { allowed: false, status: 400, reason: 'A valid individual recipientUid is required.' };
      }
      return {
        allowed: true,
        status: 200,
        scopedStoragePath: buildPrivateScopedStoragePath({
          kind,
          senderUid: caller.uid,
          recipientUid: input.recipientUid,
          resourceId,
          fileName: input.fileName || 'file',
        }),
      };
    }

    if (kind === 'pc-message') {
      if (!caller.isOperator) {
        return { allowed: false, status: 403, reason: 'Only authorized Office PC operators can send PC-to-PC files.' };
      }
      return {
        allowed: true,
        status: 200,
        scopedStoragePath: buildPrivateScopedStoragePath({
          kind,
          senderUid: caller.uid,
          resourceId,
          fileName: input.fileName || 'file',
        }),
      };
    }

    // kind === 'transfer': authenticated staff uploading to Office PC
    return {
      allowed: true,
      status: 200,
      scopedStoragePath: buildPrivateScopedStoragePath({
        kind,
        senderUid: caller.uid,
        resourceId,
        fileName: input.fileName || 'file',
      }),
    };
  }

  // sign-download or delete require a verified Firestore document owning the requested storagePath
  const doc = input.firestoreDoc;
  if (!doc) {
    return { allowed: false, status: 404, reason: 'File record not found.' };
  }
  if (doc.officeId && doc.officeId !== SHARED_OFFICE_ID) {
    return { allowed: false, status: 403, reason: 'Office mismatch.' };
  }
  const requestedPath = (input.requestedStoragePath || '').trim().replace(/^\/+/, '');
  const docPath = (doc.storagePath || '').trim().replace(/^\/+/, '');
  if (!requestedPath || !docPath || requestedPath !== docPath || requestedPath.includes('..')) {
    return { allowed: false, status: 403, reason: 'Storage path does not match authorized record.' };
  }

  if (kind === 'office-return') {
    const isRecipient = isValidUid(doc.recipientUid) && doc.recipientUid === caller.uid;
    const isSender = isValidUid(doc.senderUid) && doc.senderUid === caller.uid;
    if (caller.isOperator || isRecipient || isSender) {
      return { allowed: true, status: 200, scopedStoragePath: docPath };
    }
    return {
      allowed: false,
      status: 403,
      reason: 'Access denied: this file belongs to a different recipient.',
    };
  }

  if (kind === 'transfer') {
    const isSender = isValidUid(doc.senderUid) && doc.senderUid === caller.uid;
    if (caller.isOperator || isSender) {
      return { allowed: true, status: 200, scopedStoragePath: docPath };
    }
    return {
      allowed: false,
      status: 403,
      reason: 'Access denied: only the sender or an Office PC operator can access this transfer.',
    };
  }

  // kind === 'pc-message'
  if (caller.isOperator) {
    return { allowed: true, status: 200, scopedStoragePath: docPath };
  }
  return {
    allowed: false,
    status: 403,
    reason: 'Access denied: PC-to-PC files are restricted to Office PC operators.',
  };
}

/**
 * Pure server-side authorization evaluator for zero-RAM private storage forwarding (`copy-forward`).
 * Guarantees:
 * 1. Caller is authorized to READ the source document and its exact bound `storagePath`.
 * 2. Caller is authorized to CREATE the target resource (e.g. only operators can forward to office-return / pc-message).
 * 3. Destination path is a brand-new independent scoped object path (never exposes or reuses source private path/URL).
 */
export function evaluatePrivateForwardCopyAuthorization(input: {
  caller: VerifiedCallerIdentity | null;
  sourceKind: PrivateStorageResourceKind;
  sourceResourceId: string;
  sourceStoragePath: string;
  sourceDoc: FirestoreResourceRecord | null;
  targetKind: PrivateStorageResourceKind;
  targetResourceId: string;
  targetRecipientUid?: string;
  fileName: string;
  fileSize?: number;
}): StorageAuthDecision {
  // 1. Verify caller has read access to the exact source document & storagePath
  const sourceReadDecision = evaluatePrivateStorageAuthorization({
    action: 'sign-download',
    kind: input.sourceKind,
    caller: input.caller,
    resourceId: input.sourceResourceId,
    requestedStoragePath: input.sourceStoragePath,
    firestoreDoc: input.sourceDoc,
  });
  if (!sourceReadDecision.allowed) {
    return sourceReadDecision;
  }

  // 2. Verify caller has upload/create access for the target destination & mint independent path
  return evaluatePrivateStorageAuthorization({
    action: 'sign-upload',
    kind: input.targetKind,
    caller: input.caller,
    resourceId: input.targetResourceId,
    fileName: input.fileName,
    fileSize:
      typeof input.fileSize === 'number' && input.fileSize > 0
        ? input.fileSize
        : 1,
    recipientUid: input.targetRecipientUid,
  });
}
