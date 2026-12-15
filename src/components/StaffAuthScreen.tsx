import { useEffect, useState, type FocusEvent, type FormEvent } from 'react';
import { Eye, EyeOff, Loader2, Lock, Mail } from 'lucide-react';
import {
  MIN_PASSWORD_LENGTH,
  registerStaffWithEmail,
  signInStaffWithEmail,
  signInStaffWithGoogle,
} from '../lib/officeAuth';
import { getFriendlyErrorMessage } from '../lib/friendlyErrors';
import { isAndroidNativeApp } from '../lib/lanTransfer';
import { ErrorBanner } from './ErrorBanner';
import { ForgotPasswordModal } from './ForgotPasswordModal';

interface StaffAuthScreenProps {
  existingLocalName?: string;
}

function keepInputAboveKeyboard(e: FocusEvent<HTMLInputElement>) {
  const target = e.currentTarget;
  window.setTimeout(() => {
    target.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, 140);
}

export function StaffAuthScreen({ existingLocalName }: StaffAuthScreenProps) {
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [googleSubmitting, setGoogleSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [forgotOpen, setForgotOpen] = useState(false);

  useEffect(() => {
    if (mode !== 'signup' || forgotOpen) return;
    const back = (event: Event) => {
      event.preventDefault();
      if (submitting || googleSubmitting) return;
      setMode('signin');
      setErrorMsg(null);
    };
    window.addEventListener('sitedrop-back', back);
    return () => window.removeEventListener('sitedrop-back', back);
  }, [mode, forgotOpen, submitting, googleSubmitting]);

  const isBusy = submitting || googleSubmitting;
  const showGoogleOption = !isAndroidNativeApp();

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (isBusy) return;

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !password) {
      setErrorMsg('Enter your email and password.');
      return;
    }
    if (mode === 'signup') {
      if (password.length < MIN_PASSWORD_LENGTH) {
        setErrorMsg(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
        return;
      }
      if (password !== confirmPassword) {
        setErrorMsg('Passwords do not match.');
        return;
      }
    }

    setSubmitting(true);
    setErrorMsg(null);
    try {
      if (mode === 'signup') {
        await registerStaffWithEmail(trimmedEmail, password);
      } else {
        await signInStaffWithEmail(trimmedEmail, password);
      }
    } catch (err) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code || '').toLowerCase()
          : '';
      if (code.includes('email-already-in-use')) {
        setErrorMsg('An account with this email already exists. Switch to Sign In.');
      } else if (
        code.includes('weak-password') ||
        code.includes('password-does-not-meet-requirements')
      ) {
        setErrorMsg(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
      } else {
        setErrorMsg(getFriendlyErrorMessage(err));
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleGoogleSignIn = async () => {
    if (isBusy) return;
    setGoogleSubmitting(true);
    setErrorMsg(null);
    try {
      await signInStaffWithGoogle();
    } catch (err) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code || '').toLowerCase()
          : '';
      if (code.includes('popup-closed-by-user') || code.includes('cancelled-popup-request')) {
        setErrorMsg(null);
      } else {
        setErrorMsg(getFriendlyErrorMessage(err));
      }
    } finally {
      setGoogleSubmitting(false);
    }
  };

  return (
    <div className="h-[100dvh] w-full bg-[#F8FAFC] overflow-y-auto overscroll-y-contain">
      <div className="min-h-full w-full flex flex-col items-center justify-center px-4 py-6 pb-[max(24px,env(safe-area-inset-bottom))]">
        <div className="w-full max-w-[380px] bg-white border border-slate-200/90 rounded-2xl shadow-xs p-5 sm:p-6 space-y-5">
          {/* Brand Header */}
          <div className="flex items-center gap-3">
            <img
              src="./icon.svg"
              alt="SiteDrop"
              width={36}
              height={36}
              draggable={false}
              className="w-9 h-9 rounded-[9px] shrink-0 select-none"
            />
            <h1 className="font-display text-lg font-bold tracking-[-0.02em] text-[#0F172A] leading-none">
              SiteDrop
            </h1>
          </div>

          {existingLocalName && (
            <div className="rounded-xl bg-slate-50 border border-slate-200/80 px-3 py-2 text-xs text-slate-600">
              Sign in to continue as{' '}
              <span className="font-semibold text-[#0F172A]">{existingLocalName}</span>.
            </div>
          )}

          {/* Segmented Mode Tabs */}
          <div
            role="tablist"
            aria-label="Authentication mode"
            className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-xl"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'signin'}
              disabled={isBusy}
              onClick={() => {
                setMode('signin');
                setErrorMsg(null);
              }}
              className={`h-10 rounded-[10px] text-xs font-semibold transition-colors duration-150 cursor-pointer whitespace-nowrap ${
                mode === 'signin'
                  ? 'bg-white text-[#0F172A] shadow-2xs'
                  : 'text-slate-500 hover:text-[#0F172A]'
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'signup'}
              disabled={isBusy}
              onClick={() => {
                setMode('signup');
                setErrorMsg(null);
              }}
              className={`h-10 rounded-[10px] text-xs font-semibold transition-colors duration-150 cursor-pointer whitespace-nowrap ${
                mode === 'signup'
                  ? 'bg-white text-[#0F172A] shadow-2xs'
                  : 'text-slate-500 hover:text-[#0F172A]'
              }`}
            >
              Create Account
            </button>
          </div>

          <ErrorBanner
            message={errorMsg}
            onDismiss={() => setErrorMsg(null)}
            variant="red"
          />

          <form onSubmit={(e) => void handleSubmit(e)} noValidate className="space-y-4">
            <div className="space-y-1.5">
              <label
                htmlFor="staff-auth-email"
                className="block text-xs font-semibold text-slate-700"
              >
                Email
              </label>
              <div className="relative">
                <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="staff-auth-email"
                  type="email"
                  inputMode="email"
                  autoComplete="email"
                  value={email}
                  onFocus={keepInputAboveKeyboard}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    if (errorMsg) setErrorMsg(null);
                  }}
                  placeholder="name@company.com"
                  disabled={isBusy}
                  className="w-full h-[46px] pl-10 pr-3.5 rounded-xl bg-slate-50 border border-slate-200 text-sm text-[#0F172A] placeholder:text-slate-400 focus:bg-white focus:border-[#0F172A] focus:outline-none transition-colors duration-150 disabled:opacity-60"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="staff-auth-password"
                className="block text-xs font-semibold text-slate-700"
              >
                Password
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="staff-auth-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                  value={password}
                  onFocus={keepInputAboveKeyboard}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (errorMsg) setErrorMsg(null);
                  }}
                  placeholder={mode === 'signup' ? `Minimum ${MIN_PASSWORD_LENGTH} characters` : 'Enter password'}
                  disabled={isBusy}
                  className="w-full h-[46px] pl-10 pr-11 rounded-xl bg-slate-50 border border-slate-200 text-sm text-[#0F172A] placeholder:text-slate-400 focus:bg-white focus:border-[#0F172A] focus:outline-none transition-colors duration-150 disabled:opacity-60"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-1 top-1/2 -translate-y-1/2 w-10 h-10 rounded-lg text-slate-400 hover:text-[#0F172A] flex items-center justify-center transition-colors duration-150 cursor-pointer"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
              {mode === 'signin' && (
                <div className="flex justify-end pt-0.5">
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => setForgotOpen(true)}
                    className="py-1 text-xs font-medium text-orange-600 hover:text-[#F97316] transition-colors duration-150 cursor-pointer disabled:opacity-50"
                  >
                    Forgot Password?
                  </button>
                </div>
              )}
            </div>

            {mode === 'signup' && (
              <div className="space-y-1.5">
                <label
                  htmlFor="staff-auth-confirm"
                  className="block text-xs font-semibold text-slate-700"
                >
                  Confirm Password
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="staff-auth-confirm"
                    type={showConfirm ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={confirmPassword}
                    onFocus={keepInputAboveKeyboard}
                    onChange={(e) => {
                      setConfirmPassword(e.target.value);
                      if (errorMsg) setErrorMsg(null);
                    }}
                    placeholder="Re-enter password"
                    disabled={isBusy}
                    className="w-full h-[46px] pl-10 pr-11 rounded-xl bg-slate-50 border border-slate-200 text-sm text-[#0F172A] placeholder:text-slate-400 focus:bg-white focus:border-[#0F172A] focus:outline-none transition-colors duration-150 disabled:opacity-60"
                  />
                  <button
                    type="button"
                    onClick={() => setShowConfirm((v) => !v)}
                    aria-label={showConfirm ? 'Hide confirm password' : 'Show confirm password'}
                    className="absolute right-1 top-1/2 -translate-y-1/2 w-10 h-10 rounded-lg text-slate-400 hover:text-[#0F172A] flex items-center justify-center transition-colors duration-150 cursor-pointer"
                  >
                    {showConfirm ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>
            )}

            <button
              type="submit"
              disabled={isBusy || !email.trim() || !password}
              className="w-full h-12 rounded-xl bg-[#0F172A] hover:bg-slate-800 active:bg-slate-950 disabled:bg-slate-200 disabled:text-slate-400 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors duration-150 cursor-pointer disabled:cursor-not-allowed"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>{mode === 'signup' ? 'Creating account...' : 'Signing in...'}</span>
                </>
              ) : (
                <span>{mode === 'signup' ? 'Create Account' : 'Sign In'}</span>
              )}
            </button>
          </form>

          {showGoogleOption && (
            <>
              <div className="relative flex items-center justify-center">
                <div className="border-t border-slate-200 w-full" />
                <span className="bg-white px-2.5 text-[11px] font-medium text-slate-400 shrink-0">
                  or
                </span>
                <div className="border-t border-slate-200 w-full" />
              </div>

              <button
                type="button"
                disabled={isBusy}
                onClick={() => void handleGoogleSignIn()}
                className="w-full h-12 rounded-xl bg-white hover:bg-slate-50 border border-slate-200 text-[#0F172A] text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors duration-150 cursor-pointer disabled:opacity-60"
              >
                {googleSubmitting ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <span>Continue with Google</span>
                )}
              </button>
            </>
          )}
        </div>
      </div>

      <ForgotPasswordModal
        open={forgotOpen}
        initialEmail={email}
        accent="navy"
        onClose={() => setForgotOpen(false)}
      />
    </div>
  );
}
