import { useCallback, useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { AlertTriangle, Upload } from 'lucide-react';
import {
  extractDroppedFilesFromDataTransfer,
  isFileDragDataTransfer,
  type RejectedFileEntry,
} from '../lib/desktopDrop';

interface ChatFileDropZoneProps {
  /** Exact visible destination shown in the drop overlay (e.g., "PC: Subhan Ali" or "Mobile role: HSE"). */
  destinationLabel: string;
  /** Optional transport / size hint shown beneath the destination (e.g., "Cloud · up to 50 MB per file"). */
  transportHint?: string;
  /** Optional warning shown when a mobile role is shared by multiple people. */
  sharedWarning?: string | null;
  /** Disables attaching files (e.g., while sending, recording voice, or when a modal is open). */
  disabled?: boolean;
  className?: string;
  onDropFiles: (files: File[], rejected: RejectedFileEntry[]) => void;
  children: ReactNode;
}

/**
 * Shared conversation-pane drop zone for DesktopMessengerView and PcDirectChatPane.
 *
 * - Renders `data-sitedrop-dropzone="true"` so SiteDrop Desktop 1.3.1 preload sees the handled
 *   marker and `event.defaultPrevented`, ensuring the same dropped file is never added twice.
 * - Handles nested `dragleave` cleanly via a depth counter and clears highlight on drop, dragend,
 *   blur, and when disabled.
 * - Ignores text drags so normal text selection/drag, paste, window drag, and scrolling keep working.
 */
export function ChatFileDropZone({
  destinationLabel,
  transportHint,
  sharedWarning,
  disabled = false,
  className = '',
  onDropFiles,
  children,
}: ChatFileDropZoneProps) {
  const [isDragging, setIsDragging] = useState(false);
  const dragDepthRef = useRef(0);

  const clearDragState = useCallback(() => {
    dragDepthRef.current = 0;
    setIsDragging(false);
  }, []);

  useEffect(() => {
    if (disabled) {
      clearDragState();
    }
  }, [disabled, clearDragState]);

  useEffect(() => {
    const handleClear = () => clearDragState();
    window.addEventListener('dragend', handleClear);
    window.addEventListener('blur', handleClear);
    return () => {
      window.removeEventListener('dragend', handleClear);
      window.removeEventListener('blur', handleClear);
    };
  }, [clearDragState]);

  const handleDragEnter = (e: DragEvent<HTMLElement>) => {
    if (!isFileDragDataTransfer(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = disabled ? 'none' : 'copy';
    }
    if (disabled) return;
    dragDepthRef.current += 1;
    setIsDragging(true);
  };

  const handleDragOver = (e: DragEvent<HTMLElement>) => {
    if (!isFileDragDataTransfer(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = disabled ? 'none' : 'copy';
    }
    if (!disabled && !isDragging) {
      setIsDragging(true);
    }
  };

  const handleDragLeave = (e: DragEvent<HTMLElement>) => {
    if (!isFileDragDataTransfer(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragging(false);
    }
  };

  const handleDrop = (e: DragEvent<HTMLElement>) => {
    if (!isFileDragDataTransfer(e.dataTransfer)) return;
    // Always prevent default & stop propagation so Electron/browser never navigates or double-adds
    e.preventDefault();
    e.stopPropagation();
    clearDragState();

    if (disabled) return;

    const { files, rejected } = extractDroppedFilesFromDataTransfer(e.dataTransfer);
    if (files.length === 0 && rejected.length === 0) return;
    onDropFiles(files, rejected);
  };

  return (
    <section
      data-sitedrop-dropzone="true"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className={`relative ${className}`}
    >
      {children}

      {isDragging && !disabled && (
        <div
          data-testid="sitedrop-drop-overlay"
          className="absolute inset-0 z-40 bg-slate-950/35 flex items-center justify-center p-6 pointer-events-none animate-backdrop-in"
        >
          <div className="max-w-md w-full bg-white border-2 border-dashed border-orange-500 rounded-2xl px-7 py-6 text-center shadow-xl space-y-2.5 animate-dialog-in">
            <div className="w-12 h-12 rounded-2xl bg-orange-50 border border-orange-200/80 text-orange-600 flex items-center justify-center mx-auto">
              <Upload className="w-5 h-5" />
            </div>
            <p className="font-display text-base font-bold text-slate-900">
              Drop files to attach
            </p>
            <p className="text-xs font-semibold text-orange-700 break-words">
              {destinationLabel}
            </p>
            {transportHint && (
              <p className="text-[11px] text-slate-500">{transportHint}</p>
            )}
            {sharedWarning && (
              <div className="mt-1 inline-flex items-start gap-1.5 text-left rounded-lg bg-amber-50 border border-amber-200 px-2.5 py-1.5 text-[11px] font-medium text-amber-900">
                <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                <span>{sharedWarning}</span>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
