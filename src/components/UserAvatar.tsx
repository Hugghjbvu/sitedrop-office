import { memo, useEffect, useState } from 'react';
import type { SenderRole } from '../types';

interface UserAvatarProps {
  name?: string;
  role?: SenderRole | 'Office' | 'All';
  avatarUrl?: string;
  size?: 'xs' | 'sm' | 'md' | 'nav' | 'lg' | 'profile';
  className?: string;
}

const SIZE_CLASSES: Record<NonNullable<UserAvatarProps['size']>, string> = {
  xs: 'w-7 h-7 text-[11px]',
  sm: 'w-9 h-9 text-xs',
  md: 'w-10 h-10 text-sm',
  nav: 'w-10 h-10 text-sm',
  lg: 'w-16 h-16 text-xl',
  profile: 'w-[76px] h-[76px] text-2xl',
};

function getInitials(name?: string, role?: string): string {
  const trimmed = (name || '').trim();
  if (trimmed.length > 0) {
    const parts = trimmed.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
    }
    return trimmed.slice(0, 2).toUpperCase();
  }
  const cleanRole = (role || '').trim();
  if (cleanRole === 'Office') return 'PC';
  if (cleanRole === 'All') return 'AL';
  if (cleanRole.length > 0) {
    const parts = cleanRole.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
    }
    return cleanRole.slice(0, 2).toUpperCase();
  }
  return 'OS';
}

function getToneClasses(role?: SenderRole | 'Office' | 'All'): string {
  const normalized = (role || '').trim().toLowerCase();
  if (normalized === 'ceo') return 'bg-[#0F172A] text-white';
  if (normalized === 'manager') return 'bg-amber-600 text-white';
  if (normalized === 'supervisor') return 'bg-blue-700 text-white';
  if (normalized === 'hse') return 'bg-emerald-700 text-white';
  if (normalized === 'capa') return 'bg-indigo-700 text-white';
  if (normalized === 'qc') return 'bg-teal-700 text-white';
  if (normalized === 'surveyor') return 'bg-cyan-700 text-white';
  if (normalized === 'office') return 'bg-[#F97316] text-white';
  if (normalized === 'all') return 'bg-slate-800 text-white';
  return 'bg-slate-700 text-white';
}

export const UserAvatar = memo(function UserAvatar({
  name,
  role = 'Office Staff',
  avatarUrl,
  size = 'sm',
  className = '',
}: UserAvatarProps) {
  const [imgError, setImgError] = useState(false);

  useEffect(() => {
    setImgError(false);
  }, [avatarUrl]);

  const showImage = Boolean(avatarUrl && !imgError);
  const initials = getInitials(name, role);

  return (
    <div
      className={`rounded-full overflow-hidden shrink-0 flex items-center justify-center font-display font-bold select-none ${
        SIZE_CLASSES[size]
      } ${showImage ? 'bg-slate-200' : getToneClasses(role)} ${className}`}
    >
      {showImage ? (
        <img
          src={avatarUrl}
          alt={name || role}
          referrerPolicy="no-referrer"
          onError={() => setImgError(true)}
          className="w-full h-full object-cover"
        />
      ) : (
        <span aria-hidden="true">{initials}</span>
      )}
    </div>
  );
});
