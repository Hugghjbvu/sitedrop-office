import { useEffect, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  KeyRound,
  Loader2,
  Mail,
  X,
} from 'lucide-react';
import { useAnimatedMount } from '../hooks/useAnimatedMount';
import {
  PASSWORD_RESET_RESEND_SECONDS,
  requestPasswordReset,
} from '../lib/officeAuth';
import { ErrorBanner } from './ErrorBanner';

interface ForgotPasswordModalProps {
  open: boolean;
  initialEmail?: string;
  accent?: 'orange' | 'navy';
  onClose: () => void;
}

export function ForgotPasswordModal({
  open,
  initialEmail = '',
  accent = 'orange',
  onClose,
}: ForgotPasswordModalProps) {
  const { mounted, closing } = useAnimatedMount(open, 200);
  const [email, setEmail] = useState(initialEmail);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [cooldownSec, setCooldownSec] = useState(0);

  useEffect(() => {
    if (!open) return;
    setEmail(initialEmail.trim());
    setErrorMsg(null);
    setSuccessMsg(null);
  }, [open, initialEmail]);

  useEffect(() => {
    if (cooldownSec <= 0) return;
    const timer = window.setInterval(() => {
      setCooldownSec((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldownSec]);

  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, submitting, onClose]);

  if (!mounted) return null;

  const primaryButtonClass =
    accent === 'navy'
      ? 'bg-slate-900 hover:bg-slate-800'
      : 'bg-orange-600 hover:bg-orange-700';

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting || cooldownSec > 0) return;

    const trimmed = email.trim();
    if (!trimmed) {
      setErrorMsg('Enter your registered email address.');
      return;
    }

    setSubmitting(true);
    setErrorMsg(null);
    try {
      const result = await requestPasswordReset(trimmed);
      setSuccessMsg(result.message);
      setCooldownSec(PASSWORD_RESET_RESEND_SECONDS);
    } catch (err) {
      setErrorMsg(
        err instanceof Error && err.message
          ? err.message
          : 'Could not send reset email right now. Please try again shortly.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Reset password"
      className={`fixed inset-0 z-50 bg-slate-950/45 flex items-end sm:items-center justify-center p-0 sm:p-4 ${
        closing ? 'animate-backdrop-out' : 'animate-backdrop-in'
      }`}
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting && !closing) {
          onClose();
        }
      }}
    >
      <div
        className={`w-full sm:max-w-[400px] bg-white border-t sm:border border-slate-200 rounded-t-3xl sm:rounded-2xl overflow-hidden shadow-2xl ${
          closing ? 'animate-sheet-out' : 'animate-sheet-in'
        }`}
      >
        <div className="sm:hidden flex justify-center pt-2.5 pb-1">
          <span className="w-10 h-1 rounded-full bg-slate-300" aria-hidden="true" />
        </div>

        <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-orange-50 border border-orange-200/80 text-orange-600 flex items-center justify-center shrink-0">
              <KeyRound className="w-4 h-4" />
            </div>
            <h2 className="font-display text-base font-bold text-slate-900 truncate">
              Reset Password
            </h2>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            aria-label="Close reset password dialog"
            className="min-h-[38px] min-w-[38px] flex items-center justify-center text-slate-400 hover:text-slate-900 hover:bg-slate-100 rounded-full transition-colors cursor-pointer disabled:opacity-50"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="p-5 pb-[calc(20px+env(safe-area-inset-bottom))] space-y-4"
        >
          <p className="text-xs text-slate-600 leading-relaxed">
            Enter the email registered with your Site Drop account and we will send a password reset link.
          </p>

          <ErrorBanner
            message={errorMsg}
            onDismiss={() => setErrorMsg(null)}
            variant="red"
          />

          {successMsg && (
            <div
              role="status"
              className="rounded-xl bg-emerald-50 border border-emerald-200 px-3.5 py-3 flex items-start gap-2.5 text-xs text-emerald-900 leading-relaxed"
            >
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
              <span>{successMsg}</span>
            </div>
          )}

          <div className="space-y-1.5">
            <label
              htmlFor="sitedrop-reset-email"
              className="block text-xs font-semibold text-slate-700"
            >
              Registered Email
            </label>
            <div className="relative">
              <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                id="sitedrop-reset-email"
                type="email"
                autoComplete="email"
                autoFocus
                required
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (errorMsg) setErrorMsg(null);
                }}
                placeholder="you@company.com"
                disabled={submitting}
                className="w-full h-11 pl-10 pr-3.5 rounded-xl bg-slate-50 border border-slate-200 text-sm text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-slate-900 focus:outline-none transition-colors disabled:opacity-60"
              />
            </div>
          </div>

          <div className="space-y-2.5 pt-1">
            <button
              type="submit"
              disabled={submitting || cooldownSec > 0 || !email.trim()}
              className={`w-full h-11 rounded-xl ${primaryButtonClass} disabled:bg-slate-200 disabled:text-slate-500 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:cursor-not-allowed`}
            >
              {submitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Sending reset link...</span>
                </>
              ) : cooldownSec > 0 ? (
                <span>Resend link in {cooldownSec}s</span>
              ) : successMsg ? (
                <span>Resend Reset Link</span>
              ) : (
                <span>Send Reset Link</span>
              )}
            </button>

            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className="w-full h-10 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-60"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back to Sign In</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
