import { useEffect, useRef, useState } from 'react';

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Keeps an overlay, menu, sheet, or dialog mounted while its exit animation plays.
 * - When `open` becomes true: mounts immediately with `closing: false` so enter keyframes run.
 * - When `open` becomes false: sets `closing: true`, waits `exitDurationMs`, then unmounts.
 */
export function useAnimatedMount(
  open: boolean,
  exitDurationMs = 180
): { mounted: boolean; closing: boolean } {
  const [mounted, setMounted] = useState(open);
  const [closing, setClosing] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }

    if (open) {
      setMounted(true);
      setClosing(false);
      return;
    }

    if (!mounted) {
      setClosing(false);
      return;
    }

    if (prefersReducedMotion() || exitDurationMs <= 0) {
      setClosing(false);
      setMounted(false);
      return;
    }

    setClosing(true);
    timerRef.current = window.setTimeout(() => {
      setMounted(false);
      setClosing(false);
      timerRef.current = null;
    }, exitDurationMs);

    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [open, mounted, exitDurationMs]);

  return { mounted, closing };
}

/**
 * Retains the last non-null value while a modal/lightbox plays its exit animation,
 * preventing content from flashing empty before fading/zooming out.
 */
export function useAnimatedValue<T>(
  value: T | null,
  exitDurationMs = 180
): { renderedValue: T | null; closing: boolean } {
  const [cachedValue, setCachedValue] = useState<T | null>(value);
  const { mounted, closing } = useAnimatedMount(value !== null, exitDurationMs);

  useEffect(() => {
    if (value !== null) {
      setCachedValue(value);
    }
  }, [value]);

  useEffect(() => {
    if (!mounted && value === null) {
      setCachedValue(null);
    }
  }, [mounted, value]);

  return {
    renderedValue: mounted ? (value ?? cachedValue) : null,
    closing,
  };
}
