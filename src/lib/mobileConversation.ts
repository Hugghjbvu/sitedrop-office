import type { TimelineEntry } from '../components/MobileChatTimeline';
import type { LocalSentItem, OfficeReturn, SentReceipt, TargetPc, TaskTag, TransferMode } from '../types';

export interface MobilePendingOutgoingInput {
  tempId: string;
  createdAtMs: number;
  fileName: string;
  fileExt: string;
  fileSize: number;
  note: string;
  taskTag: TaskTag;
  targetPc: TargetPc;
  transferMode: TransferMode;
  previewUrl: string | null;
  percent: number;
}

/**
 * Normalizes an Office PC destination name so casing or extra spacing differences
 * between LAN UDP discovery and Firestore `office_pcs` never split a conversation.
 */
export function normalizeDestinationPcKey(pcName: string | undefined | null): string {
  if (typeof pcName !== 'string') return '';
  return pcName.replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * Returns true if a message's destination/source PC belongs to the active PC conversation.
 * Legacy records without a recorded PC name remain visible so historical items are never hidden.
 */
export function matchesDestinationPc(
  itemPc: string | undefined | null,
  activeTargetPc: string
): boolean {
  const activeKey = normalizeDestinationPcKey(activeTargetPc);
  if (!activeKey) return true;
  const itemKey = normalizeDestinationPcKey(itemPc);
  if (!itemKey) return true;
  return itemKey === activeKey;
}

/**
 * Keeps the user's selected destination PC stable across Wi-Fi <-> Cellular network transitions.
 * - Never resets a valid selected PC just because LAN UDP broadcasts cleared on cellular.
 * - Canonicalizes casing when a case-insensitive match exists in `targetPcOptions`.
 * - Falls back to the first available PC ONLY when the current value is empty or "All PCs".
 */
export function resolveStableTargetPc(params: {
  currentTargetPc: TargetPc;
  targetPcOptions: readonly TargetPc[];
}): TargetPc {
  const { currentTargetPc, targetPcOptions } = params;
  const cleanCurrent = typeof currentTargetPc === 'string' ? currentTargetPc.replace(/\s+/g, ' ').trim() : '';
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
 * and destination PC, completely independent of network mode (Wi-Fi vs Mobile Data / Cloud).
 */
export function buildMobileConversationTimeline(params: {
  targetPc: TargetPc;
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
    localSentItems,
    sentReceipts,
    pendingOutgoing,
    sessionPreviewUrls,
    officeReturns,
    hiddenIds,
    firstJoinedAt,
  } = params;

  const localById = new Map(localSentItems.map((item) => [item.id, item]));
  const receiptById = new Map(sentReceipts.map((r) => [r.transferId || r.id, r]));
  const allSentIds = new Set<string>([...localById.keys(), ...receiptById.keys()]);

  const entries: TimelineEntry[] = [];

  for (const id of allSentIds) {
    if (hiddenIds.has(id)) continue;
    const local = localById.get(id);
    const receipt = receiptById.get(id);
    const resolvedTargetPc = local?.targetPc || receipt?.targetPc || '';

    if (!matchesDestinationPc(resolvedTargetPc, targetPc)) {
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

  for (const pending of pendingOutgoing) {
    if (!matchesDestinationPc(pending.targetPc, targetPc)) continue;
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

  for (const ret of officeReturns) {
    const retKey = `ret_${ret.id}`;
    if (hiddenIds.has(retKey)) continue;
    if (!matchesDestinationPc(ret.fromPc, targetPc)) continue;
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
