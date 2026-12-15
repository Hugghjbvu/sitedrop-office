import {
  BLUEPRINT_LIMITS,
  type FileTransfer,
  type OfficePc,
  type OfficePcName,
  type OfficeReturn,
  type PcDirectMessage,
  type SenderRole,
  type StaffProfile,
  type StorageAccessMode,
  type TargetPc,
  type TaskTag,
  type TransferMode,
  type VoiceNoteAttachment,
} from '../types';
import { getFriendlyErrorMessage } from './friendlyErrors';
import {
  TransferCanceledError,
  discoverLanPcs,
  isAndroidNativeApp,
  isTransferCanceledError,
  resolveMatchingLanPcsAsync,
  uploadFileToLanPc,
  type DiscoveredLanPc,
} from './lanTransfer';
import { getLocalPcWifiBlob } from './localPcWifiStore';
import { getLocalWifiBlob } from './localWifiStore';
import { auth } from './firebase';
import {
  downloadOfficeReturnBlob,
  downloadTransferBlob,
  parseVoiceDurationFromFileName,
  sendFileTransfer,
  sendOfficeReturnFile,
  sendOfficeReturnTextMessage,
  sendOfficeReturnVoiceNote,
  sendTextMessageTransfer,
  sendVoiceNoteTransfer,
  writeSentReceiptBestEffort,
} from './officeStore';
import {
  downloadPcMessageBlob,
  isDesktopPcLanAvailable,
  isPcTextOnlyMessage,
  isPcVoiceOnlyMessage,
  resolveDesktopPeerLanEndpoint,
  sendPcDirectFileMessage,
  sendPcDirectTextMessage,
  sendPcDirectVoiceMessage,
  type DesktopLanPcEndpoint,
} from './pcChatStore';
import { resolveStaffAvatar } from './staffProfilesStore';
import type { PrivateStorageResourceKind } from './privateStorageAuth';
import {
  copyPrivateFileForForward,
  downloadPrivateFileBlob,
  fetchFileBlobFromUrl,
  isPrivateStorageBackendConfigured,
} from './supabaseStorage';
import {
  extractSafeExtension,
  generateTransferDocId,
  taskTransferId,
  getOrCreateSenderDeviceId,
  inferMimeTypeFromFile,
  isTextOnlyTransfer,
  isValidUid,
  isVoiceOnlyTransfer,
  sanitizeNote,
  sanitizeUid,
} from './validation';
import {
  filterExactPcPeers,
  type DirectWifiPreconnector,
  type OnlineOfficePeer,
} from './webrtcP2P';

export class ForwardSourceUnavailableError extends Error {
  constructor(
    message = 'Original file is unavailable or was deleted and cannot be forwarded.'
  ) {
    super(message);
    this.name = 'ForwardSourceUnavailableError';
  }
}

export type ForwardSourceKind = 'transfer' | 'office-return' | 'pc-message' | 'local-sent';
export type ForwardContentKind = 'text' | 'voice' | 'file';

/**
 * Normalized, sender-anonymized representation of a message/file to forward.
 * Deliberately excludes original sender name/UID/role so original sender details
 * are never exposed on forwarded records.
 */
export interface ForwardableMessage {
  id: string;
  sourceKind: ForwardSourceKind;
  contentKind: ForwardContentKind;
  fileName: string;
  fileExt: string;
  mimeType: string;
  fileSize: number;
  note: string;
  voiceNote?: VoiceNoteAttachment;
  storagePath?: string;
  storageAccess?: StorageAccessMode;
  /** Legacy public URL or local desktop file:// URL (NEVER exposed to forwarded recipients) */
  sourceFileUrl?: string;
  /** Local disk path on Windows Desktop for zero-RAM Fast LAN streaming */
  savedPath?: string;
  transferMode?: TransferMode;
  chunkCount?: number;
  /** Lightweight in-session File handle (never copies large files into RAM) */
  localFile?: File;
  sourceTransfer?: FileTransfer;
  sourceReturn?: OfficeReturn;
  sourcePcMessage?: PcDirectMessage;
}

export interface ForwardRecipient {
  /** Strictly `uid:${uid}` for individual staff or `pc:${pcName}` for Office PCs */
  id: string;
  kind: 'staff' | 'pc';
  name: string;
  disambiguationTag?: string;
  subtitle: string;
  avatarUrl?: string;
  role?: string;
  isOnline: boolean;
  isFastLan?: boolean;
  /** Authenticated Firebase UID (required when kind === 'staff') */
  recipientUid?: string;
  recipientRole?: SenderRole;
  /** Office PC name (required when kind === 'pc') */
  pcName?: OfficePcName;
}

export type ForwardTaskStatus = 'pending' | 'sending' | 'done' | 'failed' | 'canceled';

export interface ForwardTaskState {
  taskKey: string;
  targetDocId: string;
  messageId: string;
  messageLabel: string;
  recipientId: string;
  recipientName: string;
  isAdditionalNote?: boolean;
  status: ForwardTaskStatus;
  percent: number;
  mode?: TransferMode;
  error?: string;
}

export interface ForwardBatchProgress {
  totalTasks: number;
  completedTasks: number;
  failedTasks: number;
  canceledTasks: number;
  percent: number;
  currentLabel: string;
  tasks: ForwardTaskState[];
}

export interface ForwardBatchResult {
  completedKeys: Set<string>;
  failedTasks: ForwardTaskState[];
  canceled: boolean;
  tasks: ForwardTaskState[];
}

export interface ForwardActorContext {
  mode: 'desktop' | 'mobile';
  senderUid: string;
  isOperator: boolean;
  /** Desktop forwarding PC name (required in desktop mode) */
  fromPc?: OfficePcName;
  /** Mobile forwarding user identity (required in mobile mode) */
  senderName?: string;
  senderRole?: SenderRole;
  senderAvatar?: string;
  taskTag?: TaskTag;
  officePcs?: readonly OfficePc[];
  discoveredDesktopLanPcs?: readonly DesktopLanPcEndpoint[];
  discoveredMobileLanPcs?: readonly DiscoveredLanPc[];
  onlinePeers?: readonly OnlineOfficePeer[];
  mySessionId?: string;
  mobilePreconnector?: DirectWifiPreconnector | null;
  onLocalPcWifiMessageSent?: (message: PcDirectMessage) => void;
  onLocalMobileForwarded?: (entry: {
    transferId: string;
    fileName: string;
    fileExt: string;
    mimeType: string;
    fileSize: number;
    note: string;
    taskTag: TaskTag;
    targetPc: TargetPc;
    transferMode: TransferMode;
    isTextOnly: boolean;
    isVoiceOnly: boolean;
    forwarded: boolean;
    storagePath?: string;
    storageAccess?: StorageAccessMode;
    voiceNoteData?: string;
    voiceNoteMimeType?: string;
    voiceNoteDurationSec?: number;
  }) => void;
}

export interface ForwardTransportAdapters {
  deliverToStaff?: (params: {
    message: ForwardableMessage;
    recipient: ForwardRecipient;
    targetDocId: string;
    actor: ForwardActorContext;
    signal?: AbortSignal;
    onProgress: (percent: number) => void;
  }) => Promise<{ mode: TransferMode }>;
  deliverToPc?: (params: {
    message: ForwardableMessage;
    recipient: ForwardRecipient;
    targetDocId: string;
    actor: ForwardActorContext;
    signal?: AbortSignal;
    onProgress: (percent: number, mode: TransferMode) => void;
  }) => Promise<{ mode: TransferMode }>;
  deliverAdditionalNote?: (params: {
    note: string;
    recipient: ForwardRecipient;
    targetDocId: string;
    actor: ForwardActorContext;
    signal?: AbortSignal;
  }) => Promise<{ mode: TransferMode }>;
}

const RECENT_STAFF_ACTIVE_MS = 15 * 60 * 1000;

function makeDisambiguationTag(uid: string): string {
  const clean = uid.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
  if (clean.length >= 4) return `#${clean.slice(-4)}`;
  return `#${uid.slice(0, 4).toUpperCase()}`;
}

/**
 * Builds the searchable list of authorized recipients for the Forward modal.
 * Strictly enforces permission boundaries:
 * - Office PC operators see authorized individual Staff Users (by Firebase UID, NEVER legacy/role broadcasts) + other Office PCs.
 * - Regular staff users see ONLY authorized Office PCs.
 */
export function buildForwardRecipients(params: {
  allowStaffRecipients: boolean;
  staffProfiles?: readonly StaffProfile[];
  staffAvatarsByUid?: Readonly<Record<string, string>>;
  officePcs: readonly OfficePc[];
  excludePcName?: string;
  onlinePeers?: readonly OnlineOfficePeer[];
  fastLanPcNames?: ReadonlySet<string>;
  mySessionId?: string;
  nowMs?: number;
}): ForwardRecipient[] {
  const nowMs = params.nowMs ?? Date.now();
  const recipients: ForwardRecipient[] = [];
  const seenIds = new Set<string>();

  // 1. Authorized Office PCs
  const excludeLower = (params.excludePcName || '').trim().toLowerCase();
  const fastLanLower = new Set<string>();
  if (params.fastLanPcNames) {
    for (const name of params.fastLanPcNames) {
      fastLanLower.add(name.trim().toLowerCase());
    }
  }

  for (const pc of params.officePcs) {
    const pcName = pc.name.trim();
    if (!pcName || pcName.toLowerCase() === 'all pcs') continue;
    if (excludeLower && pcName.toLowerCase() === excludeLower) continue;
    const id = `pc:${pcName.toLowerCase()}`;
    if (seenIds.has(id)) continue;
    seenIds.add(id);

    const isFastLan = fastLanLower.has(pcName.toLowerCase());
    const exactPeers = filterExactPcPeers(
      (params.onlinePeers || []) as OnlineOfficePeer[],
      pcName,
      params.mySessionId
    );
    const isOnline = isFastLan || exactPeers.length > 0;
    const subtitle = isFastLan
      ? 'Office PC · Fast LAN'
      : exactPeers.length > 0
        ? 'Office PC · Online'
        : 'Office PC · Offline (Cloud)';

    recipients.push({
      id,
      kind: 'pc',
      name: pcName,
      subtitle,
      isOnline,
      isFastLan,
      pcName,
    });
  }

  // 2. Authorized individual Staff Users (strictly by persistent Firebase UID; operators only)
  if (params.allowStaffRecipients && Array.isArray(params.staffProfiles)) {
    const validProfiles = params.staffProfiles.filter(
      (p) => isValidUid(p.uid) && p.uid.toLowerCase() !== 'all'
    );
    const nameCounts = new Map<string, number>();
    for (const p of validProfiles) {
      const norm = (p.name.trim() || p.role).toLowerCase();
      nameCounts.set(norm, (nameCounts.get(norm) ?? 0) + 1);
    }

    const staffRecipients: ForwardRecipient[] = [];
    for (const p of validProfiles) {
      const uid = p.uid.trim();
      const id = `uid:${uid}`;
      if (seenIds.has(id)) continue;
      seenIds.add(id);

      const displayName = p.name.trim() || p.role;
      const norm = displayName.toLowerCase();
      const disambiguationTag =
        (nameCounts.get(norm) ?? 0) > 1 ? makeDisambiguationTag(uid) : undefined;
      const updatedMs = p.updatedAt ? p.updatedAt.toMillis() : 0;
      const isOnline = updatedMs > 0 && nowMs - updatedMs <= RECENT_STAFF_ACTIVE_MS;
      const avatarUrl = resolveStaffAvatar(uid, params.staffAvatarsByUid ?? {}, p.avatar);

      staffRecipients.push({
        id,
        kind: 'staff',
        name: displayName,
        disambiguationTag,
        subtitle: p.role,
        avatarUrl,
        role: p.role,
        isOnline,
        recipientUid: uid,
        recipientRole: p.role,
      });
    }

    staffRecipients.sort((a, b) => {
      if (a.isOnline !== b.isOnline) return a.isOnline ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    recipients.push(...staffRecipients);
  }

  return recipients;
}

export function filterForwardRecipients(
  recipients: readonly ForwardRecipient[],
  rawQuery: string
): ForwardRecipient[] {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return [...recipients];
  return recipients.filter((r) => {
    const hay = `${r.name} ${r.disambiguationTag || ''} ${r.subtitle} ${r.role || ''}`.toLowerCase();
    return hay.includes(q);
  });
}

/**
 * Converts a Staff->PC FileTransfer into an anonymized ForwardableMessage.
 */
export function transferToForwardable(item: FileTransfer): ForwardableMessage {
  const isText = isTextOnlyTransfer(item);
  const isVoice = isVoiceOnlyTransfer(item) && Boolean(item.voiceNoteData);
  const contentKind: ForwardContentKind = isVoice ? 'voice' : isText ? 'text' : 'file';
  const ext = extractSafeExtension(item.fileName) || item.fileExt || 'bin';
  const mime = inferMimeTypeFromFile(item.fileName, item.mimeType);

  return {
    id: `transfer:${item.id}`,
    sourceKind: 'transfer',
    contentKind,
    fileName: item.fileName,
    fileExt: ext,
    mimeType: mime,
    fileSize: item.fileSize,
    note: item.note || '',
    voiceNote:
      isVoice && item.voiceNoteData
        ? {
            data: item.voiceNoteData,
            mimeType: item.voiceNoteMimeType || item.mimeType || 'audio/webm',
            durationSec: item.voiceNoteDurationSec || 1,
          }
        : undefined,
    storagePath: item.storagePath,
    storageAccess: item.storageAccess,
    sourceFileUrl: item.fileUrl,
    savedPath: item.savedPath,
    transferMode: item.transferMode,
    chunkCount: item.chunkCount,
    sourceTransfer: item,
  };
}

/**
 * Converts a PC->Mobile OfficeReturn into an anonymized ForwardableMessage.
 */
export function officeReturnToForwardable(ret: OfficeReturn): ForwardableMessage {
  const isText = isTextOnlyTransfer(ret);
  const isVoice = isVoiceOnlyTransfer(ret) && Boolean(ret.voiceNoteData);
  const contentKind: ForwardContentKind = isVoice ? 'voice' : isText ? 'text' : 'file';
  const ext = extractSafeExtension(ret.fileName) || ret.fileExt || 'bin';
  const mime = inferMimeTypeFromFile(ret.fileName, ret.mimeType);

  return {
    id: `return:${ret.id}`,
    sourceKind: 'office-return',
    contentKind,
    fileName: ret.fileName,
    fileExt: ext,
    mimeType: mime,
    fileSize: ret.fileSize,
    note: ret.note || '',
    voiceNote:
      isVoice && ret.voiceNoteData
        ? {
            data: ret.voiceNoteData,
            mimeType: ret.voiceNoteMimeType || ret.mimeType || 'audio/webm',
            durationSec:
              ret.voiceNoteDurationSec || parseVoiceDurationFromFileName(ret.fileName) || 1,
          }
        : undefined,
    storagePath: ret.storagePath,
    storageAccess: ret.storageAccess,
    sourceFileUrl: ret.fileUrl,
    chunkCount: ret.chunkCount,
    sourceReturn: ret,
  };
}

/**
 * Converts a PC-to-PC PcDirectMessage into an anonymized ForwardableMessage.
 */
export function pcMessageToForwardable(msg: PcDirectMessage): ForwardableMessage {
  const isText = isPcTextOnlyMessage(msg);
  const isVoice = isPcVoiceOnlyMessage(msg) && Boolean(msg.voiceNoteData);
  const contentKind: ForwardContentKind = isVoice ? 'voice' : isText ? 'text' : 'file';
  const ext = extractSafeExtension(msg.fileName) || msg.fileExt || 'bin';
  const mime = inferMimeTypeFromFile(msg.fileName, msg.mimeType);

  return {
    id: `pcmsg:${msg.id}`,
    sourceKind: 'pc-message',
    contentKind,
    fileName: msg.fileName,
    fileExt: ext,
    mimeType: mime,
    fileSize: msg.fileSize,
    note: msg.note || '',
    voiceNote:
      isVoice && msg.voiceNoteData
        ? {
            data: msg.voiceNoteData,
            mimeType: msg.voiceNoteMimeType || msg.mimeType || 'audio/webm',
            durationSec: msg.voiceNoteDurationSec || 1,
          }
        : undefined,
    storagePath: msg.storagePath,
    storageAccess: msg.storageAccess,
    sourceFileUrl: msg.fileUrl,
    savedPath: msg.savedPath,
    transferMode: msg.transferMode,
    sourcePcMessage: msg,
  };
}

/**
 * Converts a Mobile outgoing timeline item into an anonymized ForwardableMessage.
 */
export function mobileOutgoingToForwardable(
  entry: {
    id: string;
    fileName: string;
    fileExt: string;
    mimeType?: string;
    fileSize: number;
    note: string;
    isTextOnly: boolean;
    isVoiceOnly: boolean;
    fileUrl?: string;
    storagePath?: string;
    storageAccess?: StorageAccessMode;
    transferMode: TransferMode;
    voiceNoteData?: string;
    voiceNoteMimeType?: string;
    voiceNoteDurationSec?: number;
  },
  localFile?: File
): ForwardableMessage {
  const isVoice = entry.isVoiceOnly && Boolean(entry.voiceNoteData);
  const contentKind: ForwardContentKind = isVoice ? 'voice' : entry.isTextOnly ? 'text' : 'file';
  const ext = extractSafeExtension(entry.fileName) || entry.fileExt || 'bin';
  const mime = inferMimeTypeFromFile(entry.fileName, entry.mimeType || localFile?.type);

  return {
    id: `local:${entry.id}`,
    sourceKind: 'local-sent',
    contentKind,
    fileName: entry.fileName,
    fileExt: ext,
    mimeType: mime,
    fileSize: localFile?.size || entry.fileSize,
    note: entry.note || '',
    voiceNote:
      isVoice && entry.voiceNoteData
        ? {
            data: entry.voiceNoteData,
            mimeType: entry.voiceNoteMimeType || 'audio/webm',
            durationSec: entry.voiceNoteDurationSec || 1,
          }
        : undefined,
    storagePath: entry.storagePath,
    storageAccess: entry.storageAccess,
    sourceFileUrl: entry.fileUrl,
    transferMode: entry.transferMode,
    localFile,
  };
}

function getRawSourceDocId(msg: ForwardableMessage): string {
  if (msg.sourceTransfer) return msg.sourceTransfer.id;
  if (msg.sourceReturn) return msg.sourceReturn.id;
  if (msg.sourcePcMessage) return msg.sourcePcMessage.id;
  const colonIdx = msg.id.indexOf(':');
  return colonIdx >= 0 ? msg.id.slice(colonIdx + 1) : msg.id;
}

function toPrivateStorageKind(sourceKind: ForwardSourceKind): PrivateStorageResourceKind {
  if (sourceKind === 'office-return') return 'office-return';
  if (sourceKind === 'pc-message') return 'pc-message';
  return 'transfer';
}

function createPlaceholderMetadataFile(msg: ForwardableMessage): File {
  const file = new File([], msg.fileName, {
    type: msg.mimeType || 'application/octet-stream',
    lastModified: Date.now(),
  });
  return file;
}

/**
 * Resolves original uncompressed bytes as a `File` ONLY when needed (i.e. not using
 * zero-RAM Desktop Fast LAN `filePath` or zero-RAM server-side `copy-forward`).
 * Throws `ForwardSourceUnavailableError` if the original file was deleted or cannot be read.
 */
async function materializeOriginalFile(
  msg: ForwardableMessage,
  signal?: AbortSignal
): Promise<File> {
  if (signal?.aborted) {
    throw new TransferCanceledError();
  }

  if (msg.localFile && msg.localFile.size > 0) {
    return msg.localFile;
  }

  // Guard against loading massive files into browser RAM when they can't be uploaded to Cloud anyway
  const rawId = getRawSourceDocId(msg);

  try {
    if (msg.sourceTransfer) {
      const blob = await downloadTransferBlob(msg.sourceTransfer);
      if (blob.size < 1) throw new ForwardSourceUnavailableError();
      return new File([blob], msg.fileName, {
        type: msg.mimeType || blob.type || 'application/octet-stream',
        lastModified: Date.now(),
      });
    }

    if (msg.sourceReturn) {
      const blob = await downloadOfficeReturnBlob(msg.sourceReturn);
      if (blob.size < 1) throw new ForwardSourceUnavailableError();
      return new File([blob], msg.fileName, {
        type: msg.mimeType || blob.type || 'application/octet-stream',
        lastModified: Date.now(),
      });
    }

    if (msg.sourcePcMessage) {
      const blob = await downloadPcMessageBlob(msg.sourcePcMessage);
      if (blob.size < 1) throw new ForwardSourceUnavailableError();
      return new File([blob], msg.fileName, {
        type: msg.mimeType || blob.type || 'application/octet-stream',
        lastModified: Date.now(),
      });
    }

    // Mobile local-sent item: try private storage download, IndexedDB Wi-Fi cache, or legacy URL
    if (msg.storagePath && (msg.storageAccess === 'private' || !msg.sourceFileUrl)) {
      const blob = await downloadPrivateFileBlob({
        kind: 'transfer',
        resourceId: rawId,
        storagePath: msg.storagePath,
        fallbackMimeType: msg.mimeType,
        signal,
      });
      if (blob.size < 1) throw new ForwardSourceUnavailableError();
      return new File([blob], msg.fileName, {
        type: msg.mimeType || blob.type || 'application/octet-stream',
        lastModified: Date.now(),
      });
    }

    const localWifiBlob = (await getLocalWifiBlob(rawId)) ?? (await getLocalPcWifiBlob(rawId));
    if (localWifiBlob && localWifiBlob.size > 0) {
      return new File([localWifiBlob], msg.fileName, {
        type: msg.mimeType || localWifiBlob.type || 'application/octet-stream',
        lastModified: Date.now(),
      });
    }

    if (msg.sourceFileUrl && /^https?:\/\//i.test(msg.sourceFileUrl)) {
      const blob = await fetchFileBlobFromUrl(msg.sourceFileUrl, msg.mimeType);
      if (blob.size < 1) throw new ForwardSourceUnavailableError();
      return new File([blob], msg.fileName, {
        type: msg.mimeType || blob.type || 'application/octet-stream',
        lastModified: Date.now(),
      });
    }
  } catch (err) {
    if (isTransferCanceledError(err)) throw err;
    if (err instanceof ForwardSourceUnavailableError) throw err;
    const rawMsg = err instanceof Error ? err.message.toLowerCase() : '';
    if (
      rawMsg.includes('404') ||
      rawMsg.includes('not found') ||
      rawMsg.includes('no longer') ||
      rawMsg.includes('missing') ||
      rawMsg.includes('removed') ||
      rawMsg.includes('deleted')
    ) {
      throw new ForwardSourceUnavailableError();
    }
    throw err;
  }

  throw new ForwardSourceUnavailableError(
    `Original file "${msg.fileName}" is unavailable or was deleted from this device.`
  );
}

async function tryZeroRamServerCopy(params: {
  message: ForwardableMessage;
  targetKind: PrivateStorageResourceKind;
  targetResourceId: string;
  targetRecipientUid?: string;
  signal?: AbortSignal;
}): Promise<{ storagePath: string; storageAccess: 'private' } | null> {
  const { message } = params;
  if (!message.storagePath || message.storageAccess !== 'private') {
    return null;
  }
  if (!isPrivateStorageBackendConfigured()) {
    return null;
  }
  if (
    message.fileSize > BLUEPRINT_LIMITS.CLOUD_FILE_SIZE_MAX_BYTES
  ) {
    return null;
  }

  try {
    return await copyPrivateFileForForward({
      sourceKind: toPrivateStorageKind(message.sourceKind),
      sourceResourceId: getRawSourceDocId(message),
      sourceStoragePath: message.storagePath,
      targetKind: params.targetKind,
      targetResourceId: params.targetResourceId,
      targetRecipientUid: params.targetRecipientUid,
      fileName: message.fileName,
      signal: params.signal,
    });
  } catch (err) {
    if (isTransferCanceledError(err)) throw err;
    const errMsg = err instanceof Error ? err.message.toLowerCase() : '';
    // If source file was explicitly deleted or forbidden, surface immediately — do NOT mask!
    if (
      errMsg.includes('404') ||
      errMsg.includes('not found') ||
      errMsg.includes('unavailable') ||
      errMsg.includes('deleted')
    ) {
      throw new ForwardSourceUnavailableError();
    }
    if (errMsg.includes('403') || errMsg.includes('forbidden') || errMsg.includes('authorized')) {
      throw err;
    }
    // Otherwise fall back to authenticated download + upload
    return null;
  }
}

async function defaultDeliverToStaff(params: {
  message: ForwardableMessage;
  recipient: ForwardRecipient;
  targetDocId: string;
  actor: ForwardActorContext;
  signal?: AbortSignal;
  onProgress: (percent: number) => void;
}): Promise<{ mode: TransferMode }> {
  const { message, recipient, targetDocId, actor, signal, onProgress } = params;
  if (!actor.isOperator) {
    throw new Error('Only authorized Office PC operators can forward privately to staff users.');
  }
  if (!isValidUid(recipient.recipientUid) || recipient.recipientUid.toLowerCase() === 'all') {
    throw new Error('Selected recipient is missing a verified user ID.');
  }

  const fromPc = actor.fromPc || 'Office PC';
  const recipientUid = recipient.recipientUid;
  const recipientName = recipient.name;
  const recipientRole = recipient.recipientRole || 'Office Staff';

  if (message.contentKind === 'text') {
    onProgress(20);
    await sendOfficeReturnTextMessage({
      returnId: targetDocId,
      fromPc,
      recipientUid,
      recipientName,
      recipientRole,
      note: message.note || message.fileName,
      forwarded: true,
    });
    onProgress(100);
    return { mode: 'cloud' };
  }

  if (message.contentKind === 'voice' && message.voiceNote) {
    onProgress(20);
    await sendOfficeReturnVoiceNote({
      returnId: targetDocId,
      fromPc,
      recipientUid,
      recipientName,
      recipientRole,
      voiceNote: message.voiceNote,
      note: message.note,
      forwarded: true,
    });
    onProgress(100);
    return { mode: 'cloud' };
  }

  // Binary file -> Staff user (Private Cloud, max 50 MB)
  if (message.fileSize > BLUEPRINT_LIMITS.CLOUD_FILE_SIZE_MAX_BYTES) {
    throw new Error(
      `"${message.fileName}" exceeds the 50 MB limit for private Cloud delivery to mobile.`
    );
  }

  // Prefer zero-RAM server-side private storage copy when source is already in private storage
  const copied = await tryZeroRamServerCopy({
    message,
    targetKind: 'office-return',
    targetResourceId: targetDocId,
    targetRecipientUid: recipientUid,
    signal,
  });

  if (copied) {
    onProgress(70);
    await sendOfficeReturnFile(
      {
        returnId: targetDocId,
        file: createPlaceholderMetadataFile(message),
        fileSizeOverride: Math.max(1, message.fileSize),
        preCopiedStorage: copied,
        fromPc,
        recipientUid,
        recipientName,
        recipientRole,
        note: message.note,
        forwarded: true,
        signal,
      },
      onProgress
    );
    return { mode: 'cloud' };
  }

  // Otherwise fetch original bytes and upload independently
  onProgress(10);
  const originalFile = await materializeOriginalFile(message, signal);
  await sendOfficeReturnFile(
    {
      returnId: targetDocId,
      file: originalFile,
      fromPc,
      recipientUid,
      recipientName,
      recipientRole,
      note: message.note,
      forwarded: true,
      signal,
    },
    (pct) => onProgress(Math.min(100, Math.max(15, pct)))
  );
  return { mode: 'cloud' };
}

async function defaultDeliverToPc(params: {
  message: ForwardableMessage;
  recipient: ForwardRecipient;
  targetDocId: string;
  actor: ForwardActorContext;
  signal?: AbortSignal;
  onProgress: (percent: number, mode: TransferMode) => void;
}): Promise<{ mode: TransferMode }> {
  const { message, recipient, targetDocId, actor, signal, onProgress } = params;
  const targetPc = recipient.pcName || recipient.name;

  // -------------------------------------------------------------------------
  // PATH A: Desktop Operator -> Another Office PC (PC-to-PC Fast LAN -> WebRTC -> Cloud)
  // -------------------------------------------------------------------------
  if (actor.mode === 'desktop') {
    const fromPc = actor.fromPc || 'Office PC';
    if (fromPc.trim().toLowerCase() === targetPc.trim().toLowerCase()) {
      throw new Error('Cannot forward a message to the same Office PC.');
    }

    if (message.contentKind === 'text') {
      onProgress(20, 'cloud');
      const res = await sendPcDirectTextMessage({
        messageId: targetDocId,
        fromPc,
        toPc: targetPc,
        note: message.note || message.fileName,
        forwarded: true,
        officePcs: actor.officePcs,
        discoveredLanPcs: actor.discoveredDesktopLanPcs,
      });
      if (res.localWifiMessage) actor.onLocalPcWifiMessageSent?.(res.localWifiMessage);
      onProgress(100, res.mode);
      return { mode: res.mode };
    }

    if (message.contentKind === 'voice' && message.voiceNote) {
      onProgress(20, 'cloud');
      const res = await sendPcDirectVoiceMessage({
        messageId: targetDocId,
        fromPc,
        toPc: targetPc,
        voiceNote: message.voiceNote,
        note: message.note,
        forwarded: true,
        officePcs: actor.officePcs,
        discoveredLanPcs: actor.discoveredDesktopLanPcs,
      });
      if (res.localWifiMessage) actor.onLocalPcWifiMessageSent?.(res.localWifiMessage);
      onProgress(100, res.mode);
      return { mode: res.mode };
    }

    // Binary file from Desktop -> Office PC:
    // Priority 1: Zero-RAM disk streaming over Desktop Fast LAN when savedPath is available!
    if (message.savedPath && isDesktopPcLanAvailable()) {
      const endpoint = await resolveDesktopPeerLanEndpoint(targetPc, actor.officePcs ?? [], {
        discoveredOverride: actor.discoveredDesktopLanPcs,
      });
      if (endpoint) {
        const res = await sendPcDirectFileMessage({
          messageId: targetDocId,
          fromPc,
          toPc: targetPc,
          file: createPlaceholderMetadataFile(message),
          filePathOverride: message.savedPath,
          fileSizeOverride: Math.max(1, message.fileSize),
          note: message.note,
          forwarded: true,
          officePcs: actor.officePcs,
          discoveredLanPcs: actor.discoveredDesktopLanPcs,
          signal,
          onProgress,
        });
        if (res.localWifiMessage) actor.onLocalPcWifiMessageSent?.(res.localWifiMessage);
        return { mode: res.mode };
      }
    }

    // Priority 2: If Fast LAN isn't reachable (or no savedPath), check zero-RAM Cloud copy
    const lanEndpoint = isDesktopPcLanAvailable()
      ? await resolveDesktopPeerLanEndpoint(targetPc, actor.officePcs ?? [], {
          discoveredOverride: actor.discoveredDesktopLanPcs,
        })
      : null;

    if (!lanEndpoint) {
      const copied = await tryZeroRamServerCopy({
        message,
        targetKind: 'pc-message',
        targetResourceId: targetDocId,
        signal,
      });
      if (copied) {
        onProgress(70, 'cloud');
        const res = await sendPcDirectFileMessage({
          messageId: targetDocId,
          fromPc,
          toPc: targetPc,
          file: createPlaceholderMetadataFile(message),
          fileSizeOverride: Math.max(1, message.fileSize),
          preCopiedStorage: copied,
          note: message.note,
          forwarded: true,
          officePcs: actor.officePcs,
          discoveredLanPcs: actor.discoveredDesktopLanPcs,
          signal,
          onProgress,
        });
        return { mode: res.mode };
      }
    }

    // Priority 3: Materialize original file bytes -> sendPcDirectFileMessage (tries Fast LAN -> WebRTC -> Private Cloud)
    onProgress(10, lanEndpoint ? 'wifi' : 'cloud');
    const originalFile = await materializeOriginalFile(message, signal);
    const res = await sendPcDirectFileMessage({
      messageId: targetDocId,
      fromPc,
      toPc: targetPc,
      file: originalFile,
      note: message.note,
      forwarded: true,
      onlinePeers: (actor.onlinePeers || []) as OnlineOfficePeer[],
      mySessionId: actor.mySessionId,
      officePcs: actor.officePcs,
      discoveredLanPcs: actor.discoveredDesktopLanPcs,
      signal,
      onProgress,
    });
    if (res.localWifiMessage) actor.onLocalPcWifiMessageSent?.(res.localWifiMessage);
    return { mode: res.mode };
  }

  // -------------------------------------------------------------------------
  // PATH B: Mobile Staff User -> Office PC (Android Fast LAN -> WebRTC -> Private Cloud)
  // -------------------------------------------------------------------------
  const senderName = actor.senderName || 'Staff';
  const senderRole = actor.senderRole || 'Office Staff';
  const senderAvatar = actor.senderAvatar || '';
  const taskTag = actor.taskTag || 'Save';

  if (message.contentKind === 'text') {
    onProgress(20, 'cloud');
    const res = await sendTextMessageTransfer({
      transferId: targetDocId,
      note: message.note || message.fileName,
      senderUid: actor.senderUid,
      senderRole,
      senderName,
      senderAvatar,
      targetPc,
      taskTag,
      forwarded: true,
      knownPeers: (actor.onlinePeers || []) as OnlineOfficePeer[],
      preconnector: actor.mobilePreconnector,
    });
    actor.onLocalMobileForwarded?.({
      transferId: res.transferId,
      fileName: message.note || message.fileName,
      fileExt: 'txt',
      mimeType: 'text/plain',
      fileSize: 0,
      note: message.note || message.fileName,
      taskTag,
      targetPc,
      transferMode: res.mode,
      isTextOnly: true,
      isVoiceOnly: false,
      forwarded: true,
    });
    onProgress(100, res.mode);
    return { mode: res.mode };
  }

  if (message.contentKind === 'voice' && message.voiceNote) {
    onProgress(20, 'cloud');
    const res = await sendVoiceNoteTransfer({
      transferId: targetDocId,
      voiceNote: message.voiceNote,
      note: message.note,
      senderUid: actor.senderUid,
      senderRole,
      senderName,
      senderAvatar,
      targetPc,
      taskTag,
      forwarded: true,
      knownPeers: (actor.onlinePeers || []) as OnlineOfficePeer[],
      preconnector: actor.mobilePreconnector,
    });
    actor.onLocalMobileForwarded?.({
      transferId: res.transferId,
      fileName: message.fileName,
      fileExt: message.fileExt || 'webm',
      mimeType: message.voiceNote.mimeType || 'audio/webm',
      fileSize: 0,
      note: message.note,
      taskTag,
      targetPc,
      transferMode: res.mode,
      isTextOnly: false,
      isVoiceOnly: true,
      forwarded: true,
      voiceNoteData: message.voiceNote.data,
      voiceNoteMimeType: message.voiceNote.mimeType,
      voiceNoteDurationSec: message.voiceNote.durationSec,
    });
    onProgress(100, res.mode);
    return { mode: res.mode };
  }

  // Mobile binary file forward:
  // 1. Check Fast LAN availability first if on Android Native App
  let lanPc: DiscoveredLanPc | null = null;
  if (isAndroidNativeApp()) {
    const lanMatches = await resolveMatchingLanPcsAsync(
      targetPc,
      (actor.officePcs || []) as OfficePc[],
      {
        discoveredOverride:
          actor.discoveredMobileLanPcs && actor.discoveredMobileLanPcs.length > 0
            ? actor.discoveredMobileLanPcs
            : discoverLanPcs(),
      }
    );
    lanPc = lanMatches[0] ?? null;
  }

  if (lanPc) {
    try {
      onProgress(10, 'wifi');
      const originalFile = await materializeOriginalFile(message, signal);
      const verifiedForwardUid = sanitizeUid(auth.currentUser?.uid) || sanitizeUid(actor.senderUid);
      if (verifiedForwardUid) {
        void writeSentReceiptBestEffort({
          transferId: targetDocId,
          senderUid: verifiedForwardUid,
          senderDeviceId: getOrCreateSenderDeviceId(),
          senderRole,
          displayLabel: message.fileName,
          taskTag,
          targetPc,
          mode: 'wifi',
        });
      }
      await uploadFileToLanPc(
        lanPc,
        originalFile,
        {
          senderUid: verifiedForwardUid || undefined,
          senderName,
          senderRole,
          fileName: message.fileName,
          mimeType: message.mimeType,
          fileSize: originalFile.size,
          taskTag,
          note: message.note,
          targetPc,
          transferId: targetDocId,
          forwarded: true,
        },
        {
          signal,
          onProgress: (pct) => onProgress(pct, 'wifi'),
        }
      );
      actor.onLocalMobileForwarded?.({
        transferId: targetDocId,
        fileName: message.fileName,
        fileExt: message.fileExt,
        mimeType: message.mimeType,
        fileSize: originalFile.size,
        note: message.note,
        taskTag,
        targetPc,
        transferMode: 'wifi',
        isTextOnly: false,
        isVoiceOnly: false,
        forwarded: true,
      });
      onProgress(100, 'wifi');
      return { mode: 'wifi' };
    } catch (err) {
      if (isTransferCanceledError(err) || err instanceof ForwardSourceUnavailableError) {
        throw err;
      }
      // Fall through to Cloud / WebRTC
    }
  }

  // 2. Zero-RAM server-side private storage copy when source is already in private Cloud
  const copied = await tryZeroRamServerCopy({
    message,
    targetKind: 'transfer',
    targetResourceId: targetDocId,
    signal,
  });

  if (copied) {
    onProgress(70, 'cloud');
    const res = await sendFileTransfer(
      {
        transferId: targetDocId,
        file: createPlaceholderMetadataFile(message),
        fileSizeOverride: Math.max(1, message.fileSize),
        preCopiedStorage: copied,
        senderUid: actor.senderUid,
        senderRole,
        senderName,
        senderAvatar,
        targetPc,
        taskTag,
        note: message.note,
        forwarded: true,
        signal,
      },
      (prog) => onProgress(prog.percent, prog.mode)
    );
    actor.onLocalMobileForwarded?.({
      transferId: res.transferId,
      fileName: message.fileName,
      fileExt: message.fileExt,
      mimeType: message.mimeType,
      fileSize: Math.max(1, message.fileSize),
      note: message.note,
      taskTag,
      targetPc,
      transferMode: res.mode,
      isTextOnly: false,
      isVoiceOnly: false,
      forwarded: true,
      storagePath: res.storagePath,
      storageAccess: res.storageAccess,
    });
    return { mode: res.mode };
  }

  // 3. Fallback: materialize original bytes & send via WebRTC/Private Cloud
  onProgress(10, 'cloud');
  const originalFile = await materializeOriginalFile(message, signal);
  const res = await sendFileTransfer(
    {
      transferId: targetDocId,
      file: originalFile,
      senderUid: actor.senderUid,
      senderRole,
      senderName,
      senderAvatar,
      targetPc,
      taskTag,
      note: message.note,
      forwarded: true,
      knownPeers: (actor.onlinePeers || []) as OnlineOfficePeer[],
      preconnector: actor.mobilePreconnector,
      signal,
    },
    (prog) => onProgress(prog.percent, prog.mode)
  );
  actor.onLocalMobileForwarded?.({
    transferId: res.transferId,
    fileName: message.fileName,
    fileExt: message.fileExt,
    mimeType: message.mimeType,
    fileSize: originalFile.size,
    note: message.note,
    taskTag,
    targetPc,
    transferMode: res.mode,
    isTextOnly: false,
    isVoiceOnly: false,
    forwarded: true,
    storagePath: res.storagePath,
    storageAccess: res.storageAccess,
  });
  return { mode: res.mode };
}

async function defaultDeliverAdditionalNote(params: {
  note: string;
  recipient: ForwardRecipient;
  targetDocId: string;
  actor: ForwardActorContext;
}): Promise<{ mode: TransferMode }> {
  const { note, recipient, targetDocId, actor } = params;
  if (recipient.kind === 'staff') {
    if (!actor.isOperator || !isValidUid(recipient.recipientUid)) {
      throw new Error('Unauthorized recipient.');
    }
    await sendOfficeReturnTextMessage({
      returnId: targetDocId,
      fromPc: actor.fromPc || 'Office PC',
      recipientUid: recipient.recipientUid,
      recipientName: recipient.name,
      recipientRole: recipient.recipientRole || 'Office Staff',
      note,
      forwarded: false,
    });
    return { mode: 'cloud' };
  }

  const targetPc = recipient.pcName || recipient.name;
  if (actor.mode === 'desktop') {
    const res = await sendPcDirectTextMessage({
      messageId: targetDocId,
      fromPc: actor.fromPc || 'Office PC',
      toPc: targetPc,
      note,
      forwarded: false,
      officePcs: actor.officePcs,
      discoveredLanPcs: actor.discoveredDesktopLanPcs,
    });
    if (res.localWifiMessage) actor.onLocalPcWifiMessageSent?.(res.localWifiMessage);
    return { mode: res.mode };
  }

  const res = await sendTextMessageTransfer({
    transferId: targetDocId,
    note,
    senderUid: actor.senderUid,
    senderRole: actor.senderRole || 'Office Staff',
    senderName: actor.senderName || 'Staff',
    senderAvatar: actor.senderAvatar || '',
    targetPc,
    taskTag: actor.taskTag || 'Save',
    forwarded: false,
    knownPeers: (actor.onlinePeers || []) as OnlineOfficePeer[],
    preconnector: actor.mobilePreconnector,
  });
  actor.onLocalMobileForwarded?.({
    transferId: res.transferId,
    fileName: note,
    fileExt: 'txt',
    mimeType: 'text/plain',
    fileSize: 0,
    note,
    taskTag: actor.taskTag || 'Save',
    targetPc,
    transferMode: res.mode,
    isTextOnly: true,
    isVoiceOnly: false,
    forwarded: false,
  });
  return { mode: res.mode };
}

/**
 * Deduplicates messages & recipients, creates independent delivery tasks per (message, recipient),
 * preserves completed keys across retries (preventing duplicate forwarding), supports cancellation,
 * and reports live progress & per-item errors.
 */
export async function runForwardBatch(params: {
  messages: readonly ForwardableMessage[];
  recipients: readonly ForwardRecipient[];
  additionalNote?: string;
  actor: ForwardActorContext;
  /** Keys already delivered in an earlier attempt (skipped on retry to prevent duplicates) */
  alreadyCompletedKeys?: ReadonlySet<string>;
  /** Stable targetDocId map across retries */
  stableDocIds?: Map<string, string>;
  signal?: AbortSignal;
  onProgress?: (snapshot: ForwardBatchProgress) => void;
  adapters?: ForwardTransportAdapters;
}): Promise<ForwardBatchResult> {
  const deliverStaff = params.adapters?.deliverToStaff ?? defaultDeliverToStaff;
  const deliverPc = params.adapters?.deliverToPc ?? defaultDeliverToPc;
  const deliverNote = params.adapters?.deliverAdditionalNote ?? defaultDeliverAdditionalNote;

  // Deduplicate selected messages & recipients while preserving order
  const uniqueMessages: ForwardableMessage[] = [];
  const seenMsgIds = new Set<string>();
  for (const m of params.messages) {
    if (!m?.id || seenMsgIds.has(m.id)) continue;
    seenMsgIds.add(m.id);
    uniqueMessages.push(m);
  }

  const uniqueRecipients: ForwardRecipient[] = [];
  const seenRecipIds = new Set<string>();
  for (const r of params.recipients) {
    if (!r?.id || seenRecipIds.has(r.id)) continue;
    // Block non-operators from ever targeting staff recipients
    if (r.kind === 'staff' && !params.actor.isOperator) continue;
    if (r.kind === 'staff' && (!isValidUid(r.recipientUid) || r.recipientUid.toLowerCase() === 'all')) {
      continue;
    }
    seenRecipIds.add(r.id);
    uniqueRecipients.push(r);
  }

  const cleanAdditionalNote = sanitizeNote(params.additionalNote || '');
  const completedKeys = new Set<string>(params.alreadyCompletedKeys ?? []);
  const stableDocIds = params.stableDocIds ?? new Map<string, string>();

  const taskDefs: Array<{
    state: ForwardTaskState;
    message?: ForwardableMessage;
    recipient: ForwardRecipient;
  }> = [];

  for (const recipient of uniqueRecipients) {
    for (const message of uniqueMessages) {
      const taskKey = `${message.id}::${recipient.id}`;
      let targetDocId = stableDocIds.get(taskKey);
      if (!targetDocId) {
        targetDocId = params.actor.mode === 'mobile'
          ? taskTransferId(generateTransferDocId(), params.actor.taskTag)
          : generateTransferDocId();
        stableDocIds.set(taskKey, targetDocId);
      }
      const alreadyDone = completedKeys.has(taskKey);
      const messageLabel =
        message.contentKind === 'text'
          ? (message.note || message.fileName).slice(0, 40)
          : message.contentKind === 'voice'
            ? 'Voice note'
            : message.fileName;

      taskDefs.push({
        message,
        recipient,
        state: {
          taskKey,
          targetDocId,
          messageId: message.id,
          messageLabel,
          recipientId: recipient.id,
          recipientName: recipient.disambiguationTag
            ? `${recipient.name} ${recipient.disambiguationTag}`
            : recipient.name,
          status: alreadyDone ? 'done' : 'pending',
          percent: alreadyDone ? 100 : 0,
        },
      });
    }

    if (cleanAdditionalNote) {
      const noteTaskKey = `__note__::${recipient.id}`;
      let targetDocId = stableDocIds.get(noteTaskKey);
      if (!targetDocId) {
        targetDocId = params.actor.mode === 'mobile'
          ? taskTransferId(generateTransferDocId(), params.actor.taskTag)
          : generateTransferDocId();
        stableDocIds.set(noteTaskKey, targetDocId);
      }
      const alreadyDone = completedKeys.has(noteTaskKey);
      taskDefs.push({
        recipient,
        state: {
          taskKey: noteTaskKey,
          targetDocId,
          messageId: '__note__',
          messageLabel: 'Additional message',
          recipientId: recipient.id,
          recipientName: recipient.disambiguationTag
            ? `${recipient.name} ${recipient.disambiguationTag}`
            : recipient.name,
          isAdditionalNote: true,
          status: alreadyDone ? 'done' : 'pending',
          percent: alreadyDone ? 100 : 0,
        },
      });
    }
  }

  const emitProgress = (currentLabel: string) => {
    const tasks = taskDefs.map((t) => ({ ...t.state }));
    const totalTasks = tasks.length;
    const completedTasks = tasks.filter((t) => t.status === 'done').length;
    const failedTasks = tasks.filter((t) => t.status === 'failed').length;
    const canceledTasks = tasks.filter((t) => t.status === 'canceled').length;
    const sumPct = tasks.reduce((acc, t) => acc + (t.status === 'done' ? 100 : t.percent), 0);
    const percent = totalTasks > 0 ? Math.min(100, Math.round(sumPct / totalTasks)) : 100;
    params.onProgress?.({
      totalTasks,
      completedTasks,
      failedTasks,
      canceledTasks,
      percent,
      currentLabel,
      tasks,
    });
  };

  emitProgress('Preparing forward...');

  let canceled = false;

  for (const def of taskDefs) {
    if (def.state.status === 'done') continue;

    if (params.signal?.aborted) {
      canceled = true;
      def.state.status = 'canceled';
      continue;
    }

    def.state.status = 'sending';
    def.state.error = undefined;
    def.state.percent = 5;
    emitProgress(`Forwarding "${def.state.messageLabel}" to ${def.state.recipientName}...`);

    try {
      if (def.state.isAdditionalNote) {
        const res = await deliverNote({
          note: cleanAdditionalNote,
          recipient: def.recipient,
          targetDocId: def.state.targetDocId,
          actor: params.actor,
          signal: params.signal,
        });
        def.state.mode = res.mode;
      } else if (def.message && def.recipient.kind === 'staff') {
        const res = await deliverStaff({
          message: def.message,
          recipient: def.recipient,
          targetDocId: def.state.targetDocId,
          actor: params.actor,
          signal: params.signal,
          onProgress: (pct) => {
            def.state.percent = Math.max(0, Math.min(99, Math.round(pct)));
            emitProgress(`Forwarding "${def.state.messageLabel}" to ${def.state.recipientName}...`);
          },
        });
        def.state.mode = res.mode;
      } else if (def.message && def.recipient.kind === 'pc') {
        const res = await deliverPc({
          message: def.message,
          recipient: def.recipient,
          targetDocId: def.state.targetDocId,
          actor: params.actor,
          signal: params.signal,
          onProgress: (pct, mode) => {
            def.state.percent = Math.max(0, Math.min(99, Math.round(pct)));
            def.state.mode = mode;
            emitProgress(`Forwarding "${def.state.messageLabel}" to ${def.state.recipientName}...`);
          },
        });
        def.state.mode = res.mode;
      }

      def.state.status = 'done';
      def.state.percent = 100;
      completedKeys.add(def.state.taskKey);
      emitProgress(`Forwarded to ${def.state.recipientName}`);
    } catch (err) {
      if (isTransferCanceledError(err) || params.signal?.aborted) {
        canceled = true;
        def.state.status = 'canceled';
        def.state.percent = 0;
        emitProgress('Forwarding canceled');
        continue;
      }

      def.state.status = 'failed';
      def.state.percent = 0;
      def.state.error =
        err instanceof ForwardSourceUnavailableError
          ? err.message
          : getFriendlyErrorMessage(err);
      emitProgress(`Failed: ${def.state.messageLabel}`);
    }
  }

  const finalTasks = taskDefs.map((t) => ({ ...t.state }));
  const failedTasks = finalTasks.filter((t) => t.status === 'failed');
  emitProgress(
    canceled
      ? 'Forwarding canceled'
      : failedTasks.length > 0
        ? `${failedTasks.length} item${failedTasks.length === 1 ? '' : 's'} failed`
        : 'Forwarded'
  );

  return {
    completedKeys,
    failedTasks,
    canceled,
    tasks: finalTasks,
  };
}
