import type { FileTransfer } from '../types';
import { isValidUid, sanitizeUid } from './validation';

/**
 * Preserves a verified Firebase UID across record merges and restarts.
 * Never overwrites a valid UID with an empty, whitespace, or invalid value.
 */
export function preserveVerifiedSenderUid(
  preferredUid: string | undefined,
  fallbackUid: string | undefined
): string | undefined {
  const preferred = sanitizeUid(preferredUid);
  if (preferred) return preferred;
  const fallback = sanitizeUid(fallbackUid);
  return fallback || undefined;
}

export interface IncomingLanIdentityInput {
  verifiedSenderUid?: unknown;
  senderUid?: unknown;
  uid?: unknown;
  senderUidVerified?: unknown;
  identityVerified?: unknown;
}

export interface ResolvedIncomingLanIdentity {
  /** Verified UID accepted for immediate routing, or undefined if verification is pending/failed. */
  senderUid: string | undefined;
  /** Whether App.tsx should verify/cross-check ownership via Firestore sentReceipts/{transferId}. */
  needsReceiptVerification: boolean;
  /** True when the payload explicitly marked sender identity as unverified. */
  explicitlyUnverified: boolean;
}

function safeDecode(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  let current = raw.trim();
  if (!current) return '';
  for (let pass = 0; pass < 2; pass++) {
    if (!current.includes('%')) break;
    try {
      const decoded = decodeURIComponent(current);
      if (decoded === current) break;
      current = decoded;
    } catch {
      break;
    }
  }
  return current.trim();
}

/**
 * Evaluates sender identity from a Desktop Fast LAN IPC event.
 *
 * Security guarantees:
 * - Never trusts a raw UID when explicitly marked unverified (`senderUidVerified === false`
 *   or `identityVerified === false`) or when not delivered through the trusted Desktop EXE bridge.
 * - Preserves verified `senderUid` provided by Desktop EXE v1.4.32 (`verifiedSenderUid`,
 *   `senderUidVerified === true`, `identityVerified === true`, or trusted Desktop IPC bridge)
 *   while still scheduling authoritative Firestore `sentReceipts/{transferId}` cross-checks
 *   whenever explicit verification flags were not supplied.
 */
export function resolveIncomingLanIdentity(
  rawItem: IncomingLanIdentityInput,
  options: { trustedDesktopBridge: boolean }
): ResolvedIncomingLanIdentity {
  const explicitlyUnverified =
    rawItem.senderUidVerified === false || rawItem.identityVerified === false;

  if (explicitlyUnverified) {
    return {
      senderUid: undefined,
      needsReceiptVerification: true,
      explicitlyUnverified: true,
    };
  }

  const explicitVerifiedUid = sanitizeUid(safeDecode(rawItem.verifiedSenderUid));
  const candidateUid = sanitizeUid(safeDecode(rawItem.senderUid || rawItem.uid));
  const explicitlyVerified =
    rawItem.senderUidVerified === true ||
    rawItem.identityVerified === true ||
    Boolean(explicitVerifiedUid);

  if (options.trustedDesktopBridge && explicitlyVerified) {
    const uid = explicitVerifiedUid || candidateUid;
    return {
      senderUid: uid || undefined,
      needsReceiptVerification: !uid,
      explicitlyUnverified: false,
    };
  }

  // Desktop EXE v1.4.32 emits verified `senderUid` over the trusted Electron preload IPC.
  // Accept it immediately so offline LAN stays grouped with the verified user, and also
  // cross-check against Firestore `sentReceipts/{transferId}` when online.
  if (options.trustedDesktopBridge && candidateUid) {
    return {
      senderUid: candidateUid,
      needsReceiptVerification: true,
      explicitlyUnverified: false,
    };
  }

  // Untrusted source or missing UID: NEVER trust raw UID as proof of identity.
  return {
    senderUid: undefined,
    needsReceiptVerification: true,
    explicitlyUnverified: false,
  };
}

/**
 * Recovers missing `senderUid` on historical local transfers ONLY when a trusted
 * Firestore record (`transfers/{id}` or `sentReceipts/{id}`, where Security Rules
 * enforce `senderUid == request.auth.uid`) exists with the exact same transfer ID.
 *
 * NEVER guesses or merges users by display name or role.
 */
export function reconcileTransfersWithTrustedOwners(
  transfers: readonly FileTransfer[],
  trustedOwnerByTransferId: ReadonlyMap<string, string>
): { transfers: FileTransfer[]; recoveredIds: string[] } {
  const recoveredIds: string[] = [];
  let changed = false;

  const next = transfers.map((item) => {
    const trustedUid = sanitizeUid(trustedOwnerByTransferId.get(item.id));
    if (!trustedUid || !isValidUid(trustedUid)) {
      return item;
    }
    const existingUid = sanitizeUid(item.senderUid);
    if (existingUid === trustedUid) {
      return item;
    }
    changed = true;
    recoveredIds.push(item.id);
    return {
      ...item,
      senderUid: trustedUid,
    };
  });

  return {
    transfers: changed ? next : [...transfers],
    recoveredIds,
  };
}
