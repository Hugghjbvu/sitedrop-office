import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
} from 'react';
import {
  isVoiceRecordingSupported,
  startVoiceNoteRecording,
  type ActiveVoiceRecorder,
} from '../lib/voiceNote';
import type { VoiceNoteAttachment } from '../types';

const MIN_HOLD_DURATION_MS = 500;
const SLIDE_CANCEL_THRESHOLD_PX = 70;
const SLIDE_LOCK_THRESHOLD_PX = 60;
const HOLD_HINT_DURATION_MS = 1800;

interface UseHoldToRecordVoiceOptions {
  disabled?: boolean;
  onSendVoiceNote: (attachment: VoiceNoteAttachment) => Promise<void> | void;
  onError?: (message: string) => void;
}

export interface HoldToRecordVoiceState {
  voiceSupported: boolean;
  isRecording: boolean;
  isLocked: boolean;
  recordingSec: number;
  dragLeftPx: number;
  dragUpPx: number;
  hintText: string | null;
  cancelLockedRecording: () => void;
  sendLockedRecording: () => void;
  micButtonHandlers: {
    onPointerDown: (e: PointerEvent<HTMLButtonElement>) => void;
    onPointerMove: (e: PointerEvent<HTMLButtonElement>) => void;
    onPointerUp: (e: PointerEvent<HTMLButtonElement>) => void;
    onPointerCancel: (e: PointerEvent<HTMLButtonElement>) => void;
    onContextMenu: (e: MouseEvent<HTMLButtonElement>) => void;
  };
}

export function useHoldToRecordVoice({
  disabled = false,
  onSendVoiceNote,
  onError,
}: UseHoldToRecordVoiceOptions): HoldToRecordVoiceState {
  const voiceSupported = useMemo(() => isVoiceRecordingSupported(), []);

  const [isRecording, setIsRecording] = useState(false);
  const [isLocked, setIsLocked] = useState(false);
  const [recordingSec, setRecordingSec] = useState(0);
  const [dragLeftPx, setDragLeftPx] = useState(0);
  const [dragUpPx, setDragUpPx] = useState(0);
  const [hintText, setHintText] = useState<string | null>(null);

  const recorderRef = useRef<ActiveVoiceRecorder | null>(null);
  const gestureIdRef = useRef(0);
  const isHoldingRef = useRef(false);
  const isLockedRef = useRef(false);
  const activePointerIdRef = useRef<number | null>(null);
  const startXRef = useRef(0);
  const startYRef = useRef(0);
  const pressStartMsRef = useRef(0);
  const hintTimerRef = useRef<number | null>(null);

  const onSendRef = useRef(onSendVoiceNote);
  const onErrorRef = useRef(onError);

  useEffect(() => {
    onSendRef.current = onSendVoiceNote;
  }, [onSendVoiceNote]);

  useEffect(() => {
    onErrorRef.current = onError;
  }, [onError]);

  const showBriefHint = useCallback((text: string) => {
    setHintText(text);
    if (hintTimerRef.current !== null) {
      window.clearTimeout(hintTimerRef.current);
    }
    hintTimerRef.current = window.setTimeout(() => {
      hintTimerRef.current = null;
      setHintText(null);
    }, HOLD_HINT_DURATION_MS);
  }, []);

  const abortRecording = useCallback(() => {
    gestureIdRef.current += 1;
    isHoldingRef.current = false;
    isLockedRef.current = false;
    activePointerIdRef.current = null;

    const active = recorderRef.current;
    recorderRef.current = null;
    if (active) {
      active.cancel();
    }

    setIsRecording(false);
    setIsLocked(false);
    setRecordingSec(0);
    setDragLeftPx(0);
    setDragUpPx(0);
  }, []);

  const sendLockedRecording = useCallback(() => {
    if (!isLockedRef.current) return;

    gestureIdRef.current += 1;
    isHoldingRef.current = false;
    isLockedRef.current = false;
    activePointerIdRef.current = null;

    const active = recorderRef.current;
    recorderRef.current = null;

    setIsRecording(false);
    setIsLocked(false);
    setRecordingSec(0);
    setDragLeftPx(0);
    setDragUpPx(0);

    if (!active) return;

    void active.stop().then((attachment) => {
      if (attachment) {
        void onSendRef.current(attachment);
      }
    });
  }, []);

  useEffect(() => {
    return () => {
      if (hintTimerRef.current !== null) {
        window.clearTimeout(hintTimerRef.current);
      }
      abortRecording();
    };
  }, [abortRecording]);

  const handlePointerDown = useCallback(
    (e: PointerEvent<HTMLButtonElement>) => {
      if (disabled || !voiceSupported || isLockedRef.current) return;
      // Ignore right/middle mouse clicks
      if (e.pointerType === 'mouse' && e.button !== 0) return;

      e.preventDefault();

      // Clear any previous hint
      if (hintTimerRef.current !== null) {
        window.clearTimeout(hintTimerRef.current);
        hintTimerRef.current = null;
      }
      setHintText(null);

      // Capture pointer so horizontal/vertical drags & release are tracked reliably
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Ignore if pointer capture is unavailable
      }

      const gestureId = ++gestureIdRef.current;
      isHoldingRef.current = true;
      isLockedRef.current = false;
      activePointerIdRef.current = e.pointerId;
      startXRef.current = e.clientX;
      startYRef.current = e.clientY;
      pressStartMsRef.current = Date.now();

      setIsRecording(true);
      setIsLocked(false);
      setRecordingSec(0);
      setDragLeftPx(0);
      setDragUpPx(0);

      void startVoiceNoteRecording({
        onTick: (sec) => {
          if (gestureIdRef.current === gestureId && (isHoldingRef.current || isLockedRef.current)) {
            setRecordingSec(sec);
          }
        },
        onAutoComplete: (attachment, errMsg) => {
          if (gestureIdRef.current !== gestureId) return;
          isHoldingRef.current = false;
          isLockedRef.current = false;
          activePointerIdRef.current = null;
          recorderRef.current = null;
          setIsRecording(false);
          setIsLocked(false);
          setRecordingSec(0);
          setDragLeftPx(0);
          setDragUpPx(0);

          if (errMsg) {
            onErrorRef.current?.(errMsg);
            return;
          }
          if (attachment) {
            void onSendRef.current(attachment);
          }
        },
      })
        .then((active) => {
          // If the user released or cancelled while getUserMedia / permission prompt was open,
          // stop all audio tracks immediately so recording never gets stuck.
          if (gestureIdRef.current !== gestureId || (!isHoldingRef.current && !isLockedRef.current)) {
            active.cancel();
            return;
          }
          recorderRef.current = active;
        })
        .catch((err: unknown) => {
          if (gestureIdRef.current !== gestureId) return;
          isHoldingRef.current = false;
          isLockedRef.current = false;
          activePointerIdRef.current = null;
          recorderRef.current = null;
          setIsRecording(false);
          setIsLocked(false);
          setRecordingSec(0);
          setDragLeftPx(0);
          setDragUpPx(0);

          const msg =
            err instanceof DOMException && err.name === 'NotAllowedError'
              ? 'Allow microphone access to record a voice note.'
              : err instanceof Error
                ? err.message
                : 'Could not start voice recording.';
          onErrorRef.current?.(msg);
        });
    },
    [disabled, voiceSupported]
  );

  const handlePointerMove = useCallback(
    (e: PointerEvent<HTMLButtonElement>) => {
      if (!isHoldingRef.current || isLockedRef.current) return;
      if (activePointerIdRef.current !== null && activePointerIdRef.current !== e.pointerId) {
        return;
      }

      const deltaLeft = Math.max(0, startXRef.current - e.clientX);
      const deltaUp = Math.max(0, startYRef.current - e.clientY);

      // Slide UP >= 60px -> switch to hands-free Locked Recording mode
      if (deltaUp >= SLIDE_LOCK_THRESHOLD_PX && deltaUp > deltaLeft) {
        try {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
        } catch {
          // Ignore release errors
        }
        isHoldingRef.current = false;
        isLockedRef.current = true;
        activePointerIdRef.current = null;
        setIsLocked(true);
        setDragLeftPx(0);
        setDragUpPx(0);
        return;
      }

      // Slide LEFT >= 70px -> cancel and discard recording
      if (deltaLeft >= SLIDE_CANCEL_THRESHOLD_PX && deltaLeft >= deltaUp) {
        try {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
        } catch {
          // Ignore release errors
        }
        abortRecording();
        return;
      }

      if (deltaUp > deltaLeft) {
        setDragUpPx(deltaUp);
        setDragLeftPx(0);
      } else {
        setDragLeftPx(deltaLeft);
        setDragUpPx(0);
      }
    },
    [abortRecording]
  );

  const handlePointerUp = useCallback(
    (e: PointerEvent<HTMLButtonElement>) => {
      if (isLockedRef.current) return;
      if (!isHoldingRef.current) return;
      if (activePointerIdRef.current !== null && activePointerIdRef.current !== e.pointerId) {
        return;
      }

      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Ignore release errors
      }

      const heldMs = Date.now() - pressStartMsRef.current;
      const active = recorderRef.current;

      isHoldingRef.current = false;
      activePointerIdRef.current = null;
      recorderRef.current = null;
      setIsRecording(false);
      setRecordingSec(0);
      setDragLeftPx(0);
      setDragUpPx(0);

      // Released before getUserMedia resolved (e.g. brief tap or first-time permission dialog)
      if (!active) {
        gestureIdRef.current += 1;
        if (heldMs < MIN_HOLD_DURATION_MS) {
          showBriefHint('Hold to record');
        }
        return;
      }

      // Brief tap (< 0.5s): discard recording and show subtle hint
      if (heldMs < MIN_HOLD_DURATION_MS) {
        gestureIdRef.current += 1;
        active.cancel();
        showBriefHint('Hold to record');
        return;
      }

      // Valid hold released: stop and auto-send immediately
      void active.stop().then((attachment) => {
        if (attachment) {
          void onSendRef.current(attachment);
        }
      });
    },
    [showBriefHint]
  );

  const handlePointerCancel = useCallback(
    (e: PointerEvent<HTMLButtonElement>) => {
      if (isLockedRef.current) return;
      if (!isHoldingRef.current) return;
      if (activePointerIdRef.current !== null && activePointerIdRef.current !== e.pointerId) {
        return;
      }
      abortRecording();
    },
    [abortRecording]
  );

  const handleContextMenu = useCallback((e: MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
  }, []);

  return {
    voiceSupported,
    isRecording,
    isLocked,
    recordingSec,
    dragLeftPx,
    dragUpPx,
    hintText,
    cancelLockedRecording: abortRecording,
    sendLockedRecording,
    micButtonHandlers: {
      onPointerDown: handlePointerDown,
      onPointerMove: handlePointerMove,
      onPointerUp: handlePointerUp,
      onPointerCancel: handlePointerCancel,
      onContextMenu: handleContextMenu,
    },
  };
}
