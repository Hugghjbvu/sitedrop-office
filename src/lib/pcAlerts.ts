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
  // Windows Toast Notifications reject/drop data: URIs silently; only allow https:// or same-origin icon
  if (avatar.startsWith('https://')) {
    return avatar;
  }
  return fallbackUrl;
}

function buildNotificationTitle(
  senderName: string,
  department: string,
  urgent: boolean
): string {
  const cleanName = senderName.trim();
  const cleanDept = department.trim();

  if (urgent) {
    return `URGENT · ${cleanName || cleanDept || 'Site Drop'}`;
  }

  if (cleanName) {
    if (cleanDept && cleanDept !== 'Office PC' && cleanDept.toLowerCase() !== cleanName.toLowerCase()) {
      return `${cleanName} (${cleanDept})`;
    }
    return cleanName;
  }

  return cleanDept || 'Site Drop';
}

function buildNotificationBody(transfer: FileTransfer, urgent: boolean): string {
  const isVoice = isVoiceOnlyTransfer(transfer);
  const isText = isTextOnlyTransfer(transfer);

  if (isVoice) {
    const durSec = transfer.voiceNoteDurationSec ?? 0;
    const voiceLabel = durSec > 0 ? `Voice note (${formatVoiceDuration(durSec)})` : 'Voice note';
    const notePreview = cleanNotificationNote(transfer.note, urgent);
    return notePreview ? truncateLine(`${voiceLabel} — ${notePreview}`) : voiceLabel;
  }

  if (isText) {
    const textPreview =
      cleanNotificationNote(transfer.note, urgent) ||
      transfer.note.trim() ||
      transfer.fileName;
    return truncateLine(textPreview);
  }

  return truncateLine(transfer.fileName);
}

async function dispatchNativeNotification(
  title: string,
  body: string,
  tag: string,
  iconUrl: string,
  defaultIconUrl: string,
  urgent: boolean,
  messageId: string
): Promise<void> {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (Notification.permission !== 'granted') return;

  const url = window.location.href;

  // 1. ALWAYS try window `new Notification(...)` FIRST (works natively in Electron .exe & Desktop Chrome/Edge)
  try {
    const notification = new Notification(title, {
      body,
      icon: iconUrl,
      tag,
      silent: false,
    });
    notification.onclick = () => {
      window.focus();
      notification.close();
    };
    return;
  } catch {
    // Fall through to Service Worker registration.showNotification (e.g. Android Chrome)
  }

  // 2. Fallback to Service Worker `registration.showNotification` only if `new Notification` threw
  if ('serviceWorker' in navigator) {
    const buildSwOptions = (icon: string): NotificationOptions & { renotify?: boolean } => ({
      body,
      icon,
      badge: defaultIconUrl,
      tag,
      renotify: true,
      requireInteraction: urgent,
      silent: false,
      data: {
        transferId: messageId,
        url,
      },
    });

    try {
      let reg: ServiceWorkerRegistration | undefined;
      if (typeof navigator.serviceWorker.getRegistration === 'function') {
        reg = await navigator.serviceWorker.getRegistration();
      }
      if (!reg && navigator.serviceWorker.controller) {
        reg = await navigator.serviceWorker.ready;
      }

      if (reg && reg.active && typeof reg.showNotification === 'function') {
        try {
          await reg.showNotification(title, buildSwOptions(iconUrl));
        } catch {
          if (iconUrl !== defaultIconUrl) {
            await reg.showNotification(title, buildSwOptions(defaultIconUrl));
          }
        }
      }
    } catch {
      // Ignore if neither notification path is permitted
    }
  }
}

export function showDesktopTransferNotification(
  transfer: FileTransfer,
  urgent: boolean
): void {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (Notification.permission !== 'granted') return;

  const title = buildNotificationTitle(transfer.senderName, transfer.senderRole, urgent);
  const body = buildNotificationBody(transfer, urgent);
  const tag = `sitedrop-${transfer.id}`;

  const defaultIconUrl = new URL('./icon-192.png', window.location.href).href;
  const preferredIconUrl = resolveNotificationIcon(transfer.senderAvatar, defaultIconUrl);

  void dispatchNativeNotification(
    title,
    body,
    tag,
    preferredIconUrl,
    defaultIconUrl,
    urgent,
    transfer.id
  );
}

export interface NotifyIncomingOptions {
  /** Skip browser/SW OS notification when Electron main process already displayed a native LAN toast. */
  skipOsNotification?: boolean;
  /** Coalesce non-urgent chimes during rapid multi-file LAN bursts (urgent double-chimes always play). */
  coalesceChime?: boolean;
}

const NON_URGENT_CHIME_COOLDOWN_MS = 900;
let lastNonUrgentChimeMs = 0;

function playChimeRespectingBurst(urgent: boolean, coalesceChime = false): void {
  if (urgent || !coalesceChime) {
    playNotificationChime(urgent);
    if (!urgent) lastNonUrgentChimeMs = Date.now();
    return;
  }
  const now = Date.now();
  if (now - lastNonUrgentChimeMs < NON_URGENT_CHIME_COOLDOWN_MS) {
    return;
  }
  lastNonUrgentChimeMs = now;
  playNotificationChime(false);
}

export function notifyIncomingTransfer(
  transfer: FileTransfer,
  options?: NotifyIncomingOptions
): void {
  const urgent = isUrgentTransfer(transfer);
  playChimeRespectingBurst(urgent, Boolean(options?.coalesceChime));
  if (!options?.skipOsNotification) {
    showDesktopTransferNotification(transfer, urgent);
  }
}

export function notifyIncomingPcMessage(
  message: PcDirectMessage,
  options?: NotifyIncomingOptions
): void {
  const urgent = (message.note || '').toLowerCase().includes('urgent');
  playChimeRespectingBurst(urgent, Boolean(options?.coalesceChime));
  if (options?.skipOsNotification) return;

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
