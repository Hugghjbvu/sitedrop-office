import {
  NativeShareUnavailableError,
  TransferCanceledError,
  UncertainDeliveryError,
  getAndroidLanErrorCode,
  isNativeShareUnavailableError,
  isPerFileLanError,
  isTransferCanceledError,
  isTransferTimeoutError,
  isUncertainDeliveryError,
  type DiscoveredLanPc,
  type LanUploadResult,
} from './lanTransfer';
import type { UploadProgress } from './officeStore';
import type { NativeLazySharedFile } from './shareTarget';
import { BLUEPRINT_LIMITS, type StorageAccessMode, type TransferMode } from '../types';

export const MAX_CONCURRENT_UPLOADS = 2;
export const DEFAULT_PROGRESS_THROTTLE_MS = 120;

export interface TransferQueueItem<TMeta = unknown> {
  id: string;
  transferId: string;
  file: File;
  originalIndex: number;
  confirmedDestinations?: Set<string>;
  uncertainDestinations?: Set<string>;
  meta?: TMeta;
}

export interface LanDestinationGroup {
  pcKey: string;
  pcName: string;
  endpoints: DiscoveredLanPc[];
}

export function normalizePcDestinationKey(pcName: string): string {
  return pcName.trim().toLowerCase();
}

/**
 * Groups discovered LAN endpoints by logical PC name and deduplicates alternate IP/port pairs
 * so the same PC is never sent duplicate copies concurrently.
 */
export function deduplicateLanDestinations(
  endpoints: readonly DiscoveredLanPc[]
): LanDestinationGroup[] {
  const groups = new Map<string, LanDestinationGroup>();

  for (const ep of endpoints) {
    const cleanName = ep.pcName.trim();
    const pcKey = normalizePcDestinationKey(cleanName);
    if (!pcKey) continue;

    let group = groups.get(pcKey);
    if (!group) {
      group = {
        pcKey,
        pcName: cleanName,
        endpoints: [],
      };
      groups.set(pcKey, group);
    }

    const endpointKey = `${ep.ip.trim()}:${ep.port}`;
    const alreadyExists = group.endpoints.some(
      (existing) => `${existing.ip.trim()}:${existing.port}` === endpointKey
    );
    if (!alreadyExists) {
      group.endpoints.push(ep);
    }
  }

  return Array.from(groups.values());
}

/**
 * Returns true if the File is an unhydrated native lazy shared placeholder with unknown size.
 */
export function isUnknownSizeFile(file: File): boolean {
  const lazy = file as NativeLazySharedFile;
  return Boolean(lazy.__nativeShareId && (lazy.__nativeSizeUnknown || file.size <= 0));
}

export function isOversizedNativeFile(file: File): boolean {
  const lazy = file as NativeLazySharedFile;
  return Boolean(
    lazy.__nativeShareId &&
      (lazy.__nativeIsLarge === true || file.size > BLUEPRINT_LIMITS.CLOUD_FILE_SIZE_MAX_BYTES)
  );
}

export class AsyncSemaphore {
  private permits: number;
  private readonly waiters: Array<() => void> = [];

  constructor(maxConcurrency: number) {
    this.permits = Math.max(1, Math.floor(maxConcurrency));
  }

  async acquire(): Promise<() => void> {
    if (this.permits > 0) {
      this.permits -= 1;
      return this.createReleaser();
    }

    await new Promise<void>((resolve) => {
      this.waiters.push(resolve);
    });
    return this.createReleaser();
  }

  private createReleaser(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiters.shift();
      if (next) {
        next();
      } else {
        this.permits += 1;
      }
    };
  }
}

export interface ProgressSnapshot {
  completedCount: number;
  total: number;
  percent: number;
  uploadedBytes: number;
  totalKnownBytes: number;
  hasUnknownSizes: boolean;
  mode: TransferMode | null;
  isFastLan: boolean;
  connectingWifi: boolean;
  activeIndex: number;
}

interface ItemProgressState {
  knownSize: number;
  sizeUnknown: boolean;
  uploadedBytes: number;
  percent: number;
  completed: boolean;
}

/**
 * O(1) incremental byte/percent batch progress tracker with throttled UI painting.
 * Never reports 100% until all items are acknowledged, accounts for unknown sizes
 * without treating them as 1 real byte, and flushes immediately on terminal events.
 */
export class BatchProgressTracker {
  private readonly items: ItemProgressState[];
  private readonly onEmit: (snapshot: ProgressSnapshot) => void;
  private readonly throttleMs: number;
  private readonly nowFn: () => number;

  private totalKnownBytes = 0;
  private knownUploadedBytes = 0;
  private unknownCount = 0;
  private unknownPercentSum = 0;
  private completedCount = 0;

  private mode: TransferMode | null = null;
  private isFastLan = false;
  private connectingWifi = false;

  private lastEmitMs = -Infinity;
  private timerId: ReturnType<typeof setTimeout> | null = null;
  private dirty = false;
  private disposed = false;

  constructor(
    files: readonly File[],
    onEmit: (snapshot: ProgressSnapshot) => void,
    options?: {
      throttleMs?: number;
      nowFn?: () => number;
    }
  ) {
    this.onEmit = onEmit;
    this.throttleMs = options?.throttleMs ?? DEFAULT_PROGRESS_THROTTLE_MS;
    this.nowFn = options?.nowFn ?? (() => Date.now());
    this.items = files.map((file) => {
      const unknown = isUnknownSizeFile(file) || file.size <= 0;
      const knownSize = unknown ? 0 : file.size;
      if (unknown) {
        this.unknownCount += 1;
      } else {
        this.totalKnownBytes += knownSize;
      }
      return {
        knownSize,
        sizeUnknown: unknown,
        uploadedBytes: 0,
        percent: 0,
        completed: false,
      };
    });
  }

  setTransport(mode: TransferMode | null, opts?: { isFastLan?: boolean; connectingWifi?: boolean }): void {
    this.mode = mode;
    if (opts?.isFastLan !== undefined) this.isFastLan = opts.isFastLan;
    if (opts?.connectingWifi !== undefined) this.connectingWifi = opts.connectingWifi;
    this.scheduleEmit(false);
  }

  /**
   * Updates in-flight progress for one item in O(1) time.
   * Caps in-flight percent to 99 so 100% is never shown before acknowledgement.
   */
  updateItemProgress(
    slotIndex: number,
    percent: number,
    uploadedBytes?: number,
    mode?: TransferMode
  ): void {
    if (this.disposed) return;
    const item = this.items[slotIndex];
    if (!item || item.completed) return;

    if (mode) this.mode = mode;

    const clampedPct = Math.max(0, Math.min(99, Math.round(percent)));

    if (item.sizeUnknown) {
      if (clampedPct > item.percent) {
        this.unknownPercentSum += clampedPct - item.percent;
        item.percent = clampedPct;
      }
      if (typeof uploadedBytes === 'number' && Number.isFinite(uploadedBytes) && uploadedBytes > item.uploadedBytes) {
        item.uploadedBytes = uploadedBytes;
      }
    } else {
      const targetBytes =
        typeof uploadedBytes === 'number' && Number.isFinite(uploadedBytes) && uploadedBytes >= 0
          ? Math.min(Math.max(0, item.knownSize - 1), uploadedBytes)
          : Math.min(
              Math.max(0, item.knownSize - 1),
              Math.round((clampedPct / 100) * item.knownSize)
            );
      if (targetBytes > item.uploadedBytes) {
        this.knownUploadedBytes += targetBytes - item.uploadedBytes;
        item.uploadedBytes = targetBytes;
      }
      if (clampedPct > item.percent) {
        item.percent = clampedPct;
      }
    }

    this.scheduleEmit(false);
  }

  /**
   * Marks an item acknowledged/completed in O(1) time and updates real byte count if reported by PC ack.
   */
  markItemCompleted(slotIndex: number, acknowledgedBytes?: number, mode?: TransferMode): void {
    if (this.disposed) return;
    const item = this.items[slotIndex];
    if (!item || item.completed) return;

    if (mode) this.mode = mode;

    const validAckBytes =
      typeof acknowledgedBytes === 'number' && Number.isFinite(acknowledgedBytes) && acknowledgedBytes > 0
        ? acknowledgedBytes
        : undefined;

    if (item.sizeUnknown) {
      if (validAckBytes !== undefined) {
        // Transition from unknown-size bucket to known-size bucket using real PC-acknowledged bytes
        this.unknownCount = Math.max(0, this.unknownCount - 1);
        this.unknownPercentSum = Math.max(0, this.unknownPercentSum - item.percent);
        item.sizeUnknown = false;
        item.knownSize = validAckBytes;
        item.uploadedBytes = validAckBytes;
        this.totalKnownBytes += validAckBytes;
        this.knownUploadedBytes += validAckBytes;
      } else {
        this.unknownPercentSum += 100 - item.percent;
      }
    } else {
      if (validAckBytes !== undefined && validAckBytes !== item.knownSize) {
        this.totalKnownBytes += validAckBytes - item.knownSize;
        item.knownSize = validAckBytes;
      }
      this.knownUploadedBytes += item.knownSize - item.uploadedBytes;
      item.uploadedBytes = item.knownSize;
    }

    item.percent = 100;
    item.completed = true;
    this.completedCount += 1;

    this.scheduleEmit(this.completedCount >= this.items.length);
  }

  /**
   * Resets an item's in-flight progress (e.g. when moving from failed LAN to Cloud fallback).
   */
  resetItem(slotIndex: number): void {
    const item = this.items[slotIndex];
    if (!item || item.completed) return;
    if (item.sizeUnknown) {
      this.unknownPercentSum = Math.max(0, this.unknownPercentSum - item.percent);
    } else {
      this.knownUploadedBytes = Math.max(0, this.knownUploadedBytes - item.uploadedBytes);
    }
    item.percent = 0;
    item.uploadedBytes = 0;
  }

  getSnapshot(): ProgressSnapshot {
    const total = this.items.length;
    if (total === 0) {
      return {
        completedCount: 0,
        total: 0,
        percent: 0,
        uploadedBytes: 0,
        totalKnownBytes: 0,
        hasUnknownSizes: false,
        mode: this.mode,
        isFastLan: this.isFastLan,
        connectingWifi: this.connectingWifi,
        activeIndex: 0,
      };
    }

    const knownCount = total - this.unknownCount;
    let rawPercent = 0;

    if (this.completedCount >= total) {
      rawPercent = 100;
    } else if (knownCount > 0 && this.totalKnownBytes > 0 && this.unknownCount === 0) {
      rawPercent = Math.round((this.knownUploadedBytes / this.totalKnownBytes) * 100);
    } else if (knownCount === 0) {
      rawPercent = Math.round(this.unknownPercentSum / total);
    } else {
      const knownFrac =
        this.totalKnownBytes > 0 ? this.knownUploadedBytes / this.totalKnownBytes : 0;
      const unknownFrac = this.unknownCount > 0 ? this.unknownPercentSum / (this.unknownCount * 100) : 0;
      const weighted = (knownFrac * knownCount + unknownFrac * this.unknownCount) / total;
      rawPercent = Math.round(weighted * 100);
    }

    // Strict guarantee: NEVER display 100% until all items are acknowledged
    const percent =
      this.completedCount >= total ? 100 : Math.max(0, Math.min(99, rawPercent));

    return {
      completedCount: this.completedCount,
      total,
      percent,
      uploadedBytes: this.knownUploadedBytes,
      totalKnownBytes: this.totalKnownBytes,
      hasUnknownSizes: this.unknownCount > 0,
      mode: this.mode,
      isFastLan: this.isFastLan,
      connectingWifi: this.connectingWifi,
      activeIndex: Math.min(total, this.completedCount + (this.completedCount < total ? 1 : 0)),
    };
  }

  flush(): void {
    if (this.disposed) return;
    if (this.timerId !== null) {
      clearTimeout(this.timerId);
      this.timerId = null;
    }
    this.dirty = false;
    this.lastEmitMs = this.nowFn();
    this.onEmit(this.getSnapshot());
  }

  dispose(): void {
    this.disposed = true;
    if (this.timerId !== null) {
      clearTimeout(this.timerId);
      this.timerId = null;
    }
    this.dirty = false;
  }

  private scheduleEmit(immediate: boolean): void {
    if (this.disposed) return;
    if (immediate) {
      this.flush();
      return;
    }

    const now = this.nowFn();
    const elapsed = now - this.lastEmitMs;
    if (elapsed >= this.throttleMs) {
      this.flush();
      return;
    }

    this.dirty = true;
    if (this.timerId === null) {
      const delay = Math.max(1, this.throttleMs - elapsed);
      this.timerId = setTimeout(() => {
        this.timerId = null;
        if (!this.disposed && this.dirty) {
          this.flush();
        }
      }, delay);
    }
  }
}

export function yieldForRender(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => setTimeout(resolve, 0));
    } else {
      setTimeout(resolve, 0);
    }
  });
}

export interface ConfirmedDeliveryInfo {
  transferId: string;
  mode: TransferMode;
  fileUrl?: string;
  storagePath?: string;
  storageAccess?: StorageAccessMode;
  acknowledgedBytes?: number;
  usedFastLan: boolean;
}

export interface TransferBatchOptions<TMeta = unknown> {
  items: readonly TransferQueueItem<TMeta>[];
  lanDestinations: readonly LanDestinationGroup[];
  lanPingSucceeded: boolean;
  signal: AbortSignal;
  maxConcurrency?: number;
  progressThrottleMs?: number;
  nowFn?: () => number;

  // Network & transport policy probes
  canUseDirectWifi: () => boolean;
  hasOpenWifiChannel: () => boolean;
  waitForOpenWifiChannelOnce?: () => Promise<boolean>;
  isOnline: () => boolean;

  // Transport executors
  uploadToLan: (args: {
    endpoint: DiscoveredLanPc;
    item: TransferQueueItem<TMeta>;
    includeNote: boolean;
    signal: AbortSignal;
    onProgress: (percent: number, uploadedBytes?: number) => void;
  }) => Promise<LanUploadResult>;

  uploadToCloudOrWebRtc: (args: {
    file: File;
    item: TransferQueueItem<TMeta>;
    includeNote: boolean;
    signal: AbortSignal;
    onProgress: (progress: UploadProgress) => void;
  }) => Promise<{
    transferId: string;
    mode: TransferMode;
    fileUrl?: string;
    storagePath?: string;
    storageAccess?: StorageAccessMode;
  }>;

  // Native shared file helpers
  hydrateNativeFile: (file: NativeLazySharedFile) => File | null;
  releaseNativeFile: (file: NativeLazySharedFile) => void;
  yieldBeforeHydrate?: () => Promise<void>;

  // Callbacks
  onProgress?: (snapshot: ProgressSnapshot) => void;
  onItemConfirmed?: (item: TransferQueueItem<TMeta>, info: ConfirmedDeliveryInfo) => void;
  onLanFallback?: (reason: string) => void;
  onClearLanCache?: () => void;
  onResolvedFallbackMode?: (mode: TransferMode) => void;
}

export interface TransferBatchResult<TMeta = unknown> {
  confirmedItems: TransferQueueItem<TMeta>[];
  uncertainItems: TransferQueueItem<TMeta>[];
  failedRetryItems: TransferQueueItem<TMeta>[];
  skippedLargeNativeItems: TransferQueueItem<TMeta>[];
  unavailableShareItems: TransferQueueItem<TMeta>[];
  itemErrors: Record<string, Error>;
  noteDelivered: boolean;
  canceled: boolean;
  usedFastLan: boolean;
  fellBackFromLan: boolean;
  fallbackReason: string | null;
  finalTransport: TransferMode | null;
  firstError: Error | null;
}

function toError(err: unknown, fallbackMessage: string): Error {
  if (err instanceof Error) return err;
  if (typeof err === 'string' && err.trim()) return new Error(err);
  return new Error(fallbackMessage);
}

/**
 * Reliable, deterministic transfer batch engine shared by MobileMessengerView and automated tests.
 *
 * Guarantees:
 * - Never schedules new LAN work after fallback triggers; awaits all in-flight LAN workers first.
 * - Builds fallback queue ONLY from items without confirmed or uncertain delivery.
 * - Handles an empty remaining fallback queue as success.
 * - Preserves originalIndex & transferId; never duplicates the first-item note.
 * - Tracks per-destination confirmation and deduplicates alternate IPs per logical PC.
 * - Keeps <= maxConcurrency (2) concurrent uploads across the entire batch including fan-out.
 * - Releases native shared files ONLY after confirmed delivery to all intended targets or final cancel after workers settle.
 * - Serializes synchronous native Base64 hydration 1-at-a-time on Cloud fallback with render yield.
 * - Never sends zero-byte native placeholders over XHR or Cloud.
 */
export async function runTransferBatch<TMeta = unknown>(
  options: TransferBatchOptions<TMeta>
): Promise<TransferBatchResult<TMeta>> {
  const {
    items,
    lanDestinations,
    lanPingSucceeded,
    signal,
    maxConcurrency = MAX_CONCURRENT_UPLOADS,
    progressThrottleMs = DEFAULT_PROGRESS_THROTTLE_MS,
    nowFn,
    canUseDirectWifi,
    hasOpenWifiChannel,
    waitForOpenWifiChannelOnce,
    isOnline,
    uploadToLan,
    uploadToCloudOrWebRtc,
    hydrateNativeFile,
    releaseNativeFile,
    yieldBeforeHydrate = yieldForRender,
    onProgress,
    onItemConfirmed,
    onLanFallback,
    onClearLanCache,
    onResolvedFallbackMode,
  } = options;

  const total = items.length;
  const confirmedSet = new Set<string>();
  const uncertainSet = new Set<string>();
  const unavailableSet = new Set<string>();
  const skippedLargeSet = new Set<string>();
  const itemErrors: Record<string, Error> = {};

  // Initialize per-item destination tracking maps
  for (const item of items) {
    if (!item.confirmedDestinations) item.confirmedDestinations = new Set<string>();
    if (!item.uncertainDestinations) item.uncertainDestinations = new Set<string>();
  }

  let noteDelivered = false;
  let usedFastLan = false;
  let fellBackFromLan = false;
  let fallbackReason: string | null = null;
  let finalTransport: TransferMode | null = null;
  let firstError: Error | null = null;
  let canceled = signal.aborted;

  const recordItemError = (itemId: string, err: Error) => {
    itemErrors[itemId] = err;
    if (firstError === null) {
      firstError = err;
    }
  };

  const tracker = new BatchProgressTracker(
    items.map((item) => item.file),
    (snap) => onProgress?.(snap),
    { throttleMs: progressThrottleMs, nowFn }
  );

  // Shared upload concurrency semaphore (max 2 concurrent uploads across entire batch, including fan-out)
  const uploadSemaphore = new AsyncSemaphore(maxConcurrency);

  // Serialized hydration mutex for synchronous readSharedFileBase64 on Cloud fallback
  const hydrationSemaphore = new AsyncSemaphore(1);

  const finalizeItemConfirmed = (
    item: TransferQueueItem<TMeta>,
    slotIndex: number,
    info: ConfirmedDeliveryInfo
  ) => {
    if (confirmedSet.has(item.id)) return;
    confirmedSet.add(item.id);
    delete itemErrors[item.id];
    if (item.originalIndex === 0) {
      noteDelivered = true;
    }
    finalTransport = info.mode;
    if (info.usedFastLan) {
      usedFastLan = true;
    }
    tracker.markItemCompleted(slotIndex, info.acknowledgedBytes, info.mode);
    onItemConfirmed?.(item, info);
    // Safe release policy: release native handle ONLY after confirmed delivery to ALL intended targets
    releaseNativeFile(item.file as NativeLazySharedFile);
  };

  try {
    if (total === 0) {
      return {
        confirmedItems: [],
        uncertainItems: [],
        failedRetryItems: [],
        skippedLargeNativeItems: [],
        unavailableShareItems: [],
        itemErrors: {},
        noteDelivered: false,
        canceled,
        usedFastLan: false,
        fellBackFromLan: false,
        fallbackReason: null,
        finalTransport: null,
        firstError: null,
      };
    }

    if (signal.aborted) {
      canceled = true;
      throw new TransferCanceledError();
    }

    // =========================================================================
    // PHASE 1: Fast LAN (unlimited file sizes, zero-RAM native disk streaming)
    // =========================================================================
    let shouldAttemptFallback = lanDestinations.length === 0;

    if (lanDestinations.length > 0) {
      const hasEligibleFallbackFile = items.some(
        (item) =>
          !isOversizedNativeFile(item.file) &&
          item.file.size <=
            (canUseDirectWifi()
              ? BLUEPRINT_LIMITS.WIFI_FILE_SIZE_MAX_BYTES
              : BLUEPRINT_LIMITS.CLOUD_FILE_SIZE_MAX_BYTES)
      );

      let lanConfirmedAny = false;
      let stopSchedulingLan = false;
      let lanNextSlot = 0;

      tracker.setTransport('wifi', { isFastLan: true, connectingWifi: false });
      tracker.flush();

      const sendItemToLanGroup = async (
        item: TransferQueueItem<TMeta>,
        group: LanDestinationGroup,
        includeNote: boolean,
        onGroupProgress: (pct: number, bytes?: number) => void
      ): Promise<{ ok: true; ackBytes?: number } | { ok: false; error: Error; uncertain: boolean }> => {
        let lastErr: Error = new Error(`Could not reach ${group.pcName} on local Wi-Fi.`);

        for (const endpoint of group.endpoints) {
          if (signal.aborted) {
            return { ok: false, error: new TransferCanceledError(), uncertain: false };
          }

          const releasePermit = await uploadSemaphore.acquire();
          try {
            if (signal.aborted) {
              return { ok: false, error: new TransferCanceledError(), uncertain: false };
            }

            const res = await uploadToLan({
              endpoint,
              item,
              includeNote,
              signal,
              onProgress: onGroupProgress,
            });
            return { ok: true, ackBytes: res?.acknowledgedBytes };
          } catch (err) {
            if (isTransferCanceledError(err) || signal.aborted) {
              return { ok: false, error: new TransferCanceledError(), uncertain: false };
            }
            if (isUncertainDeliveryError(err)) {
              // Ack lost after full send — NEVER retry alternate IP or silently resend
              return { ok: false, error: toError(err, 'Delivery confirmation lost.'), uncertain: true };
            }
            if (isNativeShareUnavailableError(err)) {
              // Native share handle unavailable — do not try other IPs
              return { ok: false, error: toError(err, 'Shared file unavailable.'), uncertain: false };
            }
            const errObj = toError(err, `Local Wi-Fi upload to ${group.pcName} failed.`);
            const androidCode = getAndroidLanErrorCode(errObj);
            if (
              androidCode === 'PICK_MISSING' ||
              androidCode === 'SOURCE_READ' ||
              androidCode === 'PC_HTTP_500'
            ) {
              // File-specific / PC-disk failure: trying an alternate IP for the same PC won't help
              return { ok: false, error: errObj, uncertain: false };
            }
            lastErr = errObj;
            // Try next alternate IP for this logical PC if available
          } finally {
            releasePermit();
          }
        }

        return { ok: false, error: lastErr, uncertain: false };
      };

      const runLanWorker = async () => {
        while (!stopSchedulingLan && !signal.aborted) {
          const slotIndex = lanNextSlot++;
          if (slotIndex >= total) break;

          const item = items[slotIndex];
          const confirmedDests = item.confirmedDestinations!;
          const uncertainDests = item.uncertainDestinations!;

          const pendingGroups = lanDestinations.filter(
            (group) => !confirmedDests.has(group.pcKey) && !uncertainDests.has(group.pcKey)
          );

          if (pendingGroups.length === 0) {
            if (confirmedDests.size >= lanDestinations.length) {
              finalizeItemConfirmed(item, slotIndex, {
                transferId: item.transferId,
                mode: 'wifi',
                usedFastLan: true,
              });
            } else if (uncertainDests.size > 0) {
              uncertainSet.add(item.id);
            }
            continue;
          }

          const includeNote = item.originalIndex === 0 && !noteDelivered;
          const groupPercents = new Map<string, number>();
          const groupBytes = new Map<string, number>();
          for (const g of lanDestinations) {
            groupPercents.set(g.pcKey, confirmedDests.has(g.pcKey) ? 100 : 0);
            groupBytes.set(g.pcKey, 0);
          }

          const emitMergedProgress = () => {
            if (signal.aborted) return;
            let pctSum = 0;
            let bytesSum = 0;
            for (const g of lanDestinations) {
              pctSum += groupPercents.get(g.pcKey) ?? 0;
              bytesSum += groupBytes.get(g.pcKey) ?? 0;
            }
            const avgPct = Math.round(pctSum / lanDestinations.length);
            const avgBytes = Math.round(bytesSum / lanDestinations.length);
            tracker.updateItemProgress(slotIndex, avgPct, avgBytes > 0 ? avgBytes : undefined, 'wifi');
          };

          let maxAckBytes: number | undefined;
          let itemHadUncertain = false;
          let itemUnavailableErr: Error | null = null;
          let itemTransportErr: Error | null = null;

          // Execute destinations sequentially per item while workers run up to 2 items in parallel,
          // and every actual network send acquires uploadSemaphore (strictly <= 2 concurrent uploads).
          for (const group of pendingGroups) {
            if (signal.aborted) break;
            const outcome = await sendItemToLanGroup(item, group, includeNote, (pct, bytes) => {
              groupPercents.set(group.pcKey, pct);
              if (typeof bytes === 'number' && Number.isFinite(bytes)) {
                groupBytes.set(group.pcKey, bytes);
              }
              emitMergedProgress();
            });

            if (outcome.ok) {
              confirmedDests.add(group.pcKey);
              groupPercents.set(group.pcKey, 100);
              if (outcome.ackBytes && (!maxAckBytes || outcome.ackBytes > maxAckBytes)) {
                maxAckBytes = outcome.ackBytes;
              }
              emitMergedProgress();
            } else {
              if (isTransferCanceledError(outcome.error) || signal.aborted) {
                canceled = true;
                break;
              }
              if (outcome.uncertain) {
                uncertainDests.add(group.pcKey);
                itemHadUncertain = true;
                recordItemError(item.id, outcome.error);
              } else if (isNativeShareUnavailableError(outcome.error)) {
                itemUnavailableErr = outcome.error;
                unavailableSet.add(item.id);
                recordItemError(item.id, outcome.error);
                break;
              } else {
                itemTransportErr = outcome.error;
              }
            }
          }

          if (signal.aborted) {
            canceled = true;
            return;
          }

          // Check whether ALL intended destinations for this item are confirmed
          const allConfirmed = lanDestinations.every((g) => confirmedDests.has(g.pcKey));
          if (allConfirmed) {
            lanConfirmedAny = true;
            finalizeItemConfirmed(item, slotIndex, {
              transferId: item.transferId,
              mode: 'wifi',
              acknowledgedBytes: maxAckBytes,
              usedFastLan: true,
            });
            continue;
          }

          if (itemHadUncertain || uncertainDests.size > 0) {
            uncertainSet.add(item.id);
            if (item.originalIndex === 0) {
              // Do not risk duplicating the note if item 0 may already have reached PC
              noteDelivered = true;
            }
            if (itemTransportErr && !itemErrors[item.id]) {
              recordItemError(item.id, itemTransportErr);
            }
            continue;
          }

          if (itemUnavailableErr) {
            // Unavailable share handle: never fall back to Cloud for this item, keep running other items
            continue;
          }

          if (itemTransportErr) {
            // Do NOT release native shared file on retryable LAN failure!
            const perFileErr = isPerFileLanError(itemTransportErr);
            const androidCode = getAndroidLanErrorCode(itemTransportErr);

            // Clear stale LAN cache for network/stream errors (not local picker/source read issues)
            if (
              androidCode !== 'PICK_MISSING' &&
              androidCode !== 'SOURCE_READ' &&
              androidCode !== 'PC_HTTP_500'
            ) {
              onClearLanCache?.();
            }

            if (perFileErr) {
              // Per-file LAN failure (PICK_MISSING, SOURCE_READ, LAN_STREAM, PC_HTTP_500):
              // NEVER fail the entire batch — record error for this file and continue remaining files!
              recordItemError(item.id, itemTransportErr);
              continue;
            }

            const canFallBackToCloud =
              !lanConfirmedAny &&
              confirmedDests.size === 0 &&
              hasEligibleFallbackFile &&
              !(lanPingSucceeded && !hasEligibleFallbackFile);

            if (canFallBackToCloud) {
              // Stop scheduling NEW LAN work immediately; allow any already in-flight LAN worker to settle cleanly!
              stopSchedulingLan = true;
              fellBackFromLan = true;
              shouldAttemptFallback = true;
              if (!fallbackReason) {
                fallbackReason = isTransferTimeoutError(itemTransportErr)
                  ? 'Local Wi-Fi transfer stalled; switching remaining files to Cloud.'
                  : 'Office PC not reachable on local Wi-Fi; switching remaining files to Cloud.';
              }
              return;
            }

            // Already confirmed some LAN deliveries, multi-PC partial failure, or LAN-only oversized batch:
            // keep failed item(s) intact for LAN retry AND continue sending all remaining files!
            recordItemError(item.id, itemTransportErr);
            continue;
          }
        }
      };

      const lanWorkerCount = Math.min(maxConcurrency, total);
      await Promise.all(Array.from({ length: lanWorkerCount }, () => runLanWorker()));

      if (signal.aborted) {
        canceled = true;
        throw new TransferCanceledError();
      }

      if (fellBackFromLan) {
        onLanFallback?.(fallbackReason || 'Switched to Cloud delivery.');
      }
    }

    // =========================================================================
    // PHASE 2: WebRTC Direct Wi-Fi (<= 250 MB) & Cloud Relay (<= 50 MB)
    // =========================================================================
    if (shouldAttemptFallback && !signal.aborted) {
      // Build fallback queue STRICTLY from items without confirmed, uncertain, or unavailable status
      const fallbackEntries: Array<{ item: TransferQueueItem<TMeta>; slotIndex: number }> = [];
      for (let i = 0; i < total; i++) {
        const item = items[i];
        if (confirmedSet.has(item.id) || uncertainSet.has(item.id) || unavailableSet.has(item.id)) {
          continue;
        }
        // Reset any partial LAN progress for items moving to fallback
        tracker.resetItem(i);

        if (isOversizedNativeFile(item.file)) {
          // Keep oversized native shared files UNRELEASED for LAN retry
          skippedLargeSet.add(item.id);
          recordItemError(
            item.id,
            new Error('Files over 50 MB require Office Wi-Fi with the PC app open.')
          );
          continue;
        }

        fallbackEntries.push({ item, slotIndex: i });
      }

      // Empty remaining fallback queue = all items were already confirmed (or only uncertain/skipped remain)
      if (fallbackEntries.length === 0) {
        if (skippedLargeSet.size > 0 && confirmedSet.size === 0 && uncertainSet.size === 0) {
          firstError = new Error(
            'Files over 50 MB require Office Wi-Fi with the PC app open.'
          );
        }
      } else {
        // Wait for WebRTC preconnector AT MOST ONCE per batch (never per file)
        if (canUseDirectWifi() && !hasOpenWifiChannel() && waitForOpenWifiChannelOnce) {
          tracker.setTransport('wifi', { isFastLan: false, connectingWifi: true });
          tracker.flush();
          await waitForOpenWifiChannelOnce();
          if (signal.aborted) {
            canceled = true;
            throw new TransferCanceledError();
          }
        }

        const wifiOpen = hasOpenWifiChannel();
        const resolvedMode: TransferMode = wifiOpen ? 'wifi' : 'cloud';
        finalTransport = resolvedMode;
        onResolvedFallbackMode?.(resolvedMode);
        tracker.setTransport(resolvedMode, { isFastLan: false, connectingWifi: false });
        tracker.flush();

        if (!wifiOpen && !isOnline()) {
          const offlineErr = new Error(
            'Connect to Office Wi-Fi with the PC app open, or turn on internet.'
          );
          for (const { item } of fallbackEntries) {
            recordItemError(item.id, offlineErr);
          }
        } else {
          // Apply size limits PER FILE (never reject the whole batch because one file exceeds the limit)
          const eligibleEntries: Array<{ item: TransferQueueItem<TMeta>; slotIndex: number }> = [];
          for (const entry of fallbackEntries) {
            if (entry.item.file.size > BLUEPRINT_LIMITS.WIFI_FILE_SIZE_MAX_BYTES) {
              recordItemError(
                entry.item.id,
                new Error(
                  'Files over 250 MB require the SiteDrop Windows app open on the same Office Wi-Fi.'
                )
              );
              continue;
            }
            if (!wifiOpen && entry.item.file.size > BLUEPRINT_LIMITS.CLOUD_FILE_SIZE_MAX_BYTES) {
              recordItemError(
                entry.item.id,
                new Error('Files over 50 MB require Office Wi-Fi with the PC app open.')
              );
              continue;
            }
            eligibleEntries.push(entry);
          }

          if (eligibleEntries.length > 0) {
            // Execute fallback uploads:
            // - Over Cloud: up to maxConcurrency (2) concurrent workers, with 1-at-a-time serialized native hydration
            // - Over WebRTC DataChannel: 1 sequential stream (matches existing WebRTC channel protocol)
            const fallbackConcurrency = wifiOpen
              ? 1
              : Math.min(maxConcurrency, eligibleEntries.length);
            let nextFallbackIdx = 0;

            const runFallbackWorker = async () => {
              while (!signal.aborted) {
                const entryIdx = nextFallbackIdx++;
                if (entryIdx >= eligibleEntries.length) break;

                const { item, slotIndex } = eligibleEntries[entryIdx];
                const lazyFile = item.file as NativeLazySharedFile;
                let fileToUpload: File | null = item.file;

                try {
                  if (lazyFile.__nativeShareId) {
                    // Serialize synchronous readSharedFileBase64 one file at a time with render yield
                    const releaseHydrate = await hydrationSemaphore.acquire();
                    try {
                      if (signal.aborted) {
                        canceled = true;
                        return;
                      }
                      await yieldBeforeHydrate();
                      if (signal.aborted) {
                        canceled = true;
                        return;
                      }
                      const hydrated = hydrateNativeFile(lazyFile);
                      if (!hydrated || hydrated.size <= 0) {
                        throw new NativeShareUnavailableError(
                          'Shared file could not be read from device. Please share it again.'
                        );
                      }
                      fileToUpload = hydrated;
                    } finally {
                      releaseHydrate();
                    }
                  }

                  // Guard: NEVER pass a zero-byte native placeholder to Cloud/WebRTC
                  if (
                    !fileToUpload ||
                    ((fileToUpload as NativeLazySharedFile).__nativeShareId && fileToUpload.size <= 0)
                  ) {
                    throw new NativeShareUnavailableError(
                      'Shared file could not be read from device. Please share it again.'
                    );
                  }

                  const releasePermit = await uploadSemaphore.acquire();
                  let result: {
                    transferId: string;
                    mode: TransferMode;
                    fileUrl?: string;
                    storagePath?: string;
                    storageAccess?: StorageAccessMode;
                  };
                  const uploadedFileBytes = fileToUpload.size;
                  try {
                    if (signal.aborted) {
                      canceled = true;
                      return;
                    }

                    const includeNote = item.originalIndex === 0 && !noteDelivered;
                    result = await uploadToCloudOrWebRtc({
                      file: fileToUpload,
                      item,
                      includeNote,
                      signal,
                      onProgress: (progress) => {
                        if (signal.aborted) return;
                        tracker.updateItemProgress(
                          slotIndex,
                          progress.percent,
                          progress.uploadedBytes,
                          progress.mode
                        );
                      },
                    });
                  } finally {
                    releasePermit();
                    // Drop reference to decoded File immediately so GC can reclaim bytes
                    fileToUpload = null;
                  }

                  if (signal.aborted) {
                    canceled = true;
                    return;
                  }

                  finalizeItemConfirmed(item, slotIndex, {
                    transferId: result.transferId,
                    mode: result.mode,
                    fileUrl: result.fileUrl,
                    storagePath: result.storagePath,
                    storageAccess: result.storageAccess,
                    acknowledgedBytes: uploadedFileBytes > 0 ? uploadedFileBytes : undefined,
                    usedFastLan: false,
                  });
                } catch (err) {
                  fileToUpload = null;
                  if (isTransferCanceledError(err) || signal.aborted) {
                    canceled = true;
                    return;
                  }
                  if (isUncertainDeliveryError(err)) {
                    uncertainSet.add(item.id);
                    if (item.originalIndex === 0) noteDelivered = true;
                    recordItemError(item.id, toError(err, 'Delivery confirmation lost.'));
                  } else if (isNativeShareUnavailableError(err)) {
                    unavailableSet.add(item.id);
                    recordItemError(
                      item.id,
                      toError(
                        err,
                        'Shared file could not be read from device. Please share it again.'
                      )
                    );
                  } else {
                    // Retryable failure: DO NOT release native shared file! Keep it ready for retry.
                    recordItemError(item.id, toError(err, 'Could not send file.'));
                  }
                }
              }
            };

            await Promise.all(
              Array.from({ length: fallbackConcurrency }, () => runFallbackWorker())
            );

            if (signal.aborted) {
              canceled = true;
              throw new TransferCanceledError();
            }
          }
        }
      }
    }
  } catch (err) {
    if (isTransferCanceledError(err) || signal.aborted) {
      canceled = true;
    } else if (firstError === null) {
      firstError = toError(err, 'Could not send file.');
    }
  } finally {
    // Flush final progress snapshot immediately before disposing
    tracker.flush();
    tracker.dispose();
  }

  // Partition final outcomes cleanly (each item belongs to at most one bucket)
  const confirmedItems: TransferQueueItem<TMeta>[] = [];
  const uncertainItems: TransferQueueItem<TMeta>[] = [];
  const failedRetryItems: TransferQueueItem<TMeta>[] = [];
  const skippedLargeNativeItems: TransferQueueItem<TMeta>[] = [];
  const unavailableShareItems: TransferQueueItem<TMeta>[] = [];

  for (const item of items) {
    if (confirmedSet.has(item.id)) {
      confirmedItems.push(item);
    } else if (uncertainSet.has(item.id)) {
      uncertainItems.push(item);
    } else if (unavailableSet.has(item.id)) {
      unavailableShareItems.push(item);
    } else if (skippedLargeSet.has(item.id)) {
      skippedLargeNativeItems.push(item);
    } else {
      failedRetryItems.push(item);
    }
  }

  // On final user cancel, all in-flight workers have now settled — release remaining native handles safely
  if (canceled) {
    for (const item of failedRetryItems) {
      releaseNativeFile(item.file as NativeLazySharedFile);
    }
    for (const item of skippedLargeNativeItems) {
      releaseNativeFile(item.file as NativeLazySharedFile);
    }
  }

  return {
    confirmedItems,
    uncertainItems,
    failedRetryItems,
    skippedLargeNativeItems,
    unavailableShareItems,
    itemErrors,
    noteDelivered,
    canceled,
    usedFastLan,
    fellBackFromLan,
    fallbackReason,
    finalTransport,
    firstError,
  };
}
