/**
 * Unified desktop attachment queue, per-recipient draft scoping, and bounded-concurrency
 * batch sender shared by DesktopMessengerView (PC -> Mobile) and PcDirectChatPane (PC -> PC).
 */

import { isTransferCanceledError } from './lanTransfer';
import { getFriendlyErrorMessage } from './friendlyErrors';
import {
  probeFileReadable,
  type RejectedFileEntry,
} from './desktopDrop';
import {
  formatFileSize,
  validateSelectedFile,
  type ValidateFileOptions,
} from './validation';

export const MAX_DESKTOP_SEND_CONCURRENCY = 2;

export type QueuedAttachmentStatus = 'queued' | 'sending' | 'sent' | 'failed';

export interface QueuedAttachment {
  /** Guaranteed unique per-item ID even when multiple files share identical names and sizes. */
  id: string;
  /** Exact untouched original File object (preserved for Electron getFilePath disk streaming). */
  file: File;
  status: QueuedAttachmentStatus;
  progress: number;
  error: string | null;
}

export interface ScopedComposerDraft {
  items: QueuedAttachment[];
  note: string;
  /** True once a file in the current batch has been confirmed with the user's note. */
  noteDelivered: boolean;
}

export function createEmptyScopedDraft(): ScopedComposerDraft {
  return {
    items: [],
    note: '',
    noteDelivered: false,
  };
}

let attachmentSeq = 0;

export function createUniqueAttachmentId(): string {
  attachmentSeq += 1;
  let rand = '';
  try {
    const bytes = new Uint8Array(4);
    crypto.getRandomValues(bytes);
    rand = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    rand = Math.random().toString(36).slice(2, 10);
  }
  return `att_${Date.now().toString(36)}_${attachmentSeq}_${rand}`;
}

export interface EnqueueDesktopFilesOptions extends ValidateFileOptions {
  /** Pre-rejected items detected during drop extraction (e.g. dropped folders). */
  preRejected?: readonly RejectedFileEntry[];
  /** Custom probe override for tests; defaults to lightweight 1-byte slice read. */
  probeReadable?: (file: File) => Promise<boolean>;
}

export interface EnqueueDesktopFilesResult {
  added: QueuedAttachment[];
  nextItems: QueuedAttachment[];
  rejected: RejectedFileEntry[];
  errorMessage: string | null;
}

/**
 * Formats rejected files/folders into a clear, actionable user-facing error banner message.
 */
export function formatRejectedFilesError(rejected: readonly RejectedFileEntry[]): string | null {
  if (rejected.length === 0) return null;
  if (rejected.length === 1) {
    return rejected[0].message;
  }

  const folderCount = rejected.filter((r) => r.reason === 'folder').length;
  const emptyCount = rejected.filter((r) => r.reason === 'empty').length;
  const unreadableCount = rejected.filter((r) => r.reason === 'unreadable').length;
  const sizeCount = rejected.filter((r) => r.reason === 'size').length;

  const parts: string[] = [];
  if (folderCount > 0) {
    parts.push(`${folderCount} ${folderCount === 1 ? 'folder' : 'folders'} skipped`);
  }
  if (emptyCount > 0) {
    parts.push(`${emptyCount} empty ${emptyCount === 1 ? 'file' : 'files'}`);
  }
  if (unreadableCount > 0) {
    parts.push(`${unreadableCount} unreadable ${unreadableCount === 1 ? 'file' : 'files'}`);
  }
  if (sizeCount > 0) {
    parts.push(`${sizeCount} over size limit`);
  }

  const previewNames = rejected
    .slice(0, 2)
    .map((r) => r.name)
    .join(', ');
  const suffix = rejected.length > 2 ? ` +${rejected.length - 2} more` : '';

  if (parts.length > 0) {
    return `${rejected.length} items could not be attached (${parts.join(', ')}): ${previewNames}${suffix}. Valid files were kept.`;
  }

  return `${rejected.length} files could not be attached (${previewNames}${suffix}): ${rejected[0].message}`;
}

/**
 * Unified enqueue function used by BOTH file pickers (Files / Gallery / Camera) and drag-and-drop.
 * - Preserves the exact original `File` reference for Electron disk streaming.
 * - Assigns unique per-item IDs even for identical filenames and sizes.
 * - Keeps all valid files when other items in the same drop/pick are folders, empty, unreadable, or oversized.
 * - Never auto-sends.
 */
export async function enqueueDesktopFiles(
  existing: readonly QueuedAttachment[],
  incomingFiles: readonly File[],
  options: EnqueueDesktopFilesOptions = {}
): Promise<EnqueueDesktopFilesResult> {
  const rejected: RejectedFileEntry[] = [...(options.preRejected ?? [])];
  const added: QueuedAttachment[] = [];
  const checkReadable = options.probeReadable ?? probeFileReadable;

  for (const file of incomingFiles) {
    if (!file) continue;
    const displayName = file.name?.trim() || 'Untitled file';

    // Explicit empty-file check (distinguish likely folder if no type & no extension and unreadable)
    if (file.size === 0) {
      rejected.push({
        name: displayName,
        reason: 'empty',
        message: `"${displayName}" is empty (0 B) and cannot be sent.`,
      });
      continue;
    }

    // Validate transport size / desktop policy BEFORE probing readability
    const validationErr = validateSelectedFile(file, {
      allowAnyDesktopFile: options.allowAnyDesktopFile ?? true,
      allowLargeLan: options.allowLargeLan,
      maxBytes: options.maxBytes,
    });
    if (validationErr) {
      const isSizeErr =
        validationErr.toLowerCase().includes('limit') ||
        validationErr.toLowerCase().includes('mb') ||
        validationErr.toLowerCase().includes('over');
      rejected.push({
        name: displayName,
        reason: isSizeErr ? 'size' : 'invalid',
        message: `"${displayName}": ${validationErr}`,
      });
      continue;
    }

    // Lightweight 1-byte readability probe (catches folders lacking webkitGetAsEntry and locked files)
    const readable = await checkReadable(file);
    if (!readable) {
      rejected.push({
        name: displayName,
        reason: 'unreadable',
        message: `"${displayName}" could not be read. Folders and locked files cannot be attached.`,
      });
      continue;
    }

    added.push({
      id: createUniqueAttachmentId(),
      file,
      status: 'queued',
      progress: 0,
      error: null,
    });
  }

  return {
    added,
    nextItems: [...existing, ...added],
    rejected,
    errorMessage: formatRejectedFilesError(rejected),
  };
}

export interface DesktopBatchSendOptions<TDest, TResult = void> {
  /** Snapshotted destination at Send time (never mutated if user switches chats mid-send). */
  destination: TDest;
  /** Snapshotted attachment list at Send time. */
  items: readonly QueuedAttachment[];
  /** Optional single note to attach ONCE and ONLY ONCE to the first confirmed file. */
  note: string;
  /** True if an earlier attempt in this same batch already delivered the note on a confirmed file. */
  noteAlreadyDelivered?: boolean;
  /** Optional subset of item IDs to send (e.g., retrying a single failed item). */
  onlyItemIds?: ReadonlySet<string>;
  /** Maximum concurrent file uploads (defaults to 2). */
  maxConcurrency?: number;
  /** Optional AbortSignal for user cancellation. */
  signal: AbortSignal;
  /** Executes the real transport send for one file and resolves ONLY after backend/peer confirms. */
  sendOne: (args: {
    item: QueuedAttachment;
    destination: TDest;
    note: string;
    signal: AbortSignal;
    onProgress: (percent: number) => void;
  }) => Promise<TResult>;
  onItemStatus?: (
    itemId: string,
    patch: Partial<Pick<QueuedAttachment, 'status' | 'progress' | 'error'>>
  ) => void;
  onItemConfirmed?: (item: QueuedAttachment, result: TResult) => void;
}

export interface DesktopBatchSendSummary {
  confirmedIds: string[];
  failedIds: string[];
  canceledIds: string[];
  noteDelivered: boolean;
  canceled: boolean;
  firstError: string | null;
}

/**
 * Runs a snapshotted desktop send batch with bounded concurrency:
 * - Never resends items already marked `'sent'`.
 * - Preserves the user's note on ONE item only (re-assigns to next retry if the note-carrying item fails,
 *   never duplicates onto a second file once any item succeeds with the note).
 * - Never converts whole batches into Base64 or ArrayBuffers.
 * - Cleanly supports AbortSignal cancellation while letting in-flight workers settle.
 */
export async function runDesktopSendBatch<TDest, TResult = void>(
  options: DesktopBatchSendOptions<TDest, TResult>
): Promise<DesktopBatchSendSummary> {
  const {
    destination,
    items,
    note,
    noteAlreadyDelivered = false,
    onlyItemIds,
    maxConcurrency = MAX_DESKTOP_SEND_CONCURRENCY,
    signal,
    sendOne,
    onItemStatus,
    onItemConfirmed,
  } = options;

  const trimmedNote = note.trim();
  const candidates = items.filter((item) => {
    if (item.status === 'sent') return false;
    if (onlyItemIds && !onlyItemIds.has(item.id)) return false;
    return true;
  });

  const confirmedIds: string[] = [];
  const failedIds: string[] = [];
  const canceledIds: string[] = [];
  let noteDelivered = noteAlreadyDelivered || trimmedNote.length === 0;
  let noteInFlight = false;
  let firstError: string | null = null;
  let canceled = signal.aborted;

  if (candidates.length === 0) {
    return {
      confirmedIds,
      failedIds,
      canceledIds,
      noteDelivered,
      canceled,
      firstError,
    };
  }

  let cursor = 0;

  const worker = async () => {
    while (true) {
      if (signal.aborted) {
        canceled = true;
        return;
      }
      const index = cursor;
      cursor += 1;
      if (index >= candidates.length) return;

      const item = candidates[index];
      // Claim the note strictly once across concurrent workers; if this item fails, release it for retries.
      const carriesNote = !noteDelivered && !noteInFlight && trimmedNote.length > 0;
      if (carriesNote) {
        noteInFlight = true;
      }

      onItemStatus?.(item.id, { status: 'sending', progress: 2, error: null });

      try {
        const result = await sendOne({
          item,
          destination,
          note: carriesNote ? trimmedNote : '',
          signal,
          onProgress: (pct) => {
            const safePct = Math.max(0, Math.min(99, Math.round(pct)));
            onItemStatus?.(item.id, { progress: safePct });
          },
        });

        if (carriesNote) {
          noteDelivered = true;
          noteInFlight = false;
        }
        confirmedIds.push(item.id);
        onItemStatus?.(item.id, { status: 'sent', progress: 100, error: null });
        onItemConfirmed?.(item, result);
      } catch (err) {
        if (carriesNote) {
          noteInFlight = false;
        }

        if (signal.aborted || isTransferCanceledError(err)) {
          canceled = true;
          canceledIds.push(item.id);
          onItemStatus?.(item.id, { status: 'queued', progress: 0, error: null });
          return;
        }

        const friendly = getFriendlyErrorMessage(err);
        if (!firstError) firstError = friendly;
        failedIds.push(item.id);
        onItemStatus?.(item.id, { status: 'failed', progress: 0, error: friendly });
      }
    }
  };

  const workerCount = Math.max(1, Math.min(maxConcurrency, candidates.length));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  // Mark any never-started items as canceled (still queued cleanly for retry/send)
  if (canceled) {
    for (let i = cursor; i < candidates.length; i++) {
      const remaining = candidates[i];
      if (!confirmedIds.includes(remaining.id) && !failedIds.includes(remaining.id)) {
        canceledIds.push(remaining.id);
      }
    }
  }

  return {
    confirmedIds,
    failedIds,
    canceledIds,
    noteDelivered,
    canceled,
    firstError,
  };
}

/**
 * Computes aggregate progress percent (0-100) across a desktop attachment queue.
 */
export function computeQueueOverallProgress(items: readonly QueuedAttachment[]): number {
  if (items.length === 0) return 0;
  let totalBytes = 0;
  let loadedBytes = 0;
  for (const item of items) {
    const size = Math.max(1, item.file.size);
    totalBytes += size;
    const pct = item.status === 'sent' ? 100 : item.status === 'sending' ? item.progress : 0;
    loadedBytes += (size * pct) / 100;
  }
  return totalBytes > 0 ? Math.min(100, Math.max(0, Math.round((loadedBytes / totalBytes) * 100))) : 0;
}

/**
 * Computes total formatted size for a list of queued attachments.
 */
export function formatQueueTotalSize(items: readonly QueuedAttachment[]): string {
  let sum = 0;
  for (const item of items) {
    sum += Math.max(0, item.file.size);
  }
  return formatFileSize(sum);
}
