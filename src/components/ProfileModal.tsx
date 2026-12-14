import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  Briefcase,
  Camera,
  ChevronRight,
  KeyRound,
  LogOut,
  Mail,
  ShieldCheck,
  Trash2,
  User as UserIcon,
  X,
} from 'lucide-react';
import { BLUEPRINT_LIMITS, type UserProfile } from '../types';
import { useAnimatedMount } from '../hooks/useAnimatedMount';
import type { AuthUserLike } from '../lib/officeAuth';
import { AvatarCropModal } from './AvatarCropModal';
import { ChangePasswordForm } from './ChangePasswordForm';
import { LogoutConfirmModal } from './LogoutConfirmModal';
import { UserAvatar } from './UserAvatar';

interface ProfileModalProps {
  open: boolean;
  profile: UserProfile;
  userUid?: string;
  userEmail?: string;
  authUser?: AuthUserLike | null;
  isFirebaseAuthed?: boolean;
  hasActiveTransfers?: boolean;
  onSignOut?: () => void | Promise<void>;
  onSave: (nextProfile: UserProfile) => void;
  onClose: () => void;
}

type AccountSettingsTab = 'account' | 'password';

export function ProfileModal({
  open,
  profile,
  userUid,
  userEmail,
  authUser,
  isFirebaseAuthed = true,
  hasActiveTransfers = false,
  onSignOut,
  onSave,
  onClose,
}: ProfileModalProps) {
  const { mounted, closing } = useAnimatedMount(open, 230);
  const [activeTab, setActiveTab] = useState<AccountSettingsTab>('account');
  const [name, setName] = useState<string>(profile.name);
  const [avatar, setAvatar] = useState<string>(profile.avatar);
  const [cropImageSrc, setCropImageSrc] = useState<string | null>(null);
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    return () => {
      if (cropImageSrc) {
        URL.revokeObjectURL(cropImageSrc);
      }
    };
  }, [cropImageSrc]);

  useEffect(() => {
    if (!open) {
      setCropImageSrc((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return null;
      });
      setLogoutConfirmOpen(false);
      return;
    }
    setActiveTab('account');
    setName(profile.name);
    setAvatar(profile.avatar);
    setErrorMsg(null);
    setSavedNotice(false);
  }, [open, profile]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !cropImageSrc && !logoutConfirmOpen) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, cropImageSrc, logoutConfirmOpen, onClose]);

  if (!mounted) return null;

  const displayRole = profile.role.trim() || 'Office Staff';
  const resolvedEmail = userEmail || authUser?.email || '';

  const closeCropper = () => {
    setCropImageSrc((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
  };

  const handleAvatarChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (fileRef.current) fileRef.current.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setErrorMsg('Please choose a valid JPG, PNG, or WebP image.');
      return;
    }
    setErrorMsg(null);
    setSavedNotice(false);
    const nextUrl = URL.createObjectURL(file);
    setCropImageSrc((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return nextUrl;
    });
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      setErrorMsg('Please enter your name.');
      return;
    }
    // Preserve assigned Staff role as read-only in Account Settings
    onSave({ uid: profile.uid || userUid, role: displayRole, name: trimmedName, avatar });
    setSavedNotice(true);
    onClose();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Account settings"
      className={`fixed inset-0 z-50 bg-slate-950/45 flex items-end sm:items-center justify-center p-0 sm:p-4 ${
        closing ? 'animate-backdrop-out' : 'animate-backdrop-in'
      }`}
      onClick={(e) => {
        if (e.target === e.currentTarget && !cropImageSrc && !logoutConfirmOpen && !closing) {
          onClose();
        }
      }}
    >
      <div
        className={`w-full sm:max-w-[400px] max-h-[92dvh] bg-white border-t sm:border border-slate-200 rounded-t-3xl sm:rounded-2xl overflow-hidden shadow-2xl flex flex-col ${
          closing ? 'animate-sheet-out' : 'animate-sheet-in'
        }`}
      >
        <div className="sm:hidden flex justify-center pt-2.5 pb-1 shrink-0">
          <span className="w-10 h-1 rounded-full bg-slate-300" aria-hidden="true" />
        </div>

        <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between shrink-0">
          <h2 className="font-display text-base font-bold text-slate-900">Account Settings</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close account settings"
            className="min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-400 hover:text-slate-900 hover:bg-slate-100 rounded-full transition-all duration-150 active:scale-95 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Section Tabs */}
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
              <span>Profile</span>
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

        <div className="p-5 space-y-5 overflow-y-auto flex-1 min-h-0">
          {activeTab === 'account' ? (
            <form onSubmit={handleSubmit} className="space-y-4">
              {errorMsg && (
                <div className="px-3 py-2 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
                  {errorMsg}
                </div>
              )}

              {savedNotice && (
                <div className="px-3 py-2 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800">
                  Profile updated.
                </div>
              )}

              {/* Profile Photo */}
              <div className="flex flex-col items-center gap-2.5">
                <div className="relative">
                  <UserAvatar name={name} role={displayRole} avatarUrl={avatar} size="lg" />
                  <button
                    type="button"
                    onClick={() => fileRef.current?.click()}
                    aria-label="Upload profile photo"
                    className="absolute -bottom-1 -right-1 w-8 h-8 rounded-full bg-orange-600 hover:bg-orange-700 text-white border-2 border-white flex items-center justify-center shadow-sm transition-all duration-150 active:scale-95 cursor-pointer"
                  >
                    <Camera className="w-3.5 h-3.5" />
                  </button>
                </div>
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/*"
                  onChange={handleAvatarChange}
                  className="sr-only"
                />
                <div className="flex items-center gap-3 text-xs">
                  <button
                    type="button"
                    onClick={() => fileRef.current?.click()}
                    className="font-semibold text-orange-700 hover:text-orange-800 transition-all duration-150 active:scale-95 cursor-pointer"
                  >
                    {avatar ? 'Change photo' : 'Upload photo'}
                  </button>
                  {avatar && (
                    <button
                      type="button"
                      onClick={() => {
                        setAvatar('');
                        setSavedNotice(false);
                      }}
                      className="inline-flex items-center gap-1 font-medium text-slate-500 hover:text-red-600 transition-all duration-150 active:scale-95 cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                      <span>Remove</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Full Name */}
              <div>
                <label
                  htmlFor="sitedrop-profile-name"
                  className="block text-xs font-semibold text-slate-700 mb-1.5"
                >
                  Full Name
                </label>
                <input
                  id="sitedrop-profile-name"
                  type="text"
                  required
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value);
                    if (errorMsg) setErrorMsg(null);
                    if (savedNotice) setSavedNotice(false);
                  }}
                  maxLength={BLUEPRINT_LIMITS.SENDER_NAME_MAX_LENGTH}
                  placeholder="e.g. Qadeer"
                  className="w-full min-h-[44px] px-3.5 py-2 bg-slate-50 border border-slate-200 rounded-xl text-sm text-slate-900 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:border-orange-600 focus:ring-2 focus:ring-orange-600/15"
                />
              </div>

              {/* Registered Email (Read-only) */}
              <div>
                <label
                  htmlFor="sitedrop-account-email"
                  className="block text-xs font-semibold text-slate-700 mb-1.5"
                >
                  Registered Email
                </label>
                <div
                  id="sitedrop-account-email"
                  className="w-full min-h-[42px] px-3.5 py-2 bg-slate-50 border border-slate-200/90 rounded-xl text-sm text-slate-700 flex items-center gap-2.5"
                >
                  <Mail className="w-4 h-4 text-slate-400 shrink-0" />
                  <span className="truncate">{resolvedEmail || 'Not available'}</span>
                </div>
              </div>

              {/* Staff Role (Read-only) */}
              <div>
                <label
                  htmlFor="sitedrop-account-role"
                  className="block text-xs font-semibold text-slate-700 mb-1.5"
                >
                  Staff Role
                </label>
                <div
                  id="sitedrop-account-role"
                  aria-readonly="true"
                  className="w-full min-h-[42px] px-3.5 py-2 bg-slate-50 border border-slate-200/90 rounded-xl text-sm text-slate-700 flex items-center justify-between gap-2"
                >
                  <span className="inline-flex items-center gap-2.5 min-w-0">
                    <Briefcase className="w-4 h-4 text-slate-400 shrink-0" />
                    <span className="truncate font-medium text-slate-800">{displayRole}</span>
                  </span>
                  <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400 shrink-0">
                    Read-only
                  </span>
                </div>
              </div>

              <button
                type="submit"
                disabled={!name.trim()}
                className="w-full min-h-[44px] px-4 py-2.5 bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 text-white text-sm font-semibold rounded-xl transition-all duration-150 active:scale-95 cursor-pointer disabled:cursor-not-allowed"
              >
                Save Changes
              </button>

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
            </form>
          ) : (
            <ChangePasswordForm authUser={authUser} isFirebaseAuthed={isFirebaseAuthed} />
          )}
        </div>

        {/* Footer: Identity & Safe Logout */}
        {(userUid || resolvedEmail || onSignOut) && (
          <div className="px-5 py-3.5 pb-[calc(14px+env(safe-area-inset-bottom))] border-t border-slate-100 bg-slate-50/70 flex items-center justify-between gap-2 shrink-0">
            <div className="min-w-0 flex items-center gap-2 text-[11px] text-slate-500">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
              <div className="min-w-0">
                {resolvedEmail && (
                  <p className="truncate font-medium text-slate-700">{resolvedEmail}</p>
                )}
                {userUid && (
                  <p className="font-mono text-[10px] text-slate-400 truncate">
                    Private ID #{userUid.slice(-6).toUpperCase()}
                  </p>
                )}
              </div>
            </div>
            {onSignOut && (
              <button
                type="button"
                onClick={() => setLogoutConfirmOpen(true)}
                className="h-9 px-3 rounded-xl border border-slate-200 bg-white hover:border-red-200 hover:bg-red-50 text-slate-700 hover:text-red-700 text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 transition-colors cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Log Out</span>
              </button>
            )}
          </div>
        )}
      </div>

      <AvatarCropModal
        open={cropImageSrc !== null}
        imageSrc={cropImageSrc}
        onCancel={closeCropper}
        onSave={(croppedDataUrl) => {
          setAvatar(croppedDataUrl);
          setSavedNotice(false);
          closeCropper();
        }}
      />

      {onSignOut && (
        <LogoutConfirmModal
          open={logoutConfirmOpen}
          hasActiveTransfers={hasActiveTransfers}
          accountEmail={resolvedEmail || undefined}
          onCancel={() => setLogoutConfirmOpen(false)}
          onConfirm={async () => {
            setLogoutConfirmOpen(false);
            onClose();
            await onSignOut();
          }}
        />
      )}
    </div>
  );
}
