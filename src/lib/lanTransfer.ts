import type { TargetPc, TaskTag } from '../types';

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
  taskTag: TaskTag;
  note: string;
  targetPc: TargetPc;
  transferId: string;
}

export function isAndroidNativeApp(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return Boolean(window.siteDropAndroid?.isAndroidApp?.());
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
      const ip = typeof rec.ip === 'string' ? rec.ip.trim() : '';
      const port =
        typeof rec.port === 'number'
          ? rec.port
          : typeof rec.port === 'string'
            ? Number(rec.port)
            : NaN;
      const url = typeof rec.url === 'string' ? rec.url.trim().replace(/\/+$/, '') : '';

      if (!pcName || !url || !isValidLanHttpUrl(url)) continue;
      results.push({
        pcName,
        ip,
        port: Number.isFinite(port) ? port : 0,
        url,
      });
    }
    return results;
  } catch {
    return [];
  }
}

export function findMatchingLanPcs(targetPc: TargetPc): DiscoveredLanPc[] {
  const discovered = discoverLanPcs();
  if (discovered.length === 0) return [];
  if (targetPc === 'All PCs') return discovered;
  const normalizedTarget = targetPc.trim().toLowerCase();
  return discovered.filter((pc) => pc.pcName.trim().toLowerCase() === normalizedTarget);
}

export const LAN_MAX_FILE_BYTES = 10 * 1024 * 1024 * 1024; // 10 GB

export function uploadFileToLanPc(
  pcUrl: string,
  file: File,
  meta: LanUploadMeta,
  onProgress?: (percent: number) => void
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const baseUrl = pcUrl.trim().replace(/\/+$/, '');
    if (!isValidLanHttpUrl(baseUrl)) {
      reject(new Error('Invalid LAN PC address.'));
      return;
    }

    if (file.size > LAN_MAX_FILE_BYTES) {
      reject(new Error('File exceeds the 10 GB local Wi-Fi transfer limit.'));
      return;
    }

    const params = new URLSearchParams({
      senderName: meta.senderName,
      senderRole: meta.senderRole,
      fileName: meta.fileName,
      mimeType: meta.mimeType || 'application/octet-stream',
      taskTag: meta.taskTag,
      note: meta.note,
      targetPc: meta.targetPc,
      transferId: meta.transferId,
    });

    const endpoint = `${baseUrl}/upload?${params.toString()}`;
    const xhr = new XMLHttpRequest();
    xhr.open('POST', endpoint, true);
    xhr.timeout = 0; // Unlimited duration for multi-GB videos/archives over local Wi-Fi

    try {
      xhr.setRequestHeader('Content-Type', meta.mimeType || 'application/octet-stream');
    } catch {
      // Some WebViews restrict custom Content-Type overrides; raw File blob still carries type
    }

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        const pct = Math.min(99, Math.round((event.loaded / event.total) * 100));
        onProgress?.(pct);
      }
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress?.(100);
        resolve();
      } else {
        reject(new Error(`LAN upload failed (HTTP ${xhr.status}).`));
      }
    };

    xhr.onerror = () => {
      reject(new Error('Could not reach Office PC on local Wi-Fi.'));
    };

    xhr.ontimeout = () => {
      reject(new Error('Local Wi-Fi transfer timed out.'));
    };

    xhr.onabort = () => {
      reject(new Error('Local Wi-Fi transfer was canceled.'));
    };

    xhr.send(file);
  });
}
