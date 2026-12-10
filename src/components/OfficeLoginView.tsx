import { useState, type FormEvent } from 'react';
import {
  ArrowRight,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  LogOut,
  Mail,
  Monitor,
} from 'lucide-react';
import {
  formatOfficeAuthError,
  signInOfficeWithEmail,
} from '../lib/officeAuth';
import { OFFICE_PC_NAMES, type OfficePcName } from '../types';

export function OfficeLoginView() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !password) {
      setErrorMsg('Enter your office email and password.');
      return;
    }

    setSubmitting(true);
    setErrorMsg(null);
    try {
      await signInOfficeWithEmail(trimmedEmail, password);
    } catch (err) {
      setErrorMsg(formatOfficeAuthError(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-[100dvh] w-full bg-[#F1F5F9] flex items-center justify-center p-4">
      <div className="w-full max-w-[400px] bg-white border border-slate-200/90 rounded-2xl shadow-sm p-7 space-y-6">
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
              Office Desk Login
            </h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Sign in to access the office inbox and PC sharing.
            </p>
          </div>
        </div>

        {errorMsg && (
          <div
            role="alert"
            className="px-3.5 py-2.5 rounded-xl bg-red-50 border border-red-200 text-xs font-medium text-red-700"
          >
            {errorMsg}
          </div>
        )}

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          <div className="space-y-1.5">
            <label
              htmlFor="office-login-email"
              className="block text-xs font-semibold text-slate-700"
            >
              Office Email
            </label>
            <div className="relative">
              <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                id="office-login-email"
                type="email"
                autoComplete="email"
                autoFocus
                required
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (errorMsg) setErrorMsg(null);
                }}
                placeholder="name@company.com"
                disabled={submitting}
                className="w-full h-11 pl-10 pr-3.5 rounded-xl bg-slate-50 border border-slate-200 text-sm text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-slate-900 focus:outline-none transition-colors disabled:opacity-60"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="office-login-password"
              className="block text-xs font-semibold text-slate-700"
            >
              Password
            </label>
            <div className="relative">
              <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                id="office-login-password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  if (errorMsg) setErrorMsg(null);
                }}
                placeholder="Enter office password"
                disabled={submitting}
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
          </div>

          <button
            type="submit"
            disabled={submitting || !email.trim() || !password}
            className="w-full h-11 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:bg-slate-200 disabled:text-slate-400 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:cursor-not-allowed"
          >
            {submitting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Signing in...</span>
              </>
            ) : (
              <>
                <span>Open Office Desk</span>
                <ArrowRight className="w-4 h-4" />
              </>
            )}
          </button>
        </form>
      </div>
    </div>
  );
}

interface OfficePcIdentityPickerProps {
  onSelectPc: (pc: OfficePcName) => void;
  onSignOut: () => void;
}

export function OfficePcIdentityPicker({
  onSelectPc,
  onSignOut,
}: OfficePcIdentityPickerProps) {
  return (
    <div className="min-h-[100dvh] w-full bg-[#F1F5F9] flex items-center justify-center p-4">
      <div className="w-full max-w-[420px] bg-white border border-slate-200/90 rounded-2xl shadow-sm p-7 space-y-6">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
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
                Select This PC
              </h1>
              <p className="text-xs text-slate-500 mt-0.5">
                Choose which office computer you are using.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onSignOut}
            title="Sign out"
            aria-label="Sign out"
            className="w-9 h-9 rounded-xl border border-slate-200 text-slate-500 hover:text-slate-900 hover:bg-slate-50 flex items-center justify-center shrink-0 transition-colors cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-2.5">
          {OFFICE_PC_NAMES.map((pcName) => (
            <button
              key={pcName}
              type="button"
              onClick={() => onSelectPc(pcName)}
              className="w-full px-4 py-3.5 rounded-xl bg-slate-50 hover:bg-slate-900 hover:text-white border border-slate-200/90 hover:border-slate-900 text-left flex items-center justify-between gap-3 group transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-9 h-9 rounded-lg bg-white group-hover:bg-white/15 border border-slate-200/80 group-hover:border-white/20 text-slate-700 group-hover:text-white flex items-center justify-center shrink-0 transition-colors">
                  <Monitor className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <p className="font-display text-sm font-bold text-slate-900 group-hover:text-white truncate">
                    {pcName}
                  </p>
                  <p className="text-xs text-slate-500 group-hover:text-slate-300 truncate">
                    Receive staff files &amp; chat privately with other PCs
                  </p>
                </div>
              </div>
              <ArrowRight className="w-4 h-4 text-slate-400 group-hover:text-white shrink-0 transition-transform group-hover:translate-x-0.5" />
            </button>
          ))}
        </div>

        <p className="text-[11px] text-slate-400 text-center">
          Saved on this computer · You can switch PC anytime from the sidebar header.
        </p>
      </div>
    </div>
  );
}
