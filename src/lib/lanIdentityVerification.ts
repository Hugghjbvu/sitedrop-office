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
 * Recovers missing `senderUid` on pending or historical archived transfers ONLY when a
 * server-verified Firestore record (`transfers/{id}` or `sentReceipts/{id}`, where Security
 * Rules enforce `senderUid == request.auth.uid`) exists with the exact same transfer ID.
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
    if (existingUid === trustedUid && item.identityVerificationState === 'verified') {
      return item;
    }
    changed = true;
    recoveredIds.push(item.id);
    return {
      ...item,
      senderUid: trustedUid,
      identityVerificationState: 'verified' as const,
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

interface InFlightEntry {
  startedAtMs: number;
  token: number;
}

const DEFAULT_RECONCILE_BACKOFF_MS = [1_000, 3_000, 8_000, 20_000, 60_000] as const;
export const DEFAULT_IN_FLIGHT_STALE_MS = 20_000;
export const DEFAULT_RECEIPT_LOOKUP_TIMEOUT_MS = 12_000;

/**
 * Tracks server-verified Firestore ownership lookups for unverified LAN transfers.
 *
 * Critical guarantees:
 * - ONLY marks a transfer ID as permanently reconciled once a server-enforced verified
 *   Firebase UID (`status === 'verified'`) is returned.
 * - NEVER marks `'missing'` or `'error'` lookups as reconciled.
 * - Tracks in-flight entries with monotonic attempt tokens and timestamps so stale or
 *   abandoned lookups are automatically reaped and recovered on reconnect/resume.
 * - Applies bounded exponential backoff per transfer ID so retries remain lightweight,
 *   and allows instant backoff + stale in-flight reset on reconnect (`online`) or resume.
 */
export class ReceiptReconciliationTracker {
  private readonly verifiedOwners = new Map<string, string>();
  private readonly inFlightEntries = new Map<string, InFlightEntry>();
  private readonly retryEntries = new Map<string, RetryEntry>();
  private readonly backoffScheduleMs: readonly number[];
  private readonly staleInFlightMs: number;
  private nextAttemptToken = 1;

  constructor(
    backoffScheduleMs: readonly number[] = DEFAULT_RECONCILE_BACKOFF_MS,
    options?: { staleInFlightMs?: number }
  ) {
    this.backoffScheduleMs =
      backoffScheduleMs.length > 0 ? backoffScheduleMs : DEFAULT_RECONCILE_BACKOFF_MS;
    const rawStaleMs = options?.staleInFlightMs;
    this.staleInFlightMs =
      typeof rawStaleMs === 'number' && Number.isFinite(rawStaleMs) && rawStaleMs > 0
        ? rawStaleMs
        : DEFAULT_IN_FLIGHT_STALE_MS;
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

  /**
   * Releases any in-flight entries older than `staleInFlightMs` so hung sockets or
   * interrupted promises can never permanently block reconciliation.
   */
  reapStaleInFlight(nowMs = Date.now()): string[] {
    const reaped: string[] = [];
    for (const [id, entry] of this.inFlightEntries.entries()) {
      if (nowMs - entry.startedAtMs >= this.staleInFlightMs) {
        this.inFlightEntries.delete(id);
        reaped.push(id);
      }
    }
    return reaped;
  }

  isInFlight(transferId: string, nowMs = Date.now()): boolean {
    const entry = this.inFlightEntries.get(transferId);
    if (!entry) return false;
    if (nowMs - entry.startedAtMs >= this.staleInFlightMs) {
      this.inFlightEntries.delete(transferId);
      return false;
    }
    return true;
  }

  getInFlightCount(nowMs = Date.now()): number {
    this.reapStaleInFlight(nowMs);
    return this.inFlightEntries.size;
  }

  /**
   * Marks a single transfer ID in-flight for an actively starting lookup and returns
   * a unique attempt token. Returns `null` if already verified or actively in-flight.
   */
  markInFlight(transferId: string, nowMs = Date.now()): number | null {
    const cleanId = typeof transferId === 'string' ? transferId.trim() : '';
    if (!cleanId || this.verifiedOwners.has(cleanId)) return null;
    if (this.isInFlight(cleanId, nowMs)) return null;
    const token = this.nextAttemptToken++;
    this.inFlightEntries.set(cleanId, { startedAtMs: nowMs, token });
    return token;
  }

  /**
   * Releases an in-flight transfer ID. When `token` is supplied, only clears if the
   * current in-flight entry still matches that attempt token (preventing stale cleanup
   * from accidentally releasing a newer reconnect attempt).
   */
  clearInFlight(transferId: string, token?: number): boolean {
    const entry = this.inFlightEntries.get(transferId);
    if (!entry) return false;
    if (token !== undefined && entry.token !== token) return false;
    this.inFlightEntries.delete(transferId);
    return true;
  }

  recordVerifiedOwner(transferId: string, senderUid: string): boolean {
    const cleanUid = sanitizeUid(senderUid);
    if (!transferId || !cleanUid || !isValidUid(cleanUid)) return false;
    this.inFlightEntries.delete(transferId);
    this.retryEntries.delete(transferId);
    const prev = this.verifiedOwners.get(transferId);
    if (prev === cleanUid) return false;
    this.verifiedOwners.set(transferId, cleanUid);
    return true;
  }

  /**
   * Records the outcome of a Firestore sentReceipt lookup.
   * Failed or missing lookups are NEVER marked reconciled — they are scheduled for retry with backoff.
   * If `token` does not match a newer in-flight attempt (e.g. after reconnect recovery),
   * stale `'missing'`/`'error'` outcomes are safely ignored while valid `'verified'` outcomes still apply.
   */
  recordLookupOutcome(
    transferId: string,
    outcome: SentReceiptLookupOutcome,
    nowMs = Date.now(),
    token?: number
  ): { verifiedUid?: string; scheduledRetryInMs?: number; ignoredStale?: boolean } {
    const activeEntry = this.inFlightEntries.get(transferId);
    const isSupersededAttempt =
      token !== undefined && activeEntry !== undefined && activeEntry.token !== token;

    if (!isSupersededAttempt && activeEntry && (token === undefined || activeEntry.token === token)) {
      this.inFlightEntries.delete(transferId);
    }

    if (outcome.status === 'verified') {
      const cleanUid = sanitizeUid(outcome.senderUid);
      if (cleanUid && isValidUid(cleanUid)) {
        this.recordVerifiedOwner(transferId, cleanUid);
        return { verifiedUid: cleanUid };
      }
      // Invalid UID payload must never be trusted or marked reconciled
      outcome = { status: 'missing' };
    }

    if (this.verifiedOwners.has(transferId) || isSupersededAttempt) {
      return { ignoredStale: true };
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
   * Resets backoff timers AND recovers stale/stuck in-flight lookups on network reconnect
   * (`online`) or app resume (`visibilitychange` / `focus`), without touching already-verified IDs.
   *
   * By default (`clearAllInFlight: true`), clears all outstanding in-flight entries so stalled
   * pre-disconnect promises never block immediate reconnect verification (monotonic attempt tokens
   * protect the new attempt from stale completions).
   */
  resetBackoffForReconnect(
    nowMs = Date.now(),
    options?: { clearAllInFlight?: boolean }
  ): string[] {
    for (const [id, entry] of this.retryEntries.entries()) {
      this.retryEntries.set(id, {
        ...entry,
        attempts: 0,
        nextRetryAtMs: nowMs,
      });
    }

    if (options?.clearAllInFlight === false) {
      return this.reapStaleInFlight(nowMs);
    }

    const recoveredInFlight = Array.from(this.inFlightEntries.keys());
    this.inFlightEntries.clear();
    return recoveredInFlight;
  }

  /**
   * Selects unverified transfer IDs that are currently due for verification lookup,
   * automatically reaping stale in-flight entries first, and returns the soonest
   * remaining delay (ms) for any pending backoff entries.
   */
  selectDueCandidates(
    unverifiedIds: readonly string[],
    nowMs = Date.now(),
    maxBatch = 40
  ): { dueIds: string[]; nextDueDelayMs: number | null } {
    this.reapStaleInFlight(nowMs);

    const dueIds: string[] = [];
    let soonestDelayMs: number | null = null;
    const seen = new Set<string>();

    for (const rawId of unverifiedIds) {
      const id = typeof rawId === 'string' ? rawId.trim() : '';
      if (!id || seen.has(id)) continue;
      seen.add(id);

      if (this.verifiedOwners.has(id) || this.inFlightEntries.has(id)) continue;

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

export interface RunReceiptReconciliationBatchParams {
  tracker: ReceiptReconciliationTracker;
  dueIds: readonly string[];
  batchSize?: number;
  lookupTimeoutMs?: number;
  now?: () => number;
  isCancelled?: () => boolean;
  lookup: (transferId: string) => Promise<SentReceiptLookupOutcome>;
  onVerifiedBatch?: (verified: Map<string, string>) => void;
  initialSoonestRetryMs?: number | null;
}

export interface RunReceiptReconciliationBatchResult {
  processedCount: number;
  verifiedCount: number;
  cancelled: boolean;
  soonestRetryMs: number | null;
}

function runLookupWithTimeout(
  transferId: string,
  lookup: (id: string) => Promise<SentReceiptLookupOutcome>,
  timeoutMs: number
): Promise<SentReceiptLookupOutcome> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return Promise.resolve()
      .then(() => lookup(transferId))
      .catch((): SentReceiptLookupOutcome => ({ status: 'error', errorCode: 'unknown' }));
  }

  return new Promise<SentReceiptLookupOutcome>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve({ status: 'error', errorCode: 'timeout' });
    }, timeoutMs);

    Promise.resolve()
      .then(() => lookup(transferId))
      .then(
        (outcome) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(outcome);
        },
        () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve({ status: 'error', errorCode: 'unknown' });
        }
      );
  });
}

/**
 * Executes receipt verification lookups in bounded concurrent slices (default 5).
 *
 * Safety guarantees:
 * - Marks ONLY the actively executing slice as in-flight (NEVER pre-marks future slices).
 * - Always releases every active slice ID in a `finally` block on cancellation, error, or timeout.
 * - Guards each lookup with a finite timeout so hung network calls cannot freeze reconciliation.
 */
export async function runReceiptReconciliationBatch(
  params: RunReceiptReconciliationBatchParams
): Promise<RunReceiptReconciliationBatchResult> {
  const {
    tracker,
    dueIds,
    lookup,
    onVerifiedBatch,
    isCancelled = () => false,
    now = () => Date.now(),
  } = params;
  const batchSize = Math.max(1, Math.floor(params.batchSize ?? 5));
  const lookupTimeoutMs = params.lookupTimeoutMs ?? DEFAULT_RECEIPT_LOOKUP_TIMEOUT_MS;

  let soonestRetryMs: number | null = params.initialSoonestRetryMs ?? null;
  let processedCount = 0;
  let verifiedCount = 0;

  for (let i = 0; i < dueIds.length; i += batchSize) {
    if (isCancelled()) {
      return { processedCount, verifiedCount, cancelled: true, soonestRetryMs };
    }

    const slice = dueIds.slice(i, i + batchSize);
    const activeSlice: Array<{ id: string; token: number }> = [];

    for (const id of slice) {
      const token = tracker.markInFlight(id, now());
      if (token !== null) {
        activeSlice.push({ id, token });
      }
    }

    if (activeSlice.length === 0) {
      continue;
    }

    try {
      const results = await Promise.all(
        activeSlice.map(async ({ id, token }) => ({
          id,
          token,
          outcome: await runLookupWithTimeout(id, lookup, lookupTimeoutMs),
        }))
      );

      if (isCancelled()) {
        return { processedCount, verifiedCount, cancelled: true, soonestRetryMs };
      }

      const verifiedBatch = new Map<string, string>();
      const outcomeNow = now();
      for (const res of results) {
        processedCount += 1;
        const recorded = tracker.recordLookupOutcome(res.id, res.outcome, outcomeNow, res.token);
        if (recorded.verifiedUid) {
          verifiedBatch.set(res.id, recorded.verifiedUid);
          verifiedCount += 1;
        } else if (typeof recorded.scheduledRetryInMs === 'number') {
          if (soonestRetryMs === null || recorded.scheduledRetryInMs < soonestRetryMs) {
            soonestRetryMs = recorded.scheduledRetryInMs;
          }
        }
      }

      if (verifiedBatch.size > 0) {
        onVerifiedBatch?.(verifiedBatch);
      }
    } finally {
      // Guarantee every ID started in this slice is released even on cancellation, error, or timeout
      for (const { id, token } of activeSlice) {
        tracker.clearInFlight(id, token);
      }
    }
  }

  return { processedCount, verifiedCount, cancelled: false, soonestRetryMs };
}
