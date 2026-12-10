import {
  forwardRef,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  type ChangeEvent,
  type KeyboardEvent,
} from 'react';

interface AutoGrowTextareaProps {
  value: string;
  onChange: (nextValue: string) => void;
  onEnterSubmit: () => void;
  disabled?: boolean;
  maxLength?: number;
  placeholder?: string;
  ariaLabel?: string;
  className?: string;
}

const MAX_HEIGHT_PX = 120;

/**
 * WhatsApp-style auto-resizing multi-line chat textarea.
 * Starts at 1 line, grows smoothly up to ~5 lines (120px), then scrolls vertically.
 * On desktop: Enter submits, Shift+Enter inserts a new line.
 * Uses 16px font on mobile so mobile browsers never auto-zoom when typing.
 */
export const AutoGrowTextarea = forwardRef<HTMLTextAreaElement, AutoGrowTextareaProps>(
  function AutoGrowTextarea(
    {
      value,
      onChange,
      onEnterSubmit,
      disabled = false,
      maxLength,
      placeholder = 'Type a message...',
      ariaLabel = 'Type a message',
      className = '',
    },
    forwardedRef
  ) {
    const innerRef = useRef<HTMLTextAreaElement | null>(null);

    useImperativeHandle(forwardedRef, () => innerRef.current as HTMLTextAreaElement);

    useLayoutEffect(() => {
      const el = innerRef.current;
      if (!el) return;

      if (!value) {
        el.style.height = 'auto';
        el.style.overflowY = 'hidden';
        return;
      }

      el.style.height = 'auto';
      const nextHeight = Math.min(el.scrollHeight, MAX_HEIGHT_PX);
      el.style.height = `${nextHeight}px`;
      el.style.overflowY = el.scrollHeight > MAX_HEIGHT_PX ? 'auto' : 'hidden';
    }, [value]);

    const handleChange = (e: ChangeEvent<HTMLTextAreaElement>) => {
      onChange(e.target.value);
    };

    const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;

      const isDesktop =
        typeof window !== 'undefined' &&
        (window.matchMedia('(pointer: fine)').matches || window.innerWidth >= 768);

      if (isDesktop) {
        e.preventDefault();
        onEnterSubmit();
      }
    };

    return (
      <textarea
        ref={innerRef}
        rows={1}
        value={value}
        disabled={disabled}
        maxLength={maxLength}
        placeholder={placeholder}
        aria-label={ariaLabel}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
        className={`flex-1 w-full min-w-0 bg-transparent text-[16px] leading-[22px] py-2 px-1.5 min-h-[38px] max-h-[120px] resize-none outline-none block my-auto text-slate-900 placeholder:text-slate-400 disabled:opacity-50 break-words ${className}`}
      />
    );
  }
);
