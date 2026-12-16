import { memo, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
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

function PhotoDialog({ src, label, dismiss }: {
  src: string; label: string; dismiss: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    const close = (event: Event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      dialog.close();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close(event);
    };
    dialog.showModal();
    window.addEventListener('sitedrop-back', close, true);
    window.addEventListener('keydown', escape, true);
    return () => {
      window.removeEventListener('sitedrop-back', close, true);
      window.removeEventListener('keydown', escape, true);
      dialog.close();
    };
  }, []);

  return createPortal(
    <dialog
      ref={ref}
      aria-label={label + ' profile photo'}
      onClose={event => { if (!event.currentTarget.open) dismiss(); }}
      onPointerDown={event => event.stopPropagation()}
      onClick={event => {
        event.stopPropagation();
        if (event.target === event.currentTarget) event.currentTarget.close();
      }}
      className="pwa-no-drag fixed inset-0 m-auto w-[min(90vw,420px)] max-h-[90dvh] rounded-3xl border-0 bg-white p-0 shadow-2xl backdrop:bg-slate-950/70 backdrop:backdrop-blur-sm"
    >
      <div className="relative">
        <img src={src} alt={label} referrerPolicy="no-referrer"
          className="block w-full aspect-square max-h-[68dvh] object-contain bg-slate-950" />
        <button type="button" aria-label="Close profile photo"
          onClick={() => ref.current?.close()}
          className="absolute top-3 right-3 grid place-items-center w-10 h-10 rounded-full bg-slate-950/70 text-white hover:bg-slate-950 cursor-pointer focus-visible:ring-2 ring-orange-400">
          <X size={20} />
        </button>
        <h2 className="font-display text-lg text-center font-semibold text-slate-900 px-5 py-4 break-words">{label}</h2>
      </div>
    </dialog>, document.body
  );
}

export const UserAvatar = memo(function UserAvatar({
  name,
  role = 'Office Staff',
  avatarUrl,
  size = 'sm',
  className = '',
}: UserAvatarProps) {
  const [preview, setPreview] = useState(false);
  const [imgError, setImgError] = useState(false);

  useEffect(() => {
    setPreview(false);
    setImgError(false);
  }, [avatarUrl]);

  const showImage = Boolean(avatarUrl && !imgError);
  const initials = getInitials(name, role);

  const label = name?.trim() || role;
  return (
    <span
      role={showImage ? 'button' : undefined}
      tabIndex={showImage ? 0 : undefined}
      aria-haspopup={showImage ? 'dialog' : undefined}
      aria-label={showImage ? 'View photo of ' + label : undefined}
      onClick={showImage ? event => {
        event.stopPropagation();
        event.preventDefault();
        setPreview(true);
      } : undefined}
      onKeyDown={showImage ? event => {
        if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {
          event.stopPropagation();
          event.preventDefault();
          setPreview(true);
        }
      } : undefined}
      className={`rounded-full overflow-hidden shrink-0 flex items-center justify-center font-display font-bold select-none ${
        SIZE_CLASSES[size]
      } ${showImage ? 'bg-slate-200 cursor-zoom-in focus-visible:ring-2 ring-orange-500' : getToneClasses(role)} ${className}`}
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
      {preview && avatarUrl && showImage && (
        <PhotoDialog src={avatarUrl} label={label} dismiss={() => setPreview(false)} />
      )}
    </span>
  );
});
