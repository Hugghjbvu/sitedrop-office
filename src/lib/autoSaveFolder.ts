import { SENDER_ROLES, type FileTransfer } from '../types';

export interface FileSystemWritableStreamLike {
  write: (data: Blob | ArrayBuffer | Uint8Array) => Promise<void>;
  close: () => Promise<void>;
}

export interface FileSystemFileHandleLike {
  name: string;
  createWritable: () => Promise<FileSystemWritableStreamLike>;
}

export interface FileSystemDirectoryHandleLike {
  name: string;
  getDirectoryHandle: (
    name: string,
    options?: { create?: boolean }
  ) => Promise<FileSystemDirectoryHandleLike>;
  getFileHandle: (
    name: string,
    options?: { create?: boolean }
  ) => Promise<FileSystemFileHandleLike>;
  queryPermission?: (descriptor?: { mode?: 'read' | 'readwrite' }) => Promise<PermissionState>;
  requestPermission?: (descriptor?: { mode?: 'read' | 'readwrite' }) => Promise<PermissionState>;
}

interface DirectoryPickerWindow extends Window {
  showDirectoryPicker?: (options?: {
    id?: string;
    mode?: 'read' | 'readwrite';
    startIn?: 'desktop' | 'documents' | 'downloads' | 'music' | 'pictures' | 'videos';
  }) => Promise<FileSystemDirectoryHandleLike>;
}

export interface AutoSaveTarget {
  rootName: string;
  siteDropDir: FileSystemDirectoryHandleLike;
}

const SAVED_IDS_STORAGE_KEY = 'sitedrop_autosaved_ids';
const MAX_STORED_SAVED_IDS = 500;

export function isDirectoryPickerSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof (window as DirectoryPickerWindow).showDirectoryPicker === 'function'
  );
}

/**
 * Opens the native folder picker (defaulting to Downloads when supported),
 * creates the "SiteDrop" folder inside it (unless the user already picked "SiteDrop"),
 * and pre-creates the "CEO", "Manager", and "Staff" role subfolders.
 */
export async function pickAutoSaveDirectory(): Promise<AutoSaveTarget | null> {
  const picker = (window as DirectoryPickerWindow).showDirectoryPicker;
  if (typeof picker !== 'function') {
    throw new Error('Auto-Save Folder requires Chrome or Edge on desktop.');
  }

  let pickedDir: FileSystemDirectoryHandleLike;
  try {
    pickedDir = await picker({
      id: 'sitedrop-autosave',
      mode: 'readwrite',
      startIn: 'downloads',
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return null;
    }
    // Retry with minimal options if browser rejects startIn/id
    try {
      pickedDir = await picker({ mode: 'readwrite' });
    } catch (retryErr) {
      if (retryErr instanceof DOMException && retryErr.name === 'AbortError') {
        return null;
      }
      throw retryErr;
    }
  }

  // Ensure readwrite permission is active
  if (typeof pickedDir.queryPermission === 'function') {
    const perm = await pickedDir.queryPermission({ mode: 'readwrite' });
    if (perm !== 'granted' && typeof pickedDir.requestPermission === 'function') {
      const requested = await pickedDir.requestPermission({ mode: 'readwrite' });
      if (requested !== 'granted') {
        throw new Error('Folder write permission was not granted.');
      }
    }
  }

  // Create SiteDrop folder inside the picked folder (avoid nesting SiteDrop/SiteDrop)
  const siteDropDir =
    pickedDir.name.toLowerCase() === 'sitedrop'
      ? pickedDir
      : await pickedDir.getDirectoryHandle('SiteDrop', { create: true });

  // Pre-create CEO, Manager, and Staff subfolders
  for (const role of SENDER_ROLES) {
    await siteDropDir.getDirectoryHandle(role, { create: true });
  }

  return {
    rootName: pickedDir.name,
    siteDropDir,
  };
}

function sanitizeFilenameSegment(raw: string): string {
  return raw
    .replace(/[<>:"/\\|?*\u0000-\u001F]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, '');
}

/**
 * Builds the saved file name, prefixing the sender's name if provided
 * (e.g. "Qadeer_invoice.pdf").
 */
export function buildAutoSaveFileName(senderName: string, originalFileName: string): string {
  const cleanFile = sanitizeFilenameSegment(originalFileName) || 'file';
  const cleanSender = sanitizeFilenameSegment(senderName)
    .replace(/\s+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);

  if (!cleanSender) return cleanFile;
  if (cleanFile.toLowerCase().startsWith(`${cleanSender.toLowerCase()}_`)) {
    return cleanFile;
  }
  return `${cleanSender}_${cleanFile}`;
}

function splitNameAndExtension(fileName: string): { base: string; ext: string } {
  const dotIdx = fileName.lastIndexOf('.');
  if (dotIdx <= 0 || dotIdx === fileName.length - 1) {
    return { base: fileName, ext: '' };
  }
  return {
    base: fileName.slice(0, dotIdx),
    ext: fileName.slice(dotIdx),
  };
}

async function resolveUniqueFileName(
  dir: FileSystemDirectoryHandleLike,
  preferredName: string
): Promise<string> {
  const { base, ext } = splitNameAndExtension(preferredName);
  for (let attempt = 1; attempt <= 50; attempt++) {
    const candidate = attempt === 1 ? preferredName : `${base} (${attempt})${ext}`;
    try {
      await dir.getFileHandle(candidate, { create: false });
      // Already exists on disk; try next numbered suffix
    } catch {
      return candidate;
    }
  }
  return `${base}_${Date.now()}${ext}`;
}

/**
 * Writes the original uncompressed Blob directly into SiteDrop/<Role>/<fileName>.
 */
export async function saveTransferBlobToFolder(
  target: AutoSaveTarget,
  transfer: FileTransfer,
  blob: Blob
): Promise<string> {
  const roleFolderName = SENDER_ROLES.includes(transfer.senderRole)
    ? transfer.senderRole
    : 'Staff';

  const roleDir = await target.siteDropDir.getDirectoryHandle(roleFolderName, {
    create: true,
  });

  const preferredName = buildAutoSaveFileName(transfer.senderName, transfer.fileName);
  const finalName = await resolveUniqueFileName(roleDir, preferredName);

  const fileHandle = await roleDir.getFileHandle(finalName, { create: true });
  const writable = await fileHandle.createWritable();
  try {
    await writable.write(blob);
  } finally {
    await writable.close();
  }

  return finalName;
}

export function loadPersistedSavedIds(): Set<string> {
  try {
    const raw = localStorage.getItem(SAVED_IDS_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((item): item is string => typeof item === 'string'));
  } catch {
    return new Set();
  }
}

export function persistSavedIds(ids: Set<string>): void {
  try {
    const arr = Array.from(ids);
    const trimmed = arr.length > MAX_STORED_SAVED_IDS ? arr.slice(-MAX_STORED_SAVED_IDS) : arr;
    localStorage.setItem(SAVED_IDS_STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // Ignore storage quota errors
  }
}
