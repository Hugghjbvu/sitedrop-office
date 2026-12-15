import {
  collection,
  doc,
  getDoc,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  where,
} from 'firebase/firestore';
import { BLUEPRINT_LIMITS, SHARED_OFFICE_ID, type StaffProfile, type UserProfile } from '../types';
import { auth, db } from './firebase';
import { syncStaffAccountMetaToFirestore } from './officeAccessStore';
import { isValidUid, sanitizeSenderAvatar, sanitizeSenderName, sanitizeSenderRole } from './validation';

const STAFF_PROFILES_COLLECTION = 'staff_profiles';
const LAST_SYNCED_SIG_PREFIX = 'sitedrop_staff_profile_sig_uid_v2_';

export function normalizeStaffNameKey(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

function isSafeAvatarValue(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('data:image/') && trimmed.length <= BLUEPRINT_LIMITS.SENDER_AVATAR_MAX_LENGTH) {
    return trimmed;
  }
  if (/^https:\/\//i.test(trimmed) && trimmed.length <= BLUEPRINT_LIMITS.FILE_URL_MAX_LENGTH) {
    return trimmed;
  }
  return '';
}

function buildSyncSignature(uid: string, name: string, role: string, avatar: string): string {
  return `${uid}|${normalizeStaffNameKey(name)}|${role}|${avatar.length}|${avatar.slice(0, 48)}`;
}

/**
 * Loads the authenticated user's own bound profile from `staff_profiles/{uid}`.
 * Used on sign-in to preserve identity across devices and app updates.
 */
export async function loadBoundStaffProfileFromFirestore(uid: string): Promise<StaffProfile | null> {
  if (!isValidUid(uid)) return null;
  try {
    const snap = await getDoc(doc(db, STAFF_PROFILES_COLLECTION, uid));
    if (!snap.exists()) return null;
    const data = snap.data();
    const name = sanitizeSenderName(typeof data.name === 'string' ? data.name : '');
    const role = sanitizeSenderRole(data.role);
    const avatar = isSafeAvatarValue(data.avatar);
    return {
      id: snap.id,
      uid: snap.id,
      name,
      normalizedName: normalizeStaffNameKey(name),
      role,
      avatar,
      updatedAt: data.updatedAt ?? null,
    };
  } catch {
    return null;
  }
}

/**
 * Syncs the authenticated staff member's profile strictly to `staff_profiles/{uid}`.
 * NEVER uses display name or role as document ID, so multiple users with identical
 * names and roles remain completely separate and can never overwrite each other.
 */
export async function syncStaffProfileToFirestore(
  profile: UserProfile,
  options?: { force?: boolean; uid?: string }
): Promise<void> {
  const uid = options?.uid || auth.currentUser?.uid || '';
  if (!isValidUid(uid)) return;

  const cleanName = sanitizeSenderName(profile.name);
  if (!cleanName) return;

  const cleanRole = sanitizeSenderRole(profile.role);
  const safeAvatar = sanitizeSenderAvatar(profile.avatar);
  const normalizedName = normalizeStaffNameKey(cleanName);
  const sig = buildSyncSignature(uid, cleanName, cleanRole, safeAvatar);
  const sigKey = `${LAST_SYNCED_SIG_PREFIX}${uid}`;

  // Always keep PII-isolated staff_account_meta/{uid} fresh once per session for admin User Management
  if (auth.currentUser && auth.currentUser.uid === uid) {
    void syncStaffAccountMetaToFirestore(auth.currentUser, cleanName, { force: options?.force });
  }

  if (!options?.force && typeof window !== 'undefined') {
    try {
      if (localStorage.getItem(sigKey) === sig) return;
    } catch {
      // Ignore storage read error
    }
  }

  try {
    await setDoc(
      doc(db, STAFF_PROFILES_COLLECTION, uid),
      {
        officeId: SHARED_OFFICE_ID,
        uid,
        name: cleanName,
        normalizedName,
        role: cleanRole,
        avatar: safeAvatar,
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );

    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem(sigKey, sig);
      } catch {
        // Ignore storage quota error
      }
    }
  } catch (err) {
    console.warn('[SiteDrop Profile] Could not sync staff profile:', err);
  }
}

/**
 * Real-time subscription to authenticated staff directory (`staff_profiles/{uid}`)
 * for Office PC Operators.
 * Returns both full `StaffProfile[]` (keyed by verified UID) and a UID-keyed avatar map.
 * Legacy documents lacking a valid `uid` matching doc.id are ignored as private identities.
 */
export function subscribeStaffDirectory(
  onChange: (profiles: StaffProfile[], avatarsByUid: Record<string, string>) => void
): () => void {
  const q = query(
    collection(db, STAFF_PROFILES_COLLECTION),
    where('officeId', '==', SHARED_OFFICE_ID),
    limit(250)
  );
  return onSnapshot(
    q,
    (snapshot) => {
      const profiles: StaffProfile[] = [];
      const avatarsByUid: Record<string, string> = {};

      for (const docSnap of snapshot.docs) {
        const data = docSnap.data();
        const docUid = typeof data.uid === 'string' && isValidUid(data.uid) ? data.uid.trim() : '';
        // Only treat documents strictly keyed by their authenticated Firebase UID as verified private profiles
        if (!docUid || docUid !== docSnap.id) continue;

        const name = sanitizeSenderName(typeof data.name === 'string' ? data.name : '');
        const role = sanitizeSenderRole(data.role);
        const avatar = isSafeAvatarValue(data.avatar);

        profiles.push({
          id: docSnap.id,
          uid: docUid,
          name: name || 'Staff Member',
          normalizedName: normalizeStaffNameKey(name || 'Staff Member'),
          role,
          avatar,
          updatedAt: data.updatedAt ?? null,
        });

        if (avatar) {
          avatarsByUid[docUid] = avatar;
        }
      }

      onChange(profiles, avatarsByUid);
    },
    (error) => {
      console.warn('[SiteDrop Profile] staff_profiles listener unavailable:', error);
    }
  );
}

/**
 * Resolves the avatar URL for a staff member strictly by UID first,
 * falling back to inline transfer avatar (never cross-matching another user by display name).
 */
export function resolveStaffAvatar(
  senderUid: string | undefined,
  avatarsByUid: Readonly<Record<string, string>>,
  inlineAvatar?: string
): string {
  if (senderUid && isValidUid(senderUid)) {
    const byUid = avatarsByUid[senderUid];
    if (byUid) return byUid;
  }
  return isSafeAvatarValue(inlineAvatar);
}
