import { type UserProfile } from '../types';
import { isValidUid, sanitizeSenderAvatar, sanitizeSenderName, sanitizeSenderRole } from './validation';

const ROLE_KEY = 'sitedrop_sender_role';
const NAME_KEY = 'sitedrop_sender_name';
const AVATAR_KEY = 'sitedrop_sender_avatar';
const BOUND_UID_KEY = 'sitedrop_bound_profile_uid';

function uidKey(base: string, uid?: string): string {
  return uid && isValidUid(uid) ? `${base}__${uid}` : base;
}

export function loadUserProfile(uid?: string): UserProfile {
  try {
    // Prefer UID-scoped profile when available; fall back to legacy local profile ONLY for initial account binding
    const scopedName = uid ? localStorage.getItem(uidKey(NAME_KEY, uid)) : null;
    const scopedRole = uid ? localStorage.getItem(uidKey(ROLE_KEY, uid)) : null;
    const scopedAvatar = uid ? localStorage.getItem(uidKey(AVATAR_KEY, uid)) : null;

    if (scopedName !== null || scopedRole !== null || scopedAvatar !== null) {
      return {
        uid,
        role: sanitizeSenderRole(scopedRole),
        name: sanitizeSenderName(scopedName || ''),
        avatar: sanitizeSenderAvatar(scopedAvatar || ''),
      };
    }

    // Check if the legacy un-scoped local profile is already bound to a DIFFERENT UID
    const boundUid = localStorage.getItem(BOUND_UID_KEY);
    if (uid && boundUid && boundUid !== uid) {
      return { uid, role: 'Office Staff', name: '', avatar: '' };
    }

    const rawRole = localStorage.getItem(ROLE_KEY);
    const rawName = localStorage.getItem(NAME_KEY) || '';
    const rawAvatar = localStorage.getItem(AVATAR_KEY) || '';

    return {
      uid,
      role: sanitizeSenderRole(rawRole),
      name: sanitizeSenderName(rawName),
      avatar: sanitizeSenderAvatar(rawAvatar),
    };
  } catch {
    return { uid, role: 'Office Staff', name: '', avatar: '' };
  }
}

export function hasCompletedProfileSetup(uid?: string): boolean {
  try {
    if (uid && isValidUid(uid)) {
      const scopedName = localStorage.getItem(uidKey(NAME_KEY, uid));
      if (scopedName && scopedName.trim().length > 0) return true;
      const boundUid = localStorage.getItem(BOUND_UID_KEY);
      if (boundUid && boundUid !== uid) return false;
    }
    const rawName = localStorage.getItem(NAME_KEY) || '';
    return rawName.trim().length > 0;
  } catch {
    return false;
  }
}

export function saveUserProfile(profile: UserProfile, uid?: string): UserProfile {
  const effectiveUid = uid || profile.uid;
  const clean: UserProfile = {
    uid: effectiveUid,
    role: sanitizeSenderRole(profile.role),
    name: sanitizeSenderName(profile.name),
    avatar: sanitizeSenderAvatar(profile.avatar),
  };

  try {
    if (effectiveUid && isValidUid(effectiveUid)) {
      localStorage.setItem(uidKey(ROLE_KEY, effectiveUid), clean.role);
      localStorage.setItem(uidKey(NAME_KEY, effectiveUid), clean.name);
      if (clean.avatar) {
        localStorage.setItem(uidKey(AVATAR_KEY, effectiveUid), clean.avatar);
      } else {
        localStorage.removeItem(uidKey(AVATAR_KEY, effectiveUid));
      }
      // Bind legacy local keys to the first authenticated UID on this device
      if (!localStorage.getItem(BOUND_UID_KEY)) {
        localStorage.setItem(BOUND_UID_KEY, effectiveUid);
      }
    } else {
      localStorage.setItem(ROLE_KEY, clean.role);
      localStorage.setItem(NAME_KEY, clean.name);
      if (clean.avatar) {
        localStorage.setItem(AVATAR_KEY, clean.avatar);
      } else {
        localStorage.removeItem(AVATAR_KEY);
      }
    }
  } catch {
    // Ignore storage quota errors
  }

  return clean;
}

/**
 * Clears locally cached profile data on logout/account switch so a subsequent
 * account on the same device never sees the previous user's cached name/photo/role.
 * Does NOT delete the user's cloud profile in Firestore `staff_profiles/{uid}`.
 */
export function clearUserProfileCache(uid?: string): void {
  if (typeof localStorage === 'undefined') return;
  try {
    if (uid && isValidUid(uid)) {
      localStorage.removeItem(uidKey(ROLE_KEY, uid));
      localStorage.removeItem(uidKey(NAME_KEY, uid));
      localStorage.removeItem(uidKey(AVATAR_KEY, uid));
      if (localStorage.getItem(BOUND_UID_KEY) === uid) {
        localStorage.removeItem(BOUND_UID_KEY);
      }
    }
    // Always clear legacy un-scoped keys so a new account never inherits stale local values
    localStorage.removeItem(ROLE_KEY);
    localStorage.removeItem(NAME_KEY);
    localStorage.removeItem(AVATAR_KEY);
    localStorage.removeItem(BOUND_UID_KEY);
  } catch {
    // Ignore storage errors
  }
}
