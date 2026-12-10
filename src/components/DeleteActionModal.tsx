import { useEffect } from 'react';
import { Trash2 } from 'lucide-react';

export interface DeleteActionModalProps {
  open: boolean;
  mode: 'message' | 'chat';
  title: string;
  onConfirm: () => void;
  onCancel: () => void;
}

export function DeleteActionModal({
  open,
  mode,
  title,
  onConfirm,
  onCancel,
}: DeleteActionModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onCancel]);

  if (!open) return null;

  const confirmLabel = mode === 'chat' ? 'Clear Chat' : 'Delete';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="sitedrop-delete-action-title"
      className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-[1px] flex items-center justify-center p-4 animate-backdrop-in"
      onClick={onCancel}
    >
      <div
        className="w-full max-w-[280px] bg-white rounded-2xl border border-slate-200 shadow-xl p-4 space-y-3 animate-modal-in"
        onClick={(e) => e.stopPropagation()}
      >
        <h2
          id="sitedrop-delete-action-title"
          className="font-display text-[15px] font-bold text-slate-900 text-center leading-snug px-1"
        >
          {title}
        </h2>

        <div className="flex flex-col gap-2">
          <button
            type="button"
            onClick={onConfirm}
            className="w-full h-10 px-3.5 rounded-xl bg-red-600 hover:bg-red-700 active:bg-red-800 text-white text-[13px] font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap transition-all duration-150 active:scale-95 cursor-pointer"
          >
            <Trash2 className="w-4 h-4 shrink-0" />
            <span>{confirmLabel}</span>
          </button>

          <button
            type="button"
            onClick={onCancel}
            className="w-full h-9 rounded-xl bg-slate-100 hover:bg-slate-200/80 active:bg-slate-200 text-slate-700 text-[13px] font-semibold transition-all duration-150 active:scale-95 cursor-pointer"
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
