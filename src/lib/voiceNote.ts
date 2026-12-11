import { BLUEPRINT_LIMITS, type VoiceNoteAttachment } from '../types';

const PREFERRED_AUDIO_MIMES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4',
  'audio/ogg;codecs=opus',
] as const;

export function isVoiceRecordingSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof MediaRecorder !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices?.getUserMedia)
  );
}

export function pickSupportedAudioMime(): string {
  if (typeof MediaRecorder === 'undefined') return 'audio/webm';
  for (const mime of PREFERRED_AUDIO_MIMES) {
    if (typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(mime)) {
      return mime;
    }
  }
  return '';
}

export function normalizeAudioMime(rawMime: string): string {
  const base = (rawMime || 'audio/webm').split(';')[0].trim().toLowerCase();
  if (base === 'audio/mp4' || base === 'audio/x-m4a' || base === 'audio/aac') return 'audio/mp4';
  if (base === 'audio/ogg') return 'audio/ogg';
  return 'audio/webm';
}

export function getAudioExtForMime(mime: string): 'webm' | 'm4a' | 'ogg' {
  const normalized = normalizeAudioMime(mime);
  if (normalized === 'audio/mp4') return 'm4a';
  if (normalized === 'audio/ogg') return 'ogg';
  return 'webm';
}

export function formatVoiceDuration(seconds: number): string {
  const clamped = Math.max(0, Math.round(seconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

async function blobToBase64(blob: Blob): Promise<string> {
  const buffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function base64AudioToBlob(base64: string, mimeType: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: normalizeAudioMime(mimeType) });
}

export interface ActiveVoiceRecorder {
  stop: () => Promise<VoiceNoteAttachment | null>;
  cancel: () => void;
}

/**
 * Starts recording a lightweight speech voice note (max 30 seconds, ~24 kbps).
 */
export async function startVoiceNoteRecording(options: {
  onTick: (elapsedSec: number) => void;
  onAutoComplete: (attachment: VoiceNoteAttachment | null, errorMsg?: string) => void;
}): Promise<ActiveVoiceRecorder> {
  if (!isVoiceRecordingSupported()) {
    throw new Error('Voice recording is not supported in this browser.');
  }

  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
  } catch {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  }

  const chosenMime = pickSupportedAudioMime();
  const recorderOptions: MediaRecorderOptions = {
    audioBitsPerSecond: 24_000,
    ...(chosenMime ? { mimeType: chosenMime } : {}),
  };

  let recorder: MediaRecorder;
  try {
    recorder = new MediaRecorder(stream, recorderOptions);
  } catch {
    recorder = new MediaRecorder(stream);
  }

  const chunks: Blob[] = [];
  const startedAt = Date.now();
  let cancelled = false;
  let finished = false;
  let tickTimer: number | null = null;
  let maxTimer: number | null = null;
  let resolveStop: ((attachment: VoiceNoteAttachment | null) => void) | null = null;

  const stopTracks = () => {
    if (tickTimer !== null) {
      window.clearInterval(tickTimer);
      tickTimer = null;
    }
    if (maxTimer !== null) {
      window.clearTimeout(maxTimer);
      maxTimer = null;
    }
    for (const track of stream.getTracks()) {
      track.stop();
    }
  };

  recorder.ondataavailable = (evt) => {
    if (evt.data && evt.data.size > 0) {
      chunks.push(evt.data);
    }
  };

  recorder.onstop = () => {
    stopTracks();
    if (finished) return;
    finished = true;

    if (cancelled || chunks.length === 0) {
      resolveStop?.(null);
      return;
    }

    const durationSec = Math.max(
      1,
      Math.min(
        BLUEPRINT_LIMITS.VOICE_NOTE_MAX_DURATION_SEC,
        Math.round((Date.now() - startedAt) / 1000)
      )
    );
    const mimeType = normalizeAudioMime(recorder.mimeType || chosenMime || 'audio/webm');
    const blob = new Blob(chunks, { type: mimeType });

    void blobToBase64(blob)
      .then((base64) => {
        if (base64.length > BLUEPRINT_LIMITS.VOICE_NOTE_MAX_BASE64_LENGTH) {
          const msg = 'Voice note was too large. Try keeping it under 30 seconds.';
          if (resolveStop) {
            resolveStop(null);
          } else {
            options.onAutoComplete(null, msg);
          }
          return;
        }
        const attachment: VoiceNoteAttachment = {
          data: base64,
          mimeType,
          durationSec,
        };
        if (resolveStop) {
          resolveStop(attachment);
        } else {
          options.onAutoComplete(attachment);
        }
      })
      .catch(() => {
        if (resolveStop) {
          resolveStop(null);
        } else {
          options.onAutoComplete(null, 'Could not process recorded audio.');
        }
      });
  };

  try {
    recorder.start(250);
  } catch {
    try {
      recorder.start();
    } catch (startErr) {
      stopTracks();
      throw startErr;
    }
  }
  options.onTick(0);

  tickTimer = window.setInterval(() => {
    const elapsed = Math.min(
      BLUEPRINT_LIMITS.VOICE_NOTE_MAX_DURATION_SEC,
      Math.floor((Date.now() - startedAt) / 1000)
    );
    options.onTick(elapsed);
  }, 250);

  maxTimer = window.setTimeout(() => {
    if (recorder.state !== 'inactive') {
      recorder.stop();
    }
  }, BLUEPRINT_LIMITS.VOICE_NOTE_MAX_DURATION_SEC * 1000);

  return {
    stop() {
      if (finished || recorder.state === 'inactive') {
        stopTracks();
        return Promise.resolve(null);
      }
      return new Promise<VoiceNoteAttachment | null>((resolve) => {
        resolveStop = resolve;
        recorder.stop();
      });
    },
    cancel() {
      cancelled = true;
      stopTracks();
      if (recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch {
          // Ignore stop errors on cancel
        }
      }
      resolveStop?.(null);
    },
  };
}
