import {
  collection,
  doc,
  getDoc,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { SHARED_OFFICE_ID, type UserProfile } from '../types';
import { db, handleFirestoreError, OperationType } from './firebase';
import {
  sanitizeSenderAvatar,
  sanitizeSenderName,
  sanitizeSenderRole,
} from './validation';

const STAFF_PROFILES_COLLECTION = 'staff_profiles';
const SYNCED_PROFILE_SIG_KEY = 'sitedrop_synced_staff_profile_sig';

/**
 * Normalizes a staff member's display name for case-insensitive matching
 * across Fast LAN, Direct Wi-Fi, and Cloud transfers.
 */
export function normalizeStaffNameKey(rawName: unknown): string {
  if (typeof rawName !== 'string') return '';
  return sanitizeSenderName(rawName).trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Converts a normalized staff name into a deterministic Firestore document ID
 * that satisfies `^[a-zA-Z0-9_-]+$` (1..128 chars).
 */
export function toStaffProfileDocId(rawName: unknown): string {
  const normalized = normalizeStaffNameKey(rawName);
  if (!normalized) return '';

  const asciiSlug = normalized
    .replace(/\s+/g, '_')
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 100);

  if (asciiSlug.length > 0) {
    return asciiSlug;
  }

  // Deterministic fallback for non-ASCII names
  let hex = '';
  for (let i = 0; i < normalized.length && hex.length < 80; i++) {
    hex += normalized.charCodeAt(i).toString(16);
  }
  return `staff_${hex || 'user'}`.slice(0, 100);
}

function buildSyncSignature(
  docId: string,
  name: string,
  role: string,
  avatar: string
): string {
  return `${docId}|${name}|${role}|${avatar.length}|${avatar.slice(0, 48)}|${avatar.slice(-32)}`;
}

function readSyncedSignature(): string {
  try {
    return localStorage.getItem(SYNCED_PROFILE_SIG_KEY) || '';
  } catch {
    return '';
  }
}

function writeSyncedSignature(sig: string): void {
  try {
    localStorage.setItem(SYNCED_PROFILE_SIG_KEY, sig);
  } catch {
    // Ignore storage quota / private-mode restrictions
  }
}

/**
 * Syncs a staff member's profile photo (`avatarDataUrl` / `avatarUrl`) and role
 * to Firestore `staff_profiles/{profileId}` keyed by normalized staff name.
 * Skips redundant writes when the exact profile is already synced.
 */
export async function syncStaffProfileToFirestore(
  profile: UserProfile,
  options?: { force?: boolean }
): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

  const cleanName = sanitizeSenderName(profile.name).trim();
  if (!cleanName) return;

  const normalizedName = normalizeStaffNameKey(cleanName);
  const docId = toStaffProfileDocId(cleanName);
  if (!docId || !normalizedName) return;

  const cleanRole = sanitizeSenderRole(profile.role);
  const cleanAvatar = sanitizeSenderAvatar(profile.avatar);
  const sig = buildSyncSignature(docId, cleanName, cleanRole, cleanAvatar);

  if (!options?.force && readSyncedSignature() === sig) {
    return;
  }

  const avatarDataUrl = cleanAvatar.startsWith('data:image/') ? cleanAvatar : '';
  const avatarUrl = cleanAvatar.startsWith('https://') ? cleanAvatar : '';
  const path = `${STAFF_PROFILES_COLLECTION}/${docId}`;
  const profileRef = doc(db, STAFF_PROFILES_COLLECTION, docId);

  try {
    const existingSnap = await getDoc(profileRef);
    if (existingSnap.exists()) {
      const data = existingSnap.data();
      const unchanged =
        data.name === cleanName &&
        data.normalizedName === normalizedName &&
        data.role === cleanRole &&
        (typeof data.avatarDataUrl === 'string' ? data.avatarDataUrl : '') === avatarDataUrl &&
        (typeof data.avatarUrl === 'string' ? data.avatarUrl : '') === avatarUrl;

      if (unchanged) {
        writeSyncedSignature(sig);
        return;
      }

      await updateDoc(profileRef, {
        name: cleanName,
        normalizedName,
        role: cleanRole,
        avatarDataUrl,
        avatarUrl,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(profileRef, {
        officeId: SHARED_OFFICE_ID,
        name: cleanName,
        normalizedName,
        role: cleanRole,
        avatarDataUrl,
        avatarUrl,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    writeSyncedSignature(sig);
  } catch (error) {
    try {
      handleFirestoreError(error, OperationType.WRITE, path);
    } catch (wrapped) {
      console.warn('[SiteDrop StaffProfiles] Could not sync staff profile:', wrapped);
    }
  }
}

/**
 * Subscribes in real time to Firestore `staff_profiles` for the shared office.
 * Returns a lookup map keyed by normalized staff name and doc ID -> avatar URL/data URL.
 */
export function subscribeStaffProfiles(
  onChange: (avatarsByKey: Record<string, string>) => void
): () => void {
  const profilesPath = STAFF_PROFILES_COLLECTION;
  const profilesQuery = query(
    collection(db, STAFF_PROFILES_COLLECTION),
    where('officeId', '==', SHARED_OFFICE_ID),
    limit(200)
  );

  return onSnapshot(
    profilesQuery,
    (snapshot) => {
      const map: Record<string, string> = {};
      for (const docSnap of snapshot.docs) {
        const data = docSnap.data();
        const rawAvatar =
          (typeof data.avatarDataUrl === 'string' && data.avatarDataUrl.trim()) ||
          (typeof data.avatarUrl === 'string' && data.avatarUrl.trim()) ||
          '';
        const cleanAvatar = sanitizeSenderAvatar(rawAvatar);
        const normalized = normalizeStaffNameKey(data.normalizedName || data.name);
        const docKey = docSnap.id.trim().toLowerCase();

        if (docKey) {
          map[docKey] = cleanAvatar;
        }
        if (normalized) {
          map[normalized] = cleanAvatar;
          const derivedDocId = toStaffProfileDocId(normalized);
          if (derivedDocId) {
            map[derivedDocId] = cleanAvatar;
          }
        }
      }
      onChange(map);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, profilesPath);
      } catch (wrapped) {
        console.warn('[SiteDrop StaffProfiles] Subscription error:', wrapped);
      }
    }
  );
}

/**
 * Resolves a staff member's latest profile photo from Firestore `staff_profiles`,
 * falling back to any avatar attached to the transfer message (or empty string for initials).
 */
export function resolveStaffAvatar(
  senderName: string,
  staffAvatars: Readonly<Record<string, string>>,
  fallbackAvatar?: string
): string {
  const normalized = normalizeStaffNameKey(senderName);
  if (normalized && Object.prototype.hasOwnProperty.call(staffAvatars, normalized)) {
    return staffAvatars[normalized] || '';
  }
  const docId = toStaffProfileDocId(senderName);
  if (docId && Object.prototype.hasOwnProperty.call(staffAvatars, docId)) {
    return staffAvatars[docId] || '';
  }
  return fallbackAvatar || '';
}
