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
  writeBatch,
  type Timestamp,
} from 'firebase/firestore';
import type { User } from 'firebase/auth';
import {
  BLUEPRINT_LIMITS,
  SHARED_OFFICE_ID,
  type OfficeOperator,
  type PcAccessRequest,
  type PcAccessRequestStatus,
  type StaffAccountMeta,
  type StaffProfile,
  type UserProfile,
} from '../types';
import { auth, db } from './firebase';
import { BOOTSTRAPPED_ADMIN_EMAIL, isBootstrappedAdminUser } from './officeAuth';
import {
  isValidUid,
  sanitizeSenderAvatar,
  sanitizeSenderName,
  sanitizeSenderRole,
} from './validation';

const OFFICE_OPERATORS_COLLECTION = 'office_operators';
const STAFF_ACCOUNT_META_COLLECTION = 'staff_account_meta';
const PC_ACCESS_REQUESTS_COLLECTION = 'pc_access_requests';
const STAFF_PROFILES_COLLECTION = 'staff_profiles';

const META_SYNCED_SESSION_CACHE = new Map<string, string>();

export type ManagedUserPcAccessStatus = 'admin' | 'enabled' | 'pending' | 'disabled' | 'none';

export interface ManagedUserRecord {
  uid: string;
  name: string;
  role: string;
  avatar: string;
  email: string;
  isVerifiedAdmin: boolean;
  mobileAccessActive: boolean;
  pcAccessStatus: ManagedUserPcAccessStatus;
  pcAccessEnabled: boolean;
  hasOperatorDoc: boolean;
  accessRequest: PcAccessRequest | null;
  updatedAt: Timestamp | null;
}

export function sanitizePcAccessNote(raw: string): string {
  return (raw || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, BLUEPRINT_LIMITS.PC_ACCESS_NOTE_MAX_LENGTH);
}

function resolveFallbackNameFromAuth(user: Pick<User, 'displayName' | 'email'>): string {
  const fromDisplay = sanitizeSenderName(user.displayName || '');
  if (fromDisplay) return fromDisplay;
  const email = (user.email || '').trim();
  const local = email.includes('@') ? email.split('@')[0] : '';
  const fromEmail = sanitizeSenderName(local.replace(/[._-]+/g, ' '));
  return fromEmail || 'Staff Member';
}

function isSafeAvatarString(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (
    trimmed.startsWith('data:image/') &&
    trimmed.length <= BLUEPRINT_LIMITS.SENDER_AVATAR_MAX_LENGTH
  ) {
    return trimmed;
  }
  if (/^https:\/\//i.test(trimmed) && trimmed.length <= BLUEPRINT_LIMITS.FILE_URL_MAX_LENGTH) {
    return trimmed;
  }
  return '';
}

/**
 * Syncs the authenticated user's PII-isolated account metadata (email & mobile active status)
 * into `/staff_account_meta/{uid}`. Readable strictly by the user themselves and verified global admins.
 */
export async function syncStaffAccountMetaToFirestore(
  user: Pick<User, 'uid' | 'email' | 'displayName'>,
  preferredDisplayName?: string,
  options?: { force?: boolean }
): Promise<void> {
  if (!user || !isValidUid(user.uid)) return;

  const email = typeof user.email === 'string' ? user.email.slice(0, BLUEPRINT_LIMITS.EMAIL_MAX_LENGTH) : '';
  const displayName = (
    sanitizeSenderName(preferredDisplayName || '') ||
    sanitizeSenderName(user.displayName || '') ||
    resolveFallbackNameFromAuth(user)
  ).slice(0, 80);

  const sig = `${user.uid}|${email}|${displayName}`;
  if (!options?.force && META_SYNCED_SESSION_CACHE.get(user.uid) === sig) {
    return;
  }

  try {
    const ref = doc(db, STAFF_ACCOUNT_META_COLLECTION, user.uid);
    const existingSnap = await getDoc(ref);
    if (existingSnap.exists()) {
      await updateDoc(ref, {
        email,
        displayName,
        mobileActive: true,
        lastSeenAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        uid: user.uid,
        officeId: SHARED_OFFICE_ID,
        email,
        displayName,
        mobileActive: true,
        lastSeenAt: serverTimestamp(),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    META_SYNCED_SESSION_CACHE.set(user.uid, sig);
  } catch (err) {
    console.warn('[SiteDrop Account Meta] Could not sync staff_account_meta:', err);
  }
}

/**
 * Ensures a signed-in user who logs into Desktop EXE before ever opening Mobile Staff
 * still has a clean `staff_profiles/{uid}` entry so verified admins see them in User Management.
 */
export async function ensureOwnStaffProfileExists(
  user: Pick<User, 'uid' | 'email' | 'displayName' | 'photoURL'>,
  localProfile?: Partial<UserProfile>
): Promise<void> {
  if (!user || !isValidUid(user.uid)) return;
  try {
    const ref = doc(db, STAFF_PROFILES_COLLECTION, user.uid);
    const snap = await getDoc(ref);
    if (snap.exists()) return;

    const cleanName =
      sanitizeSenderName(localProfile?.name || '') || resolveFallbackNameFromAuth(user);
    const cleanRole = sanitizeSenderRole(localProfile?.role || 'Office Staff');
    const safeAvatar =
      sanitizeSenderAvatar(localProfile?.avatar || '') || isSafeAvatarString(user.photoURL);

    await setDoc(ref, {
      officeId: SHARED_OFFICE_ID,
      uid: user.uid,
      name: cleanName,
      normalizedName: cleanName.trim().toLowerCase().replace(/\s+/g, ' '),
      role: cleanRole,
      avatar: safeAvatar,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    console.warn('[SiteDrop Profile] Could not initialize staff profile:', err);
  }
}

function parsePcAccessRequestDoc(id: string, data: Record<string, unknown>): PcAccessRequest | null {
  const uid = typeof data.uid === 'string' && isValidUid(data.uid) ? data.uid.trim() : '';
  if (!uid || uid !== id) return null;

  const rawStatus = typeof data.status === 'string' ? data.status : '';
  const status: PcAccessRequestStatus =
    rawStatus === 'approved' || rawStatus === 'rejected' ? rawStatus : 'pending';

  return {
    uid,
    officeId: typeof data.officeId === 'string' ? data.officeId : SHARED_OFFICE_ID,
    name: sanitizeSenderName(typeof data.name === 'string' ? data.name : '') || 'Staff Member',
    email: typeof data.email === 'string' ? data.email.trim() : '',
    role: sanitizeSenderRole(typeof data.role === 'string' ? data.role : 'Office Staff'),
    avatar: isSafeAvatarString(data.avatar),
    note: typeof data.note === 'string' ? data.note : '',
    status,
    reviewedByUid: typeof data.reviewedByUid === 'string' ? data.reviewedByUid : undefined,
    reviewedAt: (data.reviewedAt as Timestamp | null) ?? null,
    createdAt: (data.createdAt as Timestamp | null) ?? null,
    updatedAt: (data.updatedAt as Timestamp | null) ?? null,
  };
}

/**
 * Subscribes to the current user's own PC access request document (`/pc_access_requests/{uid}`).
 */
export function subscribeMyPcAccessRequest(
  uid: string,
  onChange: (request: PcAccessRequest | null) => void,
  onError?: (error: unknown) => void
): () => void {
  if (!isValidUid(uid)) {
    onChange(null);
    return () => undefined;
  }

  return onSnapshot(
    doc(db, PC_ACCESS_REQUESTS_COLLECTION, uid),
    (snap) => {
      if (!snap.exists()) {
        onChange(null);
        return;
      }
      onChange(parsePcAccessRequestDoc(snap.id, snap.data() as Record<string, unknown>));
    },
    (err) => {
      onError?.(err);
    }
  );
}

/**
 * Submits (or re-submits after rejection/disable) an Office PC access request for the
 * currently authenticated user. Strictly writes `status: 'pending'` — users can NEVER
 * approve themselves (enforced both here and server-side in `firestore.rules`).
 */
export async function submitPcAccessRequest(params: {
  user: Pick<User, 'uid' | 'email' | 'displayName' | 'photoURL'>;
  note?: string;
  profile?: Partial<UserProfile> | null;
}): Promise<void> {
  const { user, profile } = params;
  if (!user || !isValidUid(user.uid)) {
    throw new Error('Sign in before requesting Office PC access.');
  }

  const cleanName =
    sanitizeSenderName(profile?.name || '') || resolveFallbackNameFromAuth(user);
  const cleanRole = sanitizeSenderRole(profile?.role || 'Office Staff');
  const safeAvatar =
    sanitizeSenderAvatar(profile?.avatar || '') || isSafeAvatarString(user.photoURL);
  const email =
    typeof user.email === 'string' ? user.email.slice(0, BLUEPRINT_LIMITS.EMAIL_MAX_LENGTH) : '';
  const cleanNote = sanitizePcAccessNote(params.note || '');

  // Keep profile and PII-isolated account metadata synced for the admin panel
  await Promise.allSettled([
    syncStaffAccountMetaToFirestore(user, cleanName, { force: true }),
    ensureOwnStaffProfileExists(user, { name: cleanName, role: cleanRole, avatar: safeAvatar }),
  ]);

  const ref = doc(db, PC_ACCESS_REQUESTS_COLLECTION, user.uid);
  const existing = await getDoc(ref);

  if (!existing.exists()) {
    await setDoc(ref, {
      uid: user.uid,
      officeId: SHARED_OFFICE_ID,
      name: cleanName,
      email,
      role: cleanRole,
      avatar: safeAvatar,
      note: cleanNote,
      status: 'pending',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return;
  }

  const existingStatus = existing.data()?.status;
  if (existingStatus === 'pending') {
    return;
  }

  await updateDoc(ref, {
    name: cleanName,
    email,
    role: cleanRole,
    avatar: safeAvatar,
    note: cleanNote,
    status: 'pending',
    updatedAt: serverTimestamp(),
  });
}

// =============================================================================
// Admin-Only Subscriptions & Mutations (enforced server-side by isGlobalAdmin())
// =============================================================================

export function subscribeAdminOfficeOperators(
  onChange: (operators: OfficeOperator[]) => void,
  onError?: (error: unknown) => void
): () => void {
  const q = query(
    collection(db, OFFICE_OPERATORS_COLLECTION),
    where('officeId', '==', SHARED_OFFICE_ID),
    limit(250)
  );
  return onSnapshot(
    q,
    (snapshot) => {
      const list: OfficeOperator[] = [];
      for (const docSnap of snapshot.docs) {
        const data = docSnap.data();
        const uid = typeof data.uid === 'string' && isValidUid(data.uid) ? data.uid.trim() : '';
        if (!uid || uid !== docSnap.id) continue;
        list.push({
          uid,
          officeId: typeof data.officeId === 'string' ? data.officeId : SHARED_OFFICE_ID,
          active: data.active === true,
          displayName: typeof data.displayName === 'string' ? data.displayName : undefined,
          createdAt: (data.createdAt as Timestamp | null) ?? null,
          updatedAt: (data.updatedAt as Timestamp | null) ?? null,
        });
      }
      onChange(list);
    },
    (err) => {
      onError?.(err);
    }
  );
}

export function subscribeAdminStaffAccountMeta(
  onChange: (metas: StaffAccountMeta[]) => void,
  onError?: (error: unknown) => void
): () => void {
  const q = query(
    collection(db, STAFF_ACCOUNT_META_COLLECTION),
    where('officeId', '==', SHARED_OFFICE_ID),
    limit(250)
  );
  return onSnapshot(
    q,
    (snapshot) => {
      const list: StaffAccountMeta[] = [];
      for (const docSnap of snapshot.docs) {
        const data = docSnap.data();
        const uid = typeof data.uid === 'string' && isValidUid(data.uid) ? data.uid.trim() : '';
        if (!uid || uid !== docSnap.id) continue;
        list.push({
          uid,
          officeId: typeof data.officeId === 'string' ? data.officeId : SHARED_OFFICE_ID,
          email: typeof data.email === 'string' ? data.email.trim() : '',
          displayName: typeof data.displayName === 'string' ? data.displayName.trim() : '',
          mobileActive: data.mobileActive !== false,
          lastSeenAt: (data.lastSeenAt as Timestamp | null) ?? null,
          createdAt: (data.createdAt as Timestamp | null) ?? null,
          updatedAt: (data.updatedAt as Timestamp | null) ?? null,
        });
      }
      onChange(list);
    },
    (err) => {
      onError?.(err);
    }
  );
}

export function subscribeAdminPcAccessRequests(
  onChange: (requests: PcAccessRequest[]) => void,
  onError?: (error: unknown) => void
): () => void {
  const q = query(
    collection(db, PC_ACCESS_REQUESTS_COLLECTION),
    where('officeId', '==', SHARED_OFFICE_ID),
    limit(250)
  );
  return onSnapshot(
    q,
    (snapshot) => {
      const list: PcAccessRequest[] = [];
      for (const docSnap of snapshot.docs) {
        const parsed = parsePcAccessRequestDoc(docSnap.id, docSnap.data() as Record<string, unknown>);
        if (parsed) list.push(parsed);
      }
      onChange(list);
    },
    (err) => {
      onError?.(err);
    }
  );
}

function assertVerifiedAdminActor(): User {
  const currentUser = auth.currentUser;
  if (!currentUser || !isBootstrappedAdminUser(currentUser)) {
    throw new Error('Only a verified administrator can manage Office PC access.');
  }
  return currentUser;
}

/**
 * Enables or disables Office PC Operator access for a user in `/office_operators/{uid}`.
 * When enabling a user who has a pending PC access request, atomically marks that request approved.
 */
export async function setUserOfficePcAccess(params: {
  targetUid: string;
  enabled: boolean;
  displayName?: string;
  hasExistingOperatorDoc?: boolean;
  pendingRequestUid?: string | null;
}): Promise<void> {
  const adminUser = assertVerifiedAdminActor();
  const targetUid = (params.targetUid || '').trim();
  if (!isValidUid(targetUid)) {
    throw new Error('Invalid user ID.');
  }
  if (targetUid === adminUser.uid && !params.enabled) {
    throw new Error('Verified administrator PC access cannot be disabled.');
  }

  const operatorRef = doc(db, OFFICE_OPERATORS_COLLECTION, targetUid);
  let exists = params.hasExistingOperatorDoc;
  if (exists === undefined) {
    const snap = await getDoc(operatorRef);
    exists = snap.exists();
  }

  const cleanDisplayName = (params.displayName || '').trim().slice(0, 80);
  const batch = writeBatch(db);

  if (exists) {
    batch.update(operatorRef, {
      active: params.enabled,
      displayName: cleanDisplayName,
      updatedAt: serverTimestamp(),
    });
  } else {
    batch.set(operatorRef, {
      uid: targetUid,
      officeId: SHARED_OFFICE_ID,
      active: params.enabled,
      displayName: cleanDisplayName,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }

  if (params.enabled && params.pendingRequestUid === targetUid) {
    const reqRef = doc(db, PC_ACCESS_REQUESTS_COLLECTION, targetUid);
    batch.update(reqRef, {
      status: 'approved',
      reviewedByUid: adminUser.uid,
      reviewedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }

  await batch.commit();
}

/**
 * Approves or rejects a staff member's pending PC access request.
 * Approving atomically enables `office_operators/{uid}` (`active: true`) and marks the request approved.
 */
export async function reviewPcAccessRequest(params: {
  request: PcAccessRequest;
  decision: 'approved' | 'rejected';
  hasExistingOperatorDoc?: boolean;
}): Promise<void> {
  const adminUser = assertVerifiedAdminActor();
  const targetUid = (params.request.uid || '').trim();
  if (!isValidUid(targetUid)) {
    throw new Error('Invalid requester ID.');
  }

  const reqRef = doc(db, PC_ACCESS_REQUESTS_COLLECTION, targetUid);

  if (params.decision === 'rejected') {
    await updateDoc(reqRef, {
      status: 'rejected',
      reviewedByUid: adminUser.uid,
      reviewedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return;
  }

  const operatorRef = doc(db, OFFICE_OPERATORS_COLLECTION, targetUid);
  let exists = params.hasExistingOperatorDoc;
  if (exists === undefined) {
    const snap = await getDoc(operatorRef);
    exists = snap.exists();
  }

  const cleanDisplayName = (params.request.name || '').trim().slice(0, 80);
  const batch = writeBatch(db);

  if (exists) {
    batch.update(operatorRef, {
      active: true,
      displayName: cleanDisplayName,
      updatedAt: serverTimestamp(),
    });
  } else {
    batch.set(operatorRef, {
      uid: targetUid,
      officeId: SHARED_OFFICE_ID,
      active: true,
      displayName: cleanDisplayName,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }

  batch.update(reqRef, {
    status: 'approved',
    reviewedByUid: adminUser.uid,
    reviewedAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  await batch.commit();
}

/**
 * Merges registered staff profiles, PII-isolated account metadata (emails),
 * `office_operators/{uid}` records, and `pc_access_requests/{uid}` into a unified,
 * deterministic list for the verified administrator's User Management panel.
 */
export function buildManagedUserDirectory(params: {
  staffProfiles: readonly StaffProfile[];
  accountMetas: readonly StaffAccountMeta[];
  operators: readonly OfficeOperator[];
  accessRequests: readonly PcAccessRequest[];
  currentAdminUser?: Pick<User, 'uid' | 'email' | 'displayName' | 'photoURL'> | null;
}): ManagedUserRecord[] {
  const profileByUid = new Map<string, StaffProfile>();
  const metaByUid = new Map<string, StaffAccountMeta>();
  const operatorByUid = new Map<string, OfficeOperator>();
  const requestByUid = new Map<string, PcAccessRequest>();
  const allUids = new Set<string>();

  for (const p of params.staffProfiles) {
    if (isValidUid(p.uid)) {
      profileByUid.set(p.uid, p);
      allUids.add(p.uid);
    }
  }
  for (const m of params.accountMetas) {
    if (isValidUid(m.uid)) {
      metaByUid.set(m.uid, m);
      allUids.add(m.uid);
    }
  }
  for (const op of params.operators) {
    if (isValidUid(op.uid)) {
      operatorByUid.set(op.uid, op);
      allUids.add(op.uid);
    }
  }
  for (const req of params.accessRequests) {
    if (isValidUid(req.uid)) {
      requestByUid.set(req.uid, req);
      allUids.add(req.uid);
    }
  }
  if (params.currentAdminUser && isValidUid(params.currentAdminUser.uid)) {
    allUids.add(params.currentAdminUser.uid);
  }

  const records: ManagedUserRecord[] = [];

  for (const uid of allUids) {
    const profile = profileByUid.get(uid);
    const meta = metaByUid.get(uid);
    const operator = operatorByUid.get(uid);
    const request = requestByUid.get(uid) ?? null;
    const isCurrentAdmin = Boolean(params.currentAdminUser && params.currentAdminUser.uid === uid);

    const resolvedEmail =
      meta?.email ||
      request?.email ||
      (isCurrentAdmin ? params.currentAdminUser?.email || '' : '');

    const isVerifiedAdmin =
      isCurrentAdmin ||
      resolvedEmail.trim().toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL;

    const resolvedName =
      profile?.name ||
      request?.name ||
      operator?.displayName ||
      meta?.displayName ||
      (isCurrentAdmin && params.currentAdminUser
        ? resolveFallbackNameFromAuth(params.currentAdminUser)
        : '') ||
      (resolvedEmail ? resolvedEmail.split('@')[0] : 'Staff Member');

    const resolvedRole =
      profile?.role ||
      request?.role ||
      (isVerifiedAdmin ? 'Administrator' : 'Office Staff');

    const resolvedAvatar =
      profile?.avatar ||
      request?.avatar ||
      (isCurrentAdmin ? isSafeAvatarString(params.currentAdminUser?.photoURL) : '');

    const hasOperatorDoc = Boolean(operator);
    const pcAccessEnabled = isVerifiedAdmin || operator?.active === true;

    let pcAccessStatus: ManagedUserPcAccessStatus;
    if (isVerifiedAdmin) {
      pcAccessStatus = 'admin';
    } else if (operator?.active === true) {
      pcAccessStatus = 'enabled';
    } else if (request?.status === 'pending') {
      pcAccessStatus = 'pending';
    } else if (operator && operator.active === false) {
      pcAccessStatus = 'disabled';
    } else {
      pcAccessStatus = 'none';
    }

    records.push({
      uid,
      name: resolvedName,
      role: resolvedRole,
      avatar: resolvedAvatar,
      email: resolvedEmail,
      isVerifiedAdmin,
      mobileAccessActive: meta ? meta.mobileActive : true,
      pcAccessStatus,
      pcAccessEnabled,
      hasOperatorDoc,
      accessRequest: request,
      updatedAt:
        request?.updatedAt ??
        operator?.updatedAt ??
        profile?.updatedAt ??
        meta?.updatedAt ??
        null,
    });
  }

  const priority = (status: ManagedUserPcAccessStatus): number => {
    switch (status) {
      case 'pending':
        return 0;
      case 'admin':
        return 1;
      case 'enabled':
        return 2;
      case 'disabled':
        return 3;
      default:
        return 4;
    }
  };

  records.sort((a, b) => {
    const diff = priority(a.pcAccessStatus) - priority(b.pcAccessStatus);
    if (diff !== 0) return diff;
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
  });

  return records;
}
