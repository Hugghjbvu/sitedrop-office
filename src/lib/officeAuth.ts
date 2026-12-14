import {
  browserLocalPersistence,
  createUserWithEmailAndPassword,
  GoogleAuthProvider,
  onAuthStateChanged,
  setPersistence,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import { doc, getDoc } from 'firebase/firestore';
import { SHARED_OFFICE_ID, type OfficePcName } from '../types';
import { auth, db } from './firebase';
import { isValidUid, sanitizeOfficePcName } from './validation';

const OFFICE_PC_IDENTITY_KEY = 'sitedrop_my_pc';
const OFFICE_SESSION_CACHE_KEY = 'sitedrop_office_session_verified_v1';
const STAFF_SESSION_CACHE_KEY = 'sitedrop_staff_session_v1';

export const BOOTSTRAPPED_ADMIN_EMAIL = 'shehzadrajri@gmail.com';

interface CachedOfficeSession {
  verified: true;
  uid: string;
  email: string;
  verifiedAt: number;
}

export interface CachedStaffSession {
  uid: string;
  email: string;
  verifiedAt: number;
}

export function isOfficeHashRoute(hash: string): boolean {
  const normalized = (hash || '').trim().toLowerCase();
  return normalized === '#office' || normalized.startsWith('#office/');
}

export function loadSavedOfficePcIdentity(): OfficePcName | null {
  if (typeof window === 'undefined') return null;
  try {
    const saved = sanitizeOfficePcName(localStorage.getItem(OFFICE_PC_IDENTITY_KEY));
    return saved || null;
  } catch {
    return null;
  }
}

export function saveOfficePcIdentity(pc: OfficePcName): OfficePcName {
  const valid = sanitizeOfficePcName(pc);
  if (!valid) return '';
  try {
    localStorage.setItem(OFFICE_PC_IDENTITY_KEY, valid);
  } catch {
    // Ignore storage error
  }
  return valid;
}

export function clearOfficePcIdentity(): void {
  try {
    localStorage.removeItem(OFFICE_PC_IDENTITY_KEY);
  } catch {
    // Ignore storage error
  }
}

export function markOfficeSessionVerified(email?: string | null, uid?: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    const payload: CachedOfficeSession = {
      verified: true,
      uid: typeof uid === 'string' ? uid.trim() : '',
      email: typeof email === 'string' ? email.trim() : '',
      verifiedAt: Date.now(),
    };
    localStorage.setItem(OFFICE_SESSION_CACHE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage error
  }
}

export function hasCachedOfficeSession(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const raw = localStorage.getItem(OFFICE_SESSION_CACHE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as Partial<CachedOfficeSession>;
    return parsed?.verified === true;
  } catch {
    return false;
  }
}

export function clearCachedOfficeSession(): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(OFFICE_SESSION_CACHE_KEY);
  } catch {
    // Ignore storage error
  }
}

export function markStaffSessionVerified(uid: string, email?: string | null): void {
  if (typeof window === 'undefined' || !isValidUid(uid)) return;
  try {
    const payload: CachedStaffSession = {
      uid: uid.trim(),
      email: typeof email === 'string' ? email.trim() : '',
      verifiedAt: Date.now(),
    };
    localStorage.setItem(STAFF_SESSION_CACHE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage error
  }
}

export function loadCachedStaffSession(): CachedStaffSession | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(STAFF_SESSION_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedStaffSession>;
    if (!parsed || !isValidUid(parsed.uid)) return null;
    return {
      uid: parsed.uid.trim(),
      email: typeof parsed.email === 'string' ? parsed.email : '',
      verifiedAt: typeof parsed.verifiedAt === 'number' ? parsed.verifiedAt : 0,
    };
  } catch {
    return null;
  }
}

export function clearCachedStaffSession(): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(STAFF_SESSION_CACHE_KEY);
  } catch {
    // Ignore storage error
  }
}

export function isBootstrappedAdminUser(user: User | null | undefined): boolean {
  if (!user) return false;
  const email = (user.email || '').trim().toLowerCase();
  return email === BOOTSTRAPPED_ADMIN_EMAIL && user.emailVerified === true;
}

/**
 * Checks whether the signed-in Firebase user is authorized as an Office PC Operator.
 * Matches server-side Firestore rules:
 * - Bootstrapped verified admin email, OR
 * - Existing document at /office_operators/{uid} with active == true (and officeId == 'main-site-office').
 */
export async function checkIsOfficeOperator(user: User | null | undefined): Promise<boolean> {
  if (!user || !isValidUid(user.uid)) return false;
  if (isBootstrappedAdminUser(user)) return true;

  try {
    const snap = await getDoc(doc(db, 'office_operators', user.uid));
    if (!snap.exists()) return false;
    const data = snap.data();
    return data?.active === true && (!data?.officeId || data.officeId === SHARED_OFFICE_ID);
  } catch {
    return false;
  }
}

export async function getCurrentFirebaseIdToken(forceRefresh = false): Promise<string | null> {
  const user = auth.currentUser;
  if (!user) return null;
  try {
    return await user.getIdToken(forceRefresh);
  } catch {
    return null;
  }
}

export function getCurrentAuthUid(): string | null {
  const uid = auth.currentUser?.uid;
  return isValidUid(uid) ? uid : null;
}

export function subscribeOfficeAuth(onChange: (user: User | null) => void): () => void {
  return onAuthStateChanged(auth, (user) => {
    onChange(user);
  });
}

export async function reconnectFirebaseInBackground(): Promise<void> {
  try {
    if (auth.currentUser) {
      await auth.currentUser.getIdToken(true);
    }
  } catch {
    // Ignore transient reconnect errors — Firebase SDK will keep retrying automatically
  }
}

export async function signInOfficeWithEmail(email: string, password: string): Promise<User> {
  try {
    await setPersistence(auth, browserLocalPersistence);
  } catch {
    // Persistence may already be configured or restricted in private browsing
  }
  const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
  return cred.user;
}

export async function signInStaffWithEmail(email: string, password: string): Promise<User> {
  try {
    await setPersistence(auth, browserLocalPersistence);
  } catch {
    // Ignore persistence fallback
  }
  const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
  markStaffSessionVerified(cred.user.uid, cred.user.email);
  return cred.user;
}

export async function registerStaffWithEmail(email: string, password: string): Promise<User> {
  try {
    await setPersistence(auth, browserLocalPersistence);
  } catch {
    // Ignore persistence fallback
  }
  const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
  markStaffSessionVerified(cred.user.uid, cred.user.email);
  return cred.user;
}

export async function signInStaffWithGoogle(): Promise<User> {
  try {
    await setPersistence(auth, browserLocalPersistence);
  } catch {
    // Ignore persistence fallback
  }
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  const cred = await signInWithPopup(auth, provider);
  markStaffSessionVerified(cred.user.uid, cred.user.email);
  return cred.user;
}

export async function signOutOffice(): Promise<void> {
  clearOfficePcIdentity();
  clearCachedOfficeSession();
  clearCachedStaffSession();
  await signOut(auth);
  if (typeof window !== 'undefined' && isOfficeHashRoute(window.location.hash)) {
    window.location.hash = '';
  }
}

export async function signOutStaff(): Promise<void> {
  clearCachedStaffSession();
  await signOut(auth);
}
