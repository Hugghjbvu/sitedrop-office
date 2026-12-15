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
      setErrorMsg('Enter your full name.');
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
      noValidate
      className="h-[100dvh] w-full bg-[#F8FAFC] md:bg-white overflow-y-auto md:overflow-hidden overscroll-y-contain"
    >
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        onChange={handleAvatarChange}
        className="sr-only"
      />

      <div className="min-h-full md:h-full w-full px-4 py-6 pb-[max(24px,env(safe-area-inset-bottom))] md:p-0 flex flex-col justify-center md:grid md:grid-cols-2">
        {/* LEFT HALF */}
        <section className="relative w-full max-w-[380px] md:max-w-none mx-auto bg-white md:bg-[#0F172A] border border-b-0 md:border-0 border-slate-200/90 rounded-t-2xl md:rounded-none px-5 pt-5 pb-4 md:px-12 md:py-10 flex flex-col items-center justify-center">
          <div className="self-start mb-4 md:mb-0 md:absolute md:top-6 md:left-7 flex items-center gap-3">
            <img
              src="./icon.svg"
              alt="SiteDrop"
              width={36}
              height={36}
              draggable={false}
              className="w-9 h-9 md:w-10 md:h-10 rounded-[9px] shrink-0 select-none"
            />
            <h1 className="font-display text-lg md:text-xl font-bold tracking-[-0.02em] text-[#0F172A] md:text-white whitespace-nowrap">
              SiteDrop
            </h1>
          </div>

          <div className="w-full max-w-[320px] flex flex-col items-center gap-5 md:gap-7">
            <div className="flex flex-col items-center gap-2">
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                aria-label="Upload profile photo"
                className="relative group rounded-full cursor-pointer transition-opacity duration-150 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#F97316]"
              >
                <UserAvatar
                  name={name}
                  role={effectiveRole}
                  avatarUrl={avatar}
                  size="profile"
                />
                <span className="absolute bottom-0 right-0 w-7 h-7 rounded-full bg-[#F97316] group-hover:bg-orange-600 text-white border-2 border-white md:border-[#0F172A] flex items-center justify-center transition-colors duration-150">
                  <Camera className="w-3.5 h-3.5" />
                </span>
              </button>

              {avatar && (
                <button
                  type="button"
                  onClick={() => setAvatar('')}
                  className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-red-600 md:text-slate-400 md:hover:text-red-400 cursor-pointer transition-colors duration-150"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>Remove</span>
                </button>
              )}
            </div>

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
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  if (errorMsg) setErrorMsg(null);
                }}
                maxLength={BLUEPRINT_LIMITS.SENDER_NAME_MAX_LENGTH}
                placeholder="Your full name"
                className="w-full h-[46px] px-3.5 bg-slate-50 border border-slate-200 rounded-xl text-sm text-[#0F172A] placeholder:text-slate-400 focus:bg-white focus:outline-none focus:border-[#0F172A] md:bg-white/10 md:border-white/15 md:text-white md:placeholder:text-slate-400 md:focus:bg-white/15 md:focus:border-[#F97316] transition-colors duration-150"
              />
            </div>
          </div>
        </section>

        {/* RIGHT HALF */}
        <section className="w-full max-w-[380px] md:max-w-none mx-auto bg-white border border-t-0 md:border-0 border-slate-200/90 rounded-b-2xl md:rounded-none px-5 pt-2 pb-5 md:px-12 md:py-10 flex flex-col items-center justify-center shadow-xs md:shadow-none">
          <div className="w-full max-w-[400px] space-y-5">
            {errorMsg && (
              <div
                role="alert"
                className="px-3.5 py-2.5 rounded-xl bg-red-50 border border-red-200 text-xs font-medium text-red-700"
              >
                {errorMsg}
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-2">
                Department
              </label>
              <div className="grid grid-cols-3 gap-2">
                {PRESET_SENDER_ROLES.map((preset) => {
                  const active = selectedPreset === preset;
                  return (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setSelectedPreset(preset)}
                      className={`min-h-[44px] px-2 py-2 rounded-xl text-xs font-semibold border transition-colors duration-150 cursor-pointer text-center leading-tight ${
                        active
                          ? 'bg-[#0F172A] border-[#0F172A] text-white'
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
                  <input
                    id="sitedrop-setup-custom-role"
                    type="text"
                    aria-label="Custom department"
                    value={customRole}
                    onChange={(e) => setCustomRole(e.target.value)}
                    maxLength={BLUEPRINT_LIMITS.SENDER_ROLE_MAX_LENGTH}
                    placeholder="Department name"
                    className="w-full h-[46px] px-3.5 bg-slate-50 border border-slate-200 rounded-xl text-sm text-[#0F172A] placeholder:text-slate-400 focus:bg-white focus:outline-none focus:border-[#0F172A]"
                  />
                </div>
              )}
            </div>

            <button
              type="submit"
              disabled={!name.trim()}
              className="w-full h-12 px-4 bg-[#0F172A] hover:bg-slate-800 active:bg-slate-950 disabled:bg-slate-200 disabled:text-slate-400 text-white text-sm font-semibold rounded-xl transition-colors duration-150 inline-flex items-center justify-center gap-2 cursor-pointer disabled:cursor-not-allowed"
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
