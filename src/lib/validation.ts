import { BLUEPRINT_LIMITS, type TargetPc, type TransferMode } from '../types';

export const ACCEPTED_FILE_EXTENSIONS = [
  // Documents & Text
  'pdf',
  'xls',
  'xlsx',
  'csv',
  'doc',
  'docx',
  'ppt',
  'pptx',
  'txt',
  'rtf',
  'odt',
  'ods',
  'odp',
  // Images
  'jpg',
  'jpeg',
  'png',
  'webp',
  'gif',
  'heic',
  'heif',
  'bmp',
  'svg',
  'tif',
  'tiff',
  // Videos
  'mp4',
  'mov',
  'mkv',
  'avi',
  'webm',
  '3gp',
  'm4v',
  'wmv',
  'flv',
  'mpeg',
  'mpg',
  // Archives
  'zip',
  'rar',
  '7z',
  'tar',
  'gz',
  // CAD & Construction Drawings
  'dwg',
  'dxf',
  'dgn',
  'rvt',
  'skp',
  'ifc',
  'step',
  'stp',
  'iges',
  'igs',
  'stl',
  'obj',
  // Audio
  'mp3',
  'wav',
  'm4a',
  'ogg',
  'aac',
  'flac',
  // App Packages & Executables
  'apk',
  'exe',
] as const;

export const EXT_TO_SAFE_MIME: Record<string, string> = {
  // Documents & Text
  pdf: 'application/pdf',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  txt: 'text/plain',
  rtf: 'application/rtf',
  odt: 'application/vnd.oasis.opendocument.text',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  odp: 'application/vnd.oasis.opendocument.presentation',
  // Images
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  heic: 'image/heic',
  heif: 'image/heif',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  // Videos
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  mkv: 'video/x-matroska',
  avi: 'video/x-msvideo',
  webm: 'video/webm',
  '3gp': 'video/3gpp',
  m4v: 'video/x-m4v',
  wmv: 'video/x-ms-wmv',
  flv: 'video/x-flv',
  mpeg: 'video/mpeg',
  mpg: 'video/mpeg',
  // Archives
  zip: 'application/zip',
  rar: 'application/vnd.rar',
  '7z': 'application/x-7z-compressed',
  tar: 'application/x-tar',
  gz: 'application/gzip',
  // CAD
  dwg: 'image/vnd.dwg',
  dxf: 'image/vnd.dxf',
  dgn: 'application/octet-stream',
  rvt: 'application/octet-stream',
  skp: 'application/octet-stream',
  ifc: 'application/octet-stream',
  step: 'application/step',
  stp: 'application/step',
  iges: 'model/iges',
  igs: 'model/iges',
  stl: 'model/stl',
  obj: 'model/obj',
  // Audio
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  ogg: 'audio/ogg',
  aac: 'audio/aac',
  flac: 'audio/flac',
  // App Packages & Executables
  apk: 'application/vnd.android.package-archive',
  exe: 'application/vnd.microsoft.portable-executable',
};

export const DOCUMENT_INPUT_ACCEPT = '*/*';

export const IMAGE_INPUT_ACCEPT = 'image/*,video/*';

export const FILE_INPUT_ACCEPT = '*/*';

export function isValidId(value: string): boolean {
  return (
    value.length >= 1 &&
    value.length <= BLUEPRINT_LIMITS.ID_MAX_LENGTH &&
    BLUEPRINT_LIMITS.ID_PATTERN.test(value)
  );
}

export function isValidUid(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (trimmed.length < 6 || trimmed.length > BLUEPRINT_LIMITS.UID_MAX_LENGTH) return false;
  return BLUEPRINT_LIMITS.UID_PATTERN.test(trimmed);
}

export function sanitizeUid(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return isValidUid(trimmed) ? trimmed : undefined;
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
  if (typeof raw !== 'string') return 'Office Staff';
  const cleaned = raw.replace(/\s+/g, ' ').trim().slice(0, BLUEPRINT_LIMITS.SENDER_ROLE_MAX_LENGTH);
  if (!cleaned || cleaned.toLowerCase() === 'all') return 'Office Staff';
  return cleaned;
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

export function sanitizeTargetPc(raw: unknown, fallbackPc = ''): TargetPc {
  const specific = sanitizeOfficePcName(raw);
  if (specific) return specific;
  return sanitizeOfficePcName(fallbackPc);
}

export function sanitizeTransferMode(raw: unknown): TransferMode {
  return raw === 'wifi' ? 'wifi' : 'cloud';
}

export function sanitizeFileName(raw: string): string {
  const cleaned = raw.replace(/[\r\n\0<>:"/\\|?*]+/g, '_').trim();
  const safe = cleaned.length > 0 ? cleaned : 'file';
  return safe.slice(0, BLUEPRINT_LIMITS.FILE_NAME_MAX_LENGTH);
}

export const MIME_TO_SAFE_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'image/bmp': 'bmp',
  'image/svg+xml': 'svg',
  'image/tiff': 'tiff',
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'video/x-matroska': 'mkv',
  'video/x-msvideo': 'avi',
  'video/webm': 'webm',
  'video/3gpp': '3gp',
  'video/x-m4v': 'm4v',
  'video/x-ms-wmv': 'wmv',
  'video/x-flv': 'flv',
  'video/mpeg': 'mpeg',
  'application/pdf': 'pdf',
  'text/plain': 'txt',
  'text/csv': 'csv',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.ms-powerpoint': 'ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/zip': 'zip',
  'application/x-zip-compressed': 'zip',
  'application/vnd.rar': 'rar',
  'application/x-rar-compressed': 'rar',
  'application/x-7z-compressed': '7z',
  'audio/mpeg': 'mp3',
  'audio/wav': 'wav',
  'audio/mp4': 'm4a',
  'audio/ogg': 'ogg',
  'audio/aac': 'aac',
  'audio/flac': 'flac',
  'audio/webm': 'webm',
  'application/vnd.android.package-archive': 'apk',
  'application/vnd.microsoft.portable-executable': 'exe',
  'application/x-msdownload': 'exe',
};

export function extractSafeExtension(fileName: string): string {
  const rawExt = fileName.includes('.') ? fileName.split('.').pop() || '' : '';
  return rawExt.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, BLUEPRINT_LIMITS.FILE_EXT_MAX_LENGTH);
}

export function resolveSafeMimeType(ext: string): string {
  return EXT_TO_SAFE_MIME[ext.toLowerCase()] || 'application/octet-stream';
}

export function inferExtensionFromMimeType(mimeType?: string): string {
  if (!mimeType) return '';
  const base = mimeType.split(';')[0].trim().toLowerCase();
  if (!base || base === 'application/octet-stream' || base === 'binary/octet-stream') return '';
  if (MIME_TO_SAFE_EXT[base]) return MIME_TO_SAFE_EXT[base];
  const slashIdx = base.indexOf('/');
  if (slashIdx > 0) {
    const sub = base.slice(slashIdx + 1).replace(/^x-/, '').replace(/[^a-z0-9]/g, '');
    if (sub && EXT_TO_SAFE_MIME[sub]) return sub;
  }
  return '';
}

export function inferMimeTypeFromFile(fileName: string, rawMimeType?: string): string {
  const cleanedMime = (rawMimeType || '').split(';')[0].trim().toLowerCase();
  const ext = extractSafeExtension(fileName);
  const extMime = ext ? EXT_TO_SAFE_MIME[ext] : undefined;

  // Always prioritize original .apk and .exe extensions over incorrect/generic provider MIME types
  // (e.g., Android/Windows providers reporting APKs as application/zip or EXEs as application/octet-stream)
  if ((ext === 'apk' || ext === 'exe') && extMime) {
    return extMime;
  }

  // Normalize legacy Windows EXE MIME alias to canonical portable-executable MIME when no conflicting ext
  if (cleanedMime === 'application/x-msdownload' && (!ext || ext === 'exe')) {
    return EXT_TO_SAFE_MIME.exe;
  }

  if (
    cleanedMime &&
    cleanedMime.includes('/') &&
    cleanedMime !== 'application/octet-stream' &&
    cleanedMime !== 'binary/octet-stream' &&
    cleanedMime !== 'application/unknown'
  ) {
    return cleanedMime.slice(0, BLUEPRINT_LIMITS.MIME_TYPE_MAX_LENGTH);
  }
  if (extMime) {
    return extMime;
  }
  return 'application/octet-stream';
}

export interface ValidateFileOptions {
  /** Android/Desktop Fast LAN unlimited-size path (only controls >250 MB ceiling, never used alone to bypass desktop types). */
  allowLargeLan?: boolean;
  /** Desktop PC-to-mobile / PC-to-PC sends allow any ordinary non-empty file including unknown extensions and extensionless files. */
  allowAnyDesktopFile?: boolean;
  /** Optional explicit transport byte limit (e.g. 50 MB Cloud limit for PC-to-mobile returns). */
  maxBytes?: number;
}

export function validateSelectedFile(
  file: File,
  options?: ValidateFileOptions
): string | null {
  const nativeMeta = file as File & {
    __nativeShareId?: string;
    __nativeSizeUnknown?: boolean;
  };
  const isUnknownSizeNativeShare = Boolean(
    nativeMeta?.__nativeShareId && nativeMeta?.__nativeSizeUnknown
  );

  if (!file || (file.size < 1 && !isUnknownSizeNativeShare)) {
    return 'Selected file is empty.';
  }

  // Enforce explicit transport maxBytes limit when specified (e.g., 50 MB for Cloud-only PC->mobile returns)
  if (
    typeof options?.maxBytes === 'number' &&
    options.maxBytes > 0 &&
    file.size > options.maxBytes
  ) {
    const limitLabel = formatFileSize(options.maxBytes).replace(/\.0\s+/, ' ');
    return `File exceeds the ${limitLabel} limit (${formatFileSize(file.size)}).`;
  }

  // Desktop PC-to-mobile / PC-to-PC: accept every ordinary non-empty file type (including unknown/no extension),
  // while still enforcing transport size caps unless Fast LAN unlimited mode is active.
  if (options?.allowAnyDesktopFile) {
    if (!options.allowLargeLan && file.size > BLUEPRINT_LIMITS.WIFI_FILE_SIZE_MAX_BYTES) {
      return 'Files over 250 MB require Fast LAN on the same Office Wi-Fi.';
    }
    return null;
  }

  // Android APK on Office Wi-Fi: allow ANY file type and UNLIMITED file size (1 GB - 10 GB+) over Fast LAN
  if (options?.allowLargeLan) {
    return null;
  }

  if (file.size > BLUEPRINT_LIMITS.WIFI_FILE_SIZE_MAX_BYTES) {
    return 'Files over 250 MB require the SiteDrop Windows app open on the same Office Wi-Fi.';
  }

  const ext = extractSafeExtension(file.name);
  if (ext && ACCEPTED_FILE_EXTENSIONS.includes(ext as (typeof ACCEPTED_FILE_EXTENSIONS)[number])) {
    return null;
  }

  const mime = (file.type || '').split(';')[0].trim().toLowerCase();
  if (mime.startsWith('video/') || mime.startsWith('image/')) {
    return null;
  }

  // Allow extensionless files when the provider supplies an explicit APK/EXE MIME type
  if (!ext) {
    const inferredExt = inferExtensionFromMimeType(mime);
    if (
      inferredExt &&
      ACCEPTED_FILE_EXTENSIONS.includes(inferredExt as (typeof ACCEPTED_FILE_EXTENSIONS)[number])
    ) {
      return null;
    }
  }

  return 'Unsupported file type. Supported: Photos, Videos, PDF, Office docs, CAD, ZIP/RAR archives, and APK/EXE files.';
}

/**
 * Resolves schema-safe filename, extension (matching ^[a-z0-9]{1,12}$ with 'bin' fallback),
 * and MIME type (preserving APK/EXE priority and falling back to application/octet-stream for unknown formats).
 */
export function resolveSchemaSafeFileMeta(file: Pick<File, 'name' | 'type'>): {
  fileName: string;
  fileExt: string;
  mimeType: string;
} {
  const fileName = sanitizeFileName(file.name || 'file');
  const rawExt = extractSafeExtension(fileName);
  const inferredFromMime = rawExt ? '' : inferExtensionFromMimeType(file.type);
  const candidateExt = rawExt || inferredFromMime || 'bin';
  const fileExt =
    BLUEPRINT_LIMITS.FILE_EXT_PATTERN.test(candidateExt) &&
    candidateExt.length <= BLUEPRINT_LIMITS.FILE_EXT_MAX_LENGTH
      ? candidateExt
      : 'bin';

  const mimeType = (
    inferMimeTypeFromFile(fileName, file.type) || resolveSafeMimeType(fileExt)
  ).slice(0, BLUEPRINT_LIMITS.MIME_TYPE_MAX_LENGTH);

  return { fileName, fileExt, mimeType };
}

export function validateCloudFileSize(file: File): string | null {
  if (file.size > BLUEPRINT_LIMITS.CLOUD_FILE_SIZE_MAX_BYTES) {
    return 'Files over 50 MB require Office Wi-Fi with the PC app open.';
  }
  return null;
}

/**
 * Generates a reverse-chronological document ID matching ^[a-zA-Z0-9_-]+$
 * so Firestore's default ascending __name__ ordering returns newest transfers first
 * without requiring a composite index.
 */
// Deployed Firestore rules require a legacy task enum. Untagged transfers use
// Save on the wire and a stable ID suffix so explicit Save remains distinct.
export function taskTransferId(id: string, task?: string): string {
  return task || id.endsWith('_plain') ? id : id + '_plain';
}

export function visibleTask(id: string, task: string): string {
  return task === 'Save' && id.endsWith('_plain') ? '' : task;
}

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
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function getFileCategory(
  ext: string,
  mimeType?: string
):
  | 'PDF'
  | 'Image'
  | 'Video'
  | 'Excel'
  | 'Word'
  | 'PowerPoint'
  | 'Archive'
  | 'CAD'
  | 'APK'
  | 'EXE'
  | 'Text'
  | 'Voice'
  | 'File' {
  const lower = (ext || '').toLowerCase();
  const mime = (mimeType || '').split(';')[0].trim().toLowerCase();

  // Prioritize explicit .apk and .exe extensions over potentially wrong provider MIME types
  if (lower === 'apk') return 'APK';
  if (lower === 'exe') return 'EXE';

  // Check explicit MIME type so extensionless or normalized files classify accurately
  if (mime === 'application/vnd.android.package-archive') return 'APK';
  if (
    mime === 'application/vnd.microsoft.portable-executable' ||
    mime === 'application/x-msdownload'
  ) {
    return 'EXE';
  }
  if (mime.startsWith('image/') && !mime.includes('dwg') && !mime.includes('dxf')) {
    return 'Image';
  }
  if (mime.startsWith('video/')) return 'Video';
  if (mime.startsWith('audio/')) return 'Voice';
  if (mime === 'application/pdf') return 'PDF';

  // Extension-based classification
  if (['jpg', 'jpeg', 'png', 'webp', 'gif', 'heic', 'heif', 'bmp', 'svg', 'tif', 'tiff'].includes(lower)) {
    return 'Image';
  }
  if (
    ['mp4', 'mov', 'mkv', 'avi', 'webm', '3gp', 'm4v', 'wmv', 'flv', 'mpeg', 'mpg'].includes(lower)
  ) {
    return 'Video';
  }
  if (lower === 'pdf') return 'PDF';
  if (lower === 'txt') return 'Text';
  if (['m4a', 'ogg', 'mp3', 'wav', 'aac', 'flac'].includes(lower)) return 'Voice';
  if (['xls', 'xlsx', 'csv', 'ods'].includes(lower)) return 'Excel';
  if (['ppt', 'pptx', 'odp'].includes(lower)) return 'PowerPoint';
  if (['doc', 'docx', 'rtf', 'odt'].includes(lower)) return 'Word';
  if (['zip', 'rar', '7z', 'tar', 'gz'].includes(lower)) return 'Archive';
  if (
    ['dwg', 'dxf', 'dgn', 'rvt', 'skp', 'ifc', 'step', 'stp', 'iges', 'igs', 'stl', 'obj'].includes(
      lower
    )
  ) {
    return 'CAD';
  }
  return 'File';
}

const SYNTHETIC_TEXT_MESSAGE_NAMES = new Set([
  'quick message.txt',
  'office_message.txt',
  'pc_message.txt',
]);

/**
 * Returns true ONLY for synthetic text-only chat messages (no uploaded/saved file payload).
 * Regular user-attached .txt files always return false so they render with filename, size, and download/save.
 */
export function isTextOnlyTransfer(transfer: {
  fileExt: string;
  mimeType?: string;
  fileName?: string;
  fileUrl?: string;
  storagePath?: string;
  savedPath?: string;
  chunkCount?: number;
}): boolean {
  if (transfer.fileUrl || transfer.storagePath || transfer.savedPath) {
    return false;
  }
  if (typeof transfer.chunkCount === 'number' && transfer.chunkCount > 0) {
    return false;
  }
  const lowerExt = (transfer.fileExt || '').toLowerCase();
  const baseMime = (transfer.mimeType || '').split(';')[0].trim().toLowerCase();
  if (lowerExt !== 'txt' && baseMime !== 'text/plain') {
    return false;
  }
  if (typeof transfer.fileName === 'string' && transfer.fileName.trim().length > 0) {
    return SYNTHETIC_TEXT_MESSAGE_NAMES.has(transfer.fileName.trim().toLowerCase());
  }
  return true;
}

export function isVoiceOnlyTransfer(transfer: {
  fileExt: string;
  mimeType?: string;
  fileName?: string;
  voiceNoteData?: string;
}): boolean {
  const mime = (transfer.mimeType || '').split(';')[0].trim().toLowerCase();
  if (mime.startsWith('video/') || mime.startsWith('image/')) return false;
  if (mime.startsWith('audio/')) return true;
  const ext = (transfer.fileExt || '').toLowerCase();
  if (ext === 'webm') {
    if (transfer.voiceNoteData) return true;
    const lowerName = (transfer.fileName || '').toLowerCase();
    return (
      lowerName.startsWith('voice') ||
      lowerName.includes('voice-note') ||
      lowerName.includes('voice_note')
    );
  }
  return ['m4a', 'ogg'].includes(ext);
}

export function isPreviewableInBrowser(ext: string, mimeType?: string): boolean {
  const category = getFileCategory(ext, mimeType);
  return category === 'PDF' || category === 'Image' || category === 'Video';
}

export function isDirectlyPrintable(ext: string, mimeType?: string): boolean {
  const category = getFileCategory(ext, mimeType);
  return category === 'PDF' || category === 'Image';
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
