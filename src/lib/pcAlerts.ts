import type { FileTransfer, PcDirectMessage } from '../types';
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

function cleanNotificationNote(rawNote: string, stripUrgentPrefix: boolean): string {
  const singleLine = rawNote.trim().replace(/\s+/g, ' ');
  if (!singleLine) return '';
  if (!stripUrgentPrefix) return singleLine;
  if (/^urgent$/i.test(singleLine)) return '';
  return singleLine.replace(/^urgent\s*[·:\-–—]?\s*/i, '').trim();
}

function truncateLine(text: string, maxLen = 110): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen - 1).trimEnd()}…`;
}

function resolveNotificationIcon(senderAvatar: string | undefined, fallbackUrl: string): string {
  const avatar = (senderAvatar || '').trim();
  if (avatar.startsWith('data:image/') || avatar.startsWith('https://')) {
    return avatar;
  }
  return fallbackUrl;
}

export function showDesktopTransferNotification(
  transfer: FileTransfer,
  urgent: boolean
): void {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (Notification.permission !== 'granted') return;

  const senderName = transfer.senderName.trim();
  const department = transfer.senderRole.trim();

  // Clean WhatsApp-style Title: "<SenderName> · <Department>" or "URGENT · <SenderName>"
  const title = urgent
    ? `URGENT · ${senderName || department}`
    : senderName
      ? `${senderName} · ${department}`
      : department;

  // Clean 1-line Body summary without repeating "Note: Urgent"
  const isText = isTextOnlyTransfer(transfer);
  const isVoice = isVoiceOnlyTransfer(transfer);
  let body: string;

  if (isVoice) {
    const durSec = transfer.voiceNoteDurationSec ?? 0;
    const voiceLabel = durSec > 0 ? `Voice Note (${formatVoiceDuration(durSec)})` : 'Voice Note';
    const notePreview = cleanNotificationNote(transfer.note, urgent);
    body = notePreview ? truncateLine(`${voiceLabel} — ${notePreview}`) : voiceLabel;
  } else if (isText) {
    const textPreview =
      cleanNotificationNote(transfer.note, urgent) || transfer.note.trim() || transfer.fileName;
    body = truncateLine(textPreview);
  } else {
    body = truncateLine(`${transfer.taskTag} — ${transfer.fileName}`);
  }

  const defaultIconUrl = new URL('./icon-192.png', window.location.href).href;
  const preferredIconUrl = resolveNotificationIcon(transfer.senderAvatar, defaultIconUrl);

  const buildOptions = (iconUrl: string): NotificationOptions & { renotify?: boolean } => ({
    body,
    icon: iconUrl,
    badge: defaultIconUrl,
    tag: transfer.id,
    renotify: true,
    requireInteraction: urgent,
    silent: false,
    data: {
      transferId: transfer.id,
      url: window.location.href,
    },
  });

  const preferredOptions = buildOptions(preferredIconUrl);

  const fallbackToWindowNotification = (opts: NotificationOptions = preferredOptions) => {
    try {
      const notification = new Notification(title, opts);
      notification.onclick = () => {
        window.focus();
        notification.close();
      };
    } catch {
      if (opts.icon !== defaultIconUrl) {
        try {
          const notification = new Notification(title, buildOptions(defaultIconUrl));
          notification.onclick = () => {
            window.focus();
            notification.close();
          };
        } catch {
          // Ignore if browser restricts window Notification constructor
        }
      }
    }
  };

  const showViaRegistration = (reg: ServiceWorkerRegistration) => {
    if (typeof reg.showNotification !== 'function') {
      fallbackToWindowNotification();
      return;
    }
    return reg.showNotification(title, preferredOptions).catch(() => {
      if (preferredIconUrl !== defaultIconUrl) {
        return reg
          .showNotification(title, buildOptions(defaultIconUrl))
          .catch(() => fallbackToWindowNotification(buildOptions(defaultIconUrl)));
      }
      fallbackToWindowNotification();
    });
  };

  if ('serviceWorker' in navigator) {
    if (navigator.serviceWorker.controller) {
      void navigator.serviceWorker.ready
        .then((reg) => showViaRegistration(reg))
        .catch(() => fallbackToWindowNotification());
      return;
    }

    if (typeof navigator.serviceWorker.getRegistration === 'function') {
      void navigator.serviceWorker
        .getRegistration()
        .then((reg) => {
          if (reg && reg.active && typeof reg.showNotification === 'function') {
            return navigator.serviceWorker.ready.then((readyReg) => showViaRegistration(readyReg));
          }
          fallbackToWindowNotification();
        })
        .catch(() => fallbackToWindowNotification());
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

export function notifyIncomingPcMessage(message: PcDirectMessage): void {
  const urgent = (message.note || '').toLowerCase().includes('urgent');
  playNotificationChime(urgent);

  const synthetic: FileTransfer = {
    id: message.id,
    officeId: message.officeId,
    senderRole: 'Office PC',
    senderName: message.fromPc,
    fileName: message.fileName,
    fileExt: message.fileExt,
    mimeType: message.mimeType,
    fileSize: message.fileSize,
    chunkCount: 0,
    fileUrl: message.fileUrl,
    storagePath: message.storagePath,
    taskTag: 'Save',
    note: message.note,
    status: 'pending',
    targetPc: message.toPc,
    transferMode: message.transferMode,
    voiceNoteData: message.voiceNoteData,
    voiceNoteMimeType: message.voiceNoteMimeType,
    voiceNoteDurationSec: message.voiceNoteDurationSec,
    createdAt: message.createdAt,
    updatedAt: message.updatedAt,
  };

  showDesktopTransferNotification(synthetic, urgent);
}
