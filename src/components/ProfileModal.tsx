import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { Camera, LogOut, ShieldCheck, Trash2, X } from 'lucide-react';
import {
  BLUEPRINT_LIMITS,
  PRESET_SENDER_ROLES,
  type PresetSenderRole,
  type UserProfile,
} from '../types';
import { useAnimatedMount } from '../hooks/useAnimatedMount';
import { AvatarCropModal } from './AvatarCropModal';
import { UserAvatar } from './UserAvatar';

interface ProfileModalProps {
  open: boolean;
  profile: UserProfile;
  userUid?: string;
  userEmail?: string;
  onSignOut?: () => void;
  onSave: (nextProfile: UserProfile) => void;
  onClose: () => void;
}

const FIXED_PRESETS = PRESET_SENDER_ROLES.filter((r) => r !== 'Others');

function splitRoleState(role: string): {
  selectedPreset: PresetSenderRole;
  customRole: string;
} {
  const trimmed = role.trim();
  if ((FIXED_PRESETS as readonly string[]).includes(trimmed)) {
    return { selectedPreset: trimmed as PresetSenderRole, customRole: '' };
  }
  if (!trimmed || trimmed === 'Staff') {
    return { selectedPreset: 'Office Staff', customRole: '' };
  }
  if (trimmed === 'Others') {
    return { selectedPreset: 'Others', customRole: '' };
  }
  return { selectedPreset: 'Others', customRole: trimmed };
}

export function ProfileModal({
  open,
  profile,
  userUid,
  userEmail,
  onSignOut,
  onSave,
  onClose,
}: ProfileModalProps) {
  const { mounted, closing } = useAnimatedMount(open, 230);
  const initialRole = splitRoleState(profile.role);
  const [selectedPreset, setSelectedPreset] = useState<PresetSenderRole>(
    initialRole.selectedPreset
  );
  const [customRole, setCustomRole] = useState<string>(initialRole.customRole);
  const [name, setName] = useState<string>(profile.name);
  const [avatar, setAvatar] = useState<string>(profile.avatar);
  const [cropImageSrc, setCropImageSrc] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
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
      return;
    }
    const nextRole = splitRoleState(profile.role);
    setSelectedPreset(nextRole.selectedPreset);
    setCustomRole(nextRole.customRole);
    setName(profile.name);
    setAvatar(profile.avatar);
    setErrorMsg(null);
  }, [open, profile]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !cropImageSrc) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, cropImageSrc, onClose]);

  if (!mounted) return null;

  const effectiveRole =
    selectedPreset === 'Others' ? customRole.trim() || 'Others' : selectedPreset;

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
    onSave({ role: effectiveRole, name: trimmedName, avatar });
    onClose();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Profile settings"
      className={`fixed inset-0 z-50 bg-slate-950/45 flex items-end sm:items-center justify-center p-0 sm:p-4 ${
        closing ? 'animate-backdrop-out' : 'animate-backdrop-in'
      }`}
      onClick={(e) => {
        if (e.target === e.currentTarget && !cropImageSrc && !closing) onClose();
      }}
    >
      <div
        className={`w-full sm:max-w-sm max-h-[92dvh] bg-white border-t sm:border border-slate-200 rounded-t-3xl sm:rounded-2xl overflow-hidden shadow-2xl flex flex-col ${
          closing ? 'animate-sheet-out' : 'animate-sheet-in'
        }`}
      >
        <div className="sm:hidden flex justify-center pt-2.5 pb-1 shrink-0">
          <span className="w-10 h-1 rounded-full bg-slate-300" aria-hidden="true" />
        </div>
        <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between shrink-0">
          <h2 className="font-display text-base font-bold text-slate-900">Profile Settings</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close profile settings"
            className="min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-400 hover:text-slate-900 hover:bg-slate-100 rounded-full transition-all duration-150 active:scale-95 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form
          onSubmit={handleSubmit}
          className="p-5 pb-[calc(20px+env(safe-area-inset-bottom))] space-y-5 overflow-y-auto flex-1 min-h-0"
        >
          {errorMsg && (
            <div className="px-3 py-2 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
              {errorMsg}
            </div>
          )}

          {/* Avatar Upload */}
          <div className="flex flex-col items-center gap-2.5">
            <div className="relative">
              <UserAvatar name={name} role={effectiveRole} avatarUrl={avatar} size="lg" />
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
                  onClick={() => setAvatar('')}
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
              }}
              maxLength={BLUEPRINT_LIMITS.SENDER_NAME_MAX_LENGTH}
              placeholder="e.g. Qadeer"
              className="w-full min-h-[44px] px-3.5 py-2 bg-slate-50 border border-slate-200 rounded-xl text-sm text-slate-900 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:border-orange-600 focus:ring-2 focus:ring-orange-600/15"
            />
          </div>

          {/* Department / Role */}
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">
              Department / Role
            </label>
            <div className="grid grid-cols-3 gap-2">
              {PRESET_SENDER_ROLES.map((preset) => {
                const active = selectedPreset === preset;
                return (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setSelectedPreset(preset)}
                    className={`min-h-[42px] px-2 py-2 rounded-xl text-xs font-semibold border transition-all duration-150 active:scale-95 cursor-pointer text-center leading-tight ${
                      active
                        ? 'bg-slate-900 border-slate-900 text-white'
                        : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    {preset}
                  </button>
                );
              })}
            </div>

            {selectedPreset === 'Others' && (
              <div className="mt-2.5 animate-tab-fade">
                <label
                  htmlFor="sitedrop-profile-custom-role"
                  className="block text-[11px] font-semibold text-slate-600 mb-1"
                >
                  Custom Role / Department
                </label>
                <input
                  id="sitedrop-profile-custom-role"
                  type="text"
                  value={customRole}
                  onChange={(e) => setCustomRole(e.target.value)}
                  maxLength={BLUEPRINT_LIMITS.SENDER_ROLE_MAX_LENGTH}
                  placeholder="e.g. Store, Electrical, Accounts"
                  className="w-full min-h-[42px] px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-sm text-slate-900 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:border-orange-600 focus:ring-2 focus:ring-orange-600/15"
                />
              </div>
            )}
          </div>

          <button
            type="submit"
            disabled={!name.trim()}
            className="w-full min-h-[46px] px-4 py-2.5 bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 text-white text-sm font-semibold rounded-xl transition-all duration-150 active:scale-95 cursor-pointer disabled:cursor-not-allowed"
          >
            Save Profile
          </button>

          {(userUid || userEmail || onSignOut) && (
            <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-2">
              <div className="min-w-0 flex items-center gap-2 text-[11px] text-slate-500">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                <div className="min-w-0">
                  {userEmail && <p className="truncate font-medium text-slate-700">{userEmail}</p>}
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
                  onClick={() => {
                    onClose();
                    onSignOut();
                  }}
                  className="h-8 px-2.5 rounded-lg border border-slate-200 hover:border-red-200 hover:bg-red-50 text-slate-600 hover:text-red-700 text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 transition-colors cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Sign Out</span>
                </button>
              )}
            </div>
          )}
        </form>
      </div>

      <AvatarCropModal
        open={cropImageSrc !== null}
        imageSrc={cropImageSrc}
        onCancel={closeCropper}
        onSave={(croppedDataUrl) => {
          setAvatar(croppedDataUrl);
          closeCropper();
        }}
      />
    </div>
  );
}
