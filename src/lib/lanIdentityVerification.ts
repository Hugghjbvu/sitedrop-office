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

export type SentReceiptLookupOutcome =
  | { status: 'verified'; senderUid: string }
  | { status: 'missing' }
  | { status: 'error'; errorCode?: string };

interface RetryEntry {
  attempts: number;
  nextRetryAtMs: number;
  lastResult: 'missing' | 'error';
}

const DEFAULT_RECONCILE_BACKOFF_MS = [1_000, 3_000, 8_000, 20_000, 60_000] as const;

/**
 * Tracks server-verified Firestore ownership lookups for unverified LAN transfers.
 *
 * Critical guarantees:
 * - ONLY marks a transfer ID as permanently reconciled once a server-enforced verified
 *   Firebase UID (`status === 'verified'`) is returned.
 * - NEVER marks `'missing'` or `'error'` lookups as reconciled.
 * - Applies bounded exponential backoff per transfer ID so retries remain lightweight,
 *   and allows instant backoff reset on reconnect (`online`) or app resume (`visibilitychange`).
 */
export class ReceiptReconciliationTracker {
  private readonly verifiedOwners = new Map<string, string>();
  private readonly inFlightIds = new Set<string>();
  private readonly retryEntries = new Map<string, RetryEntry>();
  private readonly backoffScheduleMs: readonly number[];

  constructor(backoffScheduleMs: readonly number[] = DEFAULT_RECONCILE_BACKOFF_MS) {
    this.backoffScheduleMs =
      backoffScheduleMs.length > 0 ? backoffScheduleMs : DEFAULT_RECONCILE_BACKOFF_MS;
  }

  getVerifiedOwner(transferId: string): string | undefined {
    return this.verifiedOwners.get(transferId);
  }

  getVerifiedOwnersSnapshot(): Map<string, string> {
    return new Map(this.verifiedOwners);
  }

  isVerified(transferId: string): boolean {
    return this.verifiedOwners.has(transferId);
  }

  isInFlight(transferId: string): boolean {
    return this.inFlightIds.has(transferId);
  }

  markInFlight(transferId: string): void {
    if (!transferId || this.verifiedOwners.has(transferId)) return;
    this.inFlightIds.add(transferId);
  }

  clearInFlight(transferId: string): void {
    this.inFlightIds.delete(transferId);
  }

  recordVerifiedOwner(transferId: string, senderUid: string): boolean {
    const cleanUid = sanitizeUid(senderUid);
    if (!transferId || !cleanUid || !isValidUid(cleanUid)) return false;
    this.inFlightIds.delete(transferId);
    this.retryEntries.delete(transferId);
    const prev = this.verifiedOwners.get(transferId);
    if (prev === cleanUid) return false;
    this.verifiedOwners.set(transferId, cleanUid);
    return true;
  }

  /**
   * Records the outcome of a Firestore sentReceipt lookup.
   * Failed or missing lookups are NEVER marked reconciled — they are scheduled for retry with backoff.
   */
  recordLookupOutcome(
    transferId: string,
    outcome: SentReceiptLookupOutcome,
    nowMs = Date.now()
  ): { verifiedUid?: string; scheduledRetryInMs?: number } {
    this.inFlightIds.delete(transferId);

    if (outcome.status === 'verified') {
      const cleanUid = sanitizeUid(outcome.senderUid);
      if (cleanUid && isValidUid(cleanUid)) {
        this.recordVerifiedOwner(transferId, cleanUid);
        return { verifiedUid: cleanUid };
      }
      // Invalid UID payload must never be trusted or marked reconciled
      outcome = { status: 'missing' };
    }

    const prev = this.retryEntries.get(transferId);
    const attempts = (prev?.attempts ?? 0) + 1;
    const scheduleIdx = Math.min(attempts - 1, this.backoffScheduleMs.length - 1);
    const delayMs = this.backoffScheduleMs[scheduleIdx];
    this.retryEntries.set(transferId, {
      attempts,
      nextRetryAtMs: nowMs + delayMs,
      lastResult: outcome.status,
    });
    return { scheduledRetryInMs: delayMs };
  }

  /**
   * Resets backoff timers for all still-unverified transfers on network reconnect (`online`)
   * or app resume (`visibilitychange` / `focus`), without touching already-verified IDs.
   */
  resetBackoffForReconnect(nowMs = Date.now()): void {
    for (const [id, entry] of this.retryEntries.entries()) {
      this.retryEntries.set(id, {
        ...entry,
        attempts: 0,
        nextRetryAtMs: nowMs,
      });
    }
  }

  /**
   * Selects unverified transfer IDs that are currently due for verification lookup,
   * and returns the soonest remaining delay (ms) for any pending backoff entries.
   */
  selectDueCandidates(
    unverifiedIds: readonly string[],
    nowMs = Date.now(),
    maxBatch = 40
  ): { dueIds: string[]; nextDueDelayMs: number | null } {
    const dueIds: string[] = [];
    let soonestDelayMs: number | null = null;
    const seen = new Set<string>();

    for (const rawId of unverifiedIds) {
      const id = typeof rawId === 'string' ? rawId.trim() : '';
      if (!id || seen.has(id)) continue;
      seen.add(id);

      if (this.verifiedOwners.has(id) || this.inFlightIds.has(id)) continue;

      const retry = this.retryEntries.get(id);
      if (retry && retry.nextRetryAtMs > nowMs) {
        const remaining = retry.nextRetryAtMs - nowMs;
        if (soonestDelayMs === null || remaining < soonestDelayMs) {
          soonestDelayMs = remaining;
        }
        continue;
      }

      if (dueIds.length < maxBatch) {
        dueIds.push(id);
      }
    }

    return { dueIds, nextDueDelayMs: soonestDelayMs };
  }
}
