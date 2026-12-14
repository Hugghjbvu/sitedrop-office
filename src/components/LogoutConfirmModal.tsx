import { useEffect, useState } from 'react';
import { AlertTriangle, Loader2, LogOut, X } from 'lucide-react';
import { useAnimatedMount } from '../hooks/useAnimatedMount';

interface LogoutConfirmModalProps {
  open: boolean;
  hasActiveTransfers: boolean;
  accountEmail?: string;
  onConfirm: () => void | Promise<void>;
  onCancel: () => void;
}

export function LogoutConfirmModal({
  open,
  hasActiveTransfers,
  accountEmail,
  onConfirm,
  onCancel,
}: LogoutConfirmModalProps) {
  const { mounted, closing } = useAnimatedMount(open, 190);
  const [signingOut, setSigningOut] = useState(false);

  useEffect(() => {
    if (!open) {
      setSigningOut(false);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !signingOut) {
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, signingOut, onCancel]);

  if (!mounted) return null;

  const handleConfirmClick = async () => {
    if (signingOut) return;
    setSigningOut(true);
    try {
      await onConfirm();
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Confirm log out"
      className={`fixed inset-0 z-[60] bg-slate-950/50 flex items-end sm:items-center justify-center p-0 sm:p-4 ${
        closing ? 'animate-backdrop-out' : 'animate-backdrop-in'
      }`}
      onClick={(e) => {
        if (e.target === e.currentTarget && !signingOut && !closing) {
          onCancel();
        }
      }}
    >
      <div
        className={`w-full sm:max-w-[380px] bg-white border-t sm:border border-slate-200 rounded-t-3xl sm:rounded-2xl overflow-hidden shadow-2xl ${
          closing ? 'animate-sheet-out' : 'animate-sheet-in'
        }`}
      >
        <div className="sm:hidden flex justify-center pt-2.5 pb-1">
          <span className="w-10 h-1 rounded-full bg-slate-300" aria-hidden="true" />
        </div>

        <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-red-50 border border-red-200/80 text-red-600 flex items-center justify-center shrink-0">
              <LogOut className="w-4 h-4" />
            </div>
            <h2 className="font-display text-base font-bold text-slate-900 truncate">
              Log Out
            </h2>
          </div>
          <button
            type="button"
            disabled={signingOut}
            onClick={onCancel}
            aria-label="Cancel log out"
            className="min-h-[38px] min-w-[38px] flex items-center justify-center text-slate-400 hover:text-slate-900 hover:bg-slate-100 rounded-full transition-colors cursor-pointer disabled:opacity-50"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 pb-[calc(20px+env(safe-area-inset-bottom))] space-y-4">
          {hasActiveTransfers && (
            <div
              role="alert"
              className="rounded-xl bg-amber-50 border border-amber-300 px-3.5 py-3 flex items-start gap-2.5 text-xs text-amber-950 leading-relaxed"
            >
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold text-amber-950">Transfers are currently active</p>
                <p className="mt-0.5 text-amber-900/90">
                  Logging out now will interrupt unfinished uploads or forwards. Wait for transfers to finish if you want them delivered.
                </p>
              </div>
            </div>
          )}

          <div className="space-y-1.5 text-xs text-slate-600 leading-relaxed">
            <p className="text-sm font-semibold text-slate-900">
              Are you sure you want to log out?
            </p>
            {accountEmail && (
              <p className="text-slate-500 truncate">
                Signed in as <span className="font-semibold text-slate-700">{accountEmail}</span>
              </p>
            )}
            <p>
              Local session caches on this device will be cleared so another account cannot see your data. Your cloud messages and files remain safely stored in your account.
            </p>
          </div>

          <div className="grid grid-cols-2 gap-2.5 pt-1">
            <button
              type="button"
              disabled={signingOut}
              onClick={onCancel}
              className="h-11 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-sm font-semibold transition-colors cursor-pointer disabled:opacity-60"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={signingOut}
              onClick={() => void handleConfirmClick()}
              className="h-11 rounded-xl bg-red-600 hover:bg-red-700 disabled:bg-red-300 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:cursor-not-allowed"
            >
              {signingOut ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Logging out...</span>
                </>
              ) : (
                <>
                  <LogOut className="w-4 h-4" />
                  <span>Log Out</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
