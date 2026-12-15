import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  detectSiteDropPlatform,
  resolveDesiredAppMode,
  resolveSiteDropRouteScreen,
  type SiteDropPlatform,
} from '../src/lib/authRouting';
import {
  clearSensitiveAccountCaches,
  loadMobileTargetPcPreference,
  loadSavedOfficePcIdentity,
  markOfficeSessionVerified,
  markStaffSessionVerified,
  saveMobileTargetPcPreference,
  saveOfficePcIdentity,
} from '../src/lib/officeAuth';
import { loadUserProfile, saveUserProfile } from '../src/lib/profileStore';

function installMockStorage() {
  const localMap = new Map<string, string>();
  const sessionMap = new Map<string, string>();

  const makeStorage = (map: Map<string, string>): Storage => ({
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  });

  const localStorageMock = makeStorage(localMap);
  const sessionStorageMock = makeStorage(sessionMap);
  const mockWindow = Object.assign(Object.create(globalThis), {
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    localStorage: localStorageMock,
    sessionStorage: sessionStorageMock,
  });

  Object.defineProperty(globalThis, 'window', {
    value: mockWindow,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'localStorage', {
    value: localStorageMock,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'sessionStorage', {
    value: sessionStorageMock,
    configurable: true,
    writable: true,
  });

  return { localMap, sessionMap };
}

test('Platform detection accurately classifies Android APK, Desktop EXE, Mobile PWA, and Website', () => {
  assert.equal(
    detectSiteDropPlatform({
      siteDropAndroid: { isAndroidApp: () => true },
      userAgent: 'Mozilla/5.0 (Linux; Android 14)',
    }),
    'android-apk'
  );

  assert.equal(
    detectSiteDropPlatform({
      siteDropDesktop: { isDesktopApp: true },
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Electron/32.0',
    }),
    'desktop-exe'
  );

  // Android standalone PWA
  assert.equal(
    detectSiteDropPlatform({
      siteDropAndroid: null,
      siteDropDesktop: null,
      userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/126.0 Mobile Safari/537.36',
      matchMedia: (q) => ({ matches: q === '(display-mode: standalone)' }),
    }),
    'mobile-pwa'
  );

  // iOS standalone PWA
  assert.equal(
    detectSiteDropPlatform({
      siteDropAndroid: null,
      siteDropDesktop: null,
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X)',
      standalone: true,
    }),
    'mobile-pwa'
  );

  // Desktop standalone PWA (Windows Chrome/Edge) stays 'website' so explicit #office works
  assert.equal(
    detectSiteDropPlatform({
      siteDropAndroid: null,
      siteDropDesktop: null,
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0 Safari/537.36',
      userAgentMobile: false,
      matchMedia: (q) => ({ matches: q === '(display-mode: standalone)' }),
    }),
    'website'
  );

  // Regular desktop or mobile web browser
  assert.equal(
    detectSiteDropPlatform({
      siteDropAndroid: null,
      siteDropDesktop: null,
      userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/126.0 Mobile Safari/537.36',
      standalone: false,
      matchMedia: () => ({ matches: false }),
    }),
    'website'
  );
});

test('Android APK always defaults to Mobile Staff mode — never redirects Office Operators to Office PC / Select This PC', () => {
  for (const hash of ['', '#', '#office', '#office/desk']) {
    assert.equal(resolveDesiredAppMode('android-apk', hash), 'staff');

    // Unauthenticated -> Staff login (including after logout / password reset)
    assert.equal(
      resolveSiteDropRouteScreen({
        platform: 'android-apk',
        hash,
        authReady: true,
        isAuthenticated: false,
        isOperator: false,
      }),
      'staff-login'
    );

    // Authenticated regular staff -> Mobile Staff app
    assert.equal(
      resolveSiteDropRouteScreen({
        platform: 'android-apk',
        hash,
        authReady: true,
        isAuthenticated: true,
        isOperator: false,
      }),
      'staff-app'
    );

    // Authenticated Office Operator -> Mobile Staff app (NEVER office-dashboard)
    assert.equal(
      resolveSiteDropRouteScreen({
        platform: 'android-apk',
        hash,
        authReady: true,
        isAuthenticated: true,
        isOperator: true,
      }),
      'staff-app'
    );
  }
});

test('Mobile PWA defaults to Mobile Staff mode even for authorized Office Operators', () => {
  for (const hash of ['', '#', '#office']) {
    assert.equal(resolveDesiredAppMode('mobile-pwa', hash), 'staff');
    assert.equal(
      resolveSiteDropRouteScreen({
        platform: 'mobile-pwa',
        hash,
        authReady: true,
        isAuthenticated: false,
        isOperator: false,
      }),
      'staff-login'
    );
    assert.equal(
      resolveSiteDropRouteScreen({
        platform: 'mobile-pwa',
        hash,
        authReady: true,
        isAuthenticated: true,
        isOperator: true,
      }),
      'staff-app'
    );
  }
});

test('Desktop EXE defaults to Office PC mode while strictly enforcing server-verified Office Operator authorization', () => {
  for (const hash of ['', '#', '#office']) {
    assert.equal(resolveDesiredAppMode('desktop-exe', hash), 'office');

    // Unauthenticated on Desktop EXE -> Office PC login (preserved across password reset)
    assert.equal(
      resolveSiteDropRouteScreen({
        platform: 'desktop-exe',
        hash,
        authReady: true,
        isAuthenticated: false,
        isOperator: false,
      }),
      'office-login'
    );

    // Authorized Office Operator -> Office PC Dashboard
    assert.equal(
      resolveSiteDropRouteScreen({
        platform: 'desktop-exe',
        hash,
        authReady: true,
        isAuthenticated: true,
        isOperator: true,
      }),
      'office-dashboard'
    );

    // Non-operator Staff on Desktop EXE -> Access Denied (NEVER granted privileges by device type!)
    assert.equal(
      resolveSiteDropRouteScreen({
        platform: 'desktop-exe',
        hash,
        authReady: true,
        isAuthenticated: true,
        isOperator: false,
      }),
      'office-access-denied'
    );
  }
});

test('Website respects explicit #office route while defaulting `/` to Mobile Staff mode', () => {
  // Default `/` route on Website
  assert.equal(resolveDesiredAppMode('website', ''), 'staff');
  assert.equal(
    resolveSiteDropRouteScreen({
      platform: 'website',
      hash: '',
      authReady: true,
      isAuthenticated: false,
      isOperator: false,
    }),
    'staff-login'
  );
  // Authorized operator on `/` Website gets Mobile Staff mode (no forced Office PC redirect)
  assert.equal(
    resolveSiteDropRouteScreen({
      platform: 'website',
      hash: '',
      authReady: true,
      isAuthenticated: true,
      isOperator: true,
    }),
    'staff-app'
  );

  // Explicit `#office` route on Website
  for (const officeHash of ['#office', '#OFFICE', '#office/settings']) {
    assert.equal(resolveDesiredAppMode('website', officeHash), 'office');
    assert.equal(
      resolveSiteDropRouteScreen({
        platform: 'website',
        hash: officeHash,
        authReady: true,
        isAuthenticated: false,
        isOperator: false,
      }),
      'office-login'
    );
    assert.equal(
      resolveSiteDropRouteScreen({
        platform: 'website',
        hash: officeHash,
        authReady: true,
        isAuthenticated: true,
        isOperator: true,
      }),
      'office-dashboard'
    );
    assert.equal(
      resolveSiteDropRouteScreen({
        platform: 'website',
        hash: officeHash,
        authReady: true,
        isAuthenticated: true,
        isOperator: false,
      }),
      'office-access-denied'
    );
  }
});

test('All platforms wait for Firebase Auth initialization before showing any login screen', () => {
  const platforms: SiteDropPlatform[] = ['android-apk', 'mobile-pwa', 'desktop-exe', 'website'];
  for (const platform of platforms) {
    for (const hash of ['', '#office']) {
      assert.equal(
        resolveSiteDropRouteScreen({
          platform,
          hash,
          authReady: false,
          isAuthenticated: false,
          isOperator: false,
        }),
        'loading'
      );
    }
  }
});

test('Same authorized account simultaneously separates mobile profile/target preferences from desktop PC preferences', () => {
  installMockStorage();
  const sharedUid = 'uid_operator_shehzad_999';

  // Mobile Staff session preferences
  markStaffSessionVerified(sharedUid, 'shehzadrajri@gmail.com');
  saveUserProfile(
    { uid: sharedUid, name: 'Shehzad', role: 'Project Manager', avatar: '' },
    sharedUid
  );
  saveMobileTargetPcPreference('Qadeer PC', sharedUid);

  // Desktop Office PC preferences
  markOfficeSessionVerified('shehzadrajri@gmail.com', sharedUid);
  saveOfficePcIdentity('Accounts PC', sharedUid);

  assert.equal(loadUserProfile(sharedUid).name, 'Shehzad');
  assert.equal(loadMobileTargetPcPreference(sharedUid), 'Qadeer PC');
  assert.equal(loadSavedOfficePcIdentity(sharedUid), 'Accounts PC');

  // Signing out of Mobile Staff clears mobile caches WITHOUT touching Desktop PC identity
  clearSensitiveAccountCaches({
    uid: sharedUid,
    clearOfficeCaches: false,
    clearStaffCaches: true,
  });
  assert.equal(loadUserProfile(sharedUid).name, '');
  assert.equal(loadMobileTargetPcPreference(sharedUid), null);
  assert.equal(loadSavedOfficePcIdentity(sharedUid), 'Accounts PC');

  // Re-save mobile profile, then sign out of Desktop Office -> Desktop PC cleared WITHOUT touching Mobile profile
  saveUserProfile(
    { uid: sharedUid, name: 'Shehzad', role: 'Project Manager', avatar: '' },
    sharedUid
  );
  saveMobileTargetPcPreference('Qadeer PC', sharedUid);

  clearSensitiveAccountCaches({
    uid: sharedUid,
    clearOfficeCaches: true,
    clearStaffCaches: false,
  });
  assert.equal(loadSavedOfficePcIdentity(sharedUid), null);
  assert.equal(loadUserProfile(sharedUid).name, 'Shehzad');
  assert.equal(loadMobileTargetPcPreference(sharedUid), 'Qadeer PC');
});

test('Source verification: SiteDropRouter, signOutOffice hash preservation, and Firestore server-side authorization', () => {
  const read = (relPath: string) =>
    fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');

  const appSrc = read('src/App.tsx');
  const officeAuthSrc = read('src/lib/officeAuth.ts');
  const rulesSrc = read('firestore.rules');

  // SiteDropRouter uses deterministic platform + route resolver and checks operator authorization
  assert.match(appSrc, /detectSiteDropPlatform/);
  assert.match(appSrc, /resolveSiteDropRouteScreen/);
  assert.match(appSrc, /checkOfficeOperatorAccess\(user\)/);
  assert.match(appSrc, /waitForFirebaseAuthReady/);

  // signOutOffice does NOT wipe `#office` hash so Website `/#office` keeps Office mode for password reset & re-login
  assert.doesNotMatch(officeAuthSrc, /window\.location\.hash\s*=\s*['"]['"]/);

  // Server-side Firestore rules still enforce Office Operator authorization
  assert.match(rulesSrc, /function isOfficeOperator\(\)/);
});
