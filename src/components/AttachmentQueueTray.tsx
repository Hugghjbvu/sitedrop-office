import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Loader2,
  RotateCw,
  X,
} from 'lucide-react';
import {
  computeQueueOverallProgress,
  formatQueueTotalSize,
  type QueuedAttachment,
} from '../lib/desktopSendQueue';
import { extractSafeExtension, formatFileSize } from '../lib/validation';
import { FileTypeIcon } from './FileTypeIcon';

interface AttachmentQueueTrayProps {
  items: readonly QueuedAttachment[];
  destinationLabel: string;
  sharedWarning?: string | null;
  sending: boolean;
  onRemoveItem: (id: string) => void;
  onClearAll: () => void;
  onRetryFailed?: () => void;
  onRetryItem?: (id: string) => void;
  onCancelSending?: () => void;
}

/**
 * Shared removable file attachment tray for DesktopMessengerView and PcDirectChatPane.
 * Shows each file's icon, name, size, live progress, Remove button, total count, Clear,
 * Cancel (while sending), and Retry controls for failed items.
 */
export function AttachmentQueueTray({
  items,
  destinationLabel,
  sharedWarning,
  sending,
  onRemoveItem,
  onClearAll,
  onRetryFailed,
  onRetryItem,
  onCancelSending,
}: AttachmentQueueTrayProps) {
  if (items.length === 0) return null;

  const failedCount = items.filter((i) => i.status === 'failed').length;
  const sentCount = items.filter((i) => i.status === 'sent').length;
  const overallPercent = computeQueueOverallProgress(items);
  const totalSizeLabel = formatQueueTotalSize(items);

  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50/90 p-2.5 space-y-2 animate-msg-in">
      {/* Header: Total Count, Destination, Overall Progress, Retry / Cancel / Clear */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="min-w-0 flex items-center gap-2 flex-wrap">
          <span className="text-xs font-bold text-slate-900">
            {items.length} {items.length === 1 ? 'file' : 'files'} attached
          </span>
          <span className="text-[11px] text-slate-500 font-mono tabular-nums">
            {totalSizeLabel}
          </span>
          <span className="text-slate-300" aria-hidden="true">
            ·
          </span>
          <span className="text-[11px] font-semibold text-orange-700 truncate max-w-[260px]">
            {destinationLabel}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {sending ? (
            <>
              <span className="text-[11px] font-mono tabular-nums font-bold text-orange-700">
                {sentCount}/{items.length} · {overallPercent}%
              </span>
              {onCancelSending && (
                <button
                  type="button"
                  onClick={onCancelSending}
                  className="h-6 px-2 rounded-md bg-white hover:bg-red-50 border border-slate-200 hover:border-red-200 text-[11px] font-semibold text-slate-700 hover:text-red-600 transition-colors cursor-pointer"
                >
                  Cancel
                </button>
              )}
            </>
          ) : (
            <>
              {failedCount > 0 && onRetryFailed && (
                <button
                  type="button"
                  onClick={onRetryFailed}
                  className="h-6 px-2 rounded-md bg-orange-600 hover:bg-orange-700 text-white text-[11px] font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer"
                >
                  <RotateCw className="w-3 h-3 shrink-0" />
                  <span>Retry failed ({failedCount})</span>
                </button>
              )}
              <button
                type="button"
                onClick={onClearAll}
                className="h-6 px-2 rounded-md text-[11px] font-semibold text-slate-500 hover:text-red-600 hover:bg-red-50 transition-colors cursor-pointer"
              >
                Clear
              </button>
            </>
          )}
        </div>
      </div>

      {/* Shared Mobile Role Warning */}
      {sharedWarning && (
        <div className="flex items-start gap-1.5 rounded-lg bg-amber-50 border border-amber-200/90 px-2.5 py-1.5 text-[11px] font-medium text-amber-900">
          <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
          <span>{sharedWarning}</span>
        </div>
      )}

      {/* Overall Progress Bar While Sending */}
      {sending && (
        <progress
          value={overallPercent}
          max={100}
          className="w-full h-1.5 rounded-full overflow-hidden accent-orange-500 [&::-webkit-progress-bar]:bg-orange-100 [&::-webkit-progress-value]:bg-orange-500 [&::-moz-progress-bar]:bg-orange-500"
        />
      )}

      {/* Per-File Removable Rows */}
      <div className="max-h-40 overflow-y-auto space-y-1.5 pr-0.5">
        {items.map((item) => {
          const ext = extractSafeExtension(item.file.name) || 'bin';
          const isSendingItem = item.status === 'sending';
          const isSentItem = item.status === 'sent';
          const isFailedItem = item.status === 'failed';

          return (
            <div
              key={item.id}
              className={`flex items-center gap-2.5 rounded-lg border px-2 py-1.5 bg-white ${
                isFailedItem
                  ? 'border-red-200 bg-red-50/40'
                  : isSentItem
                    ? 'border-emerald-200 bg-emerald-50/30'
                    : 'border-slate-200/80'
              }`}
            >
              <FileTypeIcon ext={ext} mimeType={item.file.type} size="sm" />

              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-semibold text-slate-900 truncate">
                    {item.file.name}
                  </p>
                  <span className="text-[10.5px] text-slate-500 font-mono tabular-nums shrink-0">
                    {formatFileSize(item.file.size)}
                  </span>
                </div>

                {isSendingItem && (
                  <div className="mt-1 flex items-center gap-2">
                    <progress
                      value={Math.max(4, item.progress)}
                      max={100}
                      className="flex-1 h-1 rounded-full overflow-hidden accent-orange-500 [&::-webkit-progress-bar]:bg-orange-100 [&::-webkit-progress-value]:bg-orange-500 [&::-moz-progress-bar]:bg-orange-500"
                    />
                    <span className="text-[10px] font-mono tabular-nums font-semibold text-orange-700 shrink-0">
                      {item.progress}%
                    </span>
                  </div>
                )}

                {isFailedItem && item.error && (
                  <p className="mt-0.5 text-[10.5px] font-medium text-red-700 flex items-center gap-1 truncate">
                    <AlertCircle className="w-3 h-3 shrink-0" />
                    <span className="truncate">{item.error}</span>
                  </p>
                )}
              </div>

              <div className="flex items-center gap-1 shrink-0">
                {isSendingItem ? (
                  <Loader2
                    aria-label={`Sending ${item.file.name}`}
                    className="w-4 h-4 animate-spin text-orange-600"
                  />
                ) : isSentItem ? (
                  <CheckCircle2
                    aria-label={`${item.file.name} sent`}
                    className="w-4 h-4 text-emerald-600"
                  />
                ) : (
                  <>
                    {isFailedItem && onRetryItem && !sending && (
                      <button
                        type="button"
                        onClick={() => onRetryItem(item.id)}
                        title={`Retry ${item.file.name}`}
                        aria-label={`Retry ${item.file.name}`}
                        className="w-6 h-6 rounded-md text-orange-600 hover:bg-orange-50 flex items-center justify-center transition-colors cursor-pointer"
                      >
                        <RotateCw className="w-3.5 h-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={sending}
                      onClick={() => onRemoveItem(item.id)}
                      title={`Remove ${item.file.name}`}
                      aria-label={`Remove ${item.file.name}`}
                      className="w-6 h-6 rounded-md text-slate-400 hover:text-slate-900 hover:bg-slate-100 flex items-center justify-center transition-colors cursor-pointer disabled:opacity-40"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
