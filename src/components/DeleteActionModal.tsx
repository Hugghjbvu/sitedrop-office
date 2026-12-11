import { useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { useAnimatedMount } from '../hooks/useAnimatedMount';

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
  const { mounted, closing } = useAnimatedMount(open, 160);
  const [cachedContent, setCachedContent] = useState({ mode, title });

  useEffect(() => {
    if (open) {
      setCachedContent({ mode, title });
    }
  }, [open, mode, title]);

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

  if (!mounted) return null;

  const displayMode = open ? mode : cachedContent.mode;
  const displayTitle = open ? title : cachedContent.title;
  const confirmLabel = displayMode === 'chat' ? 'Clear Chat' : 'Delete';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="sitedrop-delete-action-title"
      className={`fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-xs flex items-center justify-center p-4 ${
        closing ? 'animate-backdrop-out' : 'animate-backdrop-in'
      }`}
      onClick={() => {
        if (!closing) onCancel();
      }}
    >
      <div
        className={`w-full max-w-[280px] bg-white rounded-2xl border border-slate-200 shadow-xl p-4 space-y-3 ${
          closing ? 'animate-dialog-out' : 'animate-dialog-in'
        }`}
        onClick={(e) => e.stopPropagation()}
      >
        <h2
          id="sitedrop-delete-action-title"
          className="font-display text-[15px] font-bold text-slate-900 text-center leading-snug px-1"
        >
          {displayTitle}
        </h2>

        <div className="flex flex-col gap-2">
          <button
            type="button"
            disabled={closing}
            onClick={onConfirm}
            className="w-full h-10 px-3.5 rounded-xl bg-red-600 hover:bg-red-700 active:bg-red-800 text-white text-[13px] font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap transition-all duration-150 active:scale-95 cursor-pointer"
          >
            <Trash2 className="w-4 h-4 shrink-0" />
            <span>{confirmLabel}</span>
          </button>

          <button
            type="button"
            disabled={closing}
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
