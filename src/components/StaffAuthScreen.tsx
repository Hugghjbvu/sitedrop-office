import { useState, type FormEvent } from 'react';
import {
  Eye,
  EyeOff,
  Loader2,
  Lock,
  Mail,
  ShieldCheck,
  UserPlus,
} from 'lucide-react';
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

export function StaffAuthScreen({ existingLocalName }: StaffAuthScreenProps) {
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [googleSubmitting, setGoogleSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [forgotOpen, setForgotOpen] = useState(false);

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
        setErrorMsg(`Password must be at least ${MIN_PASSWORD_LENGTH} characters and meet security requirements.`);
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
    <div className="min-h-[100dvh] w-full bg-[#F1F5F9] flex items-center justify-center p-4">
      <div className="w-full max-w-[400px] bg-white border border-slate-200/90 rounded-2xl shadow-sm p-7 space-y-5">
        <div className="flex items-center gap-3">
          <img
            src="./icon.svg"
            alt="Site Drop"
            width={38}
            height={38}
            draggable={false}
            className="w-[38px] h-[38px] rounded-[9px] shrink-0 select-none shadow-2xs"
          />
          <div className="min-w-0">
            <h1 className="font-display text-lg font-bold tracking-[-0.02em] text-slate-900 leading-tight">
              Site Drop
            </h1>
            <p className="text-xs text-slate-500 flex items-center gap-1 mt-0.5">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
              <span>Private staff account</span>
            </p>
          </div>
        </div>

        {existingLocalName && (
          <div className="rounded-xl bg-slate-50 border border-slate-200/90 px-3.5 py-2.5 text-xs text-slate-600 leading-relaxed">
            Sign in to link your existing profile (<span className="font-semibold text-slate-900">{existingLocalName}</span>) for private one-to-one file delivery.
          </div>
        )}

        <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-xl">
          <button
            type="button"
            disabled={isBusy}
            onClick={() => {
              setMode('signin');
              setErrorMsg(null);
            }}
            className={`h-9 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
              mode === 'signin'
                ? 'bg-white text-slate-900 shadow-2xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Sign In
          </button>
          <button
            type="button"
            disabled={isBusy}
            onClick={() => {
              setMode('signup');
              setErrorMsg(null);
            }}
            className={`h-9 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
              mode === 'signup'
                ? 'bg-white text-slate-900 shadow-2xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <UserPlus className="w-3.5 h-3.5 shrink-0" />
            <span>Create Account</span>
          </button>
        </div>

        <ErrorBanner
          message={errorMsg}
          onDismiss={() => setErrorMsg(null)}
          variant="red"
        />

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3.5">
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
                autoComplete="email"
                autoFocus
                required
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (errorMsg) setErrorMsg(null);
                }}
                placeholder="you@company.com"
                disabled={isBusy}
                className="w-full h-11 pl-10 pr-3.5 rounded-xl bg-slate-50 border border-slate-200 text-sm text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-slate-900 focus:outline-none transition-colors disabled:opacity-60"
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
                required
                minLength={mode === 'signup' ? MIN_PASSWORD_LENGTH : 1}
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  if (errorMsg) setErrorMsg(null);
                }}
                placeholder={mode === 'signup' ? `At least ${MIN_PASSWORD_LENGTH} characters` : 'Password'}
                disabled={isBusy}
                className="w-full h-11 pl-10 pr-10 rounded-xl bg-slate-50 border border-slate-200 text-sm text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-slate-900 focus:outline-none transition-colors disabled:opacity-60"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-slate-400 hover:text-slate-700 cursor-pointer"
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
                  className="text-xs font-semibold text-orange-600 hover:text-orange-700 transition-colors cursor-pointer disabled:opacity-50"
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
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  required
                  minLength={MIN_PASSWORD_LENGTH}
                  value={confirmPassword}
                  onChange={(e) => {
                    setConfirmPassword(e.target.value);
                    if (errorMsg) setErrorMsg(null);
                  }}
                  placeholder="Confirm password"
                  disabled={isBusy}
                  className="w-full h-11 pl-10 pr-3.5 rounded-xl bg-slate-50 border border-slate-200 text-sm text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-slate-900 focus:outline-none transition-colors disabled:opacity-60"
                />
              </div>
            </div>
          )}

          <button
            type="submit"
            disabled={isBusy || !email.trim() || !password}
            className="w-full h-11 rounded-xl bg-orange-600 hover:bg-orange-700 disabled:bg-slate-200 disabled:text-slate-400 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:cursor-not-allowed"
          >
            {submitting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>{mode === 'signup' ? 'Creating account...' : 'Signing in...'}</span>
              </>
            ) : (
              <span>{mode === 'signup' ? 'Create Private Account' : 'Sign In'}</span>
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
              className="w-full h-11 rounded-xl bg-white hover:bg-slate-50 border border-slate-200 text-slate-800 text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-60"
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

      <ForgotPasswordModal
        open={forgotOpen}
        initialEmail={email}
        accent="orange"
        onClose={() => setForgotOpen(false)}
      />
    </div>
  );
}
