import { isOfficeHashRoute } from './officeAuth';

export type SiteDropPlatform = 'android-apk' | 'mobile-pwa' | 'desktop-exe' | 'website';
export type SiteDropAppMode = 'staff' | 'office';
export type SiteDropRouteScreen =
  | 'loading'
  | 'staff-login'
  | 'staff-app'
  | 'office-login'
  | 'office-access-denied'
  | 'office-dashboard';

export interface PlatformDetectionEnv {
  siteDropAndroid?: {
    isAndroidApp?: () => boolean;
  } | null;
  siteDropDesktop?: {
    isDesktopApp?: boolean;
    saveFile?: unknown;
    saveFileToDisk?: unknown;
  } | null;
  userAgent?: string;
  userAgentMobile?: boolean;
  standalone?: boolean;
  matchMedia?: (query: string) => { matches: boolean };
}

export interface RouteResolutionInput {
  platform: SiteDropPlatform;
  hash: string;
  authReady: boolean;
  isAuthenticated: boolean;
  isOperator: boolean;
}

/**
 * Detects whether the app is running inside the native Android APK WebView bridge.
 */
export function isAndroidApkEnv(env?: PlatformDetectionEnv): boolean {
  const bridge =
    env !== undefined
      ? env.siteDropAndroid
      : typeof window !== 'undefined'
        ? window.siteDropAndroid
        : undefined;
  if (!bridge) return false;
  if (typeof bridge.isAndroidApp === 'function') {
    try {
      return Boolean(bridge.isAndroidApp());
    } catch {
      return true;
    }
  }
  return true;
}

/**
 * Detects whether the app is running inside the SiteDrop Windows Desktop EXE (Electron).
 */
export function isDesktopExeEnv(env?: PlatformDetectionEnv): boolean {
  const bridge =
    env !== undefined
      ? env.siteDropDesktop
      : typeof window !== 'undefined'
        ? window.siteDropDesktop
        : undefined;
  if (!bridge) return false;
  return Boolean(
    bridge.isDesktopApp ||
      typeof bridge.saveFile === 'function' ||
      typeof bridge.saveFileToDisk === 'function'
  );
}

/**
 * Detects whether the app is running as an installed Mobile PWA (standalone/fullscreen/minimal-ui
 * on a mobile device). Desktop browsers & Desktop PWAs are classified as 'website' so explicit
 * `#office` routing continues to work identically.
 */
export function isMobilePwaEnv(env?: PlatformDetectionEnv): boolean {
  if (isAndroidApkEnv(env) || isDesktopExeEnv(env)) return false;

  const hasWindow = typeof window !== 'undefined';
  const hasNavigator = typeof navigator !== 'undefined';

  const navStandalone =
    env?.standalone !== undefined
      ? Boolean(env.standalone)
      : hasNavigator &&
        Boolean((navigator as Navigator & { standalone?: boolean }).standalone);

  const matchMediaFn =
    env?.matchMedia ??
    (hasWindow && typeof window.matchMedia === 'function'
      ? (q: string) => window.matchMedia(q)
      : undefined);

  const displayStandalone =
    navStandalone ||
    Boolean(
      matchMediaFn &&
        (matchMediaFn('(display-mode: standalone)').matches ||
          matchMediaFn('(display-mode: fullscreen)').matches ||
          matchMediaFn('(display-mode: minimal-ui)').matches)
    );

  if (!displayStandalone) return false;

  const ua =
    env?.userAgent !== undefined
      ? env.userAgent
      : hasNavigator
        ? navigator.userAgent || ''
        : '';
  const uaDataMobile =
    env?.userAgentMobile !== undefined
      ? Boolean(env.userAgentMobile)
      : hasNavigator &&
        Boolean((navigator as Navigator & { userAgentData?: { mobile?: boolean } }).userAgentData?.mobile);

  return uaDataMobile || /android|iphone|ipad|ipod|mobile|windows phone/i.test(ua);
}

/**
 * Classifies the runtime environment into one of the four SiteDrop surfaces:
 * - 'android-apk'  -> Android native APK WebView
 * - 'desktop-exe'  -> Windows Desktop Electron EXE
 * - 'mobile-pwa'   -> Installed Mobile PWA
 * - 'website'      -> Web browser (desktop or mobile)
 */
export function detectSiteDropPlatform(env?: PlatformDetectionEnv): SiteDropPlatform {
  if (isAndroidApkEnv(env)) return 'android-apk';
  if (isDesktopExeEnv(env)) return 'desktop-exe';
  if (isMobilePwaEnv(env)) return 'mobile-pwa';
  return 'website';
}

/**
 * Determines whether the current surface/route intends Mobile Staff mode or Office PC mode:
 * - Android APK: always defaults to Mobile Staff mode (never auto-opens Office PC / "Select This PC").
 * - Mobile PWA: always defaults to Mobile Staff mode.
 * - Desktop EXE: always defaults to Office PC mode.
 * - Website: respects the existing explicit `#office` route (`/` -> Staff, `/#office` -> Office PC).
 *
 * NOTE: Mode selection NEVER grants privileges. Office PC access STILL requires
 * server-verified Office Operator authorization (`isOperator === true`).
 */
export function resolveDesiredAppMode(platform: SiteDropPlatform, hash: string): SiteDropAppMode {
  if (platform === 'android-apk') return 'staff';
  if (platform === 'mobile-pwa') return 'staff';
  if (platform === 'desktop-exe') return 'office';
  return isOfficeHashRoute(hash) ? 'office' : 'staff';
}

/**
 * Pure, deterministic routing decision for SiteDropRouter.
 * Guarantees:
 * - Waits for Firebase Auth initialization (`authReady`) before displaying any login screen.
 * - Authorized Office Operators on Android APK, Mobile PWA, or Website `/` enter Mobile Staff mode
 *   instead of being forced into Office PC / "Select This PC".
 * - Authorized Office Operators on Desktop EXE or Website `/#office` enter Office PC mode.
 * - Non-operator accounts NEVER receive Office Operator access on any device (including Desktop EXE).
 */
export function resolveSiteDropRouteScreen(input: RouteResolutionInput): SiteDropRouteScreen {
  if (!input.authReady) {
    return 'loading';
  }

  const desiredMode = resolveDesiredAppMode(input.platform, input.hash);

  if (desiredMode === 'office') {
    if (!input.isAuthenticated) {
      return 'office-login';
    }
    if (input.isOperator) {
      return 'office-dashboard';
    }
    return 'office-access-denied';
  }

  if (!input.isAuthenticated) {
    return 'staff-login';
  }

  return 'staff-app';
}
