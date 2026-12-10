import { useEffect } from 'react';
import { EyeOff, Loader2, Trash2 } from 'lucide-react';

export interface DeleteActionModalProps {
  open: boolean;
  mode: 'message' | 'chat';
  title: string;
  subtitle?: string;
  busy?: boolean;
  onDeleteForMe: () => void;
  onDeleteForEveryone: () => void;
  onCancel: () => void;
}

export function DeleteActionModal({
  open,
  mode,
  title,
  subtitle,
  busy = false,
  onDeleteForMe,
  onDeleteForEveryone,
  onCancel,
}: DeleteActionModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, busy, onCancel]);

  if (!open) return null;

  const forMeLabel = mode === 'chat' ? 'Clear for Me' : 'Delete for Me';
  const forMeDesc =
    mode === 'chat'
      ? 'Hides messages on this device only'
      : 'Hides this message on this device only';
  const forEveryoneDesc =
    mode === 'chat'
      ? 'Deletes all messages and files for everyone'
      : 'Removes this message and file for everyone';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="sitedrop-delete-action-title"
      className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-[1px] flex items-center justify-center p-4"
      onClick={() => {
        if (!busy) onCancel();
      }}
    >
      <div
        className="w-full max-w-[340px] bg-white rounded-2xl border border-slate-200 shadow-xl p-5 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="space-y-1">
          <h2
            id="sitedrop-delete-action-title"
            className="font-display text-[15px] font-bold text-slate-900 leading-snug"
          >
            {title}
          </h2>
          {subtitle && (
            <p className="text-xs text-slate-500 truncate leading-relaxed">{subtitle}</p>
          )}
        </div>

        <div className="flex flex-col gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={onDeleteForEveryone}
            className="w-full px-3.5 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 active:bg-red-800 text-white text-left flex items-center gap-3 transition-colors cursor-pointer disabled:opacity-60"
          >
            <div className="w-8 h-8 rounded-lg bg-white/15 flex items-center justify-center shrink-0">
              {busy ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Trash2 className="w-4 h-4" />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-[13px] font-semibold leading-tight">
                {busy ? 'Deleting...' : 'Delete for Everyone'}
              </p>
              <p className="text-[11px] text-red-100 leading-tight mt-0.5">{forEveryoneDesc}</p>
            </div>
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={onDeleteForMe}
            className="w-full px-3.5 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200/80 active:bg-slate-200 text-slate-900 text-left flex items-center gap-3 transition-colors cursor-pointer disabled:opacity-50"
          >
            <div className="w-8 h-8 rounded-lg bg-white border border-slate-200/80 text-slate-600 flex items-center justify-center shrink-0">
              <EyeOff className="w-4 h-4" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-[13px] font-semibold leading-tight">{forMeLabel}</p>
              <p className="text-[11px] text-slate-500 leading-tight mt-0.5">{forMeDesc}</p>
            </div>
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="w-full h-9 rounded-xl text-slate-600 hover:text-slate-900 hover:bg-slate-100 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
