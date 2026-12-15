import { useState, type FocusEvent, type FormEvent } from 'react';
import {
  CheckCircle2,
  Eye,
  EyeOff,
  Info,
  Loader2,
  Lock,
  ShieldCheck,
} from 'lucide-react';
import {
  changeCurrentUserPassword,
  getAccountPasswordCapability,
  MIN_PASSWORD_LENGTH,
  type AuthUserLike,
} from '../lib/officeAuth';
import { ErrorBanner } from './ErrorBanner';

interface ChangePasswordFormProps {
  authUser?: AuthUserLike | null;
  isFirebaseAuthed?: boolean;
}

function keepInputVisible(e: FocusEvent<HTMLInputElement>) {
  const target = e.currentTarget;
  window.setTimeout(() => {
    target.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, 140);
}

export function ChangePasswordForm({
  authUser,
  isFirebaseAuthed = true,
}: ChangePasswordFormProps) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const capability = getAccountPasswordCapability(authUser);

  if (!isFirebaseAuthed) {
    return (
      <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 flex items-start gap-2.5 text-xs text-slate-600 leading-relaxed">
        <Info className="w-4 h-4 text-slate-500 shrink-0 mt-0.5" />
        <div>
          <p className="font-semibold text-[#0F172A]">Online connection required</p>
          <p className="mt-0.5">Connect to the internet to update your password.</p>
        </div>
      </div>
    );
  }

  if (capability.isGoogleOnly) {
    return (
      <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 flex items-start gap-2.5 text-xs text-slate-600 leading-relaxed">
        <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
        <div>
          <p className="font-semibold text-[#0F172A]">Managed by Google Sign-In</p>
          <p className="mt-0.5">
            Update your password directly in your Google Account settings.
          </p>
        </div>
      </div>
    );
  }

  if (!capability.canChangePassword) {
    return (
      <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 flex items-start gap-2.5 text-xs text-slate-600 leading-relaxed">
        <Info className="w-4 h-4 text-slate-500 shrink-0 mt-0.5" />
        <div>
          <p className="font-semibold text-[#0F172A]">Password change unavailable</p>
          <p className="mt-0.5">Available for email and password accounts only.</p>
        </div>
      </div>
    );
  }

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;

    setErrorMsg(null);
    setSuccessMsg(null);
    setSubmitting(true);
    try {
      const result = await changeCurrentUserPassword(
        {
          currentPassword,
          newPassword,
          confirmPassword,
        },
        authUser !== undefined ? { user: authUser } : undefined
      );
      setSuccessMsg(result.message);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setShowCurrent(false);
      setShowNew(false);
      setShowConfirm(false);
    } catch (err) {
      setErrorMsg(
        err instanceof Error && err.message
          ? err.message
          : 'Could not update password. Please try again.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={(e) => void handleSubmit(e)} noValidate className="space-y-3.5">
      <ErrorBanner
        message={errorMsg}
        onDismiss={() => setErrorMsg(null)}
        variant="red"
      />

      {successMsg && (
        <div
          role="status"
          className="rounded-xl bg-emerald-50 border border-emerald-200 px-3.5 py-2.5 flex items-center gap-2 text-xs font-medium text-emerald-900"
        >
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          <span>{successMsg}</span>
        </div>
      )}

      {/* Current Password */}
      <div className="space-y-1.5">
        <label
          htmlFor="sitedrop-current-password"
          className="block text-xs font-semibold text-slate-700"
        >
          Current Password
        </label>
        <div className="relative">
          <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            id="sitedrop-current-password"
            type={showCurrent ? 'text' : 'password'}
            autoComplete="current-password"
            disabled={submitting}
            value={currentPassword}
            onFocus={keepInputVisible}
            onChange={(e) => {
              setCurrentPassword(e.target.value);
              if (errorMsg) setErrorMsg(null);
              if (successMsg) setSuccessMsg(null);
            }}
            placeholder="Current password"
            className="w-full h-[46px] pl-10 pr-11 rounded-xl bg-slate-50 border border-slate-200 text-sm text-[#0F172A] placeholder:text-slate-400 focus:bg-white focus:border-[#0F172A] focus:outline-none transition-colors duration-150 disabled:opacity-60"
          />
          <button
            type="button"
            onClick={() => setShowCurrent((v) => !v)}
            aria-label={showCurrent ? 'Hide current password' : 'Show current password'}
            className="absolute right-1 top-1/2 -translate-y-1/2 w-10 h-10 rounded-lg text-slate-400 hover:text-[#0F172A] flex items-center justify-center transition-colors duration-150 cursor-pointer"
          >
            {showCurrent ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
          </button>
        </div>
      </div>

      {/* New Password */}
      <div className="space-y-1.5">
        <label
          htmlFor="sitedrop-new-password"
          className="block text-xs font-semibold text-slate-700"
        >
          New Password
        </label>
        <div className="relative">
          <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            id="sitedrop-new-password"
            type={showNew ? 'text' : 'password'}
            autoComplete="new-password"
            minLength={MIN_PASSWORD_LENGTH}
            disabled={submitting}
            value={newPassword}
            onFocus={keepInputVisible}
            onChange={(e) => {
              setNewPassword(e.target.value);
              if (errorMsg) setErrorMsg(null);
              if (successMsg) setSuccessMsg(null);
            }}
            placeholder={`Minimum ${MIN_PASSWORD_LENGTH} characters`}
            className="w-full h-[46px] pl-10 pr-11 rounded-xl bg-slate-50 border border-slate-200 text-sm text-[#0F172A] placeholder:text-slate-400 focus:bg-white focus:border-[#0F172A] focus:outline-none transition-colors duration-150 disabled:opacity-60"
          />
          <button
            type="button"
            onClick={() => setShowNew((v) => !v)}
            aria-label={showNew ? 'Hide new password' : 'Show new password'}
            className="absolute right-1 top-1/2 -translate-y-1/2 w-10 h-10 rounded-lg text-slate-400 hover:text-[#0F172A] flex items-center justify-center transition-colors duration-150 cursor-pointer"
          >
            {showNew ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
          </button>
        </div>
      </div>

      {/* Confirm Password */}
      <div className="space-y-1.5">
        <label
          htmlFor="sitedrop-confirm-password"
          className="block text-xs font-semibold text-slate-700"
        >
          Confirm Password
        </label>
        <div className="relative">
          <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            id="sitedrop-confirm-password"
            type={showConfirm ? 'text' : 'password'}
            autoComplete="new-password"
            minLength={MIN_PASSWORD_LENGTH}
            disabled={submitting}
            value={confirmPassword}
            onFocus={keepInputVisible}
            onChange={(e) => {
              setConfirmPassword(e.target.value);
              if (errorMsg) setErrorMsg(null);
              if (successMsg) setSuccessMsg(null);
            }}
            placeholder="Confirm new password"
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

      <button
        type="submit"
        disabled={submitting || !currentPassword || !newPassword || !confirmPassword}
        className="w-full h-12 px-4 bg-[#0F172A] hover:bg-slate-800 active:bg-slate-950 disabled:bg-slate-200 disabled:text-slate-400 text-white text-sm font-semibold rounded-xl inline-flex items-center justify-center gap-2 transition-colors duration-150 cursor-pointer disabled:cursor-not-allowed"
      >
        {submitting ? (
          <>
            <Loader2 className="w-4 h-4 animate-spin" />
            <span>Updating password...</span>
          </>
        ) : (
          <span>Update Password</span>
        )}
      </button>
    </form>
  );
}
