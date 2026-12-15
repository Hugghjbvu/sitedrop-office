import { useEffect, useState, type FocusEvent, type FormEvent } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  LogOut,
  Mail,
  Monitor,
  Plus,
  RefreshCw,
  Send,
  ShieldAlert,
  Smartphone,
  WifiOff,
  X,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import {
  signInOfficeWithEmail,
  type OfficeOperatorCheckResult,
} from '../lib/officeAuth';
import {
  submitPcAccessRequest,
  subscribeMyPcAccessRequest,
} from '../lib/officeAccessStore';
import { getFriendlyErrorMessage } from '../lib/friendlyErrors';
import { loadUserProfile } from '../lib/profileStore';
import {
  BLUEPRINT_LIMITS,
  type OfficePc,
  type OfficePcName,
  type PcAccessRequest,
} from '../types';
import { ErrorBanner } from './ErrorBanner';
import { ForgotPasswordModal } from './ForgotPasswordModal';
import { UserAvatar } from './UserAvatar';

function keepInputAboveKeyboard(e: FocusEvent<HTMLInputElement>) {
  const target = e.currentTarget;
  window.setTimeout(() => {
    target.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, 140);
}

interface OfficeAccessGateViewProps {
  authUser: User;
  accessCheck: OfficeOperatorCheckResult;
  retrying: boolean;
  onRetry: () => Promise<void> | void;
  onSignOut: () => Promise<void> | void;
}

export function OfficeAccessGateView({
  authUser,
  accessCheck,
  retrying,
  onRetry,
  onSignOut,
}: OfficeAccessGateViewProps) {
  const [existingRequest, setExistingRequest] = useState<PcAccessRequest | null>(null);
  const [requestLoading, setRequestLoading] = useState(true);
  const [note, setNote] = useState('');
  const [submittingRequest, setSubmittingRequest] = useState(false);
  const [requestError, setRequestError] = useState<string | null>(null);
  const [requestSuccess, setRequestSuccess] = useState<string | null>(null);

  const localProfile = loadUserProfile(authUser.uid);
  const resolvedName =
    localProfile.name ||
    authUser.displayName ||
    (authUser.email ? authUser.email.split('@')[0] : 'Staff Member');
  const resolvedAvatar = localProfile.avatar || authUser.photoURL || '';

  const isConnectionError = accessCheck.reason === 'connection-error';
  const isPermissionDenied = accessCheck.reason === 'permission-denied';
  const isEmailUnverified = accessCheck.reason === 'email-unverified';
  const isOperatorDisabled = accessCheck.reason === 'operator-disabled';
  const canRequestPcAccess =
    accessCheck.reason === 'not-authorized' || accessCheck.reason === 'operator-disabled';

  useEffect(() => {
    if (!canRequestPcAccess) {
      setRequestLoading(false);
      return;
    }
    setRequestLoading(true);
    const unsub = subscribeMyPcAccessRequest(
      authUser.uid,
      (req) => {
        setExistingRequest(req);
        setRequestLoading(false);
      },
      () => {
        setRequestLoading(false);
      }
    );
    return unsub;
  }, [authUser.uid, canRequestPcAccess]);

  const isPendingApproval = canRequestPcAccess && existingRequest?.status === 'pending';
  const wasRejected = canRequestPcAccess && existingRequest?.status === 'rejected';

  const handleRequestAccess = async (e: FormEvent) => {
    e.preventDefault();
    if (submittingRequest || isPendingApproval) return;
    setSubmittingRequest(true);
    setRequestError(null);
    setRequestSuccess(null);
    try {
      await submitPcAccessRequest({
        user: authUser,
        note,
        profile: localProfile,
      });
      setNote('');
      setRequestSuccess(
        'Access request sent. SiteDrop Desktop will open automatically once approved.'
      );
    } catch (err) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code || '').toLowerCase()
          : '';
      if (code.includes('permission-denied')) {
        setRequestError(
          'Firestore denied creating the access request. Ensure the latest Firestore security rules are deployed, then try again.'
        );
      } else {
        setRequestError(getFriendlyErrorMessage(err));
      }
    } finally {
      setSubmittingRequest(false);
    }
  };

  return (
    <div className="h-[100dvh] w-full bg-[#F8FAFC] overflow-y-auto overscroll-y-contain">
      <div className="min-h-full w-full flex flex-col items-center justify-center px-4 py-6 pb-[max(24px,env(safe-area-inset-bottom))]">
        <div className="w-full max-w-[420px] bg-white border border-slate-200/90 rounded-2xl shadow-xs overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <img
                src="./icon.svg"
                alt="SiteDrop"
                width={34}
                height={34}
                draggable={false}
                className="w-[34px] h-[34px] rounded-[9px] shrink-0 select-none"
              />
              <h1 className="font-display text-base font-bold tracking-[-0.02em] text-[#0F172A] leading-tight truncate">
                SiteDrop
              </h1>
            </div>

            <button
              type="button"
              onClick={() => void onSignOut()}
              title="Sign out"
              className="h-9 px-3 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:text-[#0F172A] hover:bg-slate-50 inline-flex items-center gap-1.5 shrink-0 transition-colors duration-150 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign Out</span>
            </button>
          </div>

          <div className="p-5 space-y-4">
            {/* Signed-in Account Summary */}
            <div className="flex items-center gap-3 p-3 rounded-xl bg-slate-50 border border-slate-200/80">
              <UserAvatar
                name={resolvedName}
                role={localProfile.role || 'Office Staff'}
                avatarUrl={resolvedAvatar}
                size="md"
              />
              <div className="min-w-0 flex-1">
                <p className="font-display text-sm font-semibold text-[#0F172A] truncate">
                  {resolvedName}
                </p>
                {authUser.email && (
                  <p className="text-xs text-slate-500 truncate">{authUser.email}</p>
                )}
                <div className="mt-1 flex items-center gap-3 text-[11px]">
                  <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                    <Smartphone className="w-3 h-3 shrink-0" />
                    <span>Mobile: Active</span>
                  </span>
                  <span className="inline-flex items-center gap-1 text-slate-500 font-medium">
                    <Monitor className="w-3 h-3 shrink-0" />
                    <span>
                      Office PC:{' '}
                      {isPendingApproval
                        ? 'Pending'
                        : isOperatorDisabled
                          ? 'Disabled'
                          : isConnectionError || isPermissionDenied
                            ? 'Unverified'
                            : 'Not Enabled'}
                    </span>
                  </span>
                </div>
              </div>
            </div>

            {/* CASE 1: Firestore Connection / Offline Error */}
            {isConnectionError && (
              <div className="rounded-xl bg-amber-50 border border-amber-200 p-3.5 flex items-start gap-2.5">
                <WifiOff className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <h2 className="text-sm font-semibold text-amber-950">
                    Unable to verify Office PC access
                  </h2>
                  <p className="mt-1 text-xs text-amber-900 leading-relaxed">
                    {accessCheck.message ||
                      'Could not connect to Firestore to check your Office PC permissions. Check your internet connection and retry.'}
                  </p>
                </div>
              </div>
            )}

            {/* CASE 2: Firestore Permission Denied */}
            {isPermissionDenied && (
              <div className="rounded-xl bg-red-50 border border-red-200 p-3.5 flex items-start gap-2.5">
                <ShieldAlert className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <h2 className="text-sm font-semibold text-red-950">
                    Firestore permission check failed
                  </h2>
                  <p className="mt-1 text-xs text-red-800 leading-relaxed">
                    {accessCheck.message ||
                      'Firestore denied permission while reading Office PC authorization. Ensure Firestore security rules are deployed and click Retry.'}
                  </p>
                </div>
              </div>
            )}

            {/* CASE 3: Admin Email Verification Required */}
            {isEmailUnverified && (
              <div className="rounded-xl bg-amber-50 border border-amber-200 p-3.5 flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <h2 className="text-sm font-semibold text-amber-950">
                    Email verification required
                  </h2>
                  <p className="mt-1 text-xs text-amber-900 leading-relaxed">
                    {accessCheck.message}
                  </p>
                </div>
              </div>
            )}

            {/* CASE 4: Staff Account Without Office PC Permissions (or Disabled) */}
            {canRequestPcAccess && (
              <div className="space-y-3.5">
                {requestLoading ? (
                  <div className="py-3 flex items-center justify-center gap-2 text-xs text-slate-500">
                    <Loader2 className="w-4 h-4 animate-spin text-[#F97316]" />
                    <span>Checking status...</span>
                  </div>
                ) : isPendingApproval ? (
                  <div
                    role="status"
                    className="rounded-xl bg-slate-50 border border-slate-200 p-3.5 flex items-start gap-2.5"
                  >
                    <Clock className="w-4 h-4 text-[#F97316] shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <h2 className="text-sm font-semibold text-[#0F172A]">
                        PC Access Request Pending
                      </h2>
                      <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                        SiteDrop Desktop will unlock automatically once an administrator approves
                        your account.
                      </p>
                      {existingRequest?.note && (
                        <p className="mt-1.5 text-[11px] text-slate-500">
                          Note: <span className="font-medium text-slate-700">{existingRequest.note}</span>
                        </p>
                      )}
                    </div>
                  </div>
                ) : (
                  <form onSubmit={(e) => void handleRequestAccess(e)} className="space-y-3.5">
                    <div className="space-y-1">
                      <h2 className="font-display text-sm font-semibold text-[#0F172A]">
                        {isOperatorDisabled
                          ? 'Office PC access is disabled'
                          : 'Office PC access is not enabled'}
                      </h2>
                      <p className="text-xs text-slate-600 leading-relaxed">
                        {isOperatorDisabled
                          ? 'An administrator disabled Office PC access for this account. Mobile Staff remains active.'
                          : 'Request administrator approval to use this account on Office PC.'}
                      </p>
                    </div>

                    {wasRejected && (
                      <div className="rounded-xl bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-900">
                        Your previous request was declined. You can submit a new request below.
                      </div>
                    )}

                    {requestSuccess && (
                      <div
                        role="status"
                        className="rounded-xl bg-emerald-50 border border-emerald-200 px-3 py-2 flex items-start gap-2 text-xs text-emerald-800"
                      >
                        <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                        <span>{requestSuccess}</span>
                      </div>
                    )}

                    <ErrorBanner
                      message={requestError}
                      onDismiss={() => setRequestError(null)}
                      variant="red"
                    />

                    <div className="space-y-1.5">
                      <label
                        htmlFor="pc-access-note"
                        className="block text-xs font-semibold text-slate-700"
                      >
                        Desk or note
                      </label>
                      <input
                        id="pc-access-note"
                        type="text"
                        value={note}
                        maxLength={BLUEPRINT_LIMITS.PC_ACCESS_NOTE_MAX_LENGTH}
                        disabled={submittingRequest}
                        onFocus={keepInputAboveKeyboard}
                        onChange={(e) => {
                          setNote(e.target.value);
                          if (requestError) setRequestError(null);
                        }}
                        placeholder="Accounts PC or desk name"
                        className="w-full h-[46px] px-3.5 rounded-xl bg-slate-50 border border-slate-200 text-sm text-[#0F172A] placeholder:text-slate-400 focus:bg-white focus:border-[#0F172A] focus:outline-none transition-colors duration-150 disabled:opacity-60"
                      />
                    </div>

                    <button
                      type="submit"
                      disabled={submittingRequest}
                      className="w-full h-12 rounded-xl bg-[#0F172A] hover:bg-slate-800 active:bg-slate-950 disabled:bg-slate-200 disabled:text-slate-400 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors duration-150 cursor-pointer disabled:cursor-not-allowed"
                    >
                      {submittingRequest ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          <span>Sending request...</span>
                        </>
                      ) : (
                        <>
                          <Send className="w-4 h-4" />
                          <span>Request PC Access</span>
                        </>
                      )}
                    </button>
                  </form>
                )}
              </div>
            )}

            {/* Action Footer: Retry + Switch Account */}
            <div className="pt-3 border-t border-slate-100 flex items-center gap-2">
              <button
                type="button"
                disabled={retrying}
                onClick={() => void onRetry()}
                className={`flex-1 h-11 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors duration-150 cursor-pointer disabled:opacity-60 ${
                  isConnectionError || isPermissionDenied || isEmailUnverified
                    ? 'bg-[#0F172A] hover:bg-slate-800 text-white'
                    : 'border border-slate-200 bg-white hover:bg-slate-50 text-slate-700'
                }`}
              >
                <RefreshCw className={`w-3.5 h-3.5 ${retrying ? 'animate-spin' : ''}`} />
                <span>{retrying ? 'Checking...' : 'Retry'}</span>
              </button>

              <button
                type="button"
                onClick={() => void onSignOut()}
                className="flex-1 h-11 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors duration-150 cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Switch Account</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

interface OfficeLoginViewProps {
  accessDeniedMessage?: string | null;
  onSignOutCurrent?: () => void;
}

export function OfficeLoginView({
  accessDeniedMessage = null,
  onSignOutCurrent,
}: OfficeLoginViewProps = {}) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [forgotOpen, setForgotOpen] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !password) {
      setErrorMsg('Enter your email and password.');
      return;
    }

    setSubmitting(true);
    setErrorMsg(null);
    try {
      await signInOfficeWithEmail(trimmedEmail, password);
    } catch (err) {
      setErrorMsg(getFriendlyErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="h-[100dvh] w-full bg-[#F8FAFC] overflow-y-auto overscroll-y-contain">
      <div className="min-h-full w-full flex flex-col items-center justify-center px-4 py-6 pb-[max(24px,env(safe-area-inset-bottom))]">
        <div className="w-full max-w-[380px] bg-white border border-slate-200/90 rounded-2xl shadow-xs p-5 sm:p-6 space-y-5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <img
                src="./icon.svg"
                alt="SiteDrop"
                width={36}
                height={36}
                draggable={false}
                className="w-9 h-9 rounded-[9px] shrink-0 select-none"
              />
              <h1 className="font-display text-lg font-bold tracking-[-0.02em] text-[#0F172A] leading-none truncate">
                SiteDrop
              </h1>
            </div>
            {onSignOutCurrent && (
              <button
                type="button"
                onClick={onSignOutCurrent}
                title="Sign out"
                className="h-9 px-3 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:text-[#0F172A] hover:bg-slate-50 inline-flex items-center gap-1.5 shrink-0 transition-colors duration-150 cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Sign Out</span>
              </button>
            )}
          </div>

          <ErrorBanner
            message={errorMsg || accessDeniedMessage}
            onDismiss={() => setErrorMsg(null)}
            autoHideMs={errorMsg ? 5_000 : 0}
            variant="red"
          />

          <form onSubmit={(e) => void handleSubmit(e)} noValidate className="space-y-4">
            <div className="space-y-1.5">
              <label
                htmlFor="office-login-email"
                className="block text-xs font-semibold text-slate-700"
              >
                Email
              </label>
              <div className="relative">
                <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="office-login-email"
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
                  disabled={submitting}
                  className="w-full h-[46px] pl-10 pr-3.5 rounded-xl bg-slate-50 border border-slate-200 text-sm text-[#0F172A] placeholder:text-slate-400 focus:bg-white focus:border-[#0F172A] focus:outline-none transition-colors duration-150 disabled:opacity-60"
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
                  value={password}
                  onFocus={keepInputAboveKeyboard}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (errorMsg) setErrorMsg(null);
                  }}
                  placeholder="Enter password"
                  disabled={submitting}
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
              <div className="flex justify-end pt-0.5">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => setForgotOpen(true)}
                  className="py-1 text-xs font-medium text-orange-600 hover:text-[#F97316] transition-colors duration-150 cursor-pointer disabled:opacity-50"
                >
                  Forgot Password?
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={submitting || !email.trim() || !password}
              className="w-full h-12 rounded-xl bg-[#0F172A] hover:bg-slate-800 active:bg-slate-950 disabled:bg-slate-200 disabled:text-slate-400 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors duration-150 cursor-pointer disabled:cursor-not-allowed"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Signing in...</span>
                </>
              ) : (
                <span>Sign In</span>
              )}
            </button>
          </form>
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

interface OfficePcIdentityPickerProps {
  officePcs: OfficePc[];
  onSelectPc: (pc: OfficePcName) => void;
  onAddPc: (name: string) => Promise<OfficePc>;
  onSignOut: () => void;
}

export function OfficePcIdentityPicker({
  officePcs,
  onSelectPc,
  onAddPc,
  onSignOut,
}: OfficePcIdentityPickerProps) {
  const [showAddForm, setShowAddForm] = useState(false);
  const [newPcName, setNewPcName] = useState('');
  const [adding, setAdding] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleAddSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (adding) return;
    const trimmed = newPcName.trim();
    if (!trimmed) {
      setErrorMsg('Enter a PC name.');
      return;
    }

    setErrorMsg(null);
    setAdding(true);
    try {
      const created = await onAddPc(trimmed);
      setNewPcName('');
      setShowAddForm(false);
      onSelectPc(created.name);
    } catch (err) {
      setErrorMsg(getFriendlyErrorMessage(err));
    } finally {
      setAdding(false);
    }
  };

  return (
    <div className="h-[100dvh] w-full bg-[#F8FAFC] overflow-y-auto overscroll-y-contain">
      <div className="min-h-full w-full flex flex-col items-center justify-center px-4 py-6">
        <div className="w-full max-w-[400px] bg-white border border-slate-200/90 rounded-2xl shadow-xs p-5 sm:p-6 space-y-5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <img
                src="./icon.svg"
                alt="SiteDrop"
                width={36}
                height={36}
                draggable={false}
                className="w-9 h-9 rounded-[9px] shrink-0 select-none"
              />
              <h1 className="font-display text-base font-bold tracking-[-0.02em] text-[#0F172A] leading-tight truncate">
                Select This PC
              </h1>
            </div>

            <button
              type="button"
              onClick={onSignOut}
              title="Sign out"
              aria-label="Sign out"
              className="w-10 h-10 rounded-xl border border-slate-200 text-slate-500 hover:text-[#0F172A] hover:bg-slate-50 flex items-center justify-center shrink-0 transition-colors duration-150 cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>

          <div className="space-y-2 max-h-[340px] overflow-y-auto pr-0.5">
            {officePcs.map((pc) => (
              <button
                key={pc.id}
                type="button"
                onClick={() => onSelectPc(pc.name)}
                className="w-full px-3.5 py-3 rounded-xl bg-slate-50 hover:bg-slate-100 border border-slate-200/80 hover:border-slate-300 text-left flex items-center justify-between gap-3 group transition-colors duration-150 cursor-pointer"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-lg bg-white border border-slate-200/80 text-slate-600 group-hover:text-[#0F172A] flex items-center justify-center shrink-0 transition-colors duration-150">
                    <Monitor className="w-4 h-4" />
                  </div>
                  <p className="font-display text-sm font-semibold text-[#0F172A] truncate">
                    {pc.name}
                  </p>
                </div>
                <ArrowRight className="w-4 h-4 text-slate-400 group-hover:text-[#F97316] shrink-0 transition-colors duration-150" />
              </button>
            ))}
          </div>

          {/* Add New PC Action */}
          {showAddForm ? (
            <form onSubmit={(e) => void handleAddSubmit(e)} className="space-y-2 pt-1">
              <ErrorBanner
                message={errorMsg}
                onDismiss={() => setErrorMsg(null)}
                variant="red"
              />
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  autoFocus
                  value={newPcName}
                  disabled={adding}
                  maxLength={BLUEPRINT_LIMITS.TARGET_PC_MAX_LENGTH}
                  onChange={(e) => {
                    setNewPcName(e.target.value);
                    if (errorMsg) setErrorMsg(null);
                  }}
                  placeholder="PC name"
                  aria-label="New PC name"
                  className="flex-1 min-w-0 h-11 px-3.5 rounded-xl bg-slate-50 border border-slate-200 text-sm text-[#0F172A] placeholder:text-slate-400 focus:bg-white focus:border-[#0F172A] focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={adding || !newPcName.trim()}
                  className="h-11 px-4 rounded-xl bg-[#0F172A] hover:bg-slate-800 disabled:bg-slate-200 disabled:text-slate-400 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {adding ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <span>Add</span>}
                </button>
                <button
                  type="button"
                  disabled={adding}
                  onClick={() => {
                    setShowAddForm(false);
                    setNewPcName('');
                    setErrorMsg(null);
                  }}
                  aria-label="Cancel add PC"
                  className="w-11 h-11 rounded-xl border border-slate-200 text-slate-500 hover:text-[#0F172A] hover:bg-slate-50 flex items-center justify-center shrink-0 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </form>
          ) : (
            <button
              type="button"
              onClick={() => setShowAddForm(true)}
              className="w-full h-11 rounded-xl border border-dashed border-slate-300 hover:border-[#0F172A] text-slate-700 hover:text-[#0F172A] hover:bg-slate-50 text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors duration-150 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>Add PC</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
