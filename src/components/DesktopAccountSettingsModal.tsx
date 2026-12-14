import { useEffect, useState } from 'react';
import {
  Briefcase,
  ChevronRight,
  KeyRound,
  LogOut,
  Mail,
  Monitor,
  ShieldCheck,
  User as UserIcon,
  X,
} from 'lucide-react';
import { useAnimatedMount } from '../hooks/useAnimatedMount';
import type { AuthUserLike } from '../lib/officeAuth';
import type { OfficePcName } from '../types';
import { ChangePasswordForm } from './ChangePasswordForm';
import { UserAvatar } from './UserAvatar';

interface DesktopAccountSettingsModalProps {
  open: boolean;
  myPc: OfficePcName;
  operatorEmail?: string;
  operatorUid?: string;
  operatorDisplayName?: string;
  operatorPhotoUrl?: string;
  authUser?: AuthUserLike | null;
  isFirebaseAuthed?: boolean;
  onRequestLogout: () => void;
  onClose: () => void;
}

type DesktopAccountTab = 'account' | 'password';

export function DesktopAccountSettingsModal({
  open,
  myPc,
  operatorEmail,
  operatorUid,
  operatorDisplayName,
  operatorPhotoUrl,
  authUser,
  isFirebaseAuthed = true,
  onRequestLogout,
  onClose,
}: DesktopAccountSettingsModalProps) {
  const { mounted, closing } = useAnimatedMount(open, 200);
  const [activeTab, setActiveTab] = useState<DesktopAccountTab>('account');

  useEffect(() => {
    if (open) {
      setActiveTab('account');
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, onClose]);

  if (!mounted) return null;

  const resolvedEmail = operatorEmail || authUser?.email || '';
  const resolvedName =
    (operatorDisplayName && operatorDisplayName.trim()) ||
    (resolvedEmail ? resolvedEmail.split('@')[0] : myPc || 'Office Operator');

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Account settings"
      className={`fixed inset-0 z-50 bg-slate-950/45 flex items-center justify-center p-4 ${
        closing ? 'animate-backdrop-out' : 'animate-backdrop-in'
      }`}
      onClick={(e) => {
        if (e.target === e.currentTarget && !closing) onClose();
      }}
    >
      <div
        className={`w-full max-w-[420px] max-h-[90dvh] bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-2xl flex flex-col ${
          closing ? 'animate-sheet-out' : 'animate-sheet-in'
        }`}
      >
        <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between shrink-0">
          <h2 className="font-display text-base font-bold text-slate-900">Account Settings</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close account settings"
            className="min-h-[38px] min-w-[38px] flex items-center justify-center text-slate-400 hover:text-slate-900 hover:bg-slate-100 rounded-full transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-5 pt-3.5 pb-1 shrink-0">
          <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-xl">
            <button
              type="button"
              onClick={() => setActiveTab('account')}
              className={`h-9 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                activeTab === 'account'
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <UserIcon className="w-3.5 h-3.5 shrink-0" />
              <span>Account</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('password')}
              className={`h-9 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                activeTab === 'password'
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <KeyRound className="w-3.5 h-3.5 shrink-0" />
              <span>Change Password</span>
            </button>
          </div>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto flex-1 min-h-0">
          {activeTab === 'account' ? (
            <div className="space-y-4">
              {/* Operator Avatar & Summary */}
              <div className="flex items-center gap-3.5 p-3.5 rounded-xl bg-slate-50 border border-slate-200/80">
                <UserAvatar
                  name={resolvedName}
                  role="Office PC"
                  avatarUrl={operatorPhotoUrl}
                  size="md"
                />
                <div className="min-w-0">
                  <p className="font-display text-sm font-bold text-slate-900 truncate">
                    {resolvedName}
                  </p>
                  <p className="text-xs text-slate-500 flex items-center gap-1.5 mt-0.5 truncate">
                    <Monitor className="w-3.5 h-3.5 text-orange-600 shrink-0" />
                    <span className="truncate">{myPc}</span>
                  </p>
                </div>
              </div>

              {/* Full Name */}
              <div>
                <p className="text-xs font-semibold text-slate-700 mb-1.5">Full Name</p>
                <div className="w-full min-h-[42px] px-3.5 py-2 bg-slate-50 border border-slate-200/90 rounded-xl text-sm text-slate-800 flex items-center gap-2.5">
                  <UserIcon className="w-4 h-4 text-slate-400 shrink-0" />
                  <span className="truncate">{resolvedName}</span>
                </div>
              </div>

              {/* Registered Email */}
              <div>
                <p className="text-xs font-semibold text-slate-700 mb-1.5">Registered Email</p>
                <div className="w-full min-h-[42px] px-3.5 py-2 bg-slate-50 border border-slate-200/90 rounded-xl text-sm text-slate-700 flex items-center gap-2.5">
                  <Mail className="w-4 h-4 text-slate-400 shrink-0" />
                  <span className="truncate">{resolvedEmail || 'Not available'}</span>
                </div>
              </div>

              {/* Staff Role (Read-only) */}
              <div>
                <p className="text-xs font-semibold text-slate-700 mb-1.5">Staff Role</p>
                <div
                  aria-readonly="true"
                  className="w-full min-h-[42px] px-3.5 py-2 bg-slate-50 border border-slate-200/90 rounded-xl text-sm text-slate-700 flex items-center justify-between gap-2"
                >
                  <span className="inline-flex items-center gap-2.5 min-w-0">
                    <Briefcase className="w-4 h-4 text-slate-400 shrink-0" />
                    <span className="truncate font-medium text-slate-800">Office PC Operator</span>
                  </span>
                  <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400 shrink-0">
                    Read-only
                  </span>
                </div>
              </div>

              {/* Quick shortcut to Change Password */}
              <button
                type="button"
                onClick={() => setActiveTab('password')}
                className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 hover:bg-slate-100 border border-slate-200/90 flex items-center justify-between gap-2 text-left transition-colors cursor-pointer"
              >
                <span className="inline-flex items-center gap-2.5 min-w-0">
                  <KeyRound className="w-4 h-4 text-orange-600 shrink-0" />
                  <span className="text-xs font-semibold text-slate-800">Change Password</span>
                </span>
                <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
              </button>
            </div>
          ) : (
            <ChangePasswordForm authUser={authUser} isFirebaseAuthed={isFirebaseAuthed} />
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-slate-100 bg-slate-50/70 flex items-center justify-between gap-2 shrink-0">
          <div className="min-w-0 flex items-center gap-2 text-[11px] text-slate-500">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
            <div className="min-w-0">
              {resolvedEmail && (
                <p className="truncate font-medium text-slate-700">{resolvedEmail}</p>
              )}
              {operatorUid && (
                <p className="font-mono text-[10px] text-slate-400 truncate">
                  Operator #{operatorUid.slice(-6).toUpperCase()}
                </p>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              onClose();
              onRequestLogout();
            }}
            className="h-9 px-3 rounded-xl border border-slate-200 bg-white hover:border-red-200 hover:bg-red-50 text-slate-700 hover:text-red-700 text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 transition-colors cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Log Out</span>
          </button>
        </div>
      </div>
    </div>
  );
}
