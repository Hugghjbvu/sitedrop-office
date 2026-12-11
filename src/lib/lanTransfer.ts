import type { OfficePc, TargetPc, TaskTag } from '../types';
import { inferMimeTypeFromFile } from './validation';

export const DEFAULT_LAN_PORT = 4545;
export const MAX_LAN_IPS = 12;

export interface DiscoveredLanPc {
  pcName: string;
  ip: string;
  port: number;
  url: string;
}

export interface LanUploadMeta {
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
}

export class TransferCanceledError extends Error {
  constructor(message = 'Transfer canceled') {
    super(message);
    this.name = 'TransferCanceledError';
  }
}

export function isTransferCanceledError(error: unknown): boolean {
  if (error instanceof TransferCanceledError) return true;
  if (error instanceof Error && error.name === 'AbortError') return true;
  if (error instanceof Error && error.name === 'TransferCanceledError') return true;
  return false;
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
  onProgress?: (percent: number, uploadedBytes: number) => void;
  resolve: () => void;
  reject: (error: Error) => void;
  cleanup: () => void;
}

const LAN_CACHE_TTL_MS = 60_000;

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

function ensureGlobalLanCallbacksRegistered(): void {
  if (typeof window === 'undefined' || globalCallbacksRegistered) return;
  globalCallbacksRegistered = true;

  window.__siteDropLanProgress = (
    uploadId: string,
    percent: number,
    uploadedBytes: number
  ) => {
    const entry = activeNativeLanUploads.get(uploadId);
    if (!entry) return;
    const safePct = Number.isFinite(percent)
      ? Math.max(0, Math.min(99, Math.round(percent)))
      : 0;
    const safeBytes = Number.isFinite(uploadedBytes) && uploadedBytes >= 0 ? uploadedBytes : 0;
    entry.onProgress?.(safePct, safeBytes);
  };

  window.__siteDropLanComplete = (
    uploadId: string,
    ok: boolean,
    statusCode: number,
    bodyOrError: string
  ) => {
    const entry = activeNativeLanUploads.get(uploadId);
    if (!entry) return;
    activeNativeLanUploads.delete(uploadId);
    entry.cleanup();

    if (ok) {
      entry.onProgress?.(100, 0);
      entry.resolve();
      return;
    }

    const detail = typeof bodyOrError === 'string' ? bodyOrError.trim() : '';
    if (detail.toLowerCase().includes('cancel')) {
      entry.reject(new TransferCanceledError());
      return;
    }
    entry.reject(
      new Error(detail || `LAN upload failed (HTTP ${statusCode || 0}).`)
    );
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
      pingResultCache.set(cacheKey, { ok, checkedAt: Date.now() });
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

  if (!options?.skipCache) {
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
  if (!options?.skipCache) {
    const cleanTarget = typeof targetPc === 'string' ? targetPc.trim() : '';
    const cached = getFreshCachedLanPc(cleanTarget);
    if (cached) return Promise.resolve([cached]);
  }
  return new Promise((resolve) => {
    window.setTimeout(() => {
      resolve(resolveMatchingLanPcs(targetPc, officePcs, options));
    }, 0);
  });
}

export function cancelNativeLanUpload(uploadId: string): void {
  if (!uploadId) return;
  try {
    window.siteDropAndroid?.cancelLanUpload?.(uploadId);
  } catch {
    // Ignore native cancellation error
  }
  const entry = activeNativeLanUploads.get(uploadId);
  if (entry) {
    activeNativeLanUploads.delete(uploadId);
    entry.cleanup();
    entry.reject(new TransferCanceledError());
  }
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
  const encodedAction = encodeURIComponent(meta.taskTag);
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
    `action=${encodeURIComponent(meta.taskTag)}`,
    `urgent=${meta.urgent ? 'true' : 'false'}`,
    `pcName=${encodeURIComponent(meta.targetPc)}`,
    `targetPc=${encodeURIComponent(meta.targetPc)}`,
    `messageId=${encodeURIComponent(meta.transferId)}`,
    `transferId=${encodeURIComponent(meta.transferId)}`,
    `fileSize=${encodeURIComponent(String(fileSize))}`,
    `note=${encodeURIComponent(meta.note)}`,
  ];
  return parts.join('&');
}

export interface UploadFileToLanOptions {
  uploadId?: string;
  signal?: AbortSignal;
  onProgress?: (percent: number, uploadedBytes?: number) => void;
}

/**
 * Streams a raw uncompressed file directly to a verified Office PC over Fast LAN.
 * Prefers Android's native disk-streaming bridge (`window.siteDropAndroid.uploadToLan`)
 * for unlimited file sizes (1 GB - 10 GB+) with zero RAM buffering and zero mixed-content blocks.
 */
export function uploadFileToLanPc(
  pc: DiscoveredLanPc,
  file: File,
  meta: LanUploadMeta,
  options?: UploadFileToLanOptions
): Promise<void> {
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

  const realFileName = meta.fileName.trim() || file.name.trim() || 'file';
  const realMimeType = inferMimeTypeFromFile(realFileName, meta.mimeType || file.type);
  const realFileSize =
    typeof meta.fileSize === 'number' && Number.isFinite(meta.fileSize) && meta.fileSize >= 0
      ? meta.fileSize
      : file.size;
  const queryString = buildLanUploadQueryString(meta, realFileName, realMimeType, realFileSize);
  const uploadUrl = `${baseUrl}/upload?${queryString}`;

  // Primary path: Native Android disk-to-socket streaming (unlimited file sizes, zero RAM buffering)
  if (hasNativeLanUploader()) {
    ensureGlobalLanCallbacksRegistered();
    const uploadId = options?.uploadId || generateLanUploadId();
    const headersJson = buildLanUploadHeadersJson(meta, realFileName, realMimeType, realFileSize);

    return new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        cancelNativeLanUpload(uploadId);
      };

      const cleanup = () => {
        signal?.removeEventListener('abort', onAbort);
      };

      activeNativeLanUploads.set(uploadId, {
        onProgress: (pct, bytes) => onProgress?.(pct, bytes),
        resolve,
        reject,
        cleanup,
      });

      signal?.addEventListener('abort', onAbort, { once: true });

      let started = false;
      try {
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
      } catch (err) {
        activeNativeLanUploads.delete(uploadId);
        cleanup();
        reject(
          err instanceof Error
            ? err
            : new Error('Could not start native Fast LAN transfer.')
        );
        return;
      }

      if (!started) {
        activeNativeLanUploads.delete(uploadId);
        cleanup();
        reject(new Error('Could not start native Fast LAN transfer.'));
      }
    });
  }

  // Legacy fallback for older Android APK wrappers without uploadToLan
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', uploadUrl, true);
    xhr.timeout = 0;

    try {
      xhr.setRequestHeader('Content-Type', realMimeType);
    } catch {
      // Some WebViews restrict Content-Type override
    }

    const onAbort = () => {
      xhr.abort();
    };

    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
    };

    signal?.addEventListener('abort', onAbort, { once: true });

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        const pct = Math.min(99, Math.round((event.loaded / event.total) * 100));
        onProgress?.(pct, event.loaded);
      }
    };

    xhr.onload = () => {
      cleanup();
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress?.(100, file.size);
        resolve();
      } else {
        reject(new Error(`LAN upload failed (HTTP ${xhr.status}).`));
      }
    };

    xhr.onerror = () => {
      cleanup();
      reject(new Error('Could not reach Office PC on local Wi-Fi.'));
    };

    xhr.ontimeout = () => {
      cleanup();
      reject(new Error('Local Wi-Fi transfer timed out.'));
    };

    xhr.onabort = () => {
      cleanup();
      reject(new TransferCanceledError());
    };

    xhr.send(file);
  });
}
