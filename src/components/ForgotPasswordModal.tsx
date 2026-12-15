import { useEffect, useRef, useState, type FocusEvent, type FormEvent } from 'react';
import { AlertCircle, Check, KeyRound, Loader2, X } from 'lucide-react';
import { useAnimatedMount } from '../hooks/useAnimatedMount';
import {
  PASSWORD_RESET_RESEND_SECONDS,
  requestPasswordReset,
} from '../lib/officeAuth';

interface ForgotPasswordModalProps {
  open: boolean;
  initialEmail?: string;
  accent?: 'orange' | 'navy';
  onClose: () => void;
}

function keepInputVisible(e: FocusEvent<HTMLInputElement>) {
  const el = e.currentTarget;
  window.setTimeout(() => {
    try {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch {
      // Ignore environments without scrollIntoView options support
    }
  }, 150);
}

export function ForgotPasswordModal({
  open,
  initialEmail = '',
  onClose,
}: ForgotPasswordModalProps) {
  const { mounted, closing } = useAnimatedMount(open, 150);
  const [email, setEmail] = useState(initialEmail);
  const [submitted, setSubmitted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [cooldownSec, setCooldownSec] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setEmail(initialEmail.trim());
    setSubmitted(false);
    setErrorMsg(null);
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

  const sendReset = async () => {
    if (submitting || cooldownSec > 0) return;

    const trimmed = email.trim();
    if (!trimmed) {
      setErrorMsg('Enter your email address.');
      return;
    }

    setSubmitting(true);
    setErrorMsg(null);
    try {
      await requestPasswordReset(trimmed);
      setSubmitted(true);
      setCooldownSec(PASSWORD_RESET_RESEND_SECONDS);
    } catch (err) {
      setErrorMsg(
        err instanceof Error && err.message
          ? err.message
          : 'Could not send reset link. Please try again.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void sendReset();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="sitedrop-reset-title"
      className={`fixed inset-0 z-50 bg-slate-950/40 flex items-center justify-center p-4 overflow-y-auto ${
        closing ? 'animate-backdrop-out' : 'animate-backdrop-in'
      }`}
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting && !closing) {
          onClose();
        }
      }}
    >
      <div
        className={`relative w-full max-w-[348px] my-auto bg-white rounded-[16px] border border-slate-200/80 shadow-lg p-5 ${
          closing ? 'animate-dialog-out' : 'animate-dialog-in'
        }`}
      >
        <button
          type="button"
          disabled={submitting}
          onClick={onClose}
          aria-label="Close"
          className="absolute top-3 right-3 w-9 h-9 flex items-center justify-center text-slate-400 hover:text-[#0F172A] hover:bg-slate-100 rounded-full transition-colors duration-150 cursor-pointer disabled:opacity-50"
        >
          <X className="w-4 h-4" />
        </button>

        {!submitted ? (
          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            <div className="flex flex-col items-center text-center pt-0.5">
              <div
                aria-hidden="true"
                className="w-10 h-10 rounded-full bg-orange-50 flex items-center justify-center"
              >
                <KeyRound className="w-[18px] h-[18px] text-[#F97316]" />
              </div>
              <h2
                id="sitedrop-reset-title"
                className="mt-3 font-display text-[18px] font-semibold text-[#0F172A] leading-snug"
              >
                Reset Password
              </h2>
            </div>

            {errorMsg && (
              <p
                role="alert"
                className="flex items-start gap-1.5 text-[13px] text-red-600 leading-snug"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{errorMsg}</span>
              </p>
            )}

            <input
              ref={inputRef}
              id="sitedrop-reset-email"
              type="email"
              inputMode="email"
              autoComplete="email"
              aria-label="Email address"
              value={email}
              onFocus={keepInputVisible}
              onChange={(e) => {
                setEmail(e.target.value);
                if (errorMsg) setErrorMsg(null);
              }}
              placeholder="Email address"
              disabled={submitting}
              className="w-full h-[46px] px-3.5 rounded-xl bg-slate-50 border border-slate-200 text-sm text-[#0F172A] placeholder:text-slate-400 focus:bg-white focus:border-[#0F172A] focus:outline-none transition-colors duration-150 disabled:opacity-60"
            />

            <button
              type="submit"
              disabled={submitting || cooldownSec > 0 || !email.trim()}
              className="w-full h-[46px] rounded-xl bg-[#0F172A] hover:bg-slate-800 active:bg-slate-950 disabled:bg-slate-200 disabled:text-slate-500 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors duration-150 cursor-pointer disabled:cursor-not-allowed"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                  <span>Sending...</span>
                </>
              ) : cooldownSec > 0 ? (
                <span className="tabular-nums">Resend in {cooldownSec}s</span>
              ) : (
                <span>Send Reset Link</span>
              )}
            </button>
          </form>
        ) : (
          <div className="flex flex-col items-center text-center pt-1">
            <div
              aria-hidden="true"
              className="w-10 h-10 rounded-full bg-emerald-50 flex items-center justify-center"
            >
              <Check className="w-5 h-5 text-emerald-600" strokeWidth={2.5} />
            </div>

            <h2 id="sitedrop-reset-title" className="sr-only">
              Reset link sent
            </h2>

            <p
              role="status"
              className="mt-3 text-[14px] font-medium text-[#0F172A] leading-snug"
            >
              Check your inbox or spam folder.
            </p>

            {errorMsg && (
              <p
                role="alert"
                className="mt-2 flex items-center justify-center gap-1.5 text-[13px] text-red-600 leading-snug"
              >
                <AlertCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>{errorMsg}</span>
              </p>
            )}

            <div className="mt-4">
              {cooldownSec > 0 ? (
                <p className="text-[14px] text-slate-500 tabular-nums">
                  Resend in {cooldownSec}s
                </p>
              ) : (
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void sendReset()}
                  className="h-9 px-3 rounded-lg text-sm font-semibold text-[#0F172A] hover:bg-slate-100 inline-flex items-center justify-center gap-1.5 transition-colors duration-150 cursor-pointer disabled:opacity-50"
                >
                  {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />}
                  <span>Resend link</span>
                </button>
              )}
            </div>

            <div className="mt-4 pt-3 border-t border-slate-100 w-full flex items-center justify-center gap-4">
              <button
                type="button"
                disabled={submitting}
                onClick={() => {
                  setSubmitted(false);
                  setErrorMsg(null);
                  window.setTimeout(() => inputRef.current?.focus(), 20);
                }}
                className="text-xs font-medium text-slate-500 hover:text-[#0F172A] transition-colors duration-150 cursor-pointer disabled:opacity-50 py-1"
              >
                Edit email
              </button>
              <span className="text-slate-300 text-xs select-none" aria-hidden="true">
                ·
              </span>
              <button
                type="button"
                disabled={submitting}
                onClick={onClose}
                className="text-xs font-semibold text-[#0F172A] hover:text-[#F97316] transition-colors duration-150 cursor-pointer disabled:opacity-50 py-1"
              >
                Back to Sign In
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
