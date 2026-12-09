import { BLUEPRINT_LIMITS, type SenderRole, type UserProfile } from '../types';
import { sanitizeSenderAvatar, sanitizeSenderName } from './validation';

export const SENDER_ROLE_STORAGE_KEY = 'sitedrop_sender_role';
export const SENDER_NAME_STORAGE_KEY = 'sitedrop_sender_name';
export const SENDER_AVATAR_STORAGE_KEY = 'sitedrop_sender_avatar';

function readKey(key: string): string {
  try {
    return localStorage.getItem(key) || '';
  } catch {
    return '';
  }
}

function writeKey(key: string, value: string): void {
  try {
    if (value) {
      localStorage.setItem(key, value);
    } else {
      localStorage.removeItem(key);
    }
  } catch {
    // Ignore storage quota or private-mode restrictions
  }
}

export function loadUserProfile(): UserProfile {
  const rawRole = readKey(SENDER_ROLE_STORAGE_KEY);
  const role: SenderRole =
    rawRole === 'CEO' || rawRole === 'Manager' || rawRole === 'Staff' ? rawRole : 'Staff';
  const name = sanitizeSenderName(readKey(SENDER_NAME_STORAGE_KEY));
  const avatar = sanitizeSenderAvatar(readKey(SENDER_AVATAR_STORAGE_KEY));
  return { role, name, avatar };
}

export function saveUserProfile(profile: UserProfile): UserProfile {
  const clean: UserProfile = {
    role: profile.role,
    name: sanitizeSenderName(profile.name),
    avatar: sanitizeSenderAvatar(profile.avatar),
  };
  writeKey(SENDER_ROLE_STORAGE_KEY, clean.role);
  writeKey(SENDER_NAME_STORAGE_KEY, clean.name);
  writeKey(SENDER_AVATAR_STORAGE_KEY, clean.avatar);
  return clean;
}

/**
 * Generates a compact 96x96 center-cropped JPEG data URL strictly for the user's profile avatar
 * (never used on transferred files or photos, which remain 100% uncompressed).
 */
export async function createAvatarDataUrl(file: File): Promise<string> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not read selected image.'));
      el.src = objectUrl;
    });

    const size = 96;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable.');

    const minSide = Math.min(img.naturalWidth || img.width, img.naturalHeight || img.height);
    const sx = ((img.naturalWidth || img.width) - minSide) / 2;
    const sy = ((img.naturalHeight || img.height) - minSide) / 2;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, size, size);
    ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);

    let dataUrl = canvas.toDataURL('image/jpeg', 0.76);
    if (dataUrl.length > BLUEPRINT_LIMITS.SENDER_AVATAR_MAX_LENGTH) {
      dataUrl = canvas.toDataURL('image/jpeg', 0.52);
    }
    return sanitizeSenderAvatar(dataUrl);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
