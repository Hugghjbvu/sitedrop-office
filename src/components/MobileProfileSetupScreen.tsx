import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { ArrowRight, Camera, Trash2 } from 'lucide-react';
import {
  BLUEPRINT_LIMITS,
  PRESET_SENDER_ROLES,
  type PresetSenderRole,
  type UserProfile,
} from '../types';
import { AvatarCropModal } from './AvatarCropModal';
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
      setErrorMsg('Please choose a valid JPG, PNG, or WebP photo.');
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
    setErrorMsg(null);
    onComplete({
      name: trimmedName,
      role: effectiveRole,
      avatar,
    });
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="h-[100dvh] w-full bg-[#F1F5F9] md:bg-white overflow-y-auto md:overflow-hidden overscroll-none"
    >
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        onChange={handleAvatarChange}
        className="sr-only"
      />

      {/* Full-Screen 2-Column Split on Desktop (>= 768px), Compact Single Column on Mobile (< 768px) */}
      <div className="min-h-full md:h-full w-full px-4 py-6 pb-[calc(24px+env(safe-area-inset-bottom))] md:p-0 flex flex-col justify-center md:grid md:grid-cols-2">
        {/* LEFT HALF: Deep Navy Panel on Desktop, Top Card Section on Mobile */}
        <section className="relative w-full max-w-[400px] md:max-w-none mx-auto bg-white md:bg-[#0F172A] border border-b-0 md:border-0 border-slate-200/90 rounded-t-2xl md:rounded-none px-5 pt-5 pb-5 md:px-12 md:py-10 flex flex-col items-center justify-center">
          {/* Logo & Title pinned top-left */}
          <div className="self-start mb-5 md:mb-0 md:absolute md:top-6 md:left-7 flex items-center gap-3">
            <img
              src="./icon.svg"
              alt="Site Drop"
              width={40}
              height={40}
              draggable={false}
              className="w-10 h-10 md:w-11 md:h-11 rounded-[10px] shrink-0 select-none shadow-sm"
            />
            <h1 className="font-display text-xl md:text-2xl font-bold tracking-[-0.02em] text-slate-900 md:text-white whitespace-nowrap">
              Site Drop
            </h1>
          </div>

          <div className="w-full max-w-[340px] flex flex-col items-center gap-6 md:gap-8">
            {/* Large Tap-to-Upload Profile Photo Circle */}
            <div className="flex flex-col items-center gap-2.5">
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                aria-label="Upload profile photo"
                className="relative group rounded-full cursor-pointer transition-all duration-150 active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-orange-500"
              >
                <div className="md:scale-125 md:my-2 transition-transform group-hover:opacity-95">
                  <UserAvatar
                    name={name}
                    role={effectiveRole}
                    avatarUrl={avatar}
                    size="lg"
                  />
                </div>
                <span className="absolute -bottom-1 -right-1 md:bottom-0 md:right-0 w-8 h-8 md:w-9 md:h-9 rounded-full bg-orange-600 group-hover:bg-orange-500 text-white border-2 border-white md:border-[#0F172A] flex items-center justify-center shadow-sm transition-colors">
                  <Camera className="w-3.5 h-3.5 md:w-4 md:h-4" />
                </span>
              </button>

              {avatar && (
                <button
                  type="button"
                  onClick={() => setAvatar('')}
                  className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-red-600 md:text-slate-400 md:hover:text-red-400 cursor-pointer transition-colors"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>Remove</span>
                </button>
              )}
            </div>

            {/* Full Name Input */}
            <div className="w-full">
              <label
                htmlFor="sitedrop-setup-name"
                className="block text-xs font-semibold text-slate-700 md:text-slate-300 mb-1.5"
              >
                Full Name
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
                placeholder="Your name"
                className="w-full min-h-[46px] md:min-h-[48px] px-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm text-slate-900 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:border-orange-600 focus:ring-2 focus:ring-orange-600/15 md:bg-white/10 md:border-white/15 md:text-white md:placeholder:text-slate-400 md:focus:bg-white/15 md:focus:border-orange-500 md:focus:ring-orange-500/25 transition-colors"
              />
            </div>
          </div>
        </section>

        {/* RIGHT HALF: Clean White Panel on Desktop, Bottom Card Section on Mobile */}
        <section className="w-full max-w-[400px] md:max-w-none mx-auto bg-white border border-t-0 md:border-0 border-slate-200/90 rounded-b-2xl md:rounded-none px-5 pt-0 pb-6 md:px-12 md:py-10 flex flex-col items-center justify-center shadow-sm md:shadow-none">
          <div className="w-full max-w-[420px] space-y-6">
            {errorMsg && (
              <div
                role="alert"
                className="px-3.5 py-2.5 rounded-xl bg-red-50 border border-red-200 text-xs font-medium text-red-700"
              >
                {errorMsg}
              </div>
            )}

            {/* Department 3x3 Grid */}
            <div>
              <label className="block text-xs md:text-sm font-semibold text-slate-700 md:text-slate-900 mb-2.5 md:mb-3">
                Department
              </label>
              <div className="grid grid-cols-3 gap-2 md:gap-3">
                {PRESET_SENDER_ROLES.map((preset) => {
                  const active = selectedPreset === preset;
                  return (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setSelectedPreset(preset)}
                      className={`min-h-[44px] md:min-h-[54px] px-2.5 py-2 rounded-xl text-xs md:text-[13px] font-semibold border transition-all duration-150 active:scale-95 cursor-pointer text-center leading-tight ${
                        active
                          ? 'bg-slate-900 border-slate-900 text-white shadow-xs'
                          : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100 hover:border-slate-300'
                      }`}
                    >
                      {preset}
                    </button>
                  );
                })}
              </div>

              {selectedPreset === 'Others' && (
                <div className="mt-3 animate-tab-fade">
                  <input
                    id="sitedrop-setup-custom-role"
                    type="text"
                    aria-label="Custom department"
                    value={customRole}
                    onChange={(e) => setCustomRole(e.target.value)}
                    maxLength={BLUEPRINT_LIMITS.SENDER_ROLE_MAX_LENGTH}
                    placeholder="Department name"
                    className="w-full min-h-[44px] px-3.5 py-2 bg-slate-50 border border-slate-200 rounded-xl text-sm text-slate-900 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:border-orange-600 focus:ring-2 focus:ring-orange-600/15"
                  />
                </div>
              )}
            </div>

            {/* Continue CTA */}
            <button
              type="submit"
              disabled={!name.trim()}
              className="w-full min-h-[48px] md:min-h-[52px] px-4 py-2.5 bg-orange-600 hover:bg-orange-700 disabled:bg-slate-200 disabled:text-slate-400 text-white text-sm font-semibold rounded-xl transition-all duration-150 active:scale-95 inline-flex items-center justify-center gap-2 cursor-pointer disabled:cursor-not-allowed shadow-xs"
            >
              <span>Continue</span>
              <ArrowRight className="w-4 h-4 shrink-0" />
            </button>
          </div>
        </section>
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
    </form>
  );
}
