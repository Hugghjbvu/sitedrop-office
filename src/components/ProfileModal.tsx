import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FocusEvent,
  type FormEvent,
} from 'react';
import {
  Briefcase,
  Camera,
  Hash,
  ImagePlus,
  LogOut,
  Mail,
  Trash2,
  X,
} from 'lucide-react';
import { BLUEPRINT_LIMITS, type UserProfile } from '../types';
import { useAnimatedMount } from '../hooks/useAnimatedMount';
import type { AuthUserLike } from '../lib/officeAuth';
import { formatSiteDropDisplayId } from '../lib/sitedropIdentity';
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

function keepInputVisible(e: FocusEvent<HTMLInputElement>) {
  const target = e.currentTarget;
  window.setTimeout(() => {
    target.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, 140);
}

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
  const { mounted, closing } = useAnimatedMount(open, 170);
  const [activeTab, setActiveTab] = useState<AccountSettingsTab>('account');
  const [name, setName] = useState<string>(profile.name);
  const [avatar, setAvatar] = useState<string>(profile.avatar);
  const [photoMenuOpen, setPhotoMenuOpen] = useState(false);
  const [cropImageSrc, setCropImageSrc] = useState<string | null>(null);
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const photoMenuRef = useRef<HTMLDivElement | null>(null);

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
      setPhotoMenuOpen(false);
      setLogoutConfirmOpen(false);
      return;
    }
    setActiveTab('account');
    setName(profile.name);
    setAvatar(profile.avatar);
    setPhotoMenuOpen(false);
    setErrorMsg(null);
  }, [open, profile]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (photoMenuOpen) {
          setPhotoMenuOpen(false);
        } else if (!cropImageSrc && !logoutConfirmOpen) {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, photoMenuOpen, cropImageSrc, logoutConfirmOpen, onClose]);

  useEffect(() => {
    if (!photoMenuOpen) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (photoMenuRef.current && !photoMenuRef.current.contains(e.target as Node)) {
        setPhotoMenuOpen(false);
      }
    };
    window.addEventListener('pointerdown', handlePointerDown);
    return () => window.removeEventListener('pointerdown', handlePointerDown);
  }, [photoMenuOpen]);

  if (!mounted) return null;

  const displayRole = profile.role.trim() || 'Office Staff';
  const resolvedEmail = userEmail || authUser?.email || '';

  const closeCropper = () => {
    setCropImageSrc((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
  };

  const handlePhotoTrigger = () => {
    if (avatar) {
      setPhotoMenuOpen((v) => !v);
    } else {
      fileRef.current?.click();
    }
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
      setErrorMsg('Enter your full name.');
      return;
    }
    // Preserve assigned Staff role as read-only in Account Settings
    onSave({ uid: profile.uid || userUid, role: displayRole, name: trimmedName, avatar });
    onClose();
  };

  const childModalOpen = logoutConfirmOpen || cropImageSrc !== null;

  return (
    <>
      {!childModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Account Settings"
          className={`fixed inset-0 z-50 bg-slate-950/40 flex items-end sm:items-center justify-center p-0 sm:p-4 ${
            closing ? 'animate-backdrop-out' : 'animate-backdrop-in'
          }`}
          onClick={(e) => {
            if (e.target === e.currentTarget && !closing) {
              onClose();
            }
          }}
        >
          <div
            className={`w-full sm:max-w-[396px] max-h-[92dvh] bg-white border-t sm:border border-slate-200 rounded-t-2xl sm:rounded-2xl overflow-hidden shadow-lg flex flex-col ${
              closing ? 'animate-sheet-out' : 'animate-sheet-in'
            }`}
          >
        {/* Compact Header */}
        <div className="px-5 pt-3.5 pb-3 border-b border-slate-100 flex items-center justify-between gap-2 shrink-0">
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

        {/* Profile / Password Tabs (outside scroll body so avatar never clips behind sticky bar) */}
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
              onClick={() => {
                setActiveTab('account');
                setPhotoMenuOpen(false);
              }}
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
              onClick={() => {
                setActiveTab('password');
                setPhotoMenuOpen(false);
              }}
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

        {/* Body */}
        <div className="px-5 pt-3 pb-[max(16px,env(safe-area-inset-bottom))] overflow-y-auto overscroll-y-contain flex-1 min-h-0">
          {activeTab === 'account' ? (
            <form onSubmit={handleSubmit} noValidate className="space-y-4">
              {errorMsg && (
                <div
                  role="alert"
                  className="px-3 py-2 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700"
                >
                  {errorMsg}
                </div>
              )}

              {/* Fully Visible Centered 76px Profile Avatar + Camera Overlay + Photo Menu */}
              <div className="flex flex-col items-center pt-1 pb-0.5">
                <div ref={photoMenuRef} className="relative">
                  <button
                    type="button"
                    onClick={handlePhotoTrigger}
                    aria-label={avatar ? 'Manage profile photo' : 'Upload profile photo'}
                    aria-haspopup={avatar ? 'menu' : undefined}
                    aria-expanded={avatar ? photoMenuOpen : undefined}
                    className="relative block rounded-full cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#F97316]"
                  >
                    <UserAvatar
                      name={name}
                      role={displayRole}
                      avatarUrl={avatar}
                      size="profile"
                    />
                    <span
                      aria-hidden="true"
                      className="absolute bottom-0 right-0 w-7 h-7 rounded-full bg-[#F97316] hover:bg-orange-600 text-white border-2 border-white flex items-center justify-center shadow-xs transition-colors duration-150"
                    >
                      <Camera className="w-3.5 h-3.5" />
                    </span>
                  </button>

                  {photoMenuOpen && avatar && (
                    <div
                      role="menu"
                      aria-label="Photo actions"
                      className="absolute left-1/2 -translate-x-1/2 top-full mt-2 w-44 bg-white border border-slate-200 rounded-xl shadow-lg p-1 z-30 animate-dropdown-in"
                    >
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setPhotoMenuOpen(false);
                          fileRef.current?.click();
                        }}
                        className="w-full min-h-[40px] px-3 py-2 rounded-lg hover:bg-slate-50 text-xs font-semibold text-[#0F172A] flex items-center gap-2.5 cursor-pointer transition-colors duration-150"
                      >
                        <ImagePlus className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                        <span>Change Photo</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setPhotoMenuOpen(false);
                          setAvatar('');
                        }}
                        className="w-full min-h-[40px] px-3 py-2 rounded-lg hover:bg-red-50 text-xs font-semibold text-red-600 flex items-center gap-2.5 cursor-pointer transition-colors duration-150"
                      >
                        <Trash2 className="w-3.5 h-3.5 shrink-0" />
                        <span>Remove Photo</span>
                      </button>
                    </div>
                  )}
                </div>

                <input
                  ref={fileRef}
                  type="file"
                  accept="image/*"
                  onChange={handleAvatarChange}
                  className="sr-only"
                />
              </div>

              {/* Editable Full Name */}
              <div className="space-y-1.5">
                <label
                  htmlFor="sitedrop-profile-name"
                  className="block text-xs font-semibold text-slate-700"
                >
                  Full Name
                </label>
                <input
                  id="sitedrop-profile-name"
                  type="text"
                  value={name}
                  onFocus={keepInputVisible}
                  onChange={(e) => {
                    setName(e.target.value);
                    if (errorMsg) setErrorMsg(null);
                  }}
                  maxLength={BLUEPRINT_LIMITS.SENDER_NAME_MAX_LENGTH}
                  placeholder="Full name"
                  className="w-full h-[46px] px-3.5 bg-slate-50 border border-slate-200 rounded-xl text-sm text-[#0F172A] placeholder:text-slate-400 focus:bg-white focus:outline-none focus:border-[#0F172A] transition-colors duration-150"
                />
              </div>

              {/* Compact Non-Editable Email & Role Rows */}
              <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 divide-y divide-slate-200/70">
                <div
                  id="sitedrop-account-email"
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
                  id="sitedrop-account-role"
                  aria-readonly="true"
                  className="px-3.5 py-2.5 flex items-center justify-between gap-3 min-h-[42px]"
                >
                  <span className="inline-flex items-center gap-2 text-xs font-medium text-slate-500 shrink-0">
                    <Briefcase className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    <span>Role</span>
                  </span>
                  <span className="text-xs font-medium text-[#0F172A] truncate text-right">
                    {displayRole}
                  </span>
                </div>

                {formatSiteDropDisplayId(profile.uid || userUid) && (
                  <div
                    id="sitedrop-account-id"
                    aria-readonly="true"
                    className="px-3.5 py-2.5 flex items-center justify-between gap-3 min-h-[42px]"
                  >
                    <span className="inline-flex items-center gap-2 text-xs font-medium text-slate-500 shrink-0">
                      <Hash className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      <span>SiteDrop ID</span>
                    </span>
                    <span className="font-mono text-xs font-semibold text-[#0F172A] tracking-wide shrink-0">
                      {formatSiteDropDisplayId(profile.uid || userUid)}
                    </span>
                  </div>
                )}
              </div>

              {/* Single Save Changes CTA */}
              <button
                type="submit"
                disabled={!name.trim()}
                className="w-full h-12 px-4 bg-[#0F172A] hover:bg-slate-800 active:bg-slate-950 disabled:bg-slate-200 disabled:text-slate-400 text-white text-sm font-semibold rounded-xl transition-colors duration-150 cursor-pointer disabled:cursor-not-allowed"
              >
                Save Changes
              </button>

              {/* Simple Red Log Out Action */}
              {onSignOut && (
                <div className="pt-1 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => setLogoutConfirmOpen(true)}
                    className="w-full h-11 rounded-xl text-red-600 hover:bg-red-50 active:bg-red-100/70 text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors duration-150 cursor-pointer"
                  >
                    <LogOut className="w-4 h-4 shrink-0" />
                    <span>Log Out</span>
                  </button>
                </div>
              )}
            </form>
          ) : (
            <div className="space-y-4">
              <ChangePasswordForm authUser={authUser} isFirebaseAuthed={isFirebaseAuthed} />
              {onSignOut && (
                <div className="pt-1 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => setLogoutConfirmOpen(true)}
                    className="w-full h-11 rounded-xl text-red-600 hover:bg-red-50 active:bg-red-100/70 text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors duration-150 cursor-pointer"
                  >
                    <LogOut className="w-4 h-4 shrink-0" />
                    <span>Log Out</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
          </div>
        </div>
      )}

      <AvatarCropModal
        open={cropImageSrc !== null}
        imageSrc={cropImageSrc}
        onCancel={closeCropper}
        onSave={(croppedDataUrl) => {
          setAvatar(croppedDataUrl);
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
            await onSignOut();
            onClose();
          }}
        />
      )}
    </>
  );
}
