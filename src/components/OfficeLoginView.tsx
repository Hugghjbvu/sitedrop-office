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
  Plus,
  X,
} from 'lucide-react';
import { signInOfficeWithEmail } from '../lib/officeAuth';
import { getFriendlyErrorMessage } from '../lib/friendlyErrors';
import { BLUEPRINT_LIMITS, type OfficePc, type OfficePcName } from '../types';
import { ErrorBanner } from './ErrorBanner';
import { ForgotPasswordModal } from './ForgotPasswordModal';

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
      setErrorMsg('Enter your office email and password.');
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
    <div className="min-h-[100dvh] w-full bg-[#F1F5F9] flex items-center justify-center p-4">
      <div className="w-full max-w-[400px] bg-white border border-slate-200/90 rounded-2xl shadow-sm p-7 space-y-6">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <img
              src="./icon.svg"
              alt="Site Drop"
              width={38}
              height={38}
              draggable={false}
              className="w-[38px] h-[38px] rounded-[9px] shrink-0 select-none shadow-2xs"
            />
            <h1 className="font-display text-lg font-bold tracking-[-0.02em] text-slate-900 leading-tight truncate">
              Site Drop
            </h1>
          </div>
          {onSignOutCurrent && (
            <button
              type="button"
              onClick={onSignOutCurrent}
              title="Sign out current account"
              className="h-9 px-3 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:text-slate-900 hover:bg-slate-50 inline-flex items-center gap-1.5 shrink-0 transition-colors cursor-pointer"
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

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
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
                autoComplete="email"
                autoFocus
                required
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (errorMsg) setErrorMsg(null);
                }}
                placeholder="Email"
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
                placeholder="Password"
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
            <div className="flex justify-end pt-0.5">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setForgotOpen(true)}
                className="text-xs font-semibold text-orange-600 hover:text-orange-700 transition-colors cursor-pointer disabled:opacity-50"
              >
                Forgot Password?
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
              <span>Sign In</span>
            )}
          </button>
        </form>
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
    <div className="min-h-[100dvh] w-full bg-[#F1F5F9] flex items-center justify-center p-4">
      <div className="w-full max-w-[420px] bg-white border border-slate-200/90 rounded-2xl shadow-sm p-7 space-y-5">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <img
              src="./icon.svg"
              alt="Site Drop"
              width={38}
              height={38}
              draggable={false}
              className="w-[38px] h-[38px] rounded-[9px] shrink-0 select-none shadow-2xs"
            />
            <h1 className="font-display text-lg font-bold tracking-[-0.02em] text-slate-900 leading-tight truncate">
              Select This PC
            </h1>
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

        <div className="space-y-2 max-h-[340px] overflow-y-auto pr-0.5">
          {officePcs.map((pc) => (
            <button
              key={pc.id}
              type="button"
              onClick={() => onSelectPc(pc.name)}
              className="w-full px-4 py-3 rounded-xl bg-slate-50 hover:bg-slate-900 hover:text-white border border-slate-200/90 hover:border-slate-900 text-left flex items-center justify-between gap-3 group transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-9 h-9 rounded-lg bg-white group-hover:bg-white/15 border border-slate-200/80 group-hover:border-white/20 text-slate-700 group-hover:text-white flex items-center justify-center shrink-0 transition-colors">
                  <Monitor className="w-4 h-4" />
                </div>
                <p className="font-display text-sm font-bold text-slate-900 group-hover:text-white truncate">
                  {pc.name}
                </p>
              </div>
              <ArrowRight className="w-4 h-4 text-slate-400 group-hover:text-white shrink-0 transition-transform group-hover:translate-x-0.5" />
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
                placeholder="e.g. Accounts PC, Ahmad Laptop"
                aria-label="New PC name"
                className="flex-1 min-w-0 h-10 px-3 rounded-xl bg-slate-50 border border-slate-300 text-sm text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-slate-900 focus:outline-none"
              />
              <button
                type="submit"
                disabled={adding || !newPcName.trim()}
                className="h-10 px-3.5 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:bg-slate-200 disabled:text-slate-400 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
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
                className="w-10 h-10 rounded-xl border border-slate-200 text-slate-500 hover:text-slate-900 hover:bg-slate-50 flex items-center justify-center shrink-0 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </form>
        ) : (
          <button
            type="button"
            onClick={() => setShowAddForm(true)}
            className="w-full h-10 rounded-xl border border-dashed border-slate-300 hover:border-slate-900 text-slate-700 hover:text-slate-900 hover:bg-slate-50 text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add PC</span>
          </button>
        )}
      </div>
    </div>
  );
}
