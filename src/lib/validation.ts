import { BLUEPRINT_LIMITS, type TargetPc, type TransferMode } from '../types';

export const ACCEPTED_FILE_EXTENSIONS = [
  'pdf',
  'jpg',
  'jpeg',
  'png',
  'webp',
  'gif',
  'heic',
  'xls',
  'xlsx',
  'csv',
  'doc',
  'docx',
  'ppt',
  'pptx',
] as const;

export const EXT_TO_SAFE_MIME: Record<string, string> = {
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  heic: 'image/heic',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  txt: 'text/plain',
  webm: 'audio/webm',
  m4a: 'audio/mp4',
  ogg: 'audio/ogg',
};

export const DOCUMENT_INPUT_ACCEPT =
  '.pdf,.xls,.xlsx,.csv,.doc,.docx,.ppt,.pptx,application/pdf,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.ms-powerpoint,application/vnd.openxmlformats-officedocument.presentationml.presentation';

export const IMAGE_INPUT_ACCEPT = 'image/*,.jpg,.jpeg,.png,.webp,.gif,.heic';

export const FILE_INPUT_ACCEPT = `${DOCUMENT_INPUT_ACCEPT},${IMAGE_INPUT_ACCEPT}`;

export function isValidId(value: string): boolean {
  return (
    value.length >= 1 &&
    value.length <= BLUEPRINT_LIMITS.ID_MAX_LENGTH &&
    BLUEPRINT_LIMITS.ID_PATTERN.test(value)
  );
}

export function sanitizeOfficeName(raw: string): string {
  const trimmed = raw.trim().slice(0, BLUEPRINT_LIMITS.OFFICE_NAME_MAX_LENGTH);
  return trimmed.length > 0 ? trimmed : 'Main Site Office';
}

export function sanitizeSenderName(raw: string): string {
  return raw.trim().slice(0, BLUEPRINT_LIMITS.SENDER_NAME_MAX_LENGTH);
}

export function sanitizeSenderRole(raw: unknown): string {
  if (typeof raw !== 'string') return 'Office Staff';
  const cleaned = raw.replace(/\s+/g, ' ').trim().slice(0, BLUEPRINT_LIMITS.SENDER_ROLE_MAX_LENGTH);
  return cleaned.length > 0 ? cleaned : 'Office Staff';
}

export function sanitizeRecipientRole(raw: unknown): string {
  if (typeof raw !== 'string') return 'All';
  const cleaned = raw.replace(/\s+/g, ' ').trim().slice(0, BLUEPRINT_LIMITS.SENDER_ROLE_MAX_LENGTH);
  return cleaned.length > 0 ? cleaned : 'All';
}

export function sanitizeNote(raw: string): string {
  return raw.trim().slice(0, BLUEPRINT_LIMITS.NOTE_MAX_LENGTH);
}

export function sanitizePcReply(raw: string): string {
  return raw.trim().slice(0, BLUEPRINT_LIMITS.PC_REPLY_MAX_LENGTH);
}

export function sanitizeSenderAvatar(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed.startsWith('data:image/')) return '';
  if (trimmed.length > BLUEPRINT_LIMITS.SENDER_AVATAR_MAX_LENGTH) return '';
  return trimmed;
}

const SENDER_DEVICE_ID_STORAGE_KEY = 'sitedrop_sender_device_id';

export function getOrCreateSenderDeviceId(): string {
  try {
    const existing = localStorage.getItem(SENDER_DEVICE_ID_STORAGE_KEY);
    if (existing && BLUEPRINT_LIMITS.ID_PATTERN.test(existing)) {
      return existing;
    }
    const bytes = new Uint8Array(8);
    crypto.getRandomValues(bytes);
    const suffix = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    const created = `dev_${suffix}`;
    localStorage.setItem(SENDER_DEVICE_ID_STORAGE_KEY, created);
    return created;
  } catch {
    return `dev_${Date.now().toString(36)}`;
  }
}

export function sanitizeOfficePcName(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.replace(/\s+/g, ' ').trim().slice(0, BLUEPRINT_LIMITS.TARGET_PC_MAX_LENGTH);
  if (!cleaned || cleaned.toLowerCase() === 'all pcs') return '';
  return cleaned;
}

export function sanitizeTargetPc(raw: unknown): TargetPc {
  if (typeof raw !== 'string') return 'All PCs';
  const cleaned = raw.replace(/\s+/g, ' ').trim().slice(0, BLUEPRINT_LIMITS.TARGET_PC_MAX_LENGTH);
  if (!cleaned || cleaned.toLowerCase() === 'all pcs') return 'All PCs';
  return cleaned;
}

export function sanitizeTransferMode(raw: unknown): TransferMode {
  return raw === 'wifi' ? 'wifi' : 'cloud';
}

export function sanitizeFileName(raw: string): string {
  const cleaned = raw.replace(/[\r\n\0<>:"/\\|?*]+/g, '_').trim();
  const safe = cleaned.length > 0 ? cleaned : 'file';
  return safe.slice(0, BLUEPRINT_LIMITS.FILE_NAME_MAX_LENGTH);
}

export function extractSafeExtension(fileName: string): string {
  const rawExt = fileName.includes('.') ? fileName.split('.').pop() || '' : '';
  return rawExt.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, BLUEPRINT_LIMITS.FILE_EXT_MAX_LENGTH);
}

export function resolveSafeMimeType(ext: string): string {
  return EXT_TO_SAFE_MIME[ext.toLowerCase()] || 'application/octet-stream';
}

export function validateSelectedFile(
  file: File,
  options?: { allowLargeLan?: boolean }
): string | null {
  if (!file || file.size < 1) {
    return 'Selected file is empty.';
  }
  if (!options?.allowLargeLan && file.size > BLUEPRINT_LIMITS.WIFI_FILE_SIZE_MAX_BYTES) {
    return 'File is larger than 100 MB. Maximum size is 100 MB on Direct Wi-Fi (50 MB via Cloud).';
  }
  const ext = extractSafeExtension(file.name);
  if (!ACCEPTED_FILE_EXTENSIONS.includes(ext as (typeof ACCEPTED_FILE_EXTENSIONS)[number])) {
    return 'Supported files: PDF, Images (JPG/PNG/WebP/HEIC), Excel, Word, and PowerPoint (PPT/PPTX).';
  }
  return null;
}

export function validateCloudFileSize(file: File): string | null {
  if (file.size > BLUEPRINT_LIMITS.CLOUD_FILE_SIZE_MAX_BYTES) {
    return 'Target PC is not reachable on Direct Wi-Fi. Files over 50 MB require Direct Wi-Fi (max 50 MB via Cloud).';
  }
  return null;
}

/**
 * Generates a reverse-chronological document ID matching ^[a-zA-Z0-9_-]+$
 * so Firestore's default ascending __name__ ordering returns newest transfers first
 * without requiring a composite index.
 */
export function generateTransferDocId(): string {
  const reverseTs = Math.max(0, 9999999999999 - Date.now())
    .toString()
    .padStart(13, '0');
  const randomBytes = new Uint8Array(6);
  crypto.getRandomValues(randomBytes);
  const suffix = Array.from(randomBytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${reverseTs}_${suffix}`;
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function getFileCategory(
  ext: string
): 'PDF' | 'Image' | 'Excel' | 'Word' | 'PowerPoint' | 'Text' | 'Voice' {
  const lower = ext.toLowerCase();
  if (lower === 'txt') return 'Text';
  if (['webm', 'm4a', 'ogg', 'mp3', 'wav'].includes(lower)) return 'Voice';
  if (lower === 'pdf') return 'PDF';
  if (['jpg', 'jpeg', 'png', 'webp', 'gif', 'heic'].includes(lower)) return 'Image';
  if (['xls', 'xlsx', 'csv'].includes(lower)) return 'Excel';
  if (['ppt', 'pptx'].includes(lower)) return 'PowerPoint';
  return 'Word';
}

export function isTextOnlyTransfer(transfer: { fileExt: string; mimeType?: string }): boolean {
  return transfer.fileExt.toLowerCase() === 'txt' || transfer.mimeType === 'text/plain';
}

export function isVoiceOnlyTransfer(transfer: { fileExt: string; mimeType?: string }): boolean {
  const ext = transfer.fileExt.toLowerCase();
  return (
    ['webm', 'm4a', 'ogg'].includes(ext) ||
    Boolean(transfer.mimeType && transfer.mimeType.toLowerCase().startsWith('audio/'))
  );
}

export function isPreviewableInBrowser(ext: string): boolean {
  const category = getFileCategory(ext);
  return category === 'PDF' || category === 'Image';
}

export function isDirectlyPrintable(ext: string): boolean {
  const lower = ext.toLowerCase();
  const category = getFileCategory(lower);
  return category === 'PDF' || (category === 'Image' && lower !== 'heic');
}

export function formatRelativeTime(date: Date | null): { clock: string; relative: string } {
  if (!date) return { clock: '--:--', relative: 'Just now' };

  const clock = date.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });

  const diffSec = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
  if (diffSec < 45) return { clock, relative: 'Just now' };
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return { clock, relative: `${diffMin}m ago` };
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return { clock, relative: `${diffHr}h ago` };

  const dateStr = date.toLocaleDateString([], { month: 'short', day: 'numeric' });
  return { clock: `${dateStr}, ${clock}`, relative: `${Math.floor(diffHr / 24)}d ago` };
}
