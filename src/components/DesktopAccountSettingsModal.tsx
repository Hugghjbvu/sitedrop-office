import { useEffect, useState } from 'react';
import {
  Briefcase,
  ChevronRight,
  Hash,
  LogOut,
  Mail,
  Monitor,
  Users,
  X,
} from 'lucide-react';
import { useAnimatedMount } from '../hooks/useAnimatedMount';
import type { AuthUserLike } from '../lib/officeAuth';
import { formatSiteDropDisplayId } from '../lib/sitedropIdentity';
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
  isVerifiedAdmin?: boolean;
  pendingPcRequestCount?: number;
  isFirebaseAuthed?: boolean;
  onOpenUserManagement?: () => void;
  onRequestLogout: () => void;
  onClose: () => void;
  suppressed?: boolean;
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
  isVerifiedAdmin = false,
  pendingPcRequestCount = 0,
  isFirebaseAuthed = true,
  onOpenUserManagement,
  onRequestLogout,
  onClose,
  suppressed = false,
}: DesktopAccountSettingsModalProps) {
  const { mounted, closing } = useAnimatedMount(open, 160);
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

  if (!mounted || (suppressed && !open)) return null;

  const resolvedEmail = operatorEmail || authUser?.email || '';
  const resolvedName =
    (operatorDisplayName && operatorDisplayName.trim()) ||
    (resolvedEmail ? resolvedEmail.split('@')[0] : myPc || 'Office Operator');

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Account Settings"
      className={`fixed inset-0 z-50 bg-slate-950/40 flex items-center justify-center p-4 ${
        closing ? 'animate-backdrop-out' : 'animate-backdrop-in'
      }`}
      onClick={(e) => {
        if (e.target === e.currentTarget && !closing) onClose();
      }}
    >
      <div
        className={`w-full max-w-[400px] max-h-[90dvh] bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-lg flex flex-col ${
          closing ? 'animate-sheet-out' : 'animate-sheet-in'
        }`}
      >
        <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between shrink-0">
          <h2 className="font-display text-base font-bold text-[#0F172A]">Account Settings</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close account settings"
            className="w-10 h-10 -mr-1.5 flex items-center justify-center text-slate-400 hover:text-[#0F172A] hover:bg-slate-100 rounded-full transition-colors duration-150 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-5 pt-3 pb-2 shrink-0 bg-white">
          <div
            role="tablist"
            aria-label="Account settings tabs"
            className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-xl"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'account'}
              onClick={() => setActiveTab('account')}
              className={`h-9 rounded-[10px] text-xs font-semibold transition-colors duration-150 cursor-pointer ${
                activeTab === 'account'
                  ? 'bg-white text-[#0F172A] shadow-2xs'
                  : 'text-slate-500 hover:text-[#0F172A]'
              }`}
            >
              Profile
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'password'}
              onClick={() => setActiveTab('password')}
              className={`h-9 rounded-[10px] text-xs font-semibold transition-colors duration-150 cursor-pointer ${
                activeTab === 'password'
                  ? 'bg-white text-[#0F172A] shadow-2xs'
                  : 'text-slate-500 hover:text-[#0F172A]'
              }`}
            >
              Password
            </button>
          </div>
        </div>

        <div className="px-5 pt-3 pb-5 space-y-4 overflow-y-auto flex-1 min-h-0">
          {activeTab === 'account' ? (
            <div className="space-y-4">
              {/* Centered Profile Avatar & Name */}
              <div className="flex flex-col items-center text-center gap-2 pt-1">
                <UserAvatar
                  name={resolvedName}
                  role="Office"
                  avatarUrl={operatorPhotoUrl}
                  size="profile"
                />
                <div className="min-w-0 max-w-full">
                  <p className="font-display text-sm font-bold text-[#0F172A] truncate">
                    {resolvedName}
                  </p>
                  <p className="text-xs text-slate-500 inline-flex items-center gap-1.5 mt-0.5">
                    <Monitor className="w-3.5 h-3.5 text-[#F97316] shrink-0" />
                    <span className="truncate">{myPc}</span>
                  </p>
                </div>
              </div>

              {/* Compact Non-Editable Email & Role Rows */}
              <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 divide-y divide-slate-200/70">
                <div
                  aria-readonly="true"
                  className="px-3.5 py-2.5 flex items-center justify-between gap-3 min-h-[42px]"
                >
                  <span className="inline-flex items-center gap-2 text-xs font-medium text-slate-500 shrink-0">
                    <Mail className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    <span>Email</span>
                  </span>
                  <span className="text-xs font-medium text-[#0F172A] truncate text-right">
                    {resolvedEmail || 'Not available'}
                  </span>
                </div>

                <div
                  aria-readonly="true"
                  className="px-3.5 py-2.5 flex items-center justify-between gap-3 min-h-[42px]"
                >
                  <span className="inline-flex items-center gap-2 text-xs font-medium text-slate-500 shrink-0">
                    <Briefcase className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    <span>Role</span>
                  </span>
                  <span className="text-xs font-medium text-[#0F172A] truncate text-right">
                    {isVerifiedAdmin ? 'Administrator' : 'Office PC Operator'}
                  </span>
                </div>

                {formatSiteDropDisplayId(operatorUid || authUser?.uid) && (
                  <div
                    aria-readonly="true"
                    className="px-3.5 py-2.5 flex items-center justify-between gap-3 min-h-[42px]"
                  >
                    <span className="inline-flex items-center gap-2 text-xs font-medium text-slate-500 shrink-0">
                      <Hash className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      <span>SiteDrop ID</span>
                    </span>
                    <span className="font-mono text-xs font-semibold text-[#0F172A] tracking-wide shrink-0">
                      {formatSiteDropDisplayId(operatorUid || authUser?.uid)}
                    </span>
                  </div>
                )}
              </div>

              {isVerifiedAdmin && onOpenUserManagement && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenUserManagement();
                  }}
                  className="w-full h-12 px-4 rounded-xl bg-[#0F172A] hover:bg-slate-800 text-white flex items-center justify-between gap-2 text-left transition-colors duration-150 cursor-pointer"
                >
                  <span className="inline-flex items-center gap-2.5 min-w-0">
                    <Users className="w-4 h-4 text-[#F97316] shrink-0" />
                    <span className="text-sm font-semibold">User Management</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5 shrink-0">
                    {pendingPcRequestCount > 0 && (
                      <span className="px-1.5 py-0.5 rounded-md bg-[#F97316] text-[10px] font-bold text-white tabular-nums">
                        {pendingPcRequestCount}
                      </span>
                    )}
                    <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                  </span>
                </button>
              )}

              <div className="pt-1 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onRequestLogout();
                  }}
                  className="w-full h-11 rounded-xl text-red-600 hover:bg-red-50 text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors duration-150 cursor-pointer"
                >
                  <LogOut className="w-4 h-4 shrink-0" />
                  <span>Log Out</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <ChangePasswordForm authUser={authUser} isFirebaseAuthed={isFirebaseAuthed} />
              <div className="pt-1 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onRequestLogout();
                  }}
                  className="w-full h-11 rounded-xl text-red-600 hover:bg-red-50 text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors duration-150 cursor-pointer"
                >
                  <LogOut className="w-4 h-4 shrink-0" />
                  <span>Log Out</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
