import { useState } from 'react';
import type { SenderRole } from '../types';

interface UserAvatarProps {
  name?: string;
  role?: SenderRole | 'Office' | 'All';
  avatarUrl?: string;
  size?: 'xs' | 'sm' | 'md' | 'lg';
  className?: string;
}

const SIZE_CLASSES: Record<NonNullable<UserAvatarProps['size']>, string> = {
  xs: 'w-7 h-7 text-[11px]',
  sm: 'w-9 h-9 text-xs',
  md: 'w-10 h-10 text-sm',
  lg: 'w-16 h-16 text-xl',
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
  if (role === 'CEO') return 'CE';
  if (role === 'Manager') return 'MG';
  if (role === 'Office') return 'PC';
  if (role === 'All') return 'AL';
  return 'ST';
}

function getToneClasses(role?: SenderRole | 'Office' | 'All'): string {
  if (role === 'CEO') return 'bg-slate-900 text-white';
  if (role === 'Manager') return 'bg-amber-600 text-white';
  if (role === 'Office') return 'bg-orange-600 text-white';
  if (role === 'All') return 'bg-slate-800 text-white';
  return 'bg-slate-700 text-white';
}

export function UserAvatar({
  name,
  role = 'Staff',
  avatarUrl,
  size = 'sm',
  className = '',
}: UserAvatarProps) {
  const [imgError, setImgError] = useState(false);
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
}
