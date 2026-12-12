import type { SiteDropDesktopBridge, SiteDropSaveFileResult } from '../desktop';
import type { FileTransfer } from '../types';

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

export interface DesktopAutoSaveTarget {
  mode: 'desktop';
  rootName: string;
  folderPath: string;
}

export interface BrowserAutoSaveTarget {
  mode: 'browser';
  rootName: string;
  siteDropDir: FileSystemDirectoryHandleLike;
}

export type AutoSaveTarget = DesktopAutoSaveTarget | BrowserAutoSaveTarget;

const SAVED_IDS_STORAGE_KEY = 'sitedrop_autosaved_ids';
const SAVED_PATHS_STORAGE_KEY = 'sitedrop_autosaved_paths';
const MAX_STORED_SAVED_IDS = 500;

export function getDesktopBridge(): SiteDropDesktopBridge | null {
  if (typeof window === 'undefined') return null;
  const bridge = window.siteDropDesktop;
  if (!bridge) return null;
  return bridge.isDesktopApp ||
    typeof bridge.saveFile === 'function' ||
    typeof bridge.saveFileToDisk === 'function'
    ? bridge
    : null;
}

export function isDesktopAutoSaveAvailable(): boolean {
  return getDesktopBridge() !== null;
}

export function isDirectoryPickerSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof (window as DirectoryPickerWindow).showDirectoryPicker === 'function'
  );
}

/**
 * Reads the permanent Auto-Save folder config from the Windows Desktop App on startup.
 */
export async function loadDesktopAutoSaveTarget(): Promise<DesktopAutoSaveTarget | null> {
  const bridge = getDesktopBridge();
  if (!bridge) return null;
  const config = await bridge.getAutoSaveConfig();
  if (config.enabled && config.folderPath) {
    return {
      mode: 'desktop',
      rootName: config.folderPath,
      folderPath: config.folderPath,
    };
  }
  return null;
}

/**
 * Opens the native Windows folder picker inside the desktop app to choose or change
 * the permanent Auto-Save folder. Returns `undefined` if the user canceled the dialog.
 */
export async function pickDesktopAutoSaveTarget(): Promise<DesktopAutoSaveTarget | null | undefined> {
  const bridge = getDesktopBridge();
  if (!bridge) return null;
  const res = await bridge.pickAutoSaveFolder();
  if (res.canceled) {
    return undefined;
  }
  if (res.enabled && res.folderPath) {
    return {
      mode: 'desktop',
      rootName: res.folderPath,
      folderPath: res.folderPath,
    };
  }
  return null;
}


/**
 * Opens the exact saved file highlighted in Windows Explorer via `showInFolder(savedPath)`
 * when available, falling back cleanly to `openAutoSaveFolder()`.
 */
export async function openDesktopSavedFileOrFolder(
  savedPath?: string | null
): Promise<boolean> {
  if (typeof window === 'undefined' || !window.siteDropDesktop) return false;
  const bridge = window.siteDropDesktop;
  const cleanPath = typeof savedPath === 'string' ? savedPath.trim() : '';

  if (cleanPath && typeof bridge.showInFolder === 'function') {
    const res = await Promise.resolve(bridge.showInFolder(cleanPath));
    if (res === undefined || res === null || res.ok !== false) {
      return true;
    }
  }

  if (typeof bridge.openAutoSaveFolder === 'function') {
    const res = await Promise.resolve(bridge.openAutoSaveFolder());
    return Boolean(res?.ok ?? true);
  }
  return false;
}

export function extractSavedPathFromResult(
  res: SiteDropSaveFileResult | null | undefined
): string | undefined {
  if (!res) return undefined;
  const candidate = res.savedPath ?? res.filePath ?? res.path;
  return typeof candidate === 'string' && candidate.trim() ? candidate.trim() : undefined;
}

export function extractSavedFileUrlFromResult(
  res: SiteDropSaveFileResult | null | undefined
): string | undefined {
  if (!res || typeof res.fileUrl !== 'string') return undefined;
  const trimmed = res.fileUrl.trim();
  return /^(https?:\/\/|file:\/\/)/i.test(trimmed) ? trimmed : undefined;
}

/**
 * Opens the browser File System Access folder picker (defaulting to Downloads when supported)
 * and creates the "SiteDrop" folder inside it (unless the user already picked "SiteDrop").
 * Per-person subfolders ("<Name> - <Department>", e.g. "Qadeer - HSE") are created automatically as files arrive.
 */
export async function pickAutoSaveDirectory(): Promise<BrowserAutoSaveTarget | null> {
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

  return {
    mode: 'browser',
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
 * Builds the PC-to-PC Auto-Save folder name inside "SiteDrop":
 * "<SenderPCName> PC" (e.g. "Subhan Ali PC", "Waqar Ali PC"), avoiding duplicate "PC"
 * if the PC name already ends with "PC".
 */
export function buildPcSenderFolderName(senderPcName: string): string {
  const cleanName = sanitizeFilenameSegment(senderPcName).slice(0, 50);
  if (!cleanName) return 'Office PC';
  if (/\bpc$/i.test(cleanName)) {
    return cleanName;
  }
  return `${cleanName} PC`;
}

/**
 * Builds the per-person Auto-Save folder name inside "SiteDrop":
 * - Mobile Staff: "<Name> - <Department>" (e.g. "Qadeer - HSE" or "Ishfaque - CAPA")
 * - Office PC-to-PC: "<SenderPCName> PC" (e.g. "Subhan Ali PC")
 */
export function buildPersonFolderName(senderName: string, senderRole: string): string {
  const cleanName = sanitizeFilenameSegment(senderName).slice(0, 50);
  const cleanRole = sanitizeFilenameSegment(senderRole).slice(0, 40);

  if (cleanRole.toLowerCase() === 'office pc') {
    return buildPcSenderFolderName(senderName);
  }
  if (cleanName && cleanRole) {
    return `${cleanName} - ${cleanRole}`;
  }
  if (cleanName) return cleanName;
  if (cleanRole) return cleanRole;
  return 'Office Staff';
}

/**
 * Builds a clean saved file name for inside the sender's personal folder.
 */
export function buildAutoSaveFileName(_senderName: string, originalFileName: string): string {
  return sanitizeFilenameSegment(originalFileName) || 'file';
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
 * Saves a transfer directly to disk via the Windows Desktop App native bridge:
 * - If a local Blob is provided (Direct Wi-Fi or reassembled chunks), sends `bytes`.
 * - Otherwise if a Cloud `fileUrl` is present, sends `fileUrl` for direct native download.
 */
export async function saveTransferToDesktopDisk(
  transfer: FileTransfer,
  localBlob?: Blob | null
): Promise<SiteDropSaveFileResult> {
  const bridge = getDesktopBridge();
  if (!bridge) {
    return { ok: false, reason: 'Desktop bridge unavailable' };
  }

  const folderName = buildPersonFolderName(transfer.senderName, transfer.senderRole);
  const fileName = buildAutoSaveFileName(transfer.senderName, transfer.fileName);

  const saveFn =
    typeof bridge.saveFile === 'function'
      ? bridge.saveFile.bind(bridge)
      : typeof bridge.saveFileToDisk === 'function'
        ? bridge.saveFileToDisk.bind(bridge)
        : null;
  if (!saveFn) {
    return { ok: false, reason: 'Desktop save method unavailable' };
  }

  if (localBlob) {
    const bytes = new Uint8Array(await localBlob.arrayBuffer());
    return saveFn({ folderName, fileName, bytes });
  }

  if (transfer.fileUrl) {
    return saveFn({ folderName, fileName, fileUrl: transfer.fileUrl });
  }

  return { ok: false, reason: 'No file bytes or URL available to save' };
}

/**
 * Writes the original uncompressed Blob directly into SiteDrop/<Name> - <Department>/<fileName>
 * using the browser File System Access API.
 */
export async function saveTransferBlobToFolder(
  target: BrowserAutoSaveTarget,
  transfer: FileTransfer,
  blob: Blob
): Promise<string> {
  const personFolderName = buildPersonFolderName(transfer.senderName, transfer.senderRole);

  const personDir = await target.siteDropDir.getDirectoryHandle(personFolderName, {
    create: true,
  });

  const preferredName = buildAutoSaveFileName(transfer.senderName, transfer.fileName);
  const finalName = await resolveUniqueFileName(personDir, preferredName);

  const fileHandle = await personDir.getFileHandle(finalName, { create: true });
  const writable = await fileHandle.createWritable();
  try {
    await writable.write(blob);
  } finally {
    await writable.close();
  }

  return `${personFolderName}/${finalName}`;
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

export function loadPersistedSavedPaths(): Record<string, string> {
  try {
    const raw = localStorage.getItem(SAVED_PATHS_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof key === 'string' && typeof value === 'string' && value.trim()) {
        result[key] = value.trim();
      }
    }
    return result;
  } catch {
    return {};
  }
}

export function persistSavedPaths(paths: Record<string, string>): void {
  try {
    const entries = Object.entries(paths);
    const trimmed =
      entries.length > MAX_STORED_SAVED_IDS
        ? Object.fromEntries(entries.slice(-MAX_STORED_SAVED_IDS))
        : paths;
    localStorage.setItem(SAVED_PATHS_STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // Ignore storage quota errors
  }
}
