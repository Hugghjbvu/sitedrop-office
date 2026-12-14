/**
 * Shared drag-and-drop helpers for Windows Desktop (Electron), desktop website, and PWA.
 *
 * Interop contract with SiteDrop Desktop 1.3.1 preload:
 * - Handled conversation containers carry `data-sitedrop-dropzone="true"`.
 * - File `dragover` / `drop` handlers call `preventDefault()` and `stopPropagation()`.
 * - Outside drops have navigation prevented without attaching files or blocking text drags.
 */

export const SITEDROP_DROPZONE_ATTR = 'data-sitedrop-dropzone';
export const SITEDROP_DROPZONE_SELECTOR = '[data-sitedrop-dropzone="true"]';

export type RejectedDropReason = 'folder' | 'empty' | 'unreadable' | 'size' | 'invalid';

export interface RejectedFileEntry {
  name: string;
  reason: RejectedDropReason;
  message: string;
}

export interface DataTransferItemLike {
  kind: string;
  type?: string;
  getAsFile?: () => File | null;
  webkitGetAsEntry?: () => { isDirectory?: boolean; isFile?: boolean; name?: string } | null;
}

export interface DataTransferLike {
  types?: ArrayLike<string> | Iterable<string>;
  items?: ArrayLike<DataTransferItemLike>;
  files?: ArrayLike<File>;
  dropEffect?: string;
}

/**
 * Returns true ONLY when the drag payload actually contains OS/file items.
 * Never returns true for plain text drags, link drags, or internal UI drags.
 */
export function isFileDragDataTransfer(dt: DataTransferLike | null | undefined): boolean {
  if (!dt) return false;

  if (dt.types) {
    const typeList = Array.from(dt.types as ArrayLike<string>);
    if (typeList.length > 0) {
      return typeList.includes('Files') || typeList.includes('application/x-moz-file');
    }
  }

  if (dt.items && dt.items.length > 0) {
    for (let i = 0; i < dt.items.length; i++) {
      if (dt.items[i]?.kind === 'file') return true;
    }
  }

  if (dt.files && dt.files.length > 0) {
    return true;
  }

  return false;
}

/**
 * Lightweight 1-byte readability probe (never loads whole files into RAM).
 * Detects dropped folders when `webkitGetAsEntry` is unavailable as well as locked/unreadable files.
 */
export async function probeFileReadable(file: File): Promise<boolean> {
  if (!file || typeof file.size !== 'number') return false;
  if (file.size === 0) return false;
  if (typeof file.slice !== 'function') return true;

  try {
    const head = file.slice(0, 1);
    if (typeof head.arrayBuffer === 'function') {
      await head.arrayBuffer();
      return true;
    }
    if (typeof FileReader !== 'undefined') {
      await new Promise<void>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve();
        reader.onerror = () => reject(reader.error || new Error('Unreadable file'));
        reader.readAsArrayBuffer(head);
      });
      return true;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Extracts ordinary files from a drop event's DataTransfer while preserving exact original `File`
 * references (needed by Electron `getFilePath` / `webUtils.getPathForFile`) and returning explicit
 * rejection records for dropped folders and unreadable items.
 */
export function extractDroppedFilesFromDataTransfer(dt: DataTransferLike | null | undefined): {
  files: File[];
  rejected: RejectedFileEntry[];
} {
  const files: File[] = [];
  const rejected: RejectedFileEntry[] = [];
  if (!dt) return { files, rejected };

  let usedItems = false;
  if (dt.items && dt.items.length > 0) {
    for (let i = 0; i < dt.items.length; i++) {
      const item = dt.items[i];
      if (!item || item.kind !== 'file') continue;
      usedItems = true;

      let entry: { isDirectory?: boolean; isFile?: boolean; name?: string } | null = null;
      if (typeof item.webkitGetAsEntry === 'function') {
        try {
          entry = item.webkitGetAsEntry();
        } catch {
          entry = null;
        }
      }

      if (entry?.isDirectory) {
        const folderName = entry.name?.trim() || 'Folder';
        rejected.push({
          name: folderName,
          reason: 'folder',
          message: `Folders cannot be attached ("${folderName}"). Drop individual files instead.`,
        });
        continue;
      }

      let file: File | null = null;
      if (typeof item.getAsFile === 'function') {
        try {
          file = item.getAsFile();
        } catch {
          file = null;
        }
      }

      if (!file) {
        const fallbackName = entry?.name?.trim() || 'Dropped item';
        rejected.push({
          name: fallbackName,
          reason: 'unreadable',
          message: `"${fallbackName}" could not be read.`,
        });
        continue;
      }

      files.push(file);
    }
  }

  // Fallback for browsers / synthetic events that only populate dataTransfer.files
  if (!usedItems && dt.files && dt.files.length > 0) {
    for (let i = 0; i < dt.files.length; i++) {
      const file = dt.files[i];
      if (file) files.push(file);
    }
  }

  return { files, rejected };
}

/**
 * Checks whether a DOM event target is inside an active SiteDrop drop zone container.
 */
export function isTargetInsideDropZone(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as { closest?: (selector: string) => unknown; parentElement?: Element | null };
  if (typeof el.closest === 'function') {
    return Boolean(el.closest(SITEDROP_DROPZONE_SELECTOR));
  }
  if (el.parentElement && typeof el.parentElement.closest === 'function') {
    return Boolean(el.parentElement.closest(SITEDROP_DROPZONE_SELECTOR));
  }
  return false;
}

/**
 * Installs a window-level bubble-phase guard that prevents the browser / Electron window
 * from navigating away when a file is dragged or dropped OUTSIDE an active chat drop zone
 * (sidebar, login screen, header, or modal), WITHOUT blocking text drags, paste, window
 * dragging, scrolling, or handled chat drop zones.
 */
export function installOutsideFileDropGuard(
  targetWindow: Pick<Window, 'addEventListener' | 'removeEventListener'> | null =
    typeof window !== 'undefined' ? window : null
): () => void {
  if (!targetWindow) return () => {};

  const handleDragOver = (event: Event) => {
    const dragEvent = event as DragEvent;
    if (dragEvent.defaultPrevented) return;
    if (!isFileDragDataTransfer(dragEvent.dataTransfer)) return;
    if (isTargetInsideDropZone(dragEvent.target)) return;

    dragEvent.preventDefault();
    if (dragEvent.dataTransfer) {
      dragEvent.dataTransfer.dropEffect = 'none';
    }
  };

  const handleDrop = (event: Event) => {
    const dragEvent = event as DragEvent;
    if (dragEvent.defaultPrevented) return;
    if (!isFileDragDataTransfer(dragEvent.dataTransfer)) return;
    if (isTargetInsideDropZone(dragEvent.target)) return;

    dragEvent.preventDefault();
  };

  targetWindow.addEventListener('dragover', handleDragOver, false);
  targetWindow.addEventListener('drop', handleDrop, false);

  return () => {
    targetWindow.removeEventListener('dragover', handleDragOver, false);
    targetWindow.removeEventListener('drop', handleDrop, false);
  };
}
