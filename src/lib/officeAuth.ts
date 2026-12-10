import {
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
  type User,
} from 'firebase/auth';
import { BLUEPRINT_LIMITS, type OfficePcName } from '../types';
import { auth } from './firebase';

const OFFICE_PC_IDENTITY_KEY = 'sitedrop_office_pc_identity_v1';

export function formatOfficeAuthError(err: unknown): string {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code ?? '')
      : '';

  switch (code) {
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'Invalid email or password. Please check your office credentials.';
    case 'auth/invalid-email':
      return 'Please enter a valid email address.';
    case 'auth/user-disabled':
      return 'This office account has been disabled.';
    case 'auth/too-many-requests':
      return 'Too many failed sign-in attempts. Please wait a moment and try again.';
    case 'auth/network-request-failed':
      return 'Network error. Please check your internet connection and try again.';
    case 'auth/operation-not-allowed':
      return 'Email/Password sign-in is not enabled in Firebase Console yet.';
    default:
      return 'Sign-in failed. Please check your email and password and try again.';
  }
}

export async function signInOfficeWithEmail(
  email: string,
  password: string
): Promise<User> {
  const credential = await signInWithEmailAndPassword(auth, email.trim(), password);
  return credential.user;
}

export async function signOutOffice(): Promise<void> {
  await signOut(auth);
}

export function subscribeOfficeAuth(
  onChange: (user: User | null) => void
): () => void {
  return onAuthStateChanged(auth, onChange);
}

export function isOfficePcName(raw: unknown): raw is OfficePcName {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  return (
    trimmed.length >= 1 &&
    trimmed.length <= BLUEPRINT_LIMITS.TARGET_PC_MAX_LENGTH &&
    trimmed.toLowerCase() !== 'all pcs'
  );
}

export function loadSavedOfficePcIdentity(): OfficePcName | null {
  if (typeof window === 'undefined') return null;
  try {
    const saved = localStorage.getItem(OFFICE_PC_IDENTITY_KEY);
    if (isOfficePcName(saved)) return saved;
    return null;
  } catch {
    return null;
  }
}

export function saveOfficePcIdentity(pc: OfficePcName): OfficePcName {
  try {
    localStorage.setItem(OFFICE_PC_IDENTITY_KEY, pc);
  } catch {
    // Ignore storage errors
  }
  return pc;
}

export function clearOfficePcIdentity(): void {
  try {
    localStorage.removeItem(OFFICE_PC_IDENTITY_KEY);
  } catch {
    // Ignore storage errors
  }
}

export function isOfficeHashRoute(hash: string): boolean {
  return /^#\/?office(\/|\?|$)/i.test(hash.trim());
}
