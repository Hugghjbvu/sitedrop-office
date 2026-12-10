import type { FileTransfer } from '../types';
import { isTextOnlyTransfer, isVoiceOnlyTransfer } from './validation';
import { formatVoiceDuration } from './voiceNote';

const PC_ALERTS_STORAGE_KEY = 'sitedrop_pc_alerts_enabled';

let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;
  if (!sharedAudioCtx) {
    sharedAudioCtx = new AudioCtx();
  }
  return sharedAudioCtx;
}

/**
 * Unlocks/resumes the shared Web Audio context on user gesture so incoming
 * chimes play reliably when files arrive later.
 */
export function unlockAlertAudio(): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  if (ctx.state === 'suspended') {
    void ctx.resume().catch(() => {
      // Ignore autoplay errors until next user gesture
    });
  }
}

export function loadPcAlertsEnabled(): boolean {
  try {
    const saved = localStorage.getItem(PC_ALERTS_STORAGE_KEY);
    if (saved === 'false') return false;
    return true;
  } catch {
    return true;
  }
}

export function savePcAlertsEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(PC_ALERTS_STORAGE_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage quota / private mode errors
  }
}

/**
 * Returns true if the transfer's note or task tag marks it as Urgent.
 */
export function isUrgentTransfer(
  transfer: Pick<FileTransfer, 'note' | 'taskTag'>
): boolean {
  const note = (transfer.note || '').toLowerCase();
  const tag = (transfer.taskTag || '').toLowerCase();
  return note.includes('urgent') || tag.includes('urgent');
}

function scheduleTone(
  ctx: AudioContext,
  freq: number,
  startTime: number,
  duration: number,
  peakGain: number,
  type: OscillatorType = 'sine'
): void {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();

  osc.type = type;
  osc.frequency.setValueAtTime(freq, startTime);

  gain.gain.setValueAtTime(0.0001, startTime);
  gain.gain.linearRampToValueAtTime(peakGain, startTime + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

  osc.connect(gain);
  gain.connect(ctx.destination);

  osc.start(startTime);
  osc.stop(startTime + duration + 0.02);
}

/**
 * Synthesizes a crisp, pleasant notification chime via Web Audio API (no external audio files).
 * Urgent alerts play a slightly louder, attention-grabbing double-chime.
 */
export function playNotificationChime(urgent = false): void {
  const ctx = getAudioContext();
  if (!ctx) return;

  const trigger = () => {
    const now = ctx.currentTime + 0.01;
    if (urgent) {
      // Louder crisp double-chime (G5 -> C6, pause, G5 -> C6)
      scheduleTone(ctx, 783.99, now, 0.16, 0.24, 'triangle');
      scheduleTone(ctx, 1046.5, now + 0.09, 0.24, 0.28, 'sine');
      scheduleTone(ctx, 783.99, now + 0.34, 0.16, 0.24, 'triangle');
      scheduleTone(ctx, 1046.5, now + 0.43, 0.32, 0.3, 'sine');
    } else {
      // Pleasant crisp two-note office chime (E5 -> A5)
      scheduleTone(ctx, 659.25, now, 0.2, 0.16, 'sine');
      scheduleTone(ctx, 880.0, now + 0.1, 0.34, 0.18, 'sine');
    }
  };

  if (ctx.state === 'suspended') {
    void ctx
      .resume()
      .then(trigger)
      .catch(() => {
        // Blocked until user interacts with page
      });
  } else {
    trigger();
  }
}

export type DesktopNotificationPermission = NotificationPermission | 'unsupported';

export function getDesktopNotificationPermission(): DesktopNotificationPermission {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  return Notification.permission;
}

export async function requestDesktopNotificationPermission(): Promise<DesktopNotificationPermission> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  if (Notification.permission === 'default') {
    try {
      return await Notification.requestPermission();
    } catch {
      return Notification.permission;
    }
  }
  return Notification.permission;
}

export function showDesktopTransferNotification(
  transfer: FileTransfer,
  urgent: boolean
): void {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (Notification.permission !== 'granted') return;

  const senderLabel = transfer.senderName.trim()
    ? `${transfer.senderName.trim()} (${transfer.senderRole})`
    : transfer.senderRole;

  const isText = isTextOnlyTransfer(transfer);
  const isVoice = isVoiceOnlyTransfer(transfer);
  const prefix = urgent ? `URGENT · ${transfer.taskTag}` : `SiteDrop · ${transfer.taskTag}`;
  const title = `${prefix} — ${senderLabel}`;

  const bodyLines = isVoice
    ? [`Voice Note (${formatVoiceDuration(transfer.voiceNoteDurationSec ?? 0)})`]
    : isText
      ? [transfer.note.trim() || transfer.fileName]
      : [transfer.fileName];
  if (!isText && transfer.note.trim()) {
    bodyLines.push(transfer.note.trim());
  }

  const iconUrl = new URL('./icon-192.png', window.location.href).href;
  const options: NotificationOptions = {
    body: bodyLines.join('\n'),
    icon: iconUrl,
    badge: iconUrl,
    tag: `sitedrop_${transfer.id}`,
    requireInteraction: urgent,
    silent: false,
    data: {
      transferId: transfer.id,
      url: window.location.href,
    },
  };

  const fallbackToWindowNotification = () => {
    try {
      const notification = new Notification(title, options);
      notification.onclick = () => {
        window.focus();
        notification.close();
      };
    } catch {
      // Some browsers restrict constructor Notification when SW-only notifications are enforced
    }
  };

  if ('serviceWorker' in navigator) {
    if (navigator.serviceWorker.controller) {
      void navigator.serviceWorker.ready
        .then((reg) => {
          if (typeof reg.showNotification === 'function') {
            return reg.showNotification(title, options);
          }
          fallbackToWindowNotification();
        })
        .catch(() => {
          fallbackToWindowNotification();
        });
      return;
    }

    if (typeof navigator.serviceWorker.getRegistration === 'function') {
      void navigator.serviceWorker
        .getRegistration()
        .then((reg) => {
          if (reg && reg.active && typeof reg.showNotification === 'function') {
            return navigator.serviceWorker.ready.then((readyReg) =>
              readyReg.showNotification(title, options)
            );
          }
          fallbackToWindowNotification();
        })
        .catch(() => {
          fallbackToWindowNotification();
        });
      return;
    }
  }

  fallbackToWindowNotification();
}

export function notifyIncomingTransfer(transfer: FileTransfer): void {
  const urgent = isUrgentTransfer(transfer);
  playNotificationChime(urgent);
  showDesktopTransferNotification(transfer, urgent);
}
