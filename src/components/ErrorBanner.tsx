import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';

interface ErrorBannerProps {
  message: string | null;
  onDismiss: () => void;
  actionLabel?: string;
  onAction?: () => void;
  variant?: 'red' | 'amber';
  autoHideMs?: number;
  className?: string;
}

const FADE_OUT_MS = 200;

/**
 * Clean, auto-dismissing error banner with smooth fade-in/out and manual close button.
 * Automatically clears after 5 seconds (configurable via autoHideMs).
 */
export function ErrorBanner({
  message,
  onDismiss,
  actionLabel,
  onAction,
  variant = 'red',
  autoHideMs = 5_000,
  className = '',
}: ErrorBannerProps) {
  const [visible, setVisible] = useState(false);
  const onDismissRef = useRef(onDismiss);
  const hideTimerRef = useRef<number | null>(null);
  const fadeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    onDismissRef.current = onDismiss;
  }, [onDismiss]);

  useEffect(() => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
    if (fadeTimerRef.current !== null) {
      window.clearTimeout(fadeTimerRef.current);
      fadeTimerRef.current = null;
    }

    if (!message) {
      setVisible(false);
      return;
    }

    // Trigger smooth fade-in on next frame
    const rafId = window.requestAnimationFrame(() => {
      setVisible(true);
    });

    if (autoHideMs > 0) {
      hideTimerRef.current = window.setTimeout(() => {
        setVisible(false);
        fadeTimerRef.current = window.setTimeout(() => {
          onDismissRef.current();
        }, FADE_OUT_MS);
      }, autoHideMs);
    }

    return () => {
      window.cancelAnimationFrame(rafId);
      if (hideTimerRef.current !== null) {
        window.clearTimeout(hideTimerRef.current);
        hideTimerRef.current = null;
      }
      if (fadeTimerRef.current !== null) {
        window.clearTimeout(fadeTimerRef.current);
        fadeTimerRef.current = null;
      }
    };
  }, [message, autoHideMs]);

  if (!message) return null;

  const handleCloseClick = () => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
    if (fadeTimerRef.current !== null) {
      window.clearTimeout(fadeTimerRef.current);
      fadeTimerRef.current = null;
    }
    setVisible(false);
    fadeTimerRef.current = window.setTimeout(() => {
      onDismissRef.current();
    }, FADE_OUT_MS);
  };

  const toneClass =
    variant === 'amber'
      ? 'bg-amber-50 border-amber-200 text-amber-900'
      : 'bg-red-50 border-red-200 text-red-700';

  const closeBtnTone =
    variant === 'amber'
      ? 'text-amber-700 hover:text-amber-950'
      : 'text-red-500 hover:text-red-800';

  const actionBtnTone =
    variant === 'amber'
      ? 'bg-amber-900 hover:bg-amber-950 text-white'
      : 'bg-red-600 hover:bg-red-700 text-white';

  return (
    <div
      role="alert"
      className={`px-3.5 py-2 rounded-xl border text-xs font-medium flex items-center justify-between gap-2.5 shrink-0 transition-all duration-200 ease-out ${toneClass} ${
        visible ? 'opacity-100 translate-y-0' : 'opacity-0 -translate-y-1'
      } ${className}`}
    >
      <span className="min-w-0 break-words leading-snug">{message}</span>
      <div className="flex items-center gap-1.5 shrink-0">
        {actionLabel && onAction && (
          <button
            type="button"
            onClick={onAction}
            className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-all duration-150 active:scale-95 cursor-pointer ${actionBtnTone}`}
          >
            {actionLabel}
          </button>
        )}
        <button
          type="button"
          onClick={handleCloseClick}
          aria-label="Dismiss error"
          className={`p-1 cursor-pointer shrink-0 transition-colors ${closeBtnTone}`}
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}
