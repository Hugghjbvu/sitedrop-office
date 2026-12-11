import type { UserProfile } from '../types';
import { sanitizeSenderAvatar, sanitizeSenderName, sanitizeSenderRole } from './validation';

export const SENDER_ROLE_STORAGE_KEY = 'sitedrop_sender_role';
const SENDER_NAME_STORAGE_KEY = 'sitedrop_sender_name';
const SENDER_AVATAR_STORAGE_KEY = 'sitedrop_sender_avatar';
const PROFILE_SETUP_DONE_KEY = 'sitedrop_profile_setup_done';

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

export function hasCompletedProfileSetup(): boolean {
  if (typeof window === 'undefined') return true;
  if (readKey(PROFILE_SETUP_DONE_KEY) === '1') return true;
  return readKey(SENDER_NAME_STORAGE_KEY).trim().length > 0;
}

export function loadUserProfile(): UserProfile {
  const rawRole = readKey(SENDER_ROLE_STORAGE_KEY);
  const role = rawRole ? sanitizeSenderRole(rawRole) : 'Office Staff';
  const name = sanitizeSenderName(readKey(SENDER_NAME_STORAGE_KEY));
  const avatar = sanitizeSenderAvatar(readKey(SENDER_AVATAR_STORAGE_KEY));
  return { role, name, avatar };
}

export function saveUserProfile(profile: UserProfile): UserProfile {
  const clean: UserProfile = {
    role: sanitizeSenderRole(profile.role),
    name: sanitizeSenderName(profile.name),
    avatar: sanitizeSenderAvatar(profile.avatar),
  };
  writeKey(SENDER_ROLE_STORAGE_KEY, clean.role);
  writeKey(SENDER_NAME_STORAGE_KEY, clean.name);
  writeKey(SENDER_AVATAR_STORAGE_KEY, clean.avatar);
  writeKey(PROFILE_SETUP_DONE_KEY, '1');
  return clean;
}
