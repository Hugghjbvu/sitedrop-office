/**
 * Centralized user-friendly error mapper for SiteDrop.
 * Always logs the full raw error to console.error for debugging,
 * and returns a short, plain, 1-line user-facing message.
 */

interface ExtractedErrorInfo {
  name: string;
  code: string;
  message: string;
}

function extractErrorInfo(error: unknown): ExtractedErrorInfo {
  let name = '';
  let code = '';
  let message = '';

  if (typeof error === 'string') {
    message = error;
  } else if (error instanceof Error) {
    name = error.name || '';
    message = error.message || '';
    if ('code' in error && typeof (error as { code?: unknown }).code === 'string') {
      code = (error as { code: string }).code;
    }
  } else if (typeof error === 'object' && error !== null) {
    const obj = error as Record<string, unknown>;
    if (typeof obj.name === 'string') name = obj.name;
    if (typeof obj.code === 'string') code = obj.code;
    if (typeof obj.message === 'string') message = obj.message;
    else if (typeof obj.error === 'string') message = obj.error;
  }

  // Unwrap JSON error payloads (e.g. handleFirestoreError JSON strings) so raw JSON is NEVER shown
  const trimmed = message.trim();
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      if (typeof parsed.code === 'string' && !code) {
        code = parsed.code;
      }
      if (typeof parsed.error === 'string') {
        message = parsed.error;
      } else if (typeof parsed.message === 'string') {
        message = parsed.message;
      } else {
        message = '';
      }
    } catch {
      // Malformed JSON string — discard so raw JSON is never displayed
      message = '';
    }
  }

  return { name, code, message };
}

/**
 * Known short plain-English validation messages thrown by our own client validators
 * (e.g. duplicate PC name, unsupported file extension). Technical errors never pass this check.
 */
const SAFE_VALIDATION_PATTERNS: RegExp[] = [
  /^Enter a valid PC name/i,
  /^"[^"]+" already exists\.$/i,
  /^Unsupported file type/i,
  /^Please select a non-empty file/i,
  /^Voice recording is not supported/i,
  /^Recording was empty/i,
  /^Hold the mic button slightly longer/i,
  /^Auto-Save Folder is supported/i,
  /^Folder write permission ended/i,
  /^Please enter your name/i,
  /^Please choose a valid /i,
  /^Enter your office email/i,
  /^Enter a PC name/i,
  /^PC name cannot be empty/i,
  /^Select a specific person/i,
  /^Cannot send to /i,
  /^Private delivery requires /i,
];

function isTechnicalString(text: string): boolean {
  if (!text) return true;
  if (text.length > 140) return true;
  if (/[{}[\]]/.test(text)) return true;
  if (
    /\b(firebase|firestore|supabase|domexception|typeerror|referenceerror|syntaxerror|abortError|err_|http\/|https?:\/\/|status\s+\d{3}|stack|at\s+\w+\s*\()/i.test(
      text
    )
  ) {
    return true;
  }
  return false;
}

export function getFriendlyErrorMessage(error: unknown): string {
  // Always log full raw error for developers
  console.error('[SiteDrop Error]', error);

  const { name, code, message } = extractErrorInfo(error);
  const combined = `${name} ${code} ${message}`.toLowerCase();

  if (message.startsWith('Direct Wi-Fi: ')) return message;
  if (message.startsWith('Direct Wi-Fi unavailable.')) return 'Direct Wi-Fi: Keep SiteDrop open on the phone and select this PC, then retry.';
  // 0. Explicit Office Wi-Fi / Internet offline prompt & typed transfer errors
  if (combined.includes('connect to office wi-fi with the pc app open')) {
    return 'Connect to Office Wi-Fi with the PC app open, or turn on internet.';
  }
  if (name === 'NativeShareUnavailableError') {
    return 'Shared file is no longer available on this device. Please share it again.';
  }
  if (name === 'UncertainDeliveryError' || combined.includes('ack_lost')) {
    return 'Upload finished, but PC confirmation was lost. Check the PC before resending.';
  }
  if (combined.includes('pick_missing')) {
    return 'Selected file could not be read from gallery. Please pick it again and retry.';
  }
  if (combined.includes('source_read')) {
    return 'Could not read file from phone storage. Check file access and retry.';
  }
  if (combined.includes('pc_connect')) {
    return 'Could not connect to the Office PC on local Wi-Fi. Make sure the PC app is open on the same Wi-Fi.';
  }
  if (combined.includes('lan_stream')) {
    return 'Local Wi-Fi transfer was interrupted while streaming. Tap Retry to send again.';
  }
  if (combined.includes('pc_http_500')) {
    return 'The Office PC could not save this file. Check disk space or the Auto-Save folder on the PC and retry.';
  }
  if (name === 'TransferTimeoutError') {
    return 'Transfer stalled with no progress. Check connection and try again.';
  }
  if (combined.includes('could not start native fast lan transfer')) {
    return 'Selected file could not be read from gallery. Please pick it again and retry.';
  }
  if (combined.includes('could not reach office pc on local wi-fi')) {
    return 'Could not connect to the Office PC on local Wi-Fi. Make sure the PC app is open on the same Wi-Fi.';
  }
  if (name === 'PrivateStorageNotConfiguredError') {
    return 'Private cloud file storage is not deployed yet. Configure the private storage backend before sending cloud files.';
  }
  if (name === 'PrivateStorageAccessDeniedError') {
    return 'You do not have permission to access this private file.';
  }
  if (
    combined.includes('missing or ambiguous recipient') ||
    combined.includes('select a specific authenticated person')
  ) {
    return 'Select a specific person first before sending privately.';
  }

  if (combined.includes('unavailable') && !(typeof navigator !== 'undefined' && navigator.onLine === false)) {
    return 'Service temporarily unavailable. Keep both apps open and retry.';
  }

  // 1. Offline / Network failures
  const browserOffline =
    typeof navigator !== 'undefined' && navigator.onLine === false;
  if (
    browserOffline ||
    combined.includes('client is offline') ||
    combined.includes('failed to fetch') ||
    combined.includes('networkerror') ||
    combined.includes('network-request-failed') ||
    combined.includes('network error') ||
    combined.includes('err_internet_disconnected') ||
    combined.includes('err_network') ||
    combined.includes('load failed') ||
    combined.includes('could not reach cloud firestore') ||
    combined.includes('offline')
  ) {
    return 'No internet connection. Check Wi-Fi or mobile data and try again.';
  }

  // 2. Microphone hardware not found
  if (
    name === 'NotFoundError' ||
    name === 'DevicesNotFoundError' ||
    combined.includes('notfounderror') ||
    combined.includes('requested device not found') ||
    combined.includes('no microphone') ||
    combined.includes('audioinput')
  ) {
    return 'No microphone found on this device.';
  }

  // 3. Clipboard failure (check before NotAllowedError so clipboard permission errors don't say "Microphone")
  if (
    combined.includes('clipboard') ||
    combined.includes('copy image') ||
    combined.includes('copy text')
  ) {
    return 'Could not copy to clipboard. Please try again.';
  }

  // 4. Microphone / camera permission blocked
  if (
    name === 'NotAllowedError' ||
    name === 'PermissionDeniedError' ||
    combined.includes('notallowederror') ||
    combined.includes('permissiondeniederror') ||
    combined.includes('microphone') ||
    combined.includes('getusermedia') ||
    combined.includes('mediadevices')
  ) {
    return 'Microphone access is blocked. Please allow permission in settings.';
  }

  // 5. File size > 250 MB / 50 MB / Payload too large
  if (combined.includes('250 mb') || combined.includes('sitedrop windows app')) {
    return 'Files over 250 MB require the SiteDrop Windows app open on the same Office Wi-Fi.';
  }
  if (combined.includes('require office wi-fi with the pc app open')) {
    return 'Files over 50 MB require Office Wi-Fi with the PC app open.';
  }
  if (
    combined.includes('payload too large') ||
    combined.includes('entity too large') ||
    combined.includes('413') ||
    combined.includes('file is too large') ||
    combined.includes('file too large') ||
    combined.includes('maximum file size') ||
    combined.includes('exceeds maximum') ||
    combined.includes('exceeded the maximum allowed size') ||
    combined.includes('50 mb') ||
    combined.includes('50mb')
  ) {
    return 'Files over 50 MB require Office Wi-Fi with the PC app open.';
  }

  // 6. Login / Auth credential & password policy errors
  if (
    combined.includes('requires-recent-login')
  ) {
    return 'For security, please sign out and sign back in before updating your password.';
  }
  if (
    combined.includes('weak-password') ||
    combined.includes('password-does-not-meet-requirements')
  ) {
    return 'Password must be at least 8 characters and meet security requirements.';
  }
  if (
    combined.includes('invalid-credential') ||
    combined.includes('invalid-login-credentials') ||
    combined.includes('wrong-password') ||
    combined.includes('user-not-found') ||
    combined.includes('invalid-email') ||
    combined.includes('user-disabled')
  ) {
    return 'Incorrect email or password.';
  }

  // 7. Rate limiting
  if (
    combined.includes('too-many-requests') ||
    combined.includes('too many') ||
    combined.includes('rate limit') ||
    combined.includes('429')
  ) {
    return 'Too many attempts. Please wait a minute and try again.';
  }

  // 8. Firestore / Auth permission denied
  if (
    combined.includes('permission-denied') ||
    combined.includes('missing or insufficient permissions') ||
    combined.includes('permission denied') ||
    combined.includes('unauthenticated') ||
    combined.includes('unauthorized') ||
    combined.includes('auth/operation-not-allowed') ||
    combined.includes('401') ||
    combined.includes('403')
  ) {
    return 'Action not allowed. Please sign in again.';
  }

  // 9. Upload / Storage / Transfer / Timeout failures
  if (
    combined.includes('upload') ||
    combined.includes('storage') ||
    combined.includes('supabase') ||
    combined.includes('timeout') ||
    combined.includes('timed out') ||
    combined.includes('webrtc') ||
    combined.includes('datachannel') ||
    combined.includes('could not send') ||
    combined.includes('unable to send') ||
    combined.includes('failed to send') ||
    combined.includes('500') ||
    combined.includes('502') ||
    combined.includes('503') ||
    combined.includes('504')
  ) {
    return 'Could not send file. Please check connection and try again.';
  }

  // 10. Clean known client validation messages (never raw technical errors)
  const cleanMsg = message.trim();
  if (
    cleanMsg &&
    !isTechnicalString(cleanMsg) &&
    SAFE_VALIDATION_PATTERNS.some((pattern) => pattern.test(cleanMsg))
  ) {
    return cleanMsg;
  }

  // 11. Catch-all safe fallback
  return 'Something went wrong. Please try again.';
}
