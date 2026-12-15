import type { TimelineEntry } from '../components/MobileChatTimeline';
import type {
  LocalSentItem,
  OfficePc,
  OfficeReturn,
  SentReceipt,
  TargetPc,
  TaskTag,
  TransferMode,
} from '../types';
import {
  matchesDestinationPcIdentity,
  normalizeDestinationPcKey,
  resolveStableDestinationPcId,
} from './sitedropIdentity';
import { sanitizeUid } from './validation';

export { normalizeDestinationPcKey };

export interface MobilePendingOutgoingInput {
  tempId: string;
  /** Optional stable transfer ID once allocated so in-flight rows never double-render with confirmed records. */
  transferId?: string;
  createdAtMs: number;
  fileName: string;
  fileExt: string;
  fileSize: number;
  note: string;
  taskTag: TaskTag;
  targetPc: TargetPc;
  targetPcId?: string;
  transferMode: TransferMode;
  previewUrl: string | null;
  percent: number;
}

/**
 * Returns true if a message's destination/source PC belongs to the active PC conversation.
 * Legacy records without a recorded PC name remain visible so historical items are never hidden.
 */
export function matchesDestinationPc(
  itemPc: string | undefined | null,
  activeTargetPc: string,
  options?: {
    itemPcId?: string | null;
    activeTargetPcId?: string | null;
    officePcs?: readonly Pick<OfficePc, 'id' | 'name'>[];
  }
): boolean {
  return matchesDestinationPcIdentity({
    itemPcName: itemPc,
    itemPcId: options?.itemPcId,
    activePcName: activeTargetPc,
    activePcId: options?.activeTargetPcId,
    officePcs: options?.officePcs,
  });
}

/**
 * Keeps the user's selected destination PC stable across Wi-Fi <-> Cellular network transitions
 * and Office PC renames.
 * - Never resets a valid selected PC just because LAN UDP broadcasts cleared on cellular.
 * - Resolves by stable `targetPcId` first when available (so renaming a PC preserves the chat).
 * - Canonicalizes casing when a case-insensitive match exists in `targetPcOptions`.
 * - Falls back to the first available PC ONLY when the current value is empty or "All PCs".
 */
export function resolveStableTargetPc(params: {
  currentTargetPc: TargetPc;
  currentTargetPcId?: string;
  officePcs?: readonly Pick<OfficePc, 'id' | 'name'>[];
  targetPcOptions: readonly TargetPc[];
}): TargetPc {
  const { currentTargetPc, currentTargetPcId, officePcs, targetPcOptions } = params;

  if (currentTargetPcId && officePcs && officePcs.length > 0) {
    const matchedById = officePcs.find((pc) => pc.id === currentTargetPcId);
    if (matchedById?.name) {
      return matchedById.name;
    }
  }

  const cleanCurrent =
    typeof currentTargetPc === 'string' ? currentTargetPc.replace(/\s+/g, ' ').trim() : '';
  const isInvalidOrBroadcast = !cleanCurrent || cleanCurrent.toLowerCase() === 'all pcs';

  if (isInvalidOrBroadcast) {
    return targetPcOptions[0] || '';
  }

  if (targetPcOptions.length === 0) {
    return cleanCurrent;
  }

  const exact = targetPcOptions.find((name) => name === cleanCurrent);
  if (exact) return exact;

  const caseMatch = targetPcOptions.find(
    (name) => normalizeDestinationPcKey(name) === normalizeDestinationPcKey(cleanCurrent)
  );
  if (caseMatch) return caseMatch;

  // Preserve the user's chosen destination PC across Wi-Fi <-> Cellular switches even if
  // LAN broadcast entries were cleared or Firestore office_pcs is still hydrating.
  return cleanCurrent;
}

/**
 * Builds ONE persistent chronological conversation timeline per verified Firebase UID
 * and stable destination PC ID, completely independent of network mode (Wi-Fi/LAN/WebRTC vs Cloud).
 */
export function buildMobileConversationTimeline(params: {
  targetPc: TargetPc;
  targetPcId?: string;
  officePcs?: readonly Pick<OfficePc, 'id' | 'name'>[];
  currentUserUid?: string;
  localSentItems: readonly LocalSentItem[];
  sentReceipts: readonly SentReceipt[];
  pendingOutgoing: readonly MobilePendingOutgoingInput[];
  sessionPreviewUrls: Readonly<Record<string, string>>;
  officeReturns: readonly OfficeReturn[];
  hiddenIds: ReadonlySet<string>;
  firstJoinedAt: number;
}): TimelineEntry[] {
  const {
    targetPc,
    targetPcId,
    officePcs,
    currentUserUid,
    localSentItems,
    sentReceipts,
    pendingOutgoing,
    sessionPreviewUrls,
    officeReturns,
    hiddenIds,
    firstJoinedAt,
  } = params;

  const cleanCurrentUid = sanitizeUid(currentUserUid);
  const resolvedActivePcId = resolveStableDestinationPcId(targetPc, officePcs, targetPcId);

  const localById = new Map<string, LocalSentItem>();
  for (const item of localSentItems) {
    if (!item?.id) continue;
    const itemUid = sanitizeUid(item.senderUid);
    if (cleanCurrentUid && itemUid && itemUid !== cleanCurrentUid) continue;
    localById.set(item.id, item);
  }

  const receiptById = new Map<string, SentReceipt>();
  for (const r of sentReceipts) {
    const id = r.transferId || r.id;
    if (!id) continue;
    const receiptUid = sanitizeUid(r.senderUid);
    if (cleanCurrentUid && receiptUid && receiptUid !== cleanCurrentUid) continue;
    receiptById.set(id, r);
  }

  const allSentIds = new Set<string>([...localById.keys(), ...receiptById.keys()]);

  const entries: TimelineEntry[] = [];

  for (const id of allSentIds) {
    if (hiddenIds.has(id)) continue;
    const local = localById.get(id);
    const receipt = receiptById.get(id);
    const resolvedTargetPc = local?.targetPc || receipt?.targetPc || '';

    if (
      !matchesDestinationPc(resolvedTargetPc, targetPc, {
        itemPcId: local?.targetPcId,
        activeTargetPcId: resolvedActivePcId,
        officePcs,
      })
    ) {
      continue;
    }

    const createdAtMs =
      local?.createdAtMs ?? (receipt?.createdAt ? receipt.createdAt.toMillis() : Date.now());
    const fileName = local?.fileName || receipt?.fileName || 'Item';
    const fileExt =
      local?.fileExt ||
      (fileName.includes('.') ? fileName.split('.').pop()?.toLowerCase() || 'txt' : 'txt');

    entries.push({
      kind: 'outgoing',
      id,
      createdAtMs,
      fileName,
      fileExt,
      mimeType: local?.mimeType,
      fileSize: local?.fileSize ?? 0,
      note: local?.note ?? '',
      taskTag: local?.taskTag ?? receipt?.taskTag ?? 'Print',
      targetPc: resolvedTargetPc || targetPc,
      transferMode: local?.transferMode ?? receipt?.transferMode ?? 'cloud',
      status: receipt?.status ?? 'pending',
      pcReply: receipt?.pcReply ?? '',
      isTextOnly: local?.isTextOnly ?? (!local && !fileName.includes('.')),
      isVoiceOnly: local?.isVoiceOnly ?? false,
      fileUrl: local?.fileUrl,
      storagePath: local?.storagePath,
      storageAccess: local?.storageAccess,
      forwarded: local?.forwarded === true ? true : undefined,
      imageThumbDataUrl: local?.imageThumbDataUrl ?? sessionPreviewUrls[id],
      voiceNoteData: local?.voiceNoteData,
      voiceNoteMimeType: local?.voiceNoteMimeType,
      voiceNoteDurationSec: local?.voiceNoteDurationSec,
    });
  }

  const seenPendingIds = new Set<string>();
  for (const pending of pendingOutgoing) {
    const dedupeId = pending.transferId || pending.tempId;
    if (allSentIds.has(dedupeId) || allSentIds.has(pending.tempId) || seenPendingIds.has(dedupeId)) {
      continue;
    }
    if (
      !matchesDestinationPc(pending.targetPc, targetPc, {
        itemPcId: pending.targetPcId,
        activeTargetPcId: resolvedActivePcId,
        officePcs,
      })
    ) {
      continue;
    }
    seenPendingIds.add(dedupeId);
    entries.push({
      kind: 'outgoing',
      id: pending.tempId,
      createdAtMs: pending.createdAtMs,
      fileName: pending.fileName,
      fileExt: pending.fileExt,
      fileSize: pending.fileSize,
      note: pending.note,
      taskTag: pending.taskTag,
      targetPc: pending.targetPc,
      transferMode: pending.transferMode,
      status: 'pending',
      pcReply: '',
      isTextOnly: false,
      isVoiceOnly: false,
      isSending: true,
      sendingPercent: pending.percent,
      imageThumbDataUrl: pending.previewUrl ?? undefined,
    });
  }

  const seenReturnIds = new Set<string>();
  for (const ret of officeReturns) {
    if (!ret?.id || seenReturnIds.has(ret.id)) continue;
    seenReturnIds.add(ret.id);

    const retRecipientUid = sanitizeUid(ret.recipientUid);
    if (cleanCurrentUid && retRecipientUid && retRecipientUid !== cleanCurrentUid) {
      continue;
    }

    const retKey = `ret_${ret.id}`;
    if (hiddenIds.has(retKey)) continue;
    if (
      !matchesDestinationPc(ret.fromPc, targetPc, {
        itemPcId: ret.fromPcId,
        activeTargetPcId: resolvedActivePcId,
        officePcs,
      })
    ) {
      continue;
    }
    // Strictly ignore incoming Office-to-Mobile replies/messages older than firstJoinedAt
    const retCreatedMs = ret.createdAt ? ret.createdAt.toMillis() : null;
    if (retCreatedMs === null || retCreatedMs < firstJoinedAt) {
      continue;
    }
    entries.push({
      kind: 'incoming',
      id: retKey,
      createdAtMs: retCreatedMs,
      item: ret,
    });
  }

  entries.sort((a, b) => a.createdAtMs - b.createdAtMs);
  return entries;
}
