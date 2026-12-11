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

const activeNativeLanUploads = new Map<string, PendingNativeLanUpload>();
const verifiedLanEndpointCache = new Map<string, DiscoveredLanPc>();
let globalCallbacksRegistered = false;

function normalizePcKey(pcName: string): string {
  return pcName.trim().toLowerCase();
}

export function getCachedLanPc(pcName: string): DiscoveredLanPc | null {
  const key = normalizePcKey(pcName);
  if (!key) return null;
  return verifiedLanEndpointCache.get(key) ?? null;
}

export function setCachedLanPc(pcName: string, endpoint: DiscoveredLanPc): void {
  const key = normalizePcKey(pcName);
  if (!key) return;
  verifiedLanEndpointCache.set(key, endpoint);
}

export function clearCachedLanPc(pcName?: string): void {
  if (!pcName) {
    verifiedLanEndpointCache.clear();
    return;
  }
  const key = normalizePcKey(pcName);
  if (key) {
    verifiedLanEndpointCache.delete(key);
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

export function hasNativeLanUploader(): boolean {
  if (!isAndroidNativeApp()) return false;
  try {
    return typeof window.siteDropAndroid?.uploadToLan === 'function';
  } catch {
    return false;
  }
}

export function hasNativeLanPing(): boolean {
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
      results.push({
        pcName,
        ip,
        port: validPort,
        url,
      });
    }
    return results;
  } catch {
    return [];
  }
}

export function pingLanPc(ip: string, port: number): boolean {
  if (!isAndroidNativeApp()) return false;
  if (!isValidNonLoopbackIpv4(ip)) return false;
  const safePort = normalizeLanPort(port);
  try {
    if (typeof window.siteDropAndroid?.pingLanPc === 'function') {
      return Boolean(window.siteDropAndroid.pingLanPc(ip.trim(), safePort));
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Resolves a verified reachable Fast LAN endpoint for a single Office PC:
 * 1. Re-verifies cached { ip, port } first via pingLanPc (instant when still alive).
 * 2. Reads lanIps / lanIp and lanPort (default 4545) from the PC's office_pcs Firestore document,
 *    testing each candidate IP via window.siteDropAndroid.pingLanPc(ip, port).
 * 3. Falls back to UDP discovery (window.siteDropAndroid.discoverLanPcs()) if Firestore IPs did not respond.
 * Caches the verified reachable { ip, port } for the selected PC.
 */
export function resolveLanEndpointForPc(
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

  // 0. Fast-path: check previously verified cached endpoint first
  if (!options?.skipCache) {
    const cached = verifiedLanEndpointCache.get(normalizedTarget);
    if (cached && cached.ip && cached.port > 0) {
      if (pingLanPc(cached.ip, cached.port)) {
        return cached;
      }
      verifiedLanEndpointCache.delete(normalizedTarget);
    }
  }

  // 1. Primary source: Firestore office_pcs document (works even when router blocks UDP broadcast)
  const pcDoc = officePcs.find((item) => normalizePcKey(item.name) === normalizedTarget);
  if (pcDoc) {
    const candidateIps = extractNonLoopbackIpv4s([pcDoc.lanIp, pcDoc.lanIps]);
    const port = normalizeLanPort(pcDoc.lanPort);
    for (const ip of candidateIps) {
      if (pingLanPc(ip, port)) {
        const endpoint: DiscoveredLanPc = {
          pcName: pcDoc.name,
          ip,
          port,
          url: `http://${ip}:${port}`,
        };
        verifiedLanEndpointCache.set(normalizedTarget, endpoint);
        return endpoint;
      }
    }
  }

  // 2. Fallback source: UDP broadcast discovery via Android native bridge
  const discovered = options?.discoveredOverride ?? discoverLanPcs();
  const canPing = hasNativeLanPing();
  for (const item of discovered) {
    if (normalizePcKey(item.pcName) !== normalizedTarget) continue;
    const port = normalizeLanPort(item.port);
    if (item.ip) {
      if (!canPing || pingLanPc(item.ip, port)) {
        const endpoint: DiscoveredLanPc = {
          pcName: pcDoc?.name ?? item.pcName,
          ip: item.ip,
          port,
          url: `http://${item.ip}:${port}`,
        };
        verifiedLanEndpointCache.set(normalizedTarget, endpoint);
        return endpoint;
      }
    } else if (!canPing && item.url) {
      verifiedLanEndpointCache.set(normalizedTarget, item);
      return item;
    }
  }

  return null;
}

/**
 * Resolves verified reachable Fast LAN PC(s) for either a single selected Office PC or "All PCs".
 * Checks Firestore office_pcs IPs first (verified via pingLanPc), then falls back to UDP discoverLanPcs().
 */
export function resolveMatchingLanPcs(
  targetPc: TargetPc,
  officePcs: readonly OfficePc[],
  options?: { skipCache?: boolean }
): DiscoveredLanPc[] {
  if (!isAndroidNativeApp()) return [];

  if (targetPc !== 'All PCs') {
    const resolved = resolveLanEndpointForPc(targetPc, officePcs, options);
    return resolved ? [resolved] : [];
  }

  // "All PCs": resolve every known Firestore PC (Firestore IP first, UDP fallback)
  // plus any extra UDP-discovered PCs not yet in officePcs.
  const discovered = discoverLanPcs();
  const results: DiscoveredLanPc[] = [];
  const seenEndpoints = new Set<string>();
  const seenPcKeys = new Set<string>();

  const pushUnique = (endpoint: DiscoveredLanPc) => {
    const addrKey = endpoint.ip
      ? `${endpoint.ip}:${endpoint.port}`
      : endpoint.url.toLowerCase();
    if (seenEndpoints.has(addrKey)) return;
    seenEndpoints.add(addrKey);
    seenPcKeys.add(normalizePcKey(endpoint.pcName));
    results.push(endpoint);
  };

  for (const pcDoc of officePcs) {
    const resolved = resolveLanEndpointForPc(pcDoc.name, officePcs, {
      skipCache: options?.skipCache,
      discoveredOverride: discovered,
    });
    if (resolved) pushUnique(resolved);
  }

  const canPing = hasNativeLanPing();
  for (const item of discovered) {
    if (seenPcKeys.has(normalizePcKey(item.pcName))) continue;
    const port = normalizeLanPort(item.port);
    if (item.ip) {
      if (!canPing || pingLanPc(item.ip, port)) {
        const endpoint: DiscoveredLanPc = {
          pcName: item.pcName,
          ip: item.ip,
          port,
          url: `http://${item.ip}:${port}`,
        };
        setCachedLanPc(item.pcName, endpoint);
        pushUnique(endpoint);
      }
    } else if (!canPing && item.url) {
      pushUnique(item);
    }
  }

  return results;
}

export function findMatchingLanPcs(
  targetPc: TargetPc,
  options?: { verifyPing?: boolean }
): DiscoveredLanPc[] {
  const discovered = discoverLanPcs();
  if (discovered.length === 0) return [];

  let matched: DiscoveredLanPc[];
  if (targetPc === 'All PCs') {
    matched = discovered;
  } else {
    const normalizedTarget = normalizePcKey(targetPc);
    matched = discovered.filter(
      (pc) => normalizePcKey(pc.pcName) === normalizedTarget
    );
  }

  if (options?.verifyPing && matched.length > 0 && hasNativeLanPing()) {
    return matched.filter((pc) => pingLanPc(pc.ip, pc.port));
  }
  return matched;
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
