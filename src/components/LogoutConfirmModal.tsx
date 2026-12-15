import { useEffect, useState } from 'react';
import { AlertTriangle, Loader2, LogOut } from 'lucide-react';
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
  onConfirm,
  onCancel,
}: LogoutConfirmModalProps) {
  const { mounted, closing } = useAnimatedMount(open, 150);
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
      aria-labelledby="sitedrop-logout-title"
      className={`fixed inset-0 z-[60] bg-slate-950/40 flex items-center justify-center p-4 overflow-y-auto ${
        closing ? 'animate-backdrop-out' : 'animate-backdrop-in'
      }`}
      onClick={(e) => {
        if (e.target === e.currentTarget && !signingOut && !closing) {
          onCancel();
        }
      }}
    >
      <div
        className={`w-full max-w-[320px] my-auto bg-white rounded-[16px] border border-slate-200/80 shadow-lg p-5 text-center ${
          closing ? 'animate-dialog-out' : 'animate-dialog-in'
        }`}
      >
        <div
          aria-hidden="true"
          className="w-10 h-10 mx-auto rounded-full bg-orange-50 flex items-center justify-center"
        >
          <LogOut className="w-[18px] h-[18px] text-[#F97316]" />
        </div>

        <h2
          id="sitedrop-logout-title"
          className="mt-3 font-display text-[18px] font-semibold text-[#0F172A] leading-snug"
        >
          Log out of SiteDrop?
        </h2>

        {hasActiveTransfers && (
          <p
            role="alert"
            className="mt-2 inline-flex items-center justify-center gap-1.5 text-[14px] text-amber-700 leading-snug"
          >
            <AlertTriangle className="w-4 h-4 text-[#F97316] shrink-0" aria-hidden="true" />
            <span>Transfers are currently active.</span>
          </p>
        )}

        <div className="mt-5 grid grid-cols-2 gap-2.5">
          <button
            type="button"
            disabled={signingOut}
            onClick={onCancel}
            className="h-[46px] rounded-xl border border-slate-200 bg-white hover:bg-slate-50 active:bg-slate-100 text-[#0F172A] text-sm font-semibold transition-colors duration-150 cursor-pointer disabled:opacity-60"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={signingOut}
            onClick={() => void handleConfirmClick()}
            className="h-[46px] rounded-xl bg-red-600 hover:bg-red-700 active:bg-red-800 disabled:bg-red-300 text-white text-sm font-semibold inline-flex items-center justify-center gap-1.5 transition-colors duration-150 cursor-pointer disabled:cursor-not-allowed"
          >
            {signingOut ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                <span>Logging out...</span>
              </>
            ) : (
              <span>Log Out</span>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
