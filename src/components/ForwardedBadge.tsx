import { Forward } from 'lucide-react';

interface ForwardedBadgeProps {
  variant?: 'light' | 'dark';
  className?: string;
}

/**
 * Compact WhatsApp-style "Forwarded" indicator with a forward arrow icon.
 * Deliberately displays ONLY the forwarded state — never original sender metadata.
 */
export function ForwardedBadge({
  variant = 'light',
  className = '',
}: ForwardedBadgeProps) {
  return (
    <div
      className={`inline-flex items-center gap-1 text-[11px] italic font-medium leading-none select-none ${
        variant === 'dark' ? 'text-slate-300/90' : 'text-slate-500'
      } ${className}`}
    >
      <Forward className="w-3 h-3 shrink-0" aria-hidden="true" />
      <span>Forwarded</span>
    </div>
  );
}
