import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Check,
  CheckCircle2,
  Circle,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  Mail,
  ShieldCheck,
} from 'lucide-react';
import {
  AUTH_ACTION_RESEND_SECONDS,
  applyVerifyEmailAction,
  confirmResetActionPassword,
  evaluatePasswordStrength,
  executeRecoverEmailAction,
  isValidAuthActionEmail,
  mapAuthActionError,
  parseAuthActionParams,
  requestNewPasswordResetLink,
  resolveSafeReturnUrl,
  stripSensitiveActionParamsFromHistory,
  verifyResetActionCode,
  type FirebaseAuthActionMode,
  type PasswordStrengthLabel,
} from '../lib/authAction';

type PageStatus =
  | 'verifying'
  | 'reset-form'
  | 'reset-success'
  | 'verify-email-success'
  | 'recover-email-success'
  | 'invalid-link';

const STRENGTH_BAR_COLORS: Record<PasswordStrengthLabel, string> = {
  Empty: 'bg-slate-200',
  'Too short': 'bg-red-500',
  Weak: 'bg-red-500',
  Fair: 'bg-amber-500',
  Good: 'bg-sky-600',
  Strong: 'bg-emerald-600',
};

const STRENGTH_TEXT_COLORS: Record<PasswordStrengthLabel, string> = {
  Empty: 'text-slate-400',
  'Too short': 'text-red-600',
  Weak: 'text-red-600',
  Fair: 'text-amber-700',
  Good: 'text-sky-700',
  Strong: 'text-emerald-700',
};

function SiteDropLogoMark({ className = 'w-11 h-11' }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 512 512"
      className={className}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="sdAuthBg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#1E293B" />
          <stop offset="100%" stopColor="#0F172A" />
        </linearGradient>
        <linearGradient id="sdAuthArrow" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#FB923C" />
          <stop offset="100%" stopColor="#EA580C" />
        </linearGradient>
      </defs>
      <rect width="512" height="512" rx="112" fill="url(#sdAuthBg)" />
      <rect
        x="16"
        y="16"
        width="480"
        height="480"
        rx="98"
        fill="none"
        stroke="rgba(255,255,255,0.12)"
        strokeWidth="6"
      />
      <path
        d="M126 300 v56 c0 26 21 47 47 47 h166 c26 0 47-21 47-47 v-56 c0-13-11-24-24-24 s-24 11-24 24 v52 c0 5-4 9-9 9 H183 c-5 0-9-4-9-9 v-52 c0-13-11-24-24-24 s-24 11-24 24 z"
        fill="#FFFFFF"
      />
      <path
        d="M256 106 c-6 0-12 3-16 7 l-78 80 c-9 9-9 24 0 33 s24 9 33 0 l37-38 v120 c0 13 11 24 24 24 s24-11 24-24 V188 l37 38 c9 9 24 9 33 0 s9-24 0-33 l-78-80 c-4-4-10-7-16-7 z"
        fill="url(#sdAuthArrow)"
      />
    </svg>
  );
}

export function AuthActionPage() {
  // Parse Firebase action query params strictly in memory on initial render
  const initialParamsRef = useRef(
    parseAuthActionParams(typeof window !== 'undefined' ? window.location.search : '')
  );
  // Keep oobCode exclusively in an in-memory ref (never persisted, never logged)
  const oobCodeRef = useRef<string>(initialParamsRef.current.oobCode);

  const safeReturnUrl = useMemo(
    () => resolveSafeReturnUrl(initialParamsRef.current.continueUrl),
    []
  );

  const [actionMode] = useState<FirebaseAuthActionMode>(initialParamsRef.current.mode);
  const [status, setStatus] = useState<PageStatus>('verifying');
  const [maskedEmail, setMaskedEmail] = useState('');
  const [restoredEmail, setRestoredEmail] = useState('');
  const [linkErrorTitle, setLinkErrorTitle] = useState('This link has expired or is invalid');
  const [linkErrorMessage, setLinkErrorMessage] = useState(
    'This security link is invalid, expired, or has already been used. Request a new link below.'
  );

  // Password reset form state
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [submittingReset, setSubmittingReset] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Inline "Request a new reset link" state (used on invalid-link and recover-email-success)
  const [resendEmail, setResendEmail] = useState('');
  const [resendBusy, setResendBusy] = useState(false);
  const [resendError, setResendError] = useState<string | null>(null);
  const [resendSuccess, setResendSuccess] = useState<string | null>(null);
  const [resendCooldown, setResendCooldown] = useState(0);

  const strength = useMemo(
    () => evaluatePasswordStrength(newPassword, confirmPassword),
    [newPassword, confirmPassword]
  );

  // Update browser tab title to match the active state
  useEffect(() => {
    if (status === 'reset-form') {
      document.title = 'Create a New Password — Site Drop';
    } else if (status === 'reset-success') {
      document.title = 'Password Updated — Site Drop';
    } else if (status === 'verify-email-success') {
      document.title = 'Email Verified — Site Drop';
    } else if (status === 'recover-email-success') {
      document.title = 'Email Restored — Site Drop';
    } else if (status === 'invalid-link') {
      document.title = 'Link Expired — Site Drop';
    } else {
      document.title = 'Verifying Link — Site Drop';
    }
  }, [status]);

  // Cooldown countdown timer for requesting a new reset link
  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setResendCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [resendCooldown]);

  // Strip sensitive URL query params immediately and verify the Firebase action code once
  useEffect(() => {
    stripSensitiveActionParamsFromHistory();

    let cancelled = false;
    const { mode } = initialParamsRef.current;
    const code = oobCodeRef.current;

    const runVerification = async () => {
      if (!code || mode === 'unknown') {
        if (!cancelled) {
          setLinkErrorTitle('This link has expired or is invalid');
          setLinkErrorMessage(
            'This password reset or account verification link is incomplete or no longer valid. Request a fresh link below.'
          );
          setStatus('invalid-link');
        }
        return;
      }

      if (mode === 'resetPassword') {
        try {
          const result = await verifyResetActionCode(code);
          if (cancelled) return;
          setMaskedEmail(result.maskedEmail);
          setStatus('reset-form');
        } catch (err) {
          if (cancelled) return;
          const mapped = mapAuthActionError(err, 'verify-link');
          setLinkErrorTitle(
            mapped.code === 'auth/user-disabled'
              ? 'Account unavailable'
              : 'This link has expired or is invalid'
          );
          setLinkErrorMessage(mapped.message);
          setStatus('invalid-link');
        }
        return;
      }

      if (mode === 'verifyEmail') {
        try {
          await applyVerifyEmailAction(code);
          if (cancelled) return;
          oobCodeRef.current = '';
          setStatus('verify-email-success');
        } catch (err) {
          if (cancelled) return;
          const mapped = mapAuthActionError(err, 'verify-email');
          setLinkErrorTitle('Verification link expired or invalid');
          setLinkErrorMessage(mapped.message);
          setStatus('invalid-link');
        }
        return;
      }

      if (mode === 'recoverEmail') {
        try {
          const result = await executeRecoverEmailAction(code);
          if (cancelled) return;
          oobCodeRef.current = '';
          setMaskedEmail(result.maskedEmail);
          setRestoredEmail(result.restoredEmail);
          setResendEmail(result.restoredEmail);
          setStatus('recover-email-success');
        } catch (err) {
          if (cancelled) return;
          const mapped = mapAuthActionError(err, 'recover-email');
          setLinkErrorTitle('Recovery link expired or invalid');
          setLinkErrorMessage(mapped.message);
          setStatus('invalid-link');
        }
      }
    };

    void runVerification();

    return () => {
      cancelled = true;
    };
  }, []);

  const handleConfirmReset = async (event: React.FormEvent) => {
    event.preventDefault();
    if (submittingReset) return;
    setFormError(null);

    if (!strength.meetsMinimumLength) {
      setFormError('Password must be at least 8 characters long.');
      return;
    }
    if (!strength.passwordsMatch) {
      setFormError('New password and confirmation do not match.');
      return;
    }

    const code = oobCodeRef.current;
    if (!code) {
      setLinkErrorTitle('This link has expired or is invalid');
      setLinkErrorMessage(
        'This password reset link is no longer active. Request a new link below.'
      );
      setStatus('invalid-link');
      return;
    }

    setSubmittingReset(true);
    try {
      await confirmResetActionPassword(code, newPassword);
      // Clear code and plaintext password from memory immediately after success
      oobCodeRef.current = '';
      setNewPassword('');
      setConfirmPassword('');
      setShowNewPassword(false);
      setShowConfirmPassword(false);
      setStatus('reset-success');
    } catch (err) {
      const mapped = mapAuthActionError(err, 'reset-password');
      if (mapped.isLinkInvalid) {
        oobCodeRef.current = '';
        setLinkErrorTitle('This link has expired or is invalid');
        setLinkErrorMessage(mapped.message);
        setStatus('invalid-link');
      } else {
        setFormError(mapped.message);
      }
    } finally {
      setSubmittingReset(false);
    }
  };

  const handleRequestNewLink = async (event: React.FormEvent) => {
    event.preventDefault();
    if (resendBusy || resendCooldown > 0) return;

    const targetEmail = resendEmail.trim();
    if (!isValidAuthActionEmail(targetEmail)) {
      setResendError('Enter a valid email address.');
      return;
    }

    setResendBusy(true);
    setResendError(null);
    try {
      const result = await requestNewPasswordResetLink(targetEmail);
      setResendSuccess(result.message);
      setResendCooldown(AUTH_ACTION_RESEND_SECONDS);
    } catch (err) {
      const mapped = mapAuthActionError(err, 'request-reset');
      setResendError(mapped.message);
    } finally {
      setResendBusy(false);
    }
  };

  const handleSendRecoveryReset = async () => {
    if (resendBusy || resendCooldown > 0 || !restoredEmail) return;
    setResendBusy(true);
    setResendError(null);
    try {
      const result = await requestNewPasswordResetLink(restoredEmail);
      setResendSuccess(result.message);
      setResendCooldown(AUTH_ACTION_RESEND_SECONDS);
    } catch (err) {
      const mapped = mapAuthActionError(err, 'request-reset');
      setResendError(mapped.message);
    } finally {
      setResendBusy(false);
    }
  };

  return (
    <div className="auth-action-backdrop min-h-[100dvh] w-full flex flex-col items-center justify-center px-4 py-8 sm:py-12">
      <main className="auth-card-enter w-full max-w-[448px]">
        <div className="bg-white border border-slate-200/90 rounded-2xl shadow-[0_20px_50px_-24px_rgba(15,23,42,0.18)] overflow-hidden">
          {/* Navy & orange brand top bar */}
          <div className="bg-[#0F172A] px-6 py-5 sm:px-8 flex items-center gap-3.5 border-b-2 border-orange-600">
            <SiteDropLogoMark className="w-11 h-11 shrink-0 drop-shadow-sm" />
            <div className="min-w-0">
              <div className="text-[20px] leading-tight font-bold tracking-tight text-white font-display">
                Site <span className="text-orange-400">Drop</span>
              </div>
              <p className="text-[12px] text-slate-300 mt-0.5 truncate">
                Construction Office File Desk
              </p>
            </div>
          </div>

          <div className="p-6 sm:p-8">
            {/* VERIFYING STATE */}
            {status === 'verifying' && (
              <div className="py-10 flex flex-col items-center text-center" role="status" aria-live="polite">
                <div className="w-12 h-12 rounded-xl bg-slate-100 border border-slate-200 flex items-center justify-center text-[#0F172A]">
                  <Loader2 className="w-6 h-6 animate-spin text-orange-600" />
                </div>
                <h1 className="mt-4 text-lg font-bold text-slate-900">
                  {actionMode === 'verifyEmail'
                    ? 'Verifying your email address'
                    : actionMode === 'recoverEmail'
                      ? 'Restoring your email address'
                      : 'Verifying your secure link'}
                </h1>
                <p className="mt-1.5 text-sm text-slate-600 max-w-xs leading-relaxed">
                  Please wait a moment while we confirm your Site Drop security link.
                </p>
              </div>
            )}

            {/* PASSWORD RESET FORM */}
            {status === 'reset-form' && (
              <div>
                <h1 className="text-[22px] sm:text-2xl font-bold tracking-tight text-slate-900">
                  Create a new password
                </h1>
                <p className="mt-1.5 text-sm text-slate-600 leading-relaxed">
                  Choose a strong password for your Site Drop account.
                </p>

                {maskedEmail && (
                  <div className="mt-4 px-3.5 py-2.5 rounded-xl bg-slate-50 border border-slate-200/90 flex items-center gap-2.5">
                    <Mail className="w-4 h-4 text-slate-500 shrink-0" />
                    <div className="min-w-0 text-sm">
                      <span className="text-slate-500">Account: </span>
                      <span className="font-semibold text-slate-900 break-all">{maskedEmail}</span>
                    </div>
                  </div>
                )}

                <form onSubmit={handleConfirmReset} className="mt-5 space-y-4" noValidate>
                  {/* New Password */}
                  <div>
                    <label
                      htmlFor="sd-new-password"
                      className="block text-[13px] font-semibold text-slate-800 mb-1.5"
                    >
                      New Password
                    </label>
                    <div className="relative">
                      <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        id="sd-new-password"
                        type={showNewPassword ? 'text' : 'password'}
                        value={newPassword}
                        onChange={(e) => {
                          setNewPassword(e.target.value);
                          if (formError) setFormError(null);
                        }}
                        autoComplete="new-password"
                        autoFocus
                        disabled={submittingReset}
                        placeholder="Enter a new password"
                        className="w-full min-h-[46px] pl-10 pr-11 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 bg-white border border-slate-300 rounded-xl focus:outline-none focus:border-[#0F172A] focus:ring-2 focus:ring-orange-500/20 disabled:bg-slate-50 disabled:text-slate-400 transition-colors"
                      />
                      <button
                        type="button"
                        onClick={() => setShowNewPassword((prev) => !prev)}
                        disabled={submittingReset}
                        aria-label={showNewPassword ? 'Hide new password' : 'Show new password'}
                        className="absolute right-1.5 top-1/2 -translate-y-1/2 w-9 h-9 rounded-lg flex items-center justify-center text-slate-500 hover:text-slate-800 hover:bg-slate-100 focus:outline-none focus:ring-2 focus:ring-orange-500/30 transition-colors"
                      >
                        {showNewPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>

                    {/* Live Password Strength Indicator */}
                    <div className="mt-2.5" aria-live="polite">
                      <div className="flex items-center justify-between text-xs mb-1.5">
                        <span className="text-slate-500 font-medium">Password strength</span>
                        <span className={`font-semibold ${STRENGTH_TEXT_COLORS[strength.label]}`}>
                          {strength.label === 'Empty' ? 'Enter password' : strength.label}
                        </span>
                      </div>
                      <div
                        className="grid grid-cols-4 gap-1.5"
                        role="progressbar"
                        aria-label="Password strength"
                        aria-valuemin={0}
                        aria-valuemax={4}
                        aria-valuenow={strength.score}
                      >
                        {[1, 2, 3, 4].map((segment) => {
                          const active = strength.score >= segment;
                          return (
                            <div
                              key={segment}
                              className={`h-1.5 rounded-full transition-colors duration-200 ${
                                active ? STRENGTH_BAR_COLORS[strength.label] : 'bg-slate-200'
                              }`}
                            />
                          );
                        })}
                      </div>
                    </div>
                  </div>

                  {/* Confirm Password */}
                  <div>
                    <label
                      htmlFor="sd-confirm-password"
                      className="block text-[13px] font-semibold text-slate-800 mb-1.5"
                    >
                      Confirm Password
                    </label>
                    <div className="relative">
                      <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        id="sd-confirm-password"
                        type={showConfirmPassword ? 'text' : 'password'}
                        value={confirmPassword}
                        onChange={(e) => {
                          setConfirmPassword(e.target.value);
                          if (formError) setFormError(null);
                        }}
                        autoComplete="new-password"
                        disabled={submittingReset}
                        placeholder="Re-enter your new password"
                        className="w-full min-h-[46px] pl-10 pr-11 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 bg-white border border-slate-300 rounded-xl focus:outline-none focus:border-[#0F172A] focus:ring-2 focus:ring-orange-500/20 disabled:bg-slate-50 disabled:text-slate-400 transition-colors"
                      />
                      <button
                        type="button"
                        onClick={() => setShowConfirmPassword((prev) => !prev)}
                        disabled={submittingReset}
                        aria-label={
                          showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'
                        }
                        className="absolute right-1.5 top-1/2 -translate-y-1/2 w-9 h-9 rounded-lg flex items-center justify-center text-slate-500 hover:text-slate-800 hover:bg-slate-100 focus:outline-none focus:ring-2 focus:ring-orange-500/30 transition-colors"
                      >
                        {showConfirmPassword ? (
                          <EyeOff className="w-4 h-4" />
                        ) : (
                          <Eye className="w-4 h-4" />
                        )}
                      </button>
                    </div>
                  </div>

                  {/* Password Requirements Checklist */}
                  <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-3.5">
                    <p className="text-xs font-semibold text-slate-700 mb-2">
                      Password checklist
                    </p>
                    <ul className="space-y-1.5">
                      {strength.requirements.map((item) => (
                        <li
                          key={item.id}
                          className={`flex items-center gap-2 text-xs transition-colors ${
                            item.met ? 'text-emerald-700 font-medium' : 'text-slate-600'
                          }`}
                        >
                          {item.met ? (
                            <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                          ) : (
                            <Circle className="w-3.5 h-3.5 text-slate-300 shrink-0" />
                          )}
                          <span>{item.label}</span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  {formError && (
                    <div
                      role="alert"
                      className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 flex items-start gap-2.5 text-sm text-red-700"
                    >
                      <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
                      <span>{formError}</span>
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={submittingReset || !strength.canSubmit}
                    className="w-full min-h-[48px] px-4 py-3 rounded-xl bg-orange-600 hover:bg-orange-700 active:bg-orange-800 disabled:bg-orange-300 disabled:cursor-not-allowed text-white font-semibold text-sm shadow-sm flex items-center justify-center gap-2 transition-colors focus:outline-none focus:ring-2 focus:ring-orange-500/40 focus:ring-offset-2"
                  >
                    {submittingReset ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Updating password...</span>
                      </>
                    ) : (
                      <span>Reset Password</span>
                    )}
                  </button>
                </form>

                <div className="mt-5 pt-4 border-t border-slate-100 text-center">
                  <a
                    href={safeReturnUrl}
                    className="inline-flex items-center justify-center gap-1.5 text-sm font-medium text-slate-600 hover:text-[#0F172A] transition-colors py-1"
                  >
                    <ArrowLeft className="w-4 h-4" />
                    <span>Return to SiteDrop</span>
                  </a>
                </div>
              </div>
            )}

            {/* PASSWORD RESET SUCCESS */}
            {status === 'reset-success' && (
              <div className="py-3 text-center" role="status" aria-live="polite">
                <div className="mx-auto w-14 h-14 rounded-2xl bg-emerald-50 border border-emerald-200 flex items-center justify-center text-emerald-600">
                  <CheckCircle2 className="w-8 h-8" />
                </div>
                <h1 className="mt-4 text-2xl font-bold tracking-tight text-slate-900">
                  Password updated
                </h1>
                <p className="mt-2 text-sm text-slate-600 leading-relaxed">
                  Your Site Drop password has been changed successfully. You can now sign in with
                  your new password.
                </p>
                {maskedEmail && (
                  <p className="mt-3 text-xs text-slate-500">
                    Account: <span className="font-semibold text-slate-700">{maskedEmail}</span>
                  </p>
                )}
                <a
                  href={safeReturnUrl}
                  className="mt-6 inline-flex w-full min-h-[48px] items-center justify-center rounded-xl bg-orange-600 hover:bg-orange-700 active:bg-orange-800 text-white font-semibold text-sm px-4 shadow-sm transition-colors focus:outline-none focus:ring-2 focus:ring-orange-500/40 focus:ring-offset-2"
                >
                  Return to SiteDrop
                </a>
              </div>
            )}

            {/* VERIFY EMAIL SUCCESS */}
            {status === 'verify-email-success' && (
              <div className="py-3 text-center" role="status" aria-live="polite">
                <div className="mx-auto w-14 h-14 rounded-2xl bg-emerald-50 border border-emerald-200 flex items-center justify-center text-emerald-600">
                  <CheckCircle2 className="w-8 h-8" />
                </div>
                <h1 className="mt-4 text-2xl font-bold tracking-tight text-slate-900">
                  Email verified
                </h1>
                <p className="mt-2 text-sm text-slate-600 leading-relaxed">
                  Your email address has been verified. You can now continue to Site Drop.
                </p>
                <a
                  href={safeReturnUrl}
                  className="mt-6 inline-flex w-full min-h-[48px] items-center justify-center rounded-xl bg-orange-600 hover:bg-orange-700 active:bg-orange-800 text-white font-semibold text-sm px-4 shadow-sm transition-colors focus:outline-none focus:ring-2 focus:ring-orange-500/40 focus:ring-offset-2"
                >
                  Return to SiteDrop
                </a>
              </div>
            )}

            {/* RECOVER EMAIL SUCCESS */}
            {status === 'recover-email-success' && (
              <div className="py-2 text-center" role="status" aria-live="polite">
                <div className="mx-auto w-14 h-14 rounded-2xl bg-emerald-50 border border-emerald-200 flex items-center justify-center text-emerald-600">
                  <ShieldCheck className="w-8 h-8" />
                </div>
                <h1 className="mt-4 text-2xl font-bold tracking-tight text-slate-900">
                  Email address restored
                </h1>
                <p className="mt-2 text-sm text-slate-600 leading-relaxed">
                  Your original account email has been restored
                  {maskedEmail ? (
                    <>
                      {' '}
                      to <span className="font-semibold text-slate-900">{maskedEmail}</span>
                    </>
                  ) : null}
                  . If you did not request the earlier change, we recommend resetting your password.
                </p>

                {restoredEmail && (
                  <div className="mt-5 text-left rounded-xl bg-slate-50 border border-slate-200/90 p-4">
                    {resendSuccess ? (
                      <div className="flex items-start gap-2.5 text-sm text-emerald-800">
                        <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                        <span>{resendSuccess}</span>
                      </div>
                    ) : (
                      <p className="text-xs text-slate-600 leading-relaxed">
                        Want to secure your account immediately? Send a password reset link to your
                        restored email.
                      </p>
                    )}

                    {resendError && (
                      <div
                        role="alert"
                        className="mt-2.5 flex items-start gap-2 text-xs text-red-700"
                      >
                        <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
                        <span>{resendError}</span>
                      </div>
                    )}

                    <button
                      type="button"
                      onClick={handleSendRecoveryReset}
                      disabled={resendBusy || resendCooldown > 0}
                      className="mt-3 w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-[#0F172A] hover:bg-slate-800 disabled:bg-slate-300 disabled:text-slate-600 text-white font-semibold text-sm flex items-center justify-center gap-2 transition-colors"
                    >
                      {resendBusy ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          <span>Sending reset link...</span>
                        </>
                      ) : resendCooldown > 0 ? (
                        <span className="tabular-nums">
                          Resend available in {resendCooldown}s
                        </span>
                      ) : (
                        <span>Send password reset email</span>
                      )}
                    </button>
                  </div>
                )}

                <a
                  href={safeReturnUrl}
                  className="mt-5 inline-flex w-full min-h-[48px] items-center justify-center rounded-xl bg-orange-600 hover:bg-orange-700 active:bg-orange-800 text-white font-semibold text-sm px-4 shadow-sm transition-colors focus:outline-none focus:ring-2 focus:ring-orange-500/40 focus:ring-offset-2"
                >
                  Return to SiteDrop
                </a>
              </div>
            )}

            {/* EXPIRED OR INVALID LINK SCREEN */}
            {status === 'invalid-link' && (
              <div>
                <div className="flex flex-col items-center text-center">
                  <div className="w-14 h-14 rounded-2xl bg-amber-50 border border-amber-200 flex items-center justify-center text-amber-600">
                    <AlertCircle className="w-7 h-7" />
                  </div>
                  <h1 className="mt-4 text-xl sm:text-2xl font-bold tracking-tight text-slate-900">
                    {linkErrorTitle}
                  </h1>
                  <p className="mt-2 text-sm text-slate-600 leading-relaxed">{linkErrorMessage}</p>
                </div>

                {/* Request a new reset link */}
                <form
                  onSubmit={handleRequestNewLink}
                  className="mt-6 pt-5 border-t border-slate-200/80 space-y-3.5"
                  noValidate
                >
                  <div>
                    <h2 className="text-sm font-bold text-slate-900">
                      Request a new reset link
                    </h2>
                    <p className="mt-0.5 text-xs text-slate-500">
                      Enter your registered email address and we will send a fresh link.
                    </p>
                  </div>

                  <div>
                    <label
                      htmlFor="sd-resend-email"
                      className="block text-[13px] font-semibold text-slate-800 mb-1.5"
                    >
                      Email address
                    </label>
                    <div className="relative">
                      <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        id="sd-resend-email"
                        type="email"
                        value={resendEmail}
                        onChange={(e) => {
                          setResendEmail(e.target.value);
                          if (resendError) setResendError(null);
                        }}
                        autoComplete="email"
                        disabled={resendBusy}
                        placeholder="name@company.com"
                        className="w-full min-h-[46px] pl-10 pr-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 bg-white border border-slate-300 rounded-xl focus:outline-none focus:border-[#0F172A] focus:ring-2 focus:ring-orange-500/20 disabled:bg-slate-50 transition-colors"
                      />
                    </div>
                  </div>

                  {resendError && (
                    <div
                      role="alert"
                      className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 flex items-start gap-2 text-xs text-red-700"
                    >
                      <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
                      <span>{resendError}</span>
                    </div>
                  )}

                  {resendSuccess && (
                    <div
                      role="status"
                      aria-live="polite"
                      className="rounded-xl bg-emerald-50 border border-emerald-200 px-3.5 py-2.5 flex items-start gap-2 text-xs text-emerald-800 leading-relaxed"
                    >
                      <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600" />
                      <span>{resendSuccess}</span>
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={resendBusy || resendCooldown > 0}
                    className="w-full min-h-[46px] px-4 py-2.5 rounded-xl bg-orange-600 hover:bg-orange-700 active:bg-orange-800 disabled:bg-orange-300 disabled:cursor-not-allowed text-white font-semibold text-sm shadow-sm flex items-center justify-center gap-2 transition-colors focus:outline-none focus:ring-2 focus:ring-orange-500/40 focus:ring-offset-2"
                  >
                    {resendBusy ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Sending reset link...</span>
                      </>
                    ) : resendCooldown > 0 ? (
                      <span className="tabular-nums">
                        Resend available in {resendCooldown}s
                      </span>
                    ) : (
                      <span>Request a new reset link</span>
                    )}
                  </button>
                </form>

                <div className="mt-5 pt-4 border-t border-slate-100 text-center">
                  <a
                    href={safeReturnUrl}
                    className="inline-flex w-full min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-sm font-semibold text-slate-800 px-4 transition-colors"
                  >
                    <ArrowLeft className="w-4 h-4" />
                    <span>Return to SiteDrop</span>
                  </a>
                </div>
              </div>
            )}
          </div>
        </div>

        <footer className="mt-5 text-center text-xs text-slate-500">
          Site Drop · Account Security
        </footer>
      </main>
    </div>
  );
}
