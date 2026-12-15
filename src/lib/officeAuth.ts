import {
  browserLocalPersistence,
  createUserWithEmailAndPassword,
  EmailAuthProvider,
  GoogleAuthProvider,
  onAuthStateChanged,
  reauthenticateWithCredential,
  sendPasswordResetEmail,
  setPersistence,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updatePassword,
  type AuthCredential,
  type User,
} from 'firebase/auth';
import { doc, getDoc, onSnapshot } from 'firebase/firestore';
import { SHARED_OFFICE_ID, type OfficePcName } from '../types';
import { auth, authPersistenceReady, db } from './firebase';
import { clearHiddenMessageIdsForUid } from './localHiddenStore';
import { clearLocalSentStoreForUid } from './localSentStore';
import { clearMobileHistoryCacheForUid } from './mobileHistoryCache';
import { clearPcLocalHistoryStore } from './pcLocalHistoryStore';
import { clearUserProfileCache } from './profileStore';
import { clearPendingSentReceiptsForUid } from './sentReceiptOutbox';
import { isValidUid, sanitizeOfficePcName } from './validation';

const OFFICE_PC_IDENTITY_KEY = 'sitedrop_my_pc';
const OFFICE_PC_BOUND_UID_KEY = 'sitedrop_my_pc_bound_uid';
const OFFICE_SESSION_CACHE_KEY = 'sitedrop_office_session_verified_v1';
const STAFF_SESSION_CACHE_KEY = 'sitedrop_staff_session_v1';

// Additional account-specific localStorage keys cleared on logout/account switching
const TARGET_PC_STORAGE_KEY = 'sitedrop_target_pc';
const FIRST_JOINED_AT_STORAGE_KEY = 'sitedrop_first_joined_at_v1';
const SAVED_IDS_STORAGE_KEY = 'sitedrop_autosaved_ids';
const SAVED_PATHS_STORAGE_KEY = 'sitedrop_autosaved_paths';
const LEGACY_SAVED_IDS_STORAGE_KEY = 'sitedrop_saved_ids_v1';
const LEGACY_SAVED_PATHS_STORAGE_KEY = 'sitedrop_saved_paths_v1';
const PC_READ_TIMESTAMPS_KEY = 'sitedrop_pc_read_timestamps_v1';
const STAFF_PROFILE_SIG_PREFIX = 'sitedrop_staff_profile_sig_uid_v2_';

export const BOOTSTRAPPED_ADMIN_EMAIL = 'shehzadrajri@gmail.com';
export const MIN_PASSWORD_LENGTH = 8;
export const PASSWORD_RESET_RESEND_SECONDS = 60;
export const GENERIC_PASSWORD_RESET_SUCCESS_MESSAGE =
  'If an account exists for that email, a password reset link has been sent. Please check your inbox and spam folder.';

export interface CachedOfficeSession {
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

export interface AccountPasswordCapability {
  hasPasswordProvider: boolean;
  hasGoogleProvider: boolean;
  isGoogleOnly: boolean;
  canChangePassword: boolean;
  providerIds: string[];
}

export interface AuthUserLike {
  uid?: string | null;
  email?: string | null;
  providerData?: ReadonlyArray<{ providerId?: string | null }> | null;
}

export interface PasswordResetDeps {
  sendReset?: (email: string) => Promise<void>;
}

export interface ChangePasswordDeps {
  createCredential?: (email: string, password: string) => AuthCredential;
  reauthenticate?: (user: AuthUserLike, credential: AuthCredential) => Promise<unknown>;
  updateUserPassword?: (user: AuthUserLike, newPassword: string) => Promise<void>;
}

function extractFirebaseErrorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    return String((error as { code?: unknown }).code || '').trim().toLowerCase();
  }
  if (error instanceof Error) {
    const match = error.message.match(/auth\/[a-z0-9-]+/i);
    if (match) return match[0].toLowerCase();
  }
  return '';
}

export function isValidEmailAddress(email: string): boolean {
  const trimmed = email.trim();
  if (!trimmed || trimmed.length > 254) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed);
}

export function isOfficeHashRoute(hash: string): boolean {
  const normalized = (hash || '').trim().toLowerCase();
  return normalized === '#office' || normalized.startsWith('#office/');
}

function scopedPrefKey(base: string, uid?: string): string {
  return uid && isValidUid(uid) ? `${base}__${uid}` : base;
}

/**
 * Desktop Office PC preference: which physical Office PC this workstation represents.
 * Strictly isolated from Mobile Staff profile & "Send To PC" target preferences.
 */
export function loadSavedOfficePcIdentity(uid?: string): OfficePcName | null {
  if (typeof window === 'undefined') return null;
  try {
    if (uid && isValidUid(uid)) {
      const scoped = sanitizeOfficePcName(localStorage.getItem(scopedPrefKey(OFFICE_PC_IDENTITY_KEY, uid)));
      if (scoped) return scoped;
      const boundUid = localStorage.getItem(OFFICE_PC_BOUND_UID_KEY);
      if (boundUid && boundUid !== uid) {
        return null;
      }
    }
    const saved = sanitizeOfficePcName(localStorage.getItem(OFFICE_PC_IDENTITY_KEY));
    return saved || null;
  } catch {
    return null;
  }
}

export function saveOfficePcIdentity(pc: OfficePcName, uid?: string): OfficePcName {
  const valid = sanitizeOfficePcName(pc);
  if (!valid) return '';
  try {
    if (uid && isValidUid(uid)) {
      localStorage.setItem(scopedPrefKey(OFFICE_PC_IDENTITY_KEY, uid), valid);
      if (!localStorage.getItem(OFFICE_PC_BOUND_UID_KEY)) {
        localStorage.setItem(OFFICE_PC_BOUND_UID_KEY, uid);
      }
    } else {
      localStorage.setItem(OFFICE_PC_IDENTITY_KEY, valid);
    }
  } catch {
    // Ignore storage error
  }
  return valid;
}

export function clearOfficePcIdentity(uid?: string): void {
  try {
    if (uid && isValidUid(uid)) {
      localStorage.removeItem(scopedPrefKey(OFFICE_PC_IDENTITY_KEY, uid));
      if (localStorage.getItem(OFFICE_PC_BOUND_UID_KEY) === uid) {
        localStorage.removeItem(OFFICE_PC_BOUND_UID_KEY);
      }
    }
    localStorage.removeItem(OFFICE_PC_IDENTITY_KEY);
    localStorage.removeItem(OFFICE_PC_BOUND_UID_KEY);
  } catch {
    // Ignore storage error
  }
}

/**
 * Mobile Staff preference: which Office PC the mobile user sends files to.
 * Strictly isolated from Desktop Office PC workstation identity (`sitedrop_my_pc`).
 */
export function loadMobileTargetPcPreference(uid?: string): OfficePcName | null {
  if (typeof window === 'undefined') return null;
  try {
    if (uid && isValidUid(uid)) {
      const scoped = sanitizeOfficePcName(localStorage.getItem(scopedPrefKey(TARGET_PC_STORAGE_KEY, uid)));
      if (scoped) return scoped;
    }
    const legacy = sanitizeOfficePcName(localStorage.getItem(TARGET_PC_STORAGE_KEY));
    return legacy || null;
  } catch {
    return null;
  }
}

export function saveMobileTargetPcPreference(pc: OfficePcName, uid?: string): OfficePcName {
  const valid = sanitizeOfficePcName(pc);
  if (!valid) return '';
  try {
    if (uid && isValidUid(uid)) {
      localStorage.setItem(scopedPrefKey(TARGET_PC_STORAGE_KEY, uid), valid);
    } else {
      localStorage.setItem(TARGET_PC_STORAGE_KEY, valid);
    }
  } catch {
    // Ignore storage error
  }
  return valid;
}

export function clearMobileTargetPcPreference(uid?: string): void {
  if (typeof localStorage === 'undefined') return;
  try {
    if (uid && isValidUid(uid)) {
      localStorage.removeItem(scopedPrefKey(TARGET_PC_STORAGE_KEY, uid));
    }
    localStorage.removeItem(TARGET_PC_STORAGE_KEY);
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

export function loadCachedOfficeSession(): CachedOfficeSession | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(OFFICE_SESSION_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedOfficeSession>;
    if (parsed?.verified !== true) return null;
    return {
      verified: true,
      uid: typeof parsed.uid === 'string' ? parsed.uid.trim() : '',
      email: typeof parsed.email === 'string' ? parsed.email.trim() : '',
      verifiedAt: typeof parsed.verifiedAt === 'number' ? parsed.verifiedAt : 0,
    };
  } catch {
    return null;
  }
}

export function hasCachedOfficeSession(): boolean {
  return loadCachedOfficeSession() !== null;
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

export type OfficeAccessDenialReason =
  | 'authorized'
  | 'not-authorized'
  | 'operator-disabled'
  | 'email-unverified'
  | 'permission-denied'
  | 'connection-error';

export interface OfficeOperatorCheckResult {
  authorized: boolean;
  isAdmin: boolean;
  reason: OfficeAccessDenialReason;
  message?: string;
  errorCode?: string;
  fromOfflineCache?: boolean;
}

export interface OfficeOperatorCheckDeps {
  readOperatorDoc?: (
    uid: string
  ) => Promise<{ exists: boolean; data?: Record<string, unknown> | null }>;
  isOffline?: () => boolean;
  loadCachedSession?: () => CachedOfficeSession | null;
}

function extractFirestoreErrorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    return String((error as { code?: unknown }).code || '')
      .trim()
      .toLowerCase();
  }
  if (error instanceof Error) {
    const match = error.message.match(
      /(permission-denied|unavailable|deadline-exceeded|failed-precondition|unauthenticated|network-request-failed)/i
    );
    if (match) return match[1].toLowerCase();
  }
  return '';
}

function evaluateOperatorSnapshotData(
  user: Pick<User, 'uid' | 'email' | 'emailVerified'>,
  exists: boolean,
  data?: Record<string, unknown> | null
): OfficeOperatorCheckResult {
  if (exists) {
    const isActive = data?.active === true;
    const officeId = typeof data?.officeId === 'string' ? data.officeId : '';
    const validOffice = !officeId || officeId === SHARED_OFFICE_ID;
    if (isActive && validOffice) {
      return {
        authorized: true,
        isAdmin: false,
        reason: 'authorized',
      };
    }
    return {
      authorized: false,
      isAdmin: false,
      reason: 'operator-disabled',
      message: 'Office PC access for this account has been disabled by an administrator.',
    };
  }

  const normalizedEmail = (user.email || '').trim().toLowerCase();
  if (normalizedEmail === BOOTSTRAPPED_ADMIN_EMAIL && user.emailVerified !== true) {
    return {
      authorized: false,
      isAdmin: false,
      reason: 'email-unverified',
      message:
        'Please verify your administrator email address (or sign in with Google) to activate Office PC administrator access.',
    };
  }

  return {
    authorized: false,
    isAdmin: false,
    reason: 'not-authorized',
    message:
      'Your account has Mobile Staff access, but Office PC access is not enabled yet. Request access from your administrator below.',
  };
}

function classifyOperatorCheckError(
  user: Pick<User, 'uid'>,
  error: unknown,
  deps?: Pick<OfficeOperatorCheckDeps, 'isOffline' | 'loadCachedSession'>
): OfficeOperatorCheckResult {
  const code = extractFirestoreErrorCode(error);
  if (code === 'permission-denied' || code.endsWith('/permission-denied')) {
    return {
      authorized: false,
      isAdmin: false,
      reason: 'permission-denied',
      errorCode: code,
      message:
        'Firestore denied permission while verifying Office PC access. Ensure the latest Firestore security rules are deployed, then click Retry.',
    };
  }

  const offline =
    deps?.isOffline !== undefined
      ? deps.isOffline()
      : typeof navigator !== 'undefined' && navigator.onLine === false;

  if (offline) {
    const cached = (deps?.loadCachedSession ?? loadCachedOfficeSession)();
    if (cached && cached.uid && cached.uid === user.uid) {
      return {
        authorized: true,
        isAdmin: false,
        reason: 'authorized',
        fromOfflineCache: true,
      };
    }
  }

  return {
    authorized: false,
    isAdmin: false,
    reason: 'connection-error',
    errorCode: code || (offline ? 'offline' : 'unavailable'),
    message: offline
      ? 'You are offline and this account has not been verified for Office PC access on this computer yet. Connect to the internet and click Retry.'
      : 'Could not reach Firestore to verify Office PC access. Check your internet connection and click Retry.',
  };
}

/**
 * Checks whether the signed-in Firebase user is authorized as an Office PC Operator,
 * returning structured diagnostics distinguishing missing permissions, disabled operator
 * records, Firestore permission-denied errors, and connection failures.
 */
export async function checkOfficeOperatorAccess(
  user: Pick<User, 'uid' | 'email' | 'emailVerified'> | null | undefined,
  deps?: OfficeOperatorCheckDeps
): Promise<OfficeOperatorCheckResult> {
  if (!user || !isValidUid(user.uid)) {
    return {
      authorized: false,
      isAdmin: false,
      reason: 'not-authorized',
    };
  }

  if (isBootstrappedAdminUser(user as User)) {
    return {
      authorized: true,
      isAdmin: true,
      reason: 'authorized',
    };
  }

  try {
    if (deps?.readOperatorDoc) {
      const res = await deps.readOperatorDoc(user.uid);
      return evaluateOperatorSnapshotData(user, res.exists, res.data);
    }

    const snap = await getDoc(doc(db, 'office_operators', user.uid));
    return evaluateOperatorSnapshotData(
      user,
      snap.exists(),
      snap.exists() ? (snap.data() as Record<string, unknown>) : null
    );
  } catch (err) {
    return classifyOperatorCheckError(user, err, deps);
  }
}

/**
 * Real-time listener on `office_operators/{uid}` for the signed-in user so Desktop EXE
 * and Website `/#office` automatically unlock immediately after an admin approves access
 * (and revoke immediately if an admin disables access).
 */
export function subscribeMyOfficeOperatorStatus(
  user: Pick<User, 'uid' | 'email' | 'emailVerified'>,
  onChange: (result: OfficeOperatorCheckResult) => void
): () => void {
  if (!user || !isValidUid(user.uid)) {
    return () => undefined;
  }

  if (isBootstrappedAdminUser(user as User)) {
    onChange({
      authorized: true,
      isAdmin: true,
      reason: 'authorized',
    });
    return () => undefined;
  }

  return onSnapshot(
    doc(db, 'office_operators', user.uid),
    (snap) => {
      onChange(
        evaluateOperatorSnapshotData(
          user,
          snap.exists(),
          snap.exists() ? (snap.data() as Record<string, unknown>) : null
        )
      );
    },
    (err) => {
      onChange(classifyOperatorCheckError(user, err));
    }
  );
}

/**
 * Boolean helper matching server-side Firestore rules:
 * - Bootstrapped verified admin email, OR
 * - Existing document at /office_operators/{uid} with active == true (and officeId == 'main-site-office').
 */
export async function checkIsOfficeOperator(user: User | null | undefined): Promise<boolean> {
  const result = await checkOfficeOperatorAccess(user);
  return result.authorized;
}

export async function ensureAuthPersistence(): Promise<void> {
  try {
    await authPersistenceReady;
    await setPersistence(auth, browserLocalPersistence);
  } catch {
    // Persistence may already be configured or restricted in private browsing
  }
}

/**
 * Waits for Firebase Auth persistence and initial auth-state restoration to settle
 * before the UI decides whether to display the login screen.
 */
export async function waitForFirebaseAuthReady(): Promise<User | null> {
  await authPersistenceReady;
  if (typeof auth.authStateReady === 'function') {
    await auth.authStateReady();
  }
  return auth.currentUser;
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

/**
 * Inspects a Firebase Auth user's linked providers to determine whether
 * email/password changes are supported or if the account is managed by Google Sign-In.
 */
export function getAccountPasswordCapability(
  user?: AuthUserLike | null
): AccountPasswordCapability {
  const target = user === undefined ? auth.currentUser : user;
  const providerIds = (target?.providerData ?? [])
    .map((p) => (typeof p?.providerId === 'string' ? p.providerId.trim().toLowerCase() : ''))
    .filter(Boolean);

  const hasPasswordProvider = providerIds.includes('password');
  const hasGoogleProvider = providerIds.includes('google.com');
  const isGoogleOnly = hasGoogleProvider && !hasPasswordProvider;
  const canChangePassword = Boolean(target && target.email && hasPasswordProvider);

  return {
    hasPasswordProvider,
    hasGoogleProvider,
    isGoogleOnly,
    canChangePassword,
    providerIds,
  };
}

/**
 * Sends a Firebase password reset email without revealing whether an account exists
 * (anti-enumeration: `auth/user-not-found` returns the exact same generic success message).
 */
export async function requestPasswordReset(
  email: string,
  deps?: PasswordResetDeps
): Promise<{ message: string }> {
  const normalized = email.trim();
  if (!isValidEmailAddress(normalized)) {
    throw new Error('Enter a valid email address.');
  }

  const sendFn =
    deps?.sendReset ?? ((targetEmail: string) => sendPasswordResetEmail(auth, targetEmail));

  try {
    await sendFn(normalized);
    return { message: GENERIC_PASSWORD_RESET_SUCCESS_MESSAGE };
  } catch (err) {
    const code = extractFirebaseErrorCode(err);
    // Anti-enumeration: never disclose whether the email is registered
    if (code === 'auth/user-not-found') {
      return { message: GENERIC_PASSWORD_RESET_SUCCESS_MESSAGE };
    }
    if (code === 'auth/invalid-email' || code === 'auth/missing-email') {
      throw new Error('Enter a valid email address.');
    }
    if (code === 'auth/too-many-requests') {
      throw new Error('Too many reset requests. Please wait a minute and try again.');
    }
    if (
      code === 'auth/network-request-failed' ||
      (typeof navigator !== 'undefined' && navigator.onLine === false)
    ) {
      throw new Error('No internet connection. Check Wi-Fi or mobile data and try again.');
    }
    throw new Error('Could not send reset email right now. Please try again shortly.');
  }
}

export interface PasswordChangeInput {
  currentPassword: string;
  newPassword: string;
  confirmPassword: string;
}

export function validatePasswordChangeInputs(input: PasswordChangeInput): string | null {
  if (!input.currentPassword) {
    return 'Enter your current password.';
  }
  if (!input.newPassword) {
    return 'Enter a new password.';
  }
  if (input.newPassword.length < MIN_PASSWORD_LENGTH) {
    return `New password must be at least ${MIN_PASSWORD_LENGTH} characters.`;
  }
  if (input.newPassword === input.currentPassword) {
    return 'New password must be different from your current password.';
  }
  if (input.newPassword !== input.confirmPassword) {
    return 'New password and confirmation do not match.';
  }
  return null;
}

/**
 * Securely updates the signed-in user's password by reauthenticating with their
 * current password via Firebase EmailAuthProvider BEFORE calling updatePassword().
 */
export async function changeCurrentUserPassword(
  input: PasswordChangeInput,
  options?: { user?: AuthUserLike | null; deps?: ChangePasswordDeps }
): Promise<{ message: string }> {
  const validationError = validatePasswordChangeInputs(input);
  if (validationError) {
    throw new Error(validationError);
  }

  const targetUser = options?.user !== undefined ? options.user : auth.currentUser;
  if (!targetUser || !targetUser.email) {
    throw new Error('Please sign in again before changing your password.');
  }

  const capability = getAccountPasswordCapability(targetUser);
  if (capability.isGoogleOnly) {
    throw new Error(
      'This account uses Google Sign-In. Manage your password in your Google Account settings.'
    );
  }
  if (!capability.hasPasswordProvider) {
    throw new Error('Password changes are only available for email and password accounts.');
  }

  const createCred =
    options?.deps?.createCredential ??
    ((email: string, pw: string) => EmailAuthProvider.credential(email, pw));
  const reauthFn =
    options?.deps?.reauthenticate ??
    ((u: AuthUserLike, cred: AuthCredential) => reauthenticateWithCredential(u as User, cred));
  const updatePwFn =
    options?.deps?.updateUserPassword ??
    ((u: AuthUserLike, nextPw: string) => updatePassword(u as User, nextPw));

  try {
    const credential = createCred(targetUser.email, input.currentPassword);
    await reauthFn(targetUser, credential);
  } catch (err) {
    const code = extractFirebaseErrorCode(err);
    if (
      code === 'auth/wrong-password' ||
      code === 'auth/invalid-credential' ||
      code === 'auth/invalid-login-credentials'
    ) {
      throw new Error('Current password is incorrect.');
    }
    if (code === 'auth/too-many-requests') {
      throw new Error('Too many attempts. Please wait a minute and try again.');
    }
    if (
      code === 'auth/network-request-failed' ||
      (typeof navigator !== 'undefined' && navigator.onLine === false)
    ) {
      throw new Error('No internet connection. Check Wi-Fi or mobile data and try again.');
    }
    if (code === 'auth/requires-recent-login') {
      throw new Error('For security, please sign out and sign back in before changing your password.');
    }
    throw new Error('Could not verify your current password. Please try again.');
  }

  try {
    await updatePwFn(targetUser, input.newPassword);
    return { message: 'Password updated successfully.' };
  } catch (err) {
    const code = extractFirebaseErrorCode(err);
    if (code === 'auth/weak-password' || code === 'auth/password-does-not-meet-requirements') {
      throw new Error(
        `New password does not meet security requirements. Use at least ${MIN_PASSWORD_LENGTH} characters with letters and numbers.`
      );
    }
    if (code === 'auth/requires-recent-login') {
      throw new Error('For security, please sign out and sign back in before changing your password.');
    }
    if (code === 'auth/too-many-requests') {
      throw new Error('Too many attempts. Please wait a minute and try again.');
    }
    if (
      code === 'auth/network-request-failed' ||
      (typeof navigator !== 'undefined' && navigator.onLine === false)
    ) {
      throw new Error('No internet connection. Check Wi-Fi or mobile data and try again.');
    }
    throw new Error('Could not update password. Please try again.');
  }
}

/**
 * Clears account-specific local caches and session metadata on logout or account switch
 * so a subsequent account on the same device never sees previous user data.
 * Mobile profile preferences and Desktop PC preferences are cleaned strictly per mode
 * (or both when requested), and cloud messages, cloud files, Firestore profiles, and
 * Windows Auto-Save disk files are NEVER deleted.
 */
export function clearSensitiveAccountCaches(options?: {
  uid?: string;
  clearOfficeCaches?: boolean;
  clearStaffCaches?: boolean;
}): void {
  const uid = options?.uid || auth.currentUser?.uid || undefined;
  const clearOffice = Boolean(options?.clearOfficeCaches);
  const clearStaff = options?.clearStaffCaches ?? true;

  if (clearStaff) {
    clearCachedStaffSession();
    clearUserProfileCache(uid);
    clearLocalSentStoreForUid(uid);
    clearMobileHistoryCacheForUid(uid);
    clearPendingSentReceiptsForUid(uid);
    clearHiddenMessageIdsForUid(uid);
    clearMobileTargetPcPreference(uid);
  }

  if (clearOffice) {
    clearCachedOfficeSession();
    clearOfficePcIdentity(uid);
    clearPcLocalHistoryStore(uid);
  }

  if (typeof localStorage !== 'undefined') {
    try {
      if (clearStaff) {
        localStorage.removeItem('sitedrop_first_joined_at');
        localStorage.removeItem(FIRST_JOINED_AT_STORAGE_KEY);
        if (uid && isValidUid(uid)) {
          localStorage.removeItem(`${STAFF_PROFILE_SIG_PREFIX}${uid}`);
        }
      }
      if (clearOffice) {
        localStorage.removeItem(SAVED_IDS_STORAGE_KEY);
        localStorage.removeItem(SAVED_PATHS_STORAGE_KEY);
        localStorage.removeItem(LEGACY_SAVED_IDS_STORAGE_KEY);
        localStorage.removeItem(LEGACY_SAVED_PATHS_STORAGE_KEY);
        localStorage.removeItem(PC_READ_TIMESTAMPS_KEY);
      }
    } catch {
      // Ignore storage errors
    }
  }

  if (typeof sessionStorage !== 'undefined') {
    try {
      sessionStorage.clear();
    } catch {
      // Ignore sessionStorage errors
    }
  }
}

export async function signInOfficeWithEmail(email: string, password: string): Promise<User> {
  await ensureAuthPersistence();
  const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
  return cred.user;
}

export async function signInStaffWithEmail(email: string, password: string): Promise<User> {
  await ensureAuthPersistence();
  const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
  markStaffSessionVerified(cred.user.uid, cred.user.email);
  return cred.user;
}

export async function registerStaffWithEmail(email: string, password: string): Promise<User> {
  await ensureAuthPersistence();
  const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
  markStaffSessionVerified(cred.user.uid, cred.user.email);
  return cred.user;
}

export async function signInStaffWithGoogle(): Promise<User> {
  await ensureAuthPersistence();
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  const cred = await signInWithPopup(auth, provider);
  markStaffSessionVerified(cred.user.uid, cred.user.email);
  return cred.user;
}

export async function signOutOffice(): Promise<void> {
  const uid = auth.currentUser?.uid;
  clearSensitiveAccountCaches({ uid, clearOfficeCaches: true, clearStaffCaches: false });
  await signOut(auth);
}

export async function signOutStaff(): Promise<void> {
  const uid = auth.currentUser?.uid;
  clearSensitiveAccountCaches({ uid, clearOfficeCaches: false, clearStaffCaches: true });
  await signOut(auth);
}
