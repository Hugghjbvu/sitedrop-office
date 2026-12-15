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
  const { mounted, closing } = useAnimatedMount(open, 160);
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
      className={`fixed inset-0 z-[60] bg-slate-950/45 flex items-end sm:items-center justify-center p-0 sm:p-4 ${
        closing ? 'animate-backdrop-out' : 'animate-backdrop-in'
      }`}
      onClick={(e) => {
        if (e.target === e.currentTarget && !signingOut && !closing) {
          onCancel();
        }
      }}
    >
      <div
        className={`w-full sm:max-w-[360px] bg-white border-t sm:border border-slate-200 rounded-t-2xl sm:rounded-2xl overflow-hidden shadow-lg ${
          closing ? 'animate-sheet-out' : 'animate-sheet-in'
        }`}
      >
        <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between gap-2">
          <h2 className="font-display text-base font-bold text-[#0F172A] truncate">Log Out</h2>
          <button
            type="button"
            disabled={signingOut}
            onClick={onCancel}
            aria-label="Cancel log out"
            className="w-10 h-10 -mr-1.5 flex items-center justify-center text-slate-400 hover:text-[#0F172A] hover:bg-slate-100 rounded-full transition-colors duration-150 cursor-pointer disabled:opacity-50"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 pb-[max(20px,env(safe-area-inset-bottom))] space-y-4">
          {hasActiveTransfers && (
            <div
              role="alert"
              className="rounded-xl bg-amber-50 border border-amber-300 px-3.5 py-3 flex items-start gap-2.5 text-xs text-amber-950 leading-relaxed"
            >
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold text-amber-950">Transfers are currently active</p>
                <p className="mt-0.5 text-amber-900">
                  Logging out now will interrupt active uploads or forwards.
                </p>
              </div>
            </div>
          )}

          <div className="space-y-1 text-xs text-slate-600 leading-relaxed">
            <p className="text-sm font-semibold text-[#0F172A]">
              Log out of SiteDrop?
            </p>
            {accountEmail && (
              <p className="text-slate-500 truncate">{accountEmail}</p>
            )}
            <p>
              Local session caches on this device will be cleared. Your cloud messages and files stay safe.
            </p>
          </div>

          <div className="grid grid-cols-2 gap-2.5 pt-1">
            <button
              type="button"
              disabled={signingOut}
              onClick={onCancel}
              className="h-12 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-sm font-semibold transition-colors duration-150 cursor-pointer disabled:opacity-60"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={signingOut}
              onClick={() => void handleConfirmClick()}
              className="h-12 rounded-xl bg-red-600 hover:bg-red-700 disabled:bg-red-300 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors duration-150 cursor-pointer disabled:cursor-not-allowed"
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
