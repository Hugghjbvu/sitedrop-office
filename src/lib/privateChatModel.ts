import type { FileTransfer, OfficeReturn, SenderRole, StaffProfile } from '../types';
import {
  buildCanonicalConversationId,
  formatSiteDropDisplayId,
  sanitizeDestinationPcId,
} from './sitedropIdentity';
import { resolveStaffAvatar } from './staffProfilesStore';
import { isTextOnlyTransfer, isValidUid, isVoiceOnlyTransfer, sanitizeUid } from './validation';

export interface StaffDirectoryEntry {
  /** Strictly `uid:${uid}` */
  key: string;
  /** Verified persistent Firebase UID */
  uid: string;
  /** Permanent, deterministic, human-readable display-only SiteDrop ID (e.g. `SD-7K4M-9P2X`). */
  siteDropId: string;
  displayName: string;
  senderName: string;
  role: SenderRole;
  avatar: string;
  /** Short unique tag shown ONLY when 2+ registered users share the exact same displayName. */
  disambiguationTag?: string;
}

export interface PrivateStaffThread {
  /** Strictly `uid:${uid}` for authenticated private users, `pending:...` for new unverified LAN transfers awaiting receipt verification, or `legacy:...` for pre-upgrade archived history. */
  key: string;
  /** Canonical one-user-one-chat identity (`conv:${uid}::${destinationPcId}`) when verified and destination PC is known. */
  conversationId?: string;
  /** Stable destination Office PC ID (`office_pcs/{id}`) associated with this thread view. */
  destinationPcId?: string;
  /** Verified persistent Firebase UID for private one-to-one delivery (undefined for pending/legacy threads). */
  recipientUid?: string;
  /** Permanent, deterministic, display-only SiteDrop ID derived from `recipientUid`. */
  siteDropId?: string;
  /** True ONLY for historical pre-upgrade archived records that lack a verified Firebase UID. */
  isLegacy: boolean;
  /** True for newly received unverified LAN transfers awaiting server-confirmed receipt verification (NOT archived). */
  isPendingVerification?: boolean;
  senderRole: SenderRole;
  senderName: string;
  /** Base display name (e.g. "Subhan Ali"). */
  displayName: string;
  /** Short unique tag shown ONLY when 2+ authenticated users share the exact same displayName. */
  disambiguationTag?: string;
  senderAvatar: string;
  transfers: FileTransfer[];
  returns: OfficeReturn[];
  pendingCount: number;
  urgentPendingCount: number;
  /** Actual latest message/file/reply timestamp in ms (never profile.updatedAt). */
  latestMs: number;
  lastPreview: string;
}

export interface PrivateSendDestination {
  canSend: boolean;
  recipientUid: string | null;
  recipientName: string;
  recipientRole: SenderRole;
  /** Shown in drag-and-drop overlay and attachment tray (e.g. "Send privately to Subhan Ali"). */
  destinationLabel: string;
  /** Non-empty explanation when sending is intentionally blocked (missing or ambiguous recipient). */
  blockedReason: string | null;
}

function isUrgentTransferItem(item: FileTransfer): boolean {
  return item.note.toLowerCase().includes('urgent');
}

export function getPrivatePreviewSummary(item: FileTransfer): string {
  if (isTextOnlyTransfer(item)) return item.note || item.fileName;
  if (isVoiceOnlyTransfer(item)) return 'Voice note';
  return item.fileName;
}

export function getReturnPreviewSummary(ret: OfficeReturn): string {
  if (isTextOnlyTransfer(ret)) return ret.note || ret.fileName;
  if (isVoiceOnlyTransfer(ret)) return 'Voice note';
  return ret.fileName;
}

export function isPendingVerificationTransfer(
  item: Pick<FileTransfer, 'senderUid' | 'identityVerificationState'>
): boolean {
  return !isValidUid(item.senderUid) && item.identityVerificationState === 'pending';
}

export function getPrivateTransferThreadKey(
  item: Pick<FileTransfer, 'senderUid' | 'senderRole' | 'senderName' | 'identityVerificationState'>
): string {
  if (isValidUid(item.senderUid)) {
    return `uid:${item.senderUid.trim()}`;
  }
  const cleanName = item.senderName.trim().toLowerCase().replace(/\s+/g, ' ');
  if (isPendingVerificationTransfer(item)) {
    return cleanName ? `pending:${item.senderRole}:${cleanName}` : `pending:${item.senderRole}`;
  }
  return cleanName ? `legacy:${item.senderRole}:${cleanName}` : `legacy:${item.senderRole}`;
}

export function getPrivateReturnThreadKey(
  ret: Pick<OfficeReturn, 'recipientUid' | 'recipientRole'>
): string {
  if (isValidUid(ret.recipientUid)) {
    return `uid:${ret.recipientUid.trim()}`;
  }
  return `legacy:role:${ret.recipientRole}`;
}

/**
 * Builds the registered staff directory used by New Chat, Forwarding, and recipient selection.
 * Strictly separated from active conversations so creating an account NEVER creates an empty chat.
 */
export function buildStaffDirectory(params: {
  staffProfiles: readonly StaffProfile[];
  staffAvatarsByUid: Readonly<Record<string, string>>;
}): StaffDirectoryEntry[] {
  const byUid = new Map<string, StaffDirectoryEntry>();

  for (const prof of params.staffProfiles) {
    const uid = sanitizeUid(prof.uid);
    if (!uid) continue;
    const senderName = prof.name.trim();
    const displayName = senderName || prof.role;
    byUid.set(uid, {
      key: `uid:${uid}`,
      uid,
      siteDropId: formatSiteDropDisplayId(uid),
      displayName,
      senderName,
      role: prof.role,
      avatar: resolveStaffAvatar(uid, params.staffAvatarsByUid, prof.avatar),
    });
  }

  const entries = Array.from(byUid.values());
  const nameCounts = new Map<string, number>();
  for (const entry of entries) {
    const norm = entry.displayName.trim().toLowerCase();
    nameCounts.set(norm, (nameCounts.get(norm) ?? 0) + 1);
  }
  for (const entry of entries) {
    const norm = entry.displayName.trim().toLowerCase();
    if ((nameCounts.get(norm) ?? 0) > 1) {
      entry.disambiguationTag = `#${entry.uid.slice(-4).toUpperCase()}`;
    }
  }

  entries.sort((a, b) => {
    const cmp = a.displayName.localeCompare(b.displayName);
    if (cmp !== 0) return cmp;
    return a.uid.localeCompare(b.uid);
  });

  return entries;
}

/**
 * Creates a transient, unsaved compose thread when an operator picks a registered user
 * from New Chat. Not listed in the sidebar until an actual message/file/voice note exists.
 */
export function createDraftPrivateThread(
  entry: StaffDirectoryEntry,
  destinationPcId?: string
): PrivateStaffThread {
  const cleanPcId = sanitizeDestinationPcId(destinationPcId) || undefined;
  const conversationId =
    cleanPcId ? buildCanonicalConversationId(entry.uid, cleanPcId) || undefined : undefined;
  return {
    key: entry.key,
    conversationId,
    destinationPcId: cleanPcId,
    recipientUid: entry.uid,
    siteDropId: entry.siteDropId || formatSiteDropDisplayId(entry.uid),
    isLegacy: false,
    isPendingVerification: false,
    senderRole: entry.role,
    senderName: entry.senderName,
    displayName: entry.displayName,
    disambiguationTag: entry.disambiguationTag,
    senderAvatar: entry.avatar,
    transfers: [],
    returns: [],
    pendingCount: 0,
    urgentPendingCount: 0,
    latestMs: 0,
    lastPreview: '',
  };
}

/**
 * Builds active per-UID staff conversations AND keeps newly received unverified LAN transfers
 * in a temporary pending-verification state while preserving historical legacy archives.
 *
 * Guarantees:
 * - Creating an account NEVER creates a visible chat (only actual transfers, messages,
 *   voice notes, or office replies create a conversation).
 * - Never uses `profile.updatedAt` as message time; sorts strictly by actual latest message time.
 * - Two users with identical names and roles (e.g. two "Subhan Ali" both "Office Staff")
 *   ALWAYS appear as two separate conversations keyed by `uid:${uid}`.
 * - Newly received unverified LAN transfers (`identityVerificationState === 'pending'`) stay
 *   in a temporary read-only `isPendingVerification: true` bucket rather than immediately
 *   appearing inside Legacy Archived Chats.
 * - Unverified transfers (pending or legacy) are NEVER merged into a private user by display name.
 * - Optional `trustedSenderUidByTransferId` automatically reconciles BOTH pending and previously
 *   archived transfers into `uid:${verifiedUid}` ONLY by exact matching transfer ID from
 *   server-enforced Firestore records.
 */
export function buildPrivateStaffThreads(params: {
  staffProfiles: readonly StaffProfile[];
  transfers: readonly FileTransfer[];
  officeReturns: readonly OfficeReturn[];
  staffAvatarsByUid: Readonly<Record<string, string>>;
  trustedSenderUidByTransferId?: ReadonlyMap<string, string>;
  destinationPcId?: string;
}): PrivateStaffThread[] {
  const cleanDestinationPcId = sanitizeDestinationPcId(params.destinationPcId) || undefined;
  const profileByUid = new Map<string, StaffProfile>();
  for (const prof of params.staffProfiles) {
    const uid = sanitizeUid(prof.uid);
    if (uid) {
      profileByUid.set(uid, prof);
    }
  }

  const map = new Map<string, PrivateStaffThread>();
  const seenTransferIds = new Set<string>();
  const seenReturnIds = new Set<string>();

  // 1. Attach incoming transfers strictly by verified senderUid, temporary pending-verification
  //    state, or separate read-only legacy archive bucket. Deduplicate by stable transfer ID so
  //    simultaneous LAN + Cloud + local-cache records never render twice.
  for (const rawItem of params.transfers) {
    if (!rawItem?.id || seenTransferIds.has(rawItem.id)) continue;
    seenTransferIds.add(rawItem.id);

    const directUid = sanitizeUid(rawItem.senderUid);
    const recoveredUid =
      !directUid && params.trustedSenderUidByTransferId
        ? sanitizeUid(params.trustedSenderUidByTransferId.get(rawItem.id))
        : '';
    const effectiveUid = directUid || recoveredUid;
    const hasUid = Boolean(effectiveUid);
    const itemDestinationPcId =
      cleanDestinationPcId || sanitizeDestinationPcId(rawItem.targetPcId) || undefined;
    const itemConversationId =
      hasUid && itemDestinationPcId
        ? buildCanonicalConversationId(effectiveUid, itemDestinationPcId) || undefined
        : undefined;
    const item: FileTransfer =
      hasUid &&
      (effectiveUid !== rawItem.senderUid ||
        rawItem.identityVerificationState !== 'verified' ||
        (itemConversationId && rawItem.conversationId !== itemConversationId))
        ? {
            ...rawItem,
            senderUid: effectiveUid,
            identityVerificationState: 'verified',
            ...(itemDestinationPcId ? { targetPcId: itemDestinationPcId } : {}),
            ...(itemConversationId ? { conversationId: itemConversationId } : {}),
          }
        : rawItem;

    const isPending = !hasUid && isPendingVerificationTransfer(item);
    const key = getPrivateTransferThreadKey(item);
    const itemMs = item.createdAt ? item.createdAt.toMillis() : 0;
    const profile = effectiveUid ? profileByUid.get(effectiveUid) : undefined;
    const resolvedAvatar = resolveStaffAvatar(
      effectiveUid || undefined,
      params.staffAvatarsByUid,
      profile?.avatar || item.senderAvatar
    );
    const profileName = profile?.name.trim() || '';
    const senderName = profileName || item.senderName.trim();
    const senderRole = profile?.role || item.senderRole;
    const displayName = senderName || senderRole;
    const existing = map.get(key);

    if (!existing) {
      map.set(key, {
        key,
        conversationId: itemConversationId,
        destinationPcId: itemDestinationPcId,
        recipientUid: hasUid ? effectiveUid : undefined,
        siteDropId: hasUid ? formatSiteDropDisplayId(effectiveUid) : undefined,
        isLegacy: !hasUid && !isPending,
        isPendingVerification: isPending,
        senderRole,
        senderName,
        displayName,
        senderAvatar: resolvedAvatar,
        transfers: [item],
        returns: [],
        pendingCount: item.status === 'pending' ? 1 : 0,
        urgentPendingCount: item.status === 'pending' && isUrgentTransferItem(item) ? 1 : 0,
        latestMs: itemMs,
        lastPreview: getPrivatePreviewSummary(item),
      });
    } else {
      existing.transfers.push(item);
      if (item.status === 'pending') {
        existing.pendingCount += 1;
        if (isUrgentTransferItem(item)) existing.urgentPendingCount += 1;
      }
      if (!existing.senderAvatar && resolvedAvatar) {
        existing.senderAvatar = resolvedAvatar;
      }
      if (!existing.conversationId && itemConversationId) {
        existing.conversationId = itemConversationId;
      }
      if (!existing.destinationPcId && itemDestinationPcId) {
        existing.destinationPcId = itemDestinationPcId;
      }
      if (itemMs >= existing.latestMs) {
        existing.latestMs = itemMs;
        existing.lastPreview = getPrivatePreviewSummary(item);
      }
    }
  }

  // 2. Attach outgoing officeReturns strictly by recipientUid
  //    (or separate read-only legacy bucket if recipientUid missing)
  for (const ret of params.officeReturns) {
    if (!ret?.id || seenReturnIds.has(ret.id)) continue;
    seenReturnIds.add(ret.id);

    const cleanRecipientUid = sanitizeUid(ret.recipientUid);
    const hasUid = Boolean(cleanRecipientUid);
    const key = getPrivateReturnThreadKey(ret);
    const retMs = ret.createdAt ? ret.createdAt.toMillis() : 0;
    const profile = cleanRecipientUid ? profileByUid.get(cleanRecipientUid) : undefined;
    const retDestinationPcId =
      cleanDestinationPcId || sanitizeDestinationPcId(ret.fromPcId) || undefined;
    const retConversationId =
      hasUid && retDestinationPcId
        ? buildCanonicalConversationId(cleanRecipientUid, retDestinationPcId) || undefined
        : undefined;
    const existing = map.get(key);

    if (!existing) {
      const profileName = profile?.name.trim() || '';
      const senderName = hasUid ? profileName || ret.recipientName?.trim() || '' : '';
      const senderRole = profile?.role || ret.recipientRole;
      const displayName = hasUid
        ? senderName || 'Private Staff User'
        : `${ret.recipientRole} (Legacy shared)`;
      const resolvedAvatar = hasUid
        ? resolveStaffAvatar(cleanRecipientUid, params.staffAvatarsByUid, profile?.avatar)
        : '';

      map.set(key, {
        key,
        conversationId: retConversationId,
        destinationPcId: retDestinationPcId,
        recipientUid: hasUid ? cleanRecipientUid : undefined,
        siteDropId: hasUid ? formatSiteDropDisplayId(cleanRecipientUid) : undefined,
        isLegacy: !hasUid,
        isPendingVerification: false,
        senderRole,
        senderName,
        displayName,
        senderAvatar: resolvedAvatar,
        transfers: [],
        returns: [ret],
        pendingCount: 0,
        urgentPendingCount: 0,
        latestMs: retMs,
        lastPreview: `You: ${getReturnPreviewSummary(ret)}`,
      });
    } else {
      existing.returns.push(ret);
      if (!existing.conversationId && retConversationId) {
        existing.conversationId = retConversationId;
      }
      if (!existing.destinationPcId && retDestinationPcId) {
        existing.destinationPcId = retDestinationPcId;
      }
      if (retMs >= existing.latestMs) {
        existing.latestMs = retMs;
        existing.lastPreview = `You: ${getReturnPreviewSummary(ret)}`;
      }
    }
  }

  const threads = Array.from(map.values());

  // 3. Disambiguate identical display names across ALL registered profiles + active UID threads
  //    so duplicate names always show consistent #XXXX tags even if only one has messages so far.
  const nameToUids = new Map<string, Set<string>>();
  for (const prof of profileByUid.values()) {
    const norm = (prof.name.trim() || prof.role).toLowerCase();
    const uids = nameToUids.get(norm) ?? new Set<string>();
    uids.add(prof.uid);
    nameToUids.set(norm, uids);
  }
  for (const thread of threads) {
    if (thread.isLegacy || thread.isPendingVerification || !thread.recipientUid) continue;
    const norm = thread.displayName.trim().toLowerCase();
    const uids = nameToUids.get(norm) ?? new Set<string>();
    uids.add(thread.recipientUid);
    nameToUids.set(norm, uids);
  }
  for (const thread of threads) {
    if (thread.isLegacy || thread.isPendingVerification || !thread.recipientUid) continue;
    const norm = thread.displayName.trim().toLowerCase();
    if ((nameToUids.get(norm)?.size ?? 0) > 1) {
      thread.disambiguationTag = `#${thread.recipientUid.slice(-4).toUpperCase()}`;
    }
  }

  // 4. Sort: verified active conversations first, pending verification second, archived legacy last;
  //    strictly ordered by actual latest message time descending within each tier.
  const tierRank = (t: PrivateStaffThread): number => {
    if (t.isLegacy) return 2;
    if (t.isPendingVerification) return 1;
    return 0;
  };
  threads.sort((a, b) => {
    const rankDiff = tierRank(a) - tierRank(b);
    if (rankDiff !== 0) return rankDiff;
    if (b.latestMs !== a.latestMs) return b.latestMs - a.latestMs;
    return a.displayName.localeCompare(b.displayName);
  });

  return threads;
}

/**
 * Resolves the exact private send destination for the currently open chat.
 * NEVER falls back to role-based delivery when recipient identity is missing, pending, or ambiguous.
 */
export function resolvePrivateSendDestination(
  activeThread: PrivateStaffThread | null,
  selectedThreadKey: string
): PrivateSendDestination {
  if (!activeThread || selectedThreadKey === 'ALL') {
    return {
      canSend: false,
      recipientUid: null,
      recipientName: '',
      recipientRole: 'Office Staff',
      destinationLabel: 'Select an individual chat to send privately',
      blockedReason: 'Select a specific person from the sidebar to send privately.',
    };
  }

  if (activeThread.isPendingVerification) {
    return {
      canSend: false,
      recipientUid: null,
      recipientName: activeThread.displayName,
      recipientRole: activeThread.senderRole,
      destinationLabel: 'Verifying sender identity…',
      blockedReason:
        'Verifying sender identity with SiteDrop. Once confirmed, this transfer will move into the sender’s verified private chat automatically.',
    };
  }

  if (activeThread.isLegacy || !isValidUid(activeThread.recipientUid)) {
    return {
      canSend: false,
      recipientUid: null,
      recipientName: activeThread.displayName,
      recipientRole: activeThread.senderRole,
      destinationLabel: 'Legacy shared history (read-only)',
      blockedReason:
        'Legacy shared thread has no verified user ID. Ask this person to sign in to SiteDrop to message them privately.',
    };
  }

  const labelName = activeThread.disambiguationTag
    ? `${activeThread.displayName} (${activeThread.disambiguationTag})`
    : activeThread.displayName;

  return {
    canSend: true,
    recipientUid: activeThread.recipientUid,
    recipientName: activeThread.displayName,
    recipientRole: activeThread.senderRole,
    destinationLabel: `Send privately to ${labelName}`,
    blockedReason: null,
  };
}
