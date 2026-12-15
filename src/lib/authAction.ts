import {
  applyActionCode,
  checkActionCode,
  confirmPasswordReset,
  sendPasswordResetEmail,
  verifyPasswordResetCode,
  type ActionCodeInfo,
} from 'firebase/auth';
import { auth } from './firebase';

export type FirebaseAuthActionMode =
  | 'resetPassword'
  | 'verifyEmail'
  | 'recoverEmail'
  | 'unknown';

export interface ParsedAuthActionParams {
  mode: FirebaseAuthActionMode;
  rawMode: string;
  oobCode: string;
  continueUrl: string | null;
  lang: string;
}

export interface PasswordRequirementItem {
  id: 'minLength' | 'uppercase' | 'lowercase' | 'numberOrSymbol' | 'match';
  label: string;
  met: boolean;
  required: boolean;
}

export type PasswordStrengthLabel =
  | 'Empty'
  | 'Too short'
  | 'Weak'
  | 'Fair'
  | 'Good'
  | 'Strong';

export interface PasswordStrengthResult {
  score: 0 | 1 | 2 | 3 | 4;
  label: PasswordStrengthLabel;
  requirements: PasswordRequirementItem[];
  meetsMinimumLength: boolean;
  passwordsMatch: boolean;
  canSubmit: boolean;
}

export interface AuthActionErrorInfo {
  code: string;
  message: string;
  isLinkInvalid: boolean;
}

export interface AuthActionDeps {
  verifyPasswordResetCode?: (code: string) => Promise<string>;
  confirmPasswordReset?: (code: string, newPassword: string) => Promise<void>;
  applyActionCode?: (code: string) => Promise<void>;
  checkActionCode?: (code: string) => Promise<Pick<ActionCodeInfo, 'data'>>;
  sendPasswordResetEmail?: (email: string) => Promise<void>;
}

export const AUTH_ACTION_MIN_PASSWORD_LENGTH = 8;
export const AUTH_ACTION_RESEND_SECONDS = 60;
export const AUTH_ACTION_GENERIC_RESET_MESSAGE =
  'If an account exists for that email, a password reset link has been sent. Please check your inbox and spam folder.';

const SENSITIVE_QUERY_KEYS = [
  'oobCode',
  'apiKey',
  'mode',
  'continueUrl',
  'lang',
  'tenantId',
] as const;

const ALLOWED_SITEDROP_GITHUB_ORIGIN = 'https://hugghjbvu.github.io';
const ALLOWED_SITEDROP_GITHUB_PREFIX = '/sitedrop-office';

function extractFirebaseAuthErrorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    return String((error as { code?: unknown }).code || '')
      .trim()
      .toLowerCase();
  }
  if (error instanceof Error) {
    const match = error.message.match(/auth\/[a-z0-9-]+/i);
    if (match) return match[0].toLowerCase();
  }
  return '';
}

export function isValidAuthActionEmail(email: string): boolean {
  const trimmed = email.trim();
  if (!trimmed || trimmed.length > 254) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed);
}

/**
 * Masks an account email address for display after verifying a Firebase action link
 * (for example, "subhan.ali@company.com" -> "su***i@company.com").
 */
export function maskEmailAddress(email: string): string {
  const trimmed = (email || '').trim();
  const atIndex = trimmed.lastIndexOf('@');
  if (atIndex <= 0 || atIndex >= trimmed.length - 1) {
    return '';
  }

  const localPart = trimmed.slice(0, atIndex);
  const domainPart = trimmed.slice(atIndex + 1);

  if (localPart.length <= 2) {
    return `${localPart[0]}***@${domainPart}`;
  }
  if (localPart.length <= 4) {
    return `${localPart[0]}**${localPart[localPart.length - 1]}@${domainPart}`;
  }

  return `${localPart.slice(0, 2)}***${localPart[localPart.length - 1]}@${domainPart}`;
}

/**
 * Evaluates password strength and live requirement checklist items.
 * Enforces at least 8 characters and exact confirmation match before submission.
 */
export function evaluatePasswordStrength(
  password: string,
  confirmPassword = ''
): PasswordStrengthResult {
  const value = password || '';
  const confirm = confirmPassword || '';

  const meetsMinimumLength = value.length >= AUTH_ACTION_MIN_PASSWORD_LENGTH;
  const hasUppercase = /[A-Z]/.test(value);
  const hasLowercase = /[a-z]/.test(value);
  const hasNumber = /[0-9]/.test(value);
  const hasSymbol = /[^A-Za-z0-9]/.test(value);
  const hasNumberOrSymbol = hasNumber || hasSymbol;
  const passwordsMatch = value.length > 0 && confirm.length > 0 && value === confirm;

  const varietyCount =
    Number(hasUppercase) +
    Number(hasLowercase) +
    Number(hasNumber) +
    Number(hasSymbol);

  let score: 0 | 1 | 2 | 3 | 4 = 0;
  let label: PasswordStrengthLabel = 'Empty';

  if (value.length === 0) {
    score = 0;
    label = 'Empty';
  } else if (!meetsMinimumLength) {
    score = 1;
    label = 'Too short';
  } else if (varietyCount <= 1) {
    score = 1;
    label = 'Weak';
  } else if (varietyCount === 2 && value.length < 12) {
    score = 2;
    label = 'Fair';
  } else if (varietyCount === 2 || (varietyCount === 3 && value.length < 12)) {
    score = 3;
    label = 'Good';
  } else {
    score = 4;
    label = 'Strong';
  }

  const requirements: PasswordRequirementItem[] = [
    {
      id: 'minLength',
      label: `At least ${AUTH_ACTION_MIN_PASSWORD_LENGTH} characters`,
      met: meetsMinimumLength,
      required: true,
    },
    {
      id: 'uppercase',
      label: 'One uppercase letter (A–Z)',
      met: hasUppercase,
      required: false,
    },
    {
      id: 'lowercase',
      label: 'One lowercase letter (a–z)',
      met: hasLowercase,
      required: false,
    },
    {
      id: 'numberOrSymbol',
      label: 'One number or symbol (0–9, !@#)',
      met: hasNumberOrSymbol,
      required: false,
    },
    {
      id: 'match',
      label: 'Passwords match',
      met: passwordsMatch,
      required: true,
    },
  ];

  return {
    score,
    label,
    requirements,
    meetsMinimumLength,
    passwordsMatch,
    canSubmit: meetsMinimumLength && passwordsMatch,
  };
}

/**
 * Parses Firebase email action query parameters in memory without logging or persisting them.
 */
export function parseAuthActionParams(search: string): ParsedAuthActionParams {
  const params = new URLSearchParams(search || '');
  const rawMode = (params.get('mode') || '').trim();
  const oobCode = (params.get('oobCode') || '').trim();
  const continueUrlRaw = (params.get('continueUrl') || '').trim();
  const lang = (params.get('lang') || 'en').trim() || 'en';

  let mode: FirebaseAuthActionMode = 'unknown';
  if (rawMode === 'resetPassword' || rawMode === 'verifyEmail' || rawMode === 'recoverEmail') {
    mode = rawMode;
  }

  return {
    mode,
    rawMode,
    oobCode,
    continueUrl: continueUrlRaw || null,
    lang,
  };
}

function isOfficeHash(hash: string): boolean {
  const normalized = (hash || '').trim().toLowerCase();
  return normalized === '#office' || normalized.startsWith('#office/');
}

/**
 * Produces a sanitized path+query+hash string with all Firebase action secrets removed
 * so the browser address bar and session history never retain `oobCode` or `apiKey`.
 */
export function buildCleanHistoryUrl(href: string): string {
  try {
    const parsed = new URL(href);
    for (const key of SENSITIVE_QUERY_KEYS) {
      parsed.searchParams.delete(key);
    }
    if (isOfficeHash(parsed.hash)) {
      parsed.hash = '';
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return './auth-action.html';
  }
}

/**
 * Immediately removes sensitive Firebase action parameters (`oobCode`, `apiKey`, etc.)
 * from the browser address bar and history right after reading them into memory.
 */
export function stripSensitiveActionParamsFromHistory(
  win?: {
    location: { href: string };
    history?: { replaceState?: (data: unknown, unused: string, url?: string | URL | null) => void };
  }
): boolean {
  const target = win ?? (typeof window !== 'undefined' ? window : undefined);
  if (!target?.location?.href || typeof target.history?.replaceState !== 'function') {
    return false;
  }

  try {
    const cleanUrl = buildCleanHistoryUrl(target.location.href);
    target.history.replaceState(null, '', cleanUrl);
    return true;
  } catch {
    return false;
  }
}

/**
 * Validates and sanitizes the "Return to SiteDrop" destination URL.
 * - Blocks open redirects to external origins, protocol-relative URLs, and non-HTTP(S) schemes.
 * - Strictly strips `#office` hashes so returning from password reset NEVER auto-opens
 *   the Office PC dashboard on mobile or desktop.
 * - Defaults safely to `./` (the SiteDrop app root relative to `auth-action.html`).
 */
export function resolveSafeReturnUrl(
  continueUrl?: string | null,
  currentLocation?: { origin: string; pathname: string }
): string {
  const fallback = './';
  const raw = (continueUrl || '').trim();
  if (!raw) return fallback;

  // Reject control chars, protocol-relative URLs, backslash tricks, or dangerous schemes
  if (
    /[\u0000-\u001F\u007F]/.test(raw) ||
    raw.startsWith('//') ||
    raw.includes('\\') ||
    /^(javascript|data|vbscript|file|blob):/i.test(raw)
  ) {
    return fallback;
  }

  const loc =
    currentLocation ??
    (typeof window !== 'undefined'
      ? { origin: window.location.origin, pathname: window.location.pathname }
      : { origin: ALLOWED_SITEDROP_GITHUB_ORIGIN, pathname: `${ALLOWED_SITEDROP_GITHUB_PREFIX}/auth-action.html` });

  let parsed: URL;
  try {
    parsed = new URL(raw, `${loc.origin}${loc.pathname}`);
  } catch {
    return fallback;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return fallback;
  }

  const isSameOrigin = parsed.origin === loc.origin;
  const isOfficialGitHubPagesHost = parsed.origin === ALLOWED_SITEDROP_GITHUB_ORIGIN;
  const isOfficialGitHubPagesApp =
    isOfficialGitHubPagesHost &&
    (parsed.pathname === ALLOWED_SITEDROP_GITHUB_PREFIX ||
      parsed.pathname.startsWith(`${ALLOWED_SITEDROP_GITHUB_PREFIX}/`));

  if (isOfficialGitHubPagesHost && !isOfficialGitHubPagesApp) {
    return fallback;
  }

  if (!isSameOrigin && !isOfficialGitHubPagesApp) {
    return fallback;
  }

  // Prevent looping back to auth-action.html
  if (parsed.pathname.toLowerCase().endsWith('/auth-action.html')) {
    return fallback;
  }

  // Strip sensitive query parameters and never auto-open the Office PC route
  for (const key of SENSITIVE_QUERY_KEYS) {
    parsed.searchParams.delete(key);
  }
  if (isOfficeHash(parsed.hash)) {
    parsed.hash = '';
  }

  if (isSameOrigin) {
    const cleanPath = parsed.pathname || '/';
    return `${cleanPath}${parsed.search}${parsed.hash}`;
  }

  return parsed.toString();
}

export function mapAuthActionError(
  error: unknown,
  context: 'verify-link' | 'reset-password' | 'verify-email' | 'recover-email' | 'request-reset'
): AuthActionErrorInfo {
  const code = extractFirebaseAuthErrorCode(error);

  if (code === 'auth/expired-action-code') {
    return {
      code,
      isLinkInvalid: true,
      message:
        'This security link has expired. For your protection, email links are valid for a limited time.',
    };
  }

  if (code === 'auth/invalid-action-code') {
    return {
      code,
      isLinkInvalid: true,
      message:
        'This security link is invalid or has already been used. Request a new link to continue.',
    };
  }

  if (code === 'auth/user-disabled') {
    return {
      code,
      isLinkInvalid: true,
      message: 'This Site Drop account has been disabled. Contact your site administrator.',
    };
  }

  if (code === 'auth/user-not-found') {
    return {
      code,
      isLinkInvalid: true,
      message: 'We could not find an active account associated with this link.',
    };
  }

  if (code === 'auth/weak-password' || code === 'auth/password-does-not-meet-requirements') {
    return {
      code,
      isLinkInvalid: false,
      message: `Password does not meet security requirements. Use at least ${AUTH_ACTION_MIN_PASSWORD_LENGTH} characters with letters and numbers.`,
    };
  }

  if (code === 'auth/invalid-email' || code === 'auth/missing-email') {
    return {
      code,
      isLinkInvalid: false,
      message: 'Enter a valid email address.',
    };
  }

  if (code === 'auth/too-many-requests') {
    return {
      code,
      isLinkInvalid: false,
      message: 'Too many attempts. Please wait a minute and try again.',
    };
  }

  if (
    code === 'auth/network-request-failed' ||
    (typeof navigator !== 'undefined' && navigator.onLine === false)
  ) {
    return {
      code: code || 'auth/network-request-failed',
      isLinkInvalid: false,
      message: 'No internet connection. Check Wi-Fi or mobile data and try again.',
    };
  }

  if (context === 'verify-link' || context === 'verify-email' || context === 'recover-email') {
    return {
      code: code || 'auth/unknown',
      isLinkInvalid: true,
      message: 'This security link could not be verified. Please request a new link.',
    };
  }

  if (context === 'request-reset') {
    return {
      code: code || 'auth/unknown',
      isLinkInvalid: false,
      message: 'Could not send a reset email right now. Please try again shortly.',
    };
  }

  return {
    code: code || 'auth/unknown',
    isLinkInvalid: false,
    message: 'Could not update your password right now. Please try again.',
  };
}

export async function verifyResetActionCode(
  oobCode: string,
  deps?: AuthActionDeps
): Promise<{ email: string; maskedEmail: string }> {
  const code = (oobCode || '').trim();
  if (!code) {
    throw Object.assign(new Error('Missing action code'), { code: 'auth/invalid-action-code' });
  }

  const verifyFn =
    deps?.verifyPasswordResetCode ?? ((c: string) => verifyPasswordResetCode(auth, c));
  const email = await verifyFn(code);
  return {
    email,
    maskedEmail: maskEmailAddress(email),
  };
}

export async function confirmResetActionPassword(
  oobCode: string,
  newPassword: string,
  deps?: AuthActionDeps
): Promise<void> {
  const code = (oobCode || '').trim();
  if (!code) {
    throw Object.assign(new Error('Missing action code'), { code: 'auth/invalid-action-code' });
  }
  if (!newPassword || newPassword.length < AUTH_ACTION_MIN_PASSWORD_LENGTH) {
    throw Object.assign(new Error('Password too short'), { code: 'auth/weak-password' });
  }

  const confirmFn =
    deps?.confirmPasswordReset ??
    ((c: string, pw: string) => confirmPasswordReset(auth, c, pw));
  await confirmFn(code, newPassword);
}

export async function applyVerifyEmailAction(
  oobCode: string,
  deps?: AuthActionDeps
): Promise<void> {
  const code = (oobCode || '').trim();
  if (!code) {
    throw Object.assign(new Error('Missing action code'), { code: 'auth/invalid-action-code' });
  }

  const applyFn = deps?.applyActionCode ?? ((c: string) => applyActionCode(auth, c));
  await applyFn(code);
}

export async function executeRecoverEmailAction(
  oobCode: string,
  deps?: AuthActionDeps
): Promise<{ restoredEmail: string; maskedEmail: string }> {
  const code = (oobCode || '').trim();
  if (!code) {
    throw Object.assign(new Error('Missing action code'), { code: 'auth/invalid-action-code' });
  }

  const checkFn = deps?.checkActionCode ?? ((c: string) => checkActionCode(auth, c));
  const applyFn = deps?.applyActionCode ?? ((c: string) => applyActionCode(auth, c));

  const info = await checkFn(code);
  const restoredEmail =
    typeof info?.data?.email === 'string' ? info.data.email.trim() : '';

  await applyFn(code);

  return {
    restoredEmail,
    maskedEmail: maskEmailAddress(restoredEmail),
  };
}

/**
 * Requests a new Firebase password reset email with anti-enumeration protection:
 * `auth/user-not-found` returns the exact same generic success response.
 */
export async function requestNewPasswordResetLink(
  email: string,
  deps?: AuthActionDeps
): Promise<{ message: string }> {
  const normalized = (email || '').trim();
  if (!isValidAuthActionEmail(normalized)) {
    throw Object.assign(new Error('Invalid email'), { code: 'auth/invalid-email' });
  }

  const sendFn =
    deps?.sendPasswordResetEmail ??
    ((targetEmail: string) => sendPasswordResetEmail(auth, targetEmail));

  try {
    await sendFn(normalized);
    return { message: AUTH_ACTION_GENERIC_RESET_MESSAGE };
  } catch (err) {
    const code = extractFirebaseAuthErrorCode(err);
    if (code === 'auth/user-not-found') {
      return { message: AUTH_ACTION_GENERIC_RESET_MESSAGE };
    }
    throw err;
  }
}
