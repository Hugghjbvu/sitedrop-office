import type { OfficePc, TargetPc, TaskTag } from '../types';
import { inferMimeTypeFromFile, visibleTask } from './validation';

export const DEFAULT_LAN_PORT = 4545;
export const MAX_LAN_IPS = 12;

export interface DiscoveredLanPc {
  pcName: string;
  ip: string;
  port: number;
  url: string;
}

export interface LanUploadMeta {
  senderUid?: string;
  recipientUid?: string;
  senderName: string;
  senderRole: string;
  fileName: string;
  mimeType: string;
  fileSize?: number;
  taskTag: TaskTag;
  urgent?: boolean;
  note: string;
  targetPc: TargetPc;
  transferId: string;
  forwarded?: boolean;
}

export class TransferCanceledError extends Error {
  constructor(message = 'Transfer canceled') {
    super(message);
    this.name = 'TransferCanceledError';
  }
}

export class TransferTimeoutError extends Error {
  constructor(message = 'Transfer stalled due to network inactivity.') {
    super(message);
    this.name = 'TransferTimeoutError';
  }
}

export class NativeShareUnavailableError extends Error {
  constructor(
    message = 'Shared file is no longer available on this device. Please share it again.'
  ) {
    super(message);
    this.name = 'NativeShareUnavailableError';
  }
}

export type AndroidLanErrorCode =
  | 'PICK_MISSING'
  | 'SOURCE_READ'
  | 'PC_CONNECT'
  | 'LAN_STREAM'
  | 'PC_HTTP_500'
  | 'ACK_LOST';

const ANDROID_LAN_ERROR_CODES: readonly AndroidLanErrorCode[] = [
  'PICK_MISSING',
  'SOURCE_READ',
  'PC_CONNECT',
  'LAN_STREAM',
  'PC_HTTP_500',
  'ACK_LOST',
];

export class LanTransferError extends Error {
  readonly code: AndroidLanErrorCode;
  readonly statusCode?: number;

  constructor(code: AndroidLanErrorCode, message: string, statusCode?: number) {
    super(message);
    this.name = 'LanTransferError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export class UncertainDeliveryError extends Error {
  readonly code: AndroidLanErrorCode = 'ACK_LOST';

  constructor(
    message = 'Upload finished sending, but PC confirmation was lost. Check the PC before retrying.'
  ) {
    super(message);
    this.name = 'UncertainDeliveryError';
  }
}

export function isTransferCanceledError(error: unknown): boolean {
  if (error instanceof TransferCanceledError) return true;
  if (error instanceof Error && error.name === 'AbortError') return true;
  if (error instanceof Error && error.name === 'TransferCanceledError') return true;
  return false;
}

export function isTransferTimeoutError(error: unknown): boolean {
  if (error instanceof TransferTimeoutError) return true;
  if (error instanceof Error && error.name === 'TransferTimeoutError') return true;
  return false;
}

export function isNativeShareUnavailableError(error: unknown): boolean {
  if (error instanceof NativeShareUnavailableError) return true;
  if (error instanceof Error && error.name === 'NativeShareUnavailableError') return true;
  return false;
}

export function isUncertainDeliveryError(error: unknown): boolean {
  if (error instanceof UncertainDeliveryError) return true;
  if (error instanceof Error && error.name === 'UncertainDeliveryError') return true;
  if (error instanceof LanTransferError && error.code === 'ACK_LOST') return true;
  return false;
}

export function isLanTransferError(error: unknown): error is LanTransferError {
  if (error instanceof LanTransferError) return true;
  return (
    error instanceof Error &&
    error.name === 'LanTransferError' &&
    'code' in error &&
    typeof (error as { code?: unknown }).code === 'string'
  );
}

export function parseAndroidLanErrorCode(
  statusCode: number,
  detail: string
): AndroidLanErrorCode | null {
  const candidates: string[] = [];
  const trimmed = (detail || '').trim();
  if (trimmed) {
    candidates.push(trimmed);
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        const parsed = JSON.parse(trimmed) as Record<string, unknown>;
        for (const key of ['code', 'errorCode', 'error', 'message', 'reason']) {
          if (typeof parsed[key] === 'string' && parsed[key].trim()) {
            candidates.push(parsed[key].trim());
          }
        }
      } catch {
        // Ignore malformed JSON
      }
    }
  }

  for (const text of candidates) {
    const upper = text.toUpperCase();
    for (const code of ANDROID_LAN_ERROR_CODES) {
      if (
        upper === code ||
        upper.startsWith(`${code}:`) ||
        upper.startsWith(`${code} `) ||
        upper.includes(code)
      ) {
        return code;
      }
    }
  }

  if (Number.isFinite(statusCode) && statusCode >= 500) {
    return 'PC_HTTP_500';
  }

  return null;
}

export function getAndroidLanErrorCode(error: unknown): AndroidLanErrorCode | null {
  if (isUncertainDeliveryError(error)) return 'ACK_LOST';
  if (isLanTransferError(error)) return error.code;
  if (error && typeof error === 'object' && 'code' in error) {
    const rawCode = String((error as { code?: unknown }).code || '').toUpperCase();
    if (ANDROID_LAN_ERROR_CODES.includes(rawCode as AndroidLanErrorCode)) {
      return rawCode as AndroidLanErrorCode;
    }
  }
  const msg =
    typeof error === 'string'
      ? error
      : error instanceof Error
        ? error.message
        : '';
  return parseAndroidLanErrorCode(0, msg);
}

/**
 * Returns true when a LAN upload error applies to a single file (or single transfer stream)
 * rather than proving the target PC is completely unreachable on the network.
 * Per-file errors must NEVER abort the remaining files in a bulk transfer batch.
 */
export function isPerFileLanError(error: unknown): boolean {
  if (isNativeShareUnavailableError(error) || isUncertainDeliveryError(error)) {
    return true;
  }
  const code = getAndroidLanErrorCode(error);
  return (
    code === 'PICK_MISSING' ||
    code === 'SOURCE_READ' ||
    code === 'LAN_STREAM' ||
    code === 'PC_HTTP_500' ||
    code === 'ACK_LOST'
  );
}

export interface LanUploadResult {
  acknowledgedBytes?: number;
  statusCode?: number;
  body?: string;
}

export function parseAckBytesFromBody(body: unknown): number | undefined {
  if (typeof body !== 'string' || !body.trim()) return undefined;
  try {
    const parsed = JSON.parse(body) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return undefined;
    for (const key of [
      'fileSize',
      'bytes',
      'receivedBytes',
      'bytesReceived',
      'writtenBytes',
      'bytesWritten',
      'size',
    ]) {
      const val = parsed[key];
      const num =
        typeof val === 'number' ? val : typeof val === 'string' && val.trim() ? Number(val) : NaN;
      if (Number.isFinite(num) && num > 0) {
        return Math.round(num);
      }
    }
  } catch {
    // Plain text ack such as "OK"
  }
  return undefined;
}

const IPV4_REGEX = /^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$/;

export function isValidNonLoopbackIpv4(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 45) return false;
  const match = IPV4_REGEX.exec(trimmed);
  if (!match) return false;
  const a = Number(match[1]);
  const b = Number(match[2]);
  const c = Number(match[3]);
  const d = Number(match[4]);
  if (a > 255 || b > 255 || c > 255 || d > 255) return false;
  // Filter out loopback (127.x.x.x) and unspecified (0.0.0.0)
  if (a === 127 || trimmed === '0.0.0.0') return false;
  return true;
}

export function extractNonLoopbackIpv4s(sources: readonly unknown[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  const pushCandidate = (value: unknown) => {
    if (result.length >= MAX_LAN_IPS) return;
    if (typeof value !== 'string') return;
    const trimmed = value.trim();
    if (!isValidNonLoopbackIpv4(trimmed)) return;
    if (seen.has(trimmed)) return;
    seen.add(trimmed);
    result.push(trimmed);
  };

  for (const source of sources) {
    if (Array.isArray(source)) {
      for (const item of source) {
        pushCandidate(item);
      }
    } else {
      pushCandidate(source);
    }
  }

  return result;
}

export function normalizeLanPort(rawPort: unknown): number {
  const num =
    typeof rawPort === 'number'
      ? rawPort
      : typeof rawPort === 'string'
        ? Number(rawPort.trim())
        : NaN;
  if (Number.isInteger(num) && num >= 1 && num <= 65535) {
    return num;
  }
  return DEFAULT_LAN_PORT;
}

interface PendingNativeLanUpload {
  expectedBytes: number;
  lastUploadedBytes: number;
  onProgress?: (percent: number, uploadedBytes: number) => void;
  resolve: (result: LanUploadResult) => void;
  reject: (error: Error) => void;
  cleanup: () => void;
  settled: boolean;
}

const LAN_CACHE_TTL_MS = 60_000;
export const DEFAULT_XHR_INACTIVITY_TIMEOUT_MS = 45_000;

interface CachedLanEndpointEntry {
  endpoint: DiscoveredLanPc;
  verifiedAt: number;
}

interface CachedPingEntry {
  ok: boolean;
  checkedAt: number;
}

const activeNativeLanUploads = new Map<string, PendingNativeLanUpload>();
const verifiedLanEndpointCache = new Map<string, CachedLanEndpointEntry>();
const pingResultCache = new Map<string, CachedPingEntry>();
let globalCallbacksRegistered = false;

export function resetLanTransferStateForTests(): void {
  for (const [, entry] of activeNativeLanUploads) {
    entry.cleanup();
  }
  activeNativeLanUploads.clear();
  verifiedLanEndpointCache.clear();
  pingResultCache.clear();
  globalCallbacksRegistered = false;
}

function normalizePcKey(pcName: string): string {
  return pcName.trim().toLowerCase();
}

function getFreshCachedLanPc(pcName: string): DiscoveredLanPc | null {
  const key = normalizePcKey(pcName);
  if (!key) return null;
  const entry = verifiedLanEndpointCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.verifiedAt > LAN_CACHE_TTL_MS) {
    verifiedLanEndpointCache.delete(key);
    return null;
  }
  return entry.endpoint;
}

function setCachedLanPcEntry(pcName: string, endpoint: DiscoveredLanPc): void {
  const key = normalizePcKey(pcName);
  if (!key) return;
  verifiedLanEndpointCache.set(key, { endpoint, verifiedAt: Date.now() });
}

export function clearCachedLanPc(pcName?: string): void {
  if (!pcName) {
    verifiedLanEndpointCache.clear();
    pingResultCache.clear();
    return;
  }
  const key = normalizePcKey(pcName);
  if (!key) return;
  const prev = verifiedLanEndpointCache.get(key);
  if (prev?.endpoint.ip) {
    pingResultCache.delete(`${prev.endpoint.ip}:${prev.endpoint.port}`);
  }
  verifiedLanEndpointCache.delete(key);
}

function settleNativeLanUpload(
  uploadId: string,
  outcome: { ok: true; result: LanUploadResult } | { ok: false; error: Error }
): void {
  const entry = activeNativeLanUploads.get(uploadId);
  if (!entry || entry.settled) return;
  entry.settled = true;
  activeNativeLanUploads.delete(uploadId);
  entry.cleanup();

  if (outcome.ok) {
    const finalBytes =
      outcome.result.acknowledgedBytes ??
      (entry.lastUploadedBytes > 0 ? entry.lastUploadedBytes : entry.expectedBytes);
    entry.onProgress?.(100, finalBytes);
    entry.resolve(outcome.result);
  } else {
    entry.reject(outcome.error);
  }
}

function ensureGlobalLanCallbacksRegistered(): void {
  if (typeof window === 'undefined' || globalCallbacksRegistered) return;
  globalCallbacksRegistered = true;

  window.__siteDropLanProgress = (
    uploadId: string,
    percent: number,
    uploadedBytes: number
  ) => {
    const entry = activeNativeLanUploads.get(uploadId);
    if (!entry || entry.settled) return;
    // Never report 100% before PC acknowledgement arrives
    const safePct = Number.isFinite(percent)
      ? Math.max(0, Math.min(99, Math.round(percent)))
      : 0;
    const safeBytes = Number.isFinite(uploadedBytes) && uploadedBytes >= 0 ? uploadedBytes : 0;
    if (safeBytes > entry.lastUploadedBytes) {
      entry.lastUploadedBytes = safeBytes;
    }
    entry.onProgress?.(safePct, safeBytes);
  };

  window.__siteDropLanComplete = (
    uploadId: string,
    ok: boolean,
    statusCode: number,
    bodyOrError: string
  ) => {
    const entry = activeNativeLanUploads.get(uploadId);
    if (!entry || entry.settled) return;

    // Compatibility: handle both 4-arg (uploadId, ok, statusCode, body) and 3-arg (uploadId, ok, body)
    const resolvedStatus = typeof statusCode === 'number' ? statusCode : ok ? 200 : 0;
    const resolvedBody =
      typeof bodyOrError === 'string'
        ? bodyOrError
        : typeof statusCode === 'string'
          ? statusCode
          : '';

    if (ok) {
      const acknowledgedBytes = parseAckBytesFromBody(resolvedBody);
      settleNativeLanUpload(uploadId, {
        ok: true,
        result: {
          acknowledgedBytes,
          statusCode: resolvedStatus,
          body: resolvedBody,
        },
      });
      return;
    }

    const detail = resolvedBody.trim();
    const lowerDetail = detail.toLowerCase();
    if (lowerDetail.includes('cancel')) {
      settleNativeLanUpload(uploadId, { ok: false, error: new TransferCanceledError() });
      return;
    }

    const androidCode = parseAndroidLanErrorCode(resolvedStatus, detail);
    if (androidCode === 'ACK_LOST') {
      settleNativeLanUpload(uploadId, {
        ok: false,
        error: new UncertainDeliveryError(
          detail || 'ACK_LOST: Upload finished, but PC confirmation was lost.'
        ),
      });
      return;
    }
    if (androidCode) {
      settleNativeLanUpload(uploadId, {
        ok: false,
        error: new LanTransferError(
          androidCode,
          detail || `${androidCode}: Local Wi-Fi transfer failed.`,
          resolvedStatus
        ),
      });
      return;
    }

    if (lowerDetail.includes('timeout') || lowerDetail.includes('timed out')) {
      settleNativeLanUpload(uploadId, {
        ok: false,
        error: new TransferTimeoutError(detail || 'Local Wi-Fi transfer timed out.'),
      });
      return;
    }
    if (
      lowerDetail.includes('ack') ||
      lowerDetail.includes('unexpected end') ||
      (resolvedStatus === 0 &&
        entry.expectedBytes > 0 &&
        entry.lastUploadedBytes >= entry.expectedBytes &&
        (lowerDetail.includes('eof') || lowerDetail.includes('reset') || lowerDetail.includes('closed')))
    ) {
      settleNativeLanUpload(uploadId, {
        ok: false,
        error: new UncertainDeliveryError(
          detail || 'Upload finished sending, but PC acknowledgement was lost.'
        ),
      });
      return;
    }
    settleNativeLanUpload(uploadId, {
      ok: false,
      error: new Error(detail || `LAN upload failed (HTTP ${resolvedStatus || 0}).`),
    });
  };
}

export function isAndroidNativeApp(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return Boolean(window.siteDropAndroid?.isAndroidApp?.());
  } catch {
    return false;
  }
}

function hasNativeLanUploader(): boolean {
  if (!isAndroidNativeApp()) return false;
  try {
    return typeof window.siteDropAndroid?.uploadToLan === 'function';
  } catch {
    return false;
  }
}

function hasNativeSharedLanUploader(): boolean {
  if (!isAndroidNativeApp()) return false;
  try {
    return typeof window.siteDropAndroid?.uploadSharedToLan === 'function';
  } catch {
    return false;
  }
}

function hasNativeLanPing(): boolean {
  if (!isAndroidNativeApp()) return false;
  try {
    return typeof window.siteDropAndroid?.pingLanPc === 'function';
  } catch {
    return false;
  }
}

function isValidLanHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function discoverLanPcs(): DiscoveredLanPc[] {
  if (!isAndroidNativeApp()) return [];
  try {
    const raw = window.siteDropAndroid?.discoverLanPcs?.();
    if (typeof raw !== 'string' || !raw.trim()) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];

    const results: DiscoveredLanPc[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const pcName = typeof rec.pcName === 'string' ? rec.pcName.trim() : '';
      const rawIp = typeof rec.ip === 'string' ? rec.ip.trim() : '';
      const ip = isValidNonLoopbackIpv4(rawIp) ? rawIp : '';
      const validPort =
        rec.port !== undefined && rec.port !== null && rec.port !== ''
          ? normalizeLanPort(rec.port)
          : DEFAULT_LAN_PORT;
      const explicitUrl =
        typeof rec.url === 'string' ? rec.url.trim().replace(/\/+$/, '') : '';
      const derivedUrl = ip ? `http://${ip}:${validPort}` : '';
      const url = derivedUrl || explicitUrl;

      if (!pcName || !url || !isValidLanHttpUrl(url)) continue;
      results.push({ pcName, ip, port: validPort, url });
    }
    return results;
  } catch {
    return [];
  }
}

/**
 * Checks reachability of an Office PC over LAN with a 60-second in-memory cache
 * so repeated lookups never stall the Android WebView main thread.
 */
export function pingLanPc(
  ip: string,
  port: number,
  options?: { forceFresh?: boolean }
): boolean {
  if (!isAndroidNativeApp() || !isValidNonLoopbackIpv4(ip)) return false;
  const cleanIp = ip.trim();
  const safePort = normalizeLanPort(port);
  const cacheKey = `${cleanIp}:${safePort}`;
  const now = Date.now();

  if (!options?.forceFresh) {
    const cached = pingResultCache.get(cacheKey);
    if (cached && now - cached.checkedAt <= LAN_CACHE_TTL_MS) {
      return cached.ok;
    }
  }

  try {
    if (typeof window.siteDropAndroid?.pingLanPc === 'function') {
      const ok = Boolean(window.siteDropAndroid.pingLanPc(cleanIp, safePort));
      if (ok) pingResultCache.set(cacheKey, { ok, checkedAt: Date.now() });
      else pingResultCache.delete(cacheKey);
      return ok;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Instant, non-blocking passive LAN lookup for UI status indicators.
 * Uses only the 60s verified cache and the in-memory UDP broadcast list — NEVER calls pingLanPc().
 */
export function findPassiveMatchingLanPcs(
  targetPc: TargetPc,
  discoveredBroadcast?: readonly DiscoveredLanPc[]
): DiscoveredLanPc[] {
  if (!isAndroidNativeApp()) return [];
  const normalizedTarget = normalizePcKey(typeof targetPc === 'string' ? targetPc : '');
  if (!normalizedTarget || normalizedTarget === 'all pcs') return [];

  const cached = getFreshCachedLanPc(normalizedTarget);
  if (cached) return [cached];

  const list = discoveredBroadcast ?? discoverLanPcs();
  const matched = list.find((item) => normalizePcKey(item.pcName) === normalizedTarget);
  return matched ? [matched] : [];
}

/**
 * Resolves a verified reachable Fast LAN endpoint for a specific Office PC:
 * 1. Returns valid 60s cached endpoint immediately (0ms).
 * 2. Matches instant UDP broadcast list before probing Firestore IPs.
 * 3. Probes Firestore office_pcs LAN IPs using 60s-cached pingLanPc().
 */
function resolveLanEndpointForPc(
  pcName: string,
  officePcs: readonly OfficePc[],
  options?: {
    skipCache?: boolean;
    discoveredOverride?: readonly DiscoveredLanPc[];
  }
): DiscoveredLanPc | null {
  if (!isAndroidNativeApp()) return null;
  const normalizedTarget = normalizePcKey(pcName);
  if (!normalizedTarget || normalizedTarget === 'all pcs') return null;

  if (options?.skipCache) {
    clearCachedLanPc(normalizedTarget);
  } else {
    const cached = getFreshCachedLanPc(normalizedTarget);
    if (cached) return cached;
  }

  const pcDoc = officePcs.find((item) => normalizePcKey(item.name) === normalizedTarget);
  const discovered = options?.discoveredOverride ?? discoverLanPcs();
  const canPing = hasNativeLanPing();

  // Check instant UDP match first (fast path when PC is actively broadcasting on LAN)
  for (const item of discovered) {
    if (normalizePcKey(item.pcName) !== normalizedTarget) continue;
    const port = normalizeLanPort(item.port);
    if (item.ip) {
      if (!canPing || pingLanPc(item.ip, port, { forceFresh: options?.skipCache })) {
        const endpoint: DiscoveredLanPc = {
          pcName: pcDoc?.name ?? item.pcName,
          ip: item.ip,
          port,
          url: `http://${item.ip}:${port}`,
        };
        setCachedLanPcEntry(normalizedTarget, endpoint);
        return endpoint;
      }
    } else if (!canPing && item.url) {
      setCachedLanPcEntry(normalizedTarget, item);
      return item;
    }
  }

  // Fallback to Firestore office_pcs LAN IPs (for routers that block UDP broadcast)
  if (pcDoc && canPing) {
    const candidateIps = extractNonLoopbackIpv4s([pcDoc.lanIp, pcDoc.lanIps]);
    const port = normalizeLanPort(pcDoc.lanPort);
    for (const ip of candidateIps) {
      if (pingLanPc(ip, port, { forceFresh: options?.skipCache })) {
        const endpoint: DiscoveredLanPc = {
          pcName: pcDoc.name,
          ip,
          port,
          url: `http://${ip}:${port}`,
        };
        setCachedLanPcEntry(normalizedTarget, endpoint);
        return endpoint;
      }
    }
  }

  return null;
}

export function resolveMatchingLanPcs(
  targetPc: TargetPc,
  officePcs: readonly OfficePc[],
  options?: {
    skipCache?: boolean;
    discoveredOverride?: readonly DiscoveredLanPc[];
  }
): DiscoveredLanPc[] {
  if (!isAndroidNativeApp()) return [];
  const cleanTarget = typeof targetPc === 'string' ? targetPc.trim() : '';
  if (!cleanTarget || cleanTarget.toLowerCase() === 'all pcs') return [];

  const resolved = resolveLanEndpointForPc(cleanTarget, officePcs, options);
  return resolved ? [resolved] : [];
}

/**
 * Defers LAN endpoint verification onto the next macrotask via setTimeout(..., 0)
 * so UI taps (PC selection, Send button) paint in <16ms before any native ping runs.
 */
export function resolveMatchingLanPcsAsync(
  targetPc: TargetPc,
  officePcs: readonly OfficePc[],
  options?: {
    skipCache?: boolean;
    discoveredOverride?: readonly DiscoveredLanPc[];
  }
): Promise<DiscoveredLanPc[]> {
  if (!isAndroidNativeApp()) return Promise.resolve([]);
  const cleanTarget = typeof targetPc === 'string' ? targetPc.trim() : '';
  const broadcast = options?.discoveredOverride ?? discoverLanPcs();
  if (!options?.skipCache) {
    const cached = getFreshCachedLanPc(cleanTarget);
    if (cached) {
      const live = broadcast.filter(p => normalizePcKey(p.pcName) === normalizePcKey(cleanTarget));
      if (!live.length || live.some(p => p.ip === cached.ip && p.port === cached.port)) {
        return Promise.resolve([cached]);
      }
      // DHCP changed. Don't send a file to the previous address.
      clearCachedLanPc(cleanTarget);
    }
  }
  return new Promise((resolve) => {
    window.setTimeout(() => {
      resolve(resolveMatchingLanPcs(targetPc, officePcs, {...options, discoveredOverride: broadcast}));
    }, 0);
  });
}

// Retry only an explicit connection refusal before the first byte.
// Timeouts, stream failures and missing acknowledgements are never replayed.
export async function sendWithLanRecovery(
  endpoint: DiscoveredLanPc,
  send: (pc: DiscoveredLanPc, progress: (pct: number, bytes?: number) => void) => Promise<LanUploadResult>,
  refresh: () => Promise<DiscoveredLanPc[]>,
  signal: AbortSignal,
  report: (pct: number, bytes?: number) => void
): Promise<LanUploadResult> {
  let started = false;
  try {
    return await send(endpoint, (pct, bytes) => {
      if (pct > 0 || (bytes ?? 0) > 0) started = true;
      report(pct, bytes);
    });
  } catch (error) {
    if (started || signal.aborted || isUncertainDeliveryError(error) ||
        getAndroidLanErrorCode(error) !== 'PC_CONNECT') throw error;
    clearCachedLanPc(endpoint.pcName);
    const next = (await refresh()).find(p => normalizePcKey(p.pcName) === normalizePcKey(endpoint.pcName));
    if (signal.aborted) throw new TransferCanceledError();
    if (!next) throw error;
    return send(next, report);
  }
}

export function cancelNativeLanUpload(uploadId: string): void {
  if (!uploadId) return;
  try {
    window.siteDropAndroid?.cancelLanUpload?.(uploadId);
  } catch {
    // Ignore native cancellation error
  }
  settleNativeLanUpload(uploadId, { ok: false, error: new TransferCanceledError() });
}

export function generateLanUploadId(): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `lan_${Date.now().toString(36)}_${hex}`;
}

function buildLanUploadHeadersJson(
  meta: LanUploadMeta,
  realFileName: string,
  realMimeType: string,
  fileSize: number
): string {
  const encodedFileName = encodeURIComponent(realFileName);
  const encodedSenderName = encodeURIComponent(meta.senderName);
  const encodedSenderRole = encodeURIComponent(meta.senderRole);
  const encodedAction = encodeURIComponent(visibleTask(meta.transferId, meta.taskTag) || 'File');
  const encodedTargetPc = encodeURIComponent(meta.targetPc);
  const encodedMessageId = encodeURIComponent(meta.transferId);
  const encodedNote = encodeURIComponent(meta.note);
  const urgentValue = meta.urgent ? 'true' : 'false';

  const headers: Record<string, string> = {
    'X-File-Name': encodedFileName,
    'X-Filename': encodedFileName,
    'X-Mime-Type': realMimeType,
    'X-File-Type': realMimeType,
    'X-Sender-Name': encodedSenderName,
    'X-Staff-Name': encodedSenderName,
    'X-Sender-Role': encodedSenderRole,
    'X-Staff-Role': encodedSenderRole,
    'X-Action': encodedAction,
    'X-Task-Tag': encodedAction,
    'X-Urgent': urgentValue,
    'X-Pc-Name': encodedTargetPc,
    'X-Target-Pc': encodedTargetPc,
    'X-Message-Id': encodedMessageId,
    'X-Transfer-Id': encodedMessageId,
    'X-File-Size': String(fileSize),
    'X-Note': encodedNote,
  };
  if (meta.senderUid) {
    // Non-authoritative routing hint only; Desktop receiver verifies identity via Desktop EXE v1.4.32
    // or TLS-protected Firestore sentReceipts/{transferId}. Never transmit Firebase bearer tokens over plain HTTP.
    headers['X-Sender-Uid'] = encodeURIComponent(meta.senderUid);
  }
  if (meta.recipientUid) {
    headers['X-Recipient-Uid'] = encodeURIComponent(meta.recipientUid);
  }
  if (meta.forwarded) {
    headers['X-Forwarded'] = 'true';
  }
  delete headers['Authorization'];
  delete headers['X-Auth-Token'];
  return JSON.stringify(headers);
}

function buildLanUploadQueryString(
  meta: LanUploadMeta,
  realFileName: string,
  realMimeType: string,
  fileSize: number
): string {
  const parts = [
    `fileName=${encodeURIComponent(realFileName)}`,
    `filename=${encodeURIComponent(realFileName)}`,
    `mimeType=${encodeURIComponent(realMimeType)}`,
    `senderName=${encodeURIComponent(meta.senderName)}`,
    `senderRole=${encodeURIComponent(meta.senderRole)}`,
    `action=${encodeURIComponent(visibleTask(meta.transferId, meta.taskTag) || 'File')}`,
    `urgent=${meta.urgent ? 'true' : 'false'}`,
    `pcName=${encodeURIComponent(meta.targetPc)}`,
    `targetPc=${encodeURIComponent(meta.targetPc)}`,
    `messageId=${encodeURIComponent(meta.transferId)}`,
    `transferId=${encodeURIComponent(meta.transferId)}`,
    `fileSize=${encodeURIComponent(String(fileSize))}`,
    `note=${encodeURIComponent(meta.note)}`,
  ];
  if (meta.senderUid) {
    parts.push(`senderUid=${encodeURIComponent(meta.senderUid)}`);
  }
  if (meta.recipientUid) {
    parts.push(`recipientUid=${encodeURIComponent(meta.recipientUid)}`);
  }
  if (meta.forwarded) {
    parts.push('forwarded=true');
  }
  return parts.join('&');
}

export interface UploadFileToLanOptions {
  uploadId?: string;
  signal?: AbortSignal;
  onProgress?: (percent: number, uploadedBytes?: number) => void;
  inactivityTimeoutMs?: number;
}

/**
 * Streams a raw uncompressed file directly to a verified Office PC over Fast LAN.
 * Prefers Android's share-ID streaming bridge (`uploadSharedToLan`) for native shared files
 * and falls back to `uploadToLan` for older APKs or ordinary picker files.
 * Never sends a zero-byte native placeholder over XHR.
 */
export function uploadFileToLanPc(
  pc: DiscoveredLanPc,
  file: File,
  meta: LanUploadMeta,
  options?: UploadFileToLanOptions
): Promise<LanUploadResult> {
  const signal = options?.signal;
  const onProgress = options?.onProgress;

  if (signal?.aborted) {
    return Promise.reject(new TransferCanceledError());
  }

  const baseUrl =
    pc.ip && pc.port > 0
      ? `http://${pc.ip}:${pc.port}`
      : pc.url.trim().replace(/\/+$/, '');

  if (!isValidLanHttpUrl(baseUrl)) {
    return Promise.reject(new Error('Invalid LAN PC address.'));
  }

  const nativeMeta = file as File & {
    __nativeShareId?: string;
    __nativeSizeUnknown?: boolean;
  };
  const nativeShareId =
    typeof nativeMeta.__nativeShareId === 'string' ? nativeMeta.__nativeShareId.trim() : '';
  const isSizeUnknown = Boolean(nativeMeta.__nativeSizeUnknown);

  const realFileName = meta.fileName.trim() || file.name.trim() || 'file';
  const realMimeType = inferMimeTypeFromFile(realFileName, meta.mimeType || file.type);
  const rawMetaSize =
    typeof meta.fileSize === 'number' && Number.isFinite(meta.fileSize) && meta.fileSize >= 0
      ? meta.fileSize
      : file.size;
  const realFileSize = isSizeUnknown && rawMetaSize <= 0 ? 0 : rawMetaSize;
  const queryString = buildLanUploadQueryString(meta, realFileName, realMimeType, realFileSize);
  const uploadUrl = `${baseUrl}/upload?${queryString}`;

  const useShareIdBridge = Boolean(nativeShareId) && hasNativeSharedLanUploader();
  const useLegacyNativeBridge = !useShareIdBridge && hasNativeLanUploader();

  // Primary path: Native Android disk-to-socket streaming (unlimited file sizes, zero RAM buffering)
  if (useShareIdBridge || useLegacyNativeBridge) {
    ensureGlobalLanCallbacksRegistered();
    const uploadId = options?.uploadId || generateLanUploadId();
    const headersJson = buildLanUploadHeadersJson(meta, realFileName, realMimeType, realFileSize);

    return new Promise<LanUploadResult>((resolve, reject) => {
      const onAbort = () => {
        cancelNativeLanUpload(uploadId);
      };

      const cleanup = () => {
        signal?.removeEventListener('abort', onAbort);
      };

      activeNativeLanUploads.set(uploadId, {
        expectedBytes: realFileSize,
        lastUploadedBytes: 0,
        onProgress: (pct, bytes) => onProgress?.(pct, bytes),
        resolve,
        reject,
        cleanup,
        settled: false,
      });

      signal?.addEventListener('abort', onAbort, { once: true });

      let started = false;
      try {
        if (useShareIdBridge) {
          started = Boolean(
            window.siteDropAndroid?.uploadSharedToLan?.(
              uploadUrl,
              nativeShareId,
              realMimeType,
              headersJson,
              uploadId
            )
          );
        } else {
          started = Boolean(
            window.siteDropAndroid?.uploadToLan?.(
              uploadUrl,
              file.name || realFileName,
              realFileSize,
              realMimeType,
              headersJson,
              uploadId
            )
          );
        }
      } catch (err) {
        if (useShareIdBridge) {
          settleNativeLanUpload(uploadId, {
            ok: false,
            error: new NativeShareUnavailableError(),
          });
          return;
        }
        settleNativeLanUpload(uploadId, {
          ok: false,
          error:
            err instanceof Error
              ? err
              : new Error('Could not start native Fast LAN transfer.'),
        });
        return;
      }

      if (!started) {
        // When uploadSharedToLan returns false, do NOT guess by filename — report unavailable share cleanly
        if (useShareIdBridge) {
          settleNativeLanUpload(uploadId, {
            ok: false,
            error: new NativeShareUnavailableError(),
          });
        } else {
          settleNativeLanUpload(uploadId, {
            ok: false,
            error: new LanTransferError(
              'PICK_MISSING',
              'PICK_MISSING: Could not locate the selected file from gallery.',
              0
            ),
          });
        }
      }
    });
  }

  // Never send a zero-byte native placeholder over XHR
  if (nativeShareId) {
    return Promise.reject(
      new NativeShareUnavailableError(
        'This shared file requires the SiteDrop Android app to stream directly over Fast LAN.'
      )
    );
  }

  // Legacy XHR fallback for older Android APK wrappers without uploadToLan
  const inactivityMs =
    typeof options?.inactivityTimeoutMs === 'number' && options.inactivityTimeoutMs > 0
      ? options.inactivityTimeoutMs
      : DEFAULT_XHR_INACTIVITY_TIMEOUT_MS;

  return new Promise<LanUploadResult>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', uploadUrl, true);
    // Never impose a fixed total duration on a progressing transfer
    xhr.timeout = 0;

    try {
      xhr.setRequestHeader('Content-Type', realMimeType);
    } catch {
      // Some WebViews restrict Content-Type override
    }

    let settled = false;
    let abortedByWatchdog = false;
    let lastUploadedBytes = 0;
    let watchdogTimer: ReturnType<typeof setTimeout> | null = null;

    const clearWatchdog = () => {
      if (watchdogTimer !== null) {
        clearTimeout(watchdogTimer);
        watchdogTimer = null;
      }
    };

    const armWatchdog = () => {
      clearWatchdog();
      watchdogTimer = setTimeout(() => {
        if (settled) return;
        abortedByWatchdog = true;
        try {
          xhr.abort();
        } catch {
          // Ignore abort error
        }
        settleError(new TransferTimeoutError('Local Wi-Fi transfer stalled due to inactivity.'));
      }, inactivityMs);
    };

    const onAbort = () => {
      if (settled) return;
      abortedByWatchdog = false;
      try {
        xhr.abort();
      } catch {
        // Ignore abort error
      }
      settleError(new TransferCanceledError());
    };

    const cleanup = () => {
      clearWatchdog();
      signal?.removeEventListener('abort', onAbort);
    };

    const settleOk = (result: LanUploadResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      onProgress?.(100, result.acknowledgedBytes ?? (lastUploadedBytes || file.size));
      resolve(result);
    };

    const settleError = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    signal?.addEventListener('abort', onAbort, { once: true });

    xhr.upload.onprogress = (event) => {
      armWatchdog();
      if (event.loaded > lastUploadedBytes) {
        lastUploadedBytes = event.loaded;
      }
      if (event.lengthComputable && event.total > 0) {
        const pct = Math.min(99, Math.round((event.loaded / event.total) * 100));
        onProgress?.(pct, event.loaded);
      } else if (event.loaded > 0) {
        onProgress?.(1, event.loaded);
      }
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        const acknowledgedBytes = parseAckBytesFromBody(xhr.responseText);
        settleOk({
          acknowledgedBytes,
          statusCode: xhr.status,
          body: xhr.responseText || '',
        });
      } else if (xhr.status >= 500) {
        settleError(
          new LanTransferError(
            'PC_HTTP_500',
            `PC_HTTP_500: Office PC failed to save file (HTTP ${xhr.status}).`,
            xhr.status
          )
        );
      } else {
        settleError(new Error(`LAN upload failed (HTTP ${xhr.status}).`));
      }
    };

    xhr.onerror = () => {
      if (lastUploadedBytes > 0 && file.size > 0 && lastUploadedBytes >= file.size) {
        settleError(
          new UncertainDeliveryError(
            'ACK_LOST: Upload finished sending, but PC confirmation was lost. Check the PC before retrying.'
          )
        );
      } else {
        settleError(
          new LanTransferError('PC_CONNECT', 'PC_CONNECT: Could not reach Office PC on local Wi-Fi.', 0)
        );
      }
    };

    xhr.ontimeout = () => {
      settleError(new TransferTimeoutError('Local Wi-Fi transfer timed out.'));
    };

    xhr.onabort = () => {
      if (abortedByWatchdog) {
        settleError(new TransferTimeoutError('Local Wi-Fi transfer stalled due to inactivity.'));
      } else {
        settleError(new TransferCanceledError());
      }
    };

    armWatchdog();
    xhr.send(file);
  });
}
