import type { FileTransfer, OfficeReturn, SenderRole, StaffProfile } from '../types';
import { resolveStaffAvatar } from './staffProfilesStore';
import { isTextOnlyTransfer, isValidUid, isVoiceOnlyTransfer } from './validation';

export interface PrivateStaffThread {
  /** Strictly `uid:${uid}` for authenticated private users, or `legacy:...` for pre-upgrade shared threads. */
  key: string;
  /** Verified persistent Firebase UID for private one-to-one delivery (undefined ONLY for legacy shared threads). */
  recipientUid?: string;
  /** True ONLY for pre-upgrade shared/unauthenticated records that lack a verified Firebase UID. */
  isLegacy: boolean;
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

export function getPrivateTransferThreadKey(
  item: Pick<FileTransfer, 'senderUid' | 'senderRole' | 'senderName'>
): string {
  if (isValidUid(item.senderUid)) {
    return `uid:${item.senderUid.trim()}`;
  }
  const cleanName = item.senderName.trim().toLowerCase().replace(/\s+/g, ' ');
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
 * Builds isolated per-UID staff threads AND keeps legacy shared history cleanly separated.
 *
 * Guarantees:
 * - Two users with identical names and identical roles (e.g. two "Subhan Ali" both "Office Staff")
 *   ALWAYS appear as two separate threads keyed by `uid:${uid}`.
 * - Legacy unauthenticated transfers/returns (missing `senderUid` / `recipientUid`) are NEVER
 *   assigned to a private user based on name or role.
 */
export function buildPrivateStaffThreads(params: {
  staffProfiles: readonly StaffProfile[];
  transfers: readonly FileTransfer[];
  officeReturns: readonly OfficeReturn[];
  staffAvatarsByUid: Readonly<Record<string, string>>;
}): PrivateStaffThread[] {
  const map = new Map<string, PrivateStaffThread>();

  // 1. Seed authenticated staff directory entries so operators can start private chats by UID
  for (const prof of params.staffProfiles) {
    if (!isValidUid(prof.uid)) continue;
    const key = `uid:${prof.uid}`;
    const displayName = prof.name.trim() || prof.role;
    const updatedMs = prof.updatedAt ? prof.updatedAt.toMillis() : 0;
    map.set(key, {
      key,
      recipientUid: prof.uid,
      isLegacy: false,
      senderRole: prof.role,
      senderName: prof.name.trim(),
      displayName,
      senderAvatar: resolveStaffAvatar(prof.uid, params.staffAvatarsByUid, prof.avatar),
      transfers: [],
      returns: [],
      pendingCount: 0,
      urgentPendingCount: 0,
      latestMs: updatedMs,
      lastPreview: 'Private chat ready',
    });
  }

  // 2. Attach incoming transfers strictly by senderUid (or to separate legacy bucket if senderUid missing)
  for (const item of params.transfers) {
    const hasUid = isValidUid(item.senderUid);
    const key = getPrivateTransferThreadKey(item);
    const itemMs = item.createdAt ? item.createdAt.toMillis() : Date.now();
    const resolvedAvatar = resolveStaffAvatar(
      item.senderUid,
      params.staffAvatarsByUid,
      item.senderAvatar
    );
    const existing = map.get(key);

    if (!existing) {
      map.set(key, {
        key,
        recipientUid: hasUid ? item.senderUid!.trim() : undefined,
        isLegacy: !hasUid,
        senderRole: item.senderRole,
        senderName: item.senderName.trim(),
        displayName: item.senderName.trim() || item.senderRole,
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
      if (itemMs >= existing.latestMs) {
        existing.latestMs = itemMs;
        existing.lastPreview = getPrivatePreviewSummary(item);
      }
    }
  }

  // 3. Attach outgoing officeReturns strictly by recipientUid (or separate legacy bucket if recipientUid missing)
  for (const ret of params.officeReturns) {
    const hasUid = isValidUid(ret.recipientUid);
    const key = getPrivateReturnThreadKey(ret);
    const retMs = ret.createdAt ? ret.createdAt.toMillis() : 0;
    const existing = map.get(key);

    if (!existing) {
      const displayName = hasUid
        ? ret.recipientName?.trim() || 'Private Staff User'
        : `${ret.recipientRole} (Legacy shared)`;
      map.set(key, {
        key,
        recipientUid: hasUid ? ret.recipientUid!.trim() : undefined,
        isLegacy: !hasUid,
        senderRole: ret.recipientRole,
        senderName: hasUid ? ret.recipientName?.trim() || '' : '',
        displayName,
        senderAvatar: hasUid ? resolveStaffAvatar(ret.recipientUid, params.staffAvatarsByUid) : '',
        transfers: [],
        returns: [ret],
        pendingCount: 0,
        urgentPendingCount: 0,
        latestMs: retMs,
        lastPreview: `You: ${getReturnPreviewSummary(ret)}`,
      });
    } else {
      existing.returns.push(ret);
      if (retMs >= existing.latestMs) {
        existing.latestMs = retMs;
        existing.lastPreview = `You: ${getReturnPreviewSummary(ret)}`;
      }
    }
  }

  const threads = Array.from(map.values());

  // 4. Disambiguate identical display names among authenticated users so operators can tell them apart
  const nameCounts = new Map<string, number>();
  for (const thread of threads) {
    if (thread.isLegacy || !thread.recipientUid) continue;
    const norm = thread.displayName.trim().toLowerCase();
    nameCounts.set(norm, (nameCounts.get(norm) ?? 0) + 1);
  }
  for (const thread of threads) {
    if (thread.isLegacy || !thread.recipientUid) continue;
    const norm = thread.displayName.trim().toLowerCase();
    if ((nameCounts.get(norm) ?? 0) > 1) {
      thread.disambiguationTag = `#${thread.recipientUid.slice(-4).toUpperCase()}`;
    }
  }

  // Sort: authenticated threads with activity/urgent first, then latest activity descending
  threads.sort((a, b) => {
    if (a.isLegacy !== b.isLegacy) return a.isLegacy ? 1 : -1;
    if (b.urgentPendingCount !== a.urgentPendingCount) {
      return b.urgentPendingCount - a.urgentPendingCount;
    }
    if (b.latestMs !== a.latestMs) return b.latestMs - a.latestMs;
    return a.displayName.localeCompare(b.displayName);
  });

  return threads;
}

/**
 * Resolves the exact private send destination for the currently open chat.
 * NEVER falls back to role-based delivery when recipient identity is missing or ambiguous.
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
