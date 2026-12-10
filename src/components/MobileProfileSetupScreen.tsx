import { useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { ArrowRight, Camera, Trash2 } from 'lucide-react';
import { createAvatarDataUrl } from '../lib/profileStore';
import {
  BLUEPRINT_LIMITS,
  PRESET_SENDER_ROLES,
  type PresetSenderRole,
  type UserProfile,
} from '../types';
import { UserAvatar } from './UserAvatar';

interface MobileProfileSetupScreenProps {
  initialProfile: UserProfile;
  onComplete: (profile: UserProfile) => void;
}

const FIXED_PRESETS = PRESET_SENDER_ROLES.filter((r) => r !== 'Others');

function resolveInitialRoleSelection(role: string): {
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

export function MobileProfileSetupScreen({
  initialProfile,
  onComplete,
}: MobileProfileSetupScreenProps) {
  const initialRole = resolveInitialRoleSelection(initialProfile.role);
  const [name, setName] = useState(initialProfile.name);
  const [selectedPreset, setSelectedPreset] = useState<PresetSenderRole>(
    initialRole.selectedPreset
  );
  const [customRole, setCustomRole] = useState(initialRole.customRole);
  const [avatar, setAvatar] = useState(initialProfile.avatar);
  const [busyAvatar, setBusyAvatar] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const effectiveRole =
    selectedPreset === 'Others' ? customRole.trim() || 'Others' : selectedPreset;

  const handleAvatarChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (fileRef.current) fileRef.current.value = '';
    if (!file) return;
    setErrorMsg(null);
    setBusyAvatar(true);
    try {
      const dataUrl = await createAvatarDataUrl(file);
      if (!dataUrl) {
        setErrorMsg('Please choose a valid JPG, PNG, or WebP photo.');
      } else {
        setAvatar(dataUrl);
      }
    } catch {
      setErrorMsg('Could not load that image. Please try another photo.');
    } finally {
      setBusyAvatar(false);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      setErrorMsg('Please enter your full name to continue.');
      return;
    }
    setErrorMsg(null);
    onComplete({
      name: trimmedName,
      role: effectiveRole,
      avatar,
    });
  };

  return (
    <div className="h-full w-full bg-[#F1F5F9] flex flex-col overflow-hidden overscroll-none">
      <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 py-6 pb-[calc(24px+env(safe-area-inset-bottom))] md:flex md:items-center md:justify-center">
        <div className="w-full max-w-[400px] mx-auto">
          <form
            onSubmit={handleSubmit}
            className="bg-white border border-slate-200/90 rounded-2xl p-5 md:p-6 shadow-sm space-y-5"
          >
            {/* Compact Brand Header inside Card */}
            <div className="flex items-center gap-3 pb-1 border-b border-slate-100">
              <img
                src="./icon.svg"
                alt=""
                aria-hidden="true"
                className="w-9 h-9 rounded-[9px] shrink-0 select-none shadow-2xs"
              />
              <div className="min-w-0">
                <h1 className="font-display text-base font-bold text-slate-900 leading-tight">
                  Welcome to Site Drop
                </h1>
                <p className="text-xs text-slate-500 mt-0.5">
                  Set up your name and department once
                </p>
              </div>
            </div>
            {errorMsg && (
              <div
                role="alert"
                className="px-3 py-2 rounded-xl bg-red-50 border border-red-200 text-xs font-medium text-red-700"
              >
                {errorMsg}
              </div>
            )}

            {/* Optional Profile Photo */}
            <div className="flex flex-col items-center gap-2">
              <div className="relative">
                <UserAvatar
                  name={name}
                  role={effectiveRole}
                  avatarUrl={avatar}
                  size="lg"
                />
                <button
                  type="button"
                  disabled={busyAvatar}
                  onClick={() => fileRef.current?.click()}
                  aria-label="Upload profile photo"
                  className="absolute -bottom-1 -right-1 w-8 h-8 rounded-full bg-orange-600 hover:bg-orange-700 text-white border-2 border-white flex items-center justify-center shadow-sm cursor-pointer disabled:opacity-60"
                >
                  <Camera className="w-3.5 h-3.5" />
                </button>
              </div>
              <input
                ref={fileRef}
                type="file"
                accept="image/*"
                onChange={(e) => void handleAvatarChange(e)}
                className="sr-only"
              />
              <div className="flex items-center gap-3 text-xs">
                <button
                  type="button"
                  disabled={busyAvatar}
                  onClick={() => fileRef.current?.click()}
                  className="font-semibold text-orange-700 hover:text-orange-800 cursor-pointer"
                >
                  {busyAvatar
                    ? 'Processing...'
                    : avatar
                      ? 'Change photo'
                      : 'Add photo (optional)'}
                </button>
                {avatar && (
                  <button
                    type="button"
                    onClick={() => setAvatar('')}
                    className="inline-flex items-center gap-1 font-medium text-slate-500 hover:text-red-600 cursor-pointer"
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
                htmlFor="sitedrop-setup-name"
                className="block text-xs font-semibold text-slate-700 mb-1.5"
              >
                Full Name <span className="text-orange-600">*</span>
              </label>
              <input
                id="sitedrop-setup-name"
                type="text"
                autoComplete="name"
                autoFocus
                required
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  if (errorMsg) setErrorMsg(null);
                }}
                maxLength={BLUEPRINT_LIMITS.SENDER_NAME_MAX_LENGTH}
                placeholder="e.g. Qadeer, Ishfaque, Subhan"
                className="w-full min-h-[44px] px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm text-slate-900 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:border-orange-600 focus:ring-2 focus:ring-orange-600/15"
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
                      className={`min-h-[42px] px-2 py-2 rounded-xl text-xs font-semibold border transition-colors cursor-pointer text-center leading-tight ${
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
                <div className="mt-2.5">
                  <label
                    htmlFor="sitedrop-setup-custom-role"
                    className="block text-[11px] font-semibold text-slate-600 mb-1"
                  >
                    Custom Role / Department
                  </label>
                  <input
                    id="sitedrop-setup-custom-role"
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
              disabled={!name.trim() || busyAvatar}
              className="w-full min-h-[48px] px-4 py-2.5 bg-orange-600 hover:bg-orange-700 disabled:bg-slate-300 text-white text-sm font-semibold rounded-xl transition-colors inline-flex items-center justify-center gap-2 cursor-pointer disabled:cursor-not-allowed shadow-xs"
            >
              <span>Continue to Chat</span>
              <ArrowRight className="w-4 h-4 shrink-0" />
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
