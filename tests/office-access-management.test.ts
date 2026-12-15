import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  BOOTSTRAPPED_ADMIN_EMAIL,
  checkOfficeOperatorAccess,
  loadMobileTargetPcPreference,
  loadSavedOfficePcIdentity,
  saveMobileTargetPcPreference,
  saveOfficePcIdentity,
} from '../src/lib/officeAuth';
import {
  buildManagedUserDirectory,
  sanitizePcAccessNote,
} from '../src/lib/officeAccessStore';
import { resolveSiteDropRouteScreen } from '../src/lib/authRouting';
import { loadUserProfile, saveUserProfile } from '../src/lib/profileStore';
import { SHARED_OFFICE_ID } from '../src/types';

function installMockWindowStorage() {
  const store = new Map<string, string>();
  const storage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
  (globalThis as unknown as { localStorage: typeof storage }).localStorage = storage;
  (globalThis as unknown as { window: Record<string, unknown> }).window = {
    localStorage: storage,
  };
  return store;
}

test('Same Firebase account works on Mobile Staff (Android APK) and Desktop EXE (Office PC) once authorized', async () => {
  installMockWindowStorage();
  const sharedUid = 'dualAccessStaffUid123456';

  // Save distinct mobile profile and desktop PC preference for the same UID
  saveUserProfile(
    { uid: sharedUid, name: 'Subhan Ali', role: 'Site Engineer', avatar: '' },
    sharedUid
  );
  saveMobileTargetPcPreference('Accounts PC', sharedUid);
  saveOfficePcIdentity('Estimation PC', sharedUid);

  // 1) Before admin approval:
  const beforeApproval = await checkOfficeOperatorAccess(
    { uid: sharedUid, email: 'subhan@sitedrop.pk', emailVerified: true },
    { readOperatorDoc: async () => ({ exists: false }) }
  );
  assert.equal(beforeApproval.authorized, false);
  assert.equal(beforeApproval.isAdmin, false);
  assert.equal(beforeApproval.reason, 'not-authorized');

  // Android APK still opens Mobile Staff mode immediately
  assert.equal(
    resolveSiteDropRouteScreen({
      platform: 'android-apk',
      hash: '',
      authReady: true,
      isAuthenticated: true,
      isOperator: beforeApproval.authorized,
    }),
    'staff-app'
  );

  // Desktop EXE shows the access-denied gate (allowing Request PC Access) — never auto-grants PC access
  assert.equal(
    resolveSiteDropRouteScreen({
      platform: 'desktop-exe',
      hash: '',
      authReady: true,
      isAuthenticated: true,
      isOperator: beforeApproval.authorized,
    }),
    'office-access-denied'
  );

  // 2) After verified administrator approves office_operators/{uid} (active: true):
  const afterApproval = await checkOfficeOperatorAccess(
    { uid: sharedUid, email: 'subhan@sitedrop.pk', emailVerified: true },
    {
      readOperatorDoc: async () => ({
        exists: true,
        data: { uid: sharedUid, officeId: SHARED_OFFICE_ID, active: true },
      }),
    }
  );
  assert.equal(afterApproval.authorized, true);
  assert.equal(afterApproval.isAdmin, false);
  assert.equal(afterApproval.reason, 'authorized');

  // Same account opens Mobile Staff on Android APK AND Office PC on Desktop EXE simultaneously
  assert.equal(
    resolveSiteDropRouteScreen({
      platform: 'android-apk',
      hash: '',
      authReady: true,
      isAuthenticated: true,
      isOperator: afterApproval.authorized,
    }),
    'staff-app'
  );
  assert.equal(
    resolveSiteDropRouteScreen({
      platform: 'desktop-exe',
      hash: '',
      authReady: true,
      isAuthenticated: true,
      isOperator: afterApproval.authorized,
    }),
    'office-dashboard'
  );

  // Mobile profile & desktop PC workstation preference remain isolated and intact
  assert.equal(loadUserProfile(sharedUid).name, 'Subhan Ali');
  assert.equal(loadMobileTargetPcPreference(sharedUid), 'Accounts PC');
  assert.equal(loadSavedOfficePcIdentity(sharedUid), 'Estimation PC');
});

test('checkOfficeOperatorAccess distinguishes admin, active operator, missing permissions, disabled, unverified admin, permission-denied, and connection errors', async () => {
  // 1. Verified bootstrapped administrator
  const adminRes = await checkOfficeOperatorAccess({
    uid: 'adminUid000000001',
    email: BOOTSTRAPPED_ADMIN_EMAIL.toUpperCase(),
    emailVerified: true,
  });
  assert.equal(adminRes.authorized, true);
  assert.equal(adminRes.isAdmin, true);
  assert.equal(adminRes.reason, 'authorized');

  // 2. Unverified admin email without operator doc -> email-unverified (not auto-granted!)
  const unverifiedAdminRes = await checkOfficeOperatorAccess(
    {
      uid: 'adminUidUnverified01',
      email: BOOTSTRAPPED_ADMIN_EMAIL,
      emailVerified: false,
    },
    { readOperatorDoc: async () => ({ exists: false }) }
  );
  assert.equal(unverifiedAdminRes.authorized, false);
  assert.equal(unverifiedAdminRes.isAdmin, false);
  assert.equal(unverifiedAdminRes.reason, 'email-unverified');

  // 3. Disabled operator record (`active: false`)
  const disabledRes = await checkOfficeOperatorAccess(
    { uid: 'disabledOpUid12345', email: 'op@example.com', emailVerified: true },
    {
      readOperatorDoc: async () => ({
        exists: true,
        data: { uid: 'disabledOpUid12345', officeId: SHARED_OFFICE_ID, active: false },
      }),
    }
  );
  assert.equal(disabledRes.authorized, false);
  assert.equal(disabledRes.reason, 'operator-disabled');

  // 4. Operator record with wrong officeId -> treated as disabled/unauthorized
  const wrongOfficeRes = await checkOfficeOperatorAccess(
    { uid: 'wrongOfficeUid12345', email: 'other@example.com', emailVerified: true },
    {
      readOperatorDoc: async () => ({
        exists: true,
        data: { uid: 'wrongOfficeUid12345', officeId: 'other-office', active: true },
      }),
    }
  );
  assert.equal(wrongOfficeRes.authorized, false);
  assert.equal(wrongOfficeRes.reason, 'operator-disabled');

  // 5. Firestore permission-denied error is distinguished from missing permissions
  const permDeniedRes = await checkOfficeOperatorAccess(
    { uid: 'permDeniedUid12345', email: 'staff@example.com', emailVerified: true },
    {
      readOperatorDoc: async () => {
        const err = Object.assign(new Error('Missing or insufficient permissions.'), {
          code: 'permission-denied',
        });
        throw err;
      },
      isOffline: () => false,
    }
  );
  assert.equal(permDeniedRes.authorized, false);
  assert.equal(permDeniedRes.reason, 'permission-denied');
  assert.equal(permDeniedRes.errorCode, 'permission-denied');

  // 6. Firestore connection / unavailable error while online -> connection-error (with Retry)
  const connErrRes = await checkOfficeOperatorAccess(
    { uid: 'connErrUid12345678', email: 'staff@example.com', emailVerified: true },
    {
      readOperatorDoc: async () => {
        const err = Object.assign(new Error('Failed to get document because the client is offline.'), {
          code: 'unavailable',
        });
        throw err;
      },
      isOffline: () => false,
    }
  );
  assert.equal(connErrRes.authorized, false);
  assert.equal(connErrRes.reason, 'connection-error');
  assert.equal(connErrRes.errorCode, 'unavailable');

  // 7. Offline with matching cached verified office session -> allowed from offline cache
  const offlineCachedOk = await checkOfficeOperatorAccess(
    { uid: 'offlineOpUid123456', email: 'cached@example.com', emailVerified: true },
    {
      readOperatorDoc: async () => {
        throw Object.assign(new Error('offline'), { code: 'unavailable' });
      },
      isOffline: () => true,
      loadCachedSession: () => ({
        verified: true,
        uid: 'offlineOpUid123456',
        email: 'cached@example.com',
        verifiedAt: Date.now(),
      }),
    }
  );
  assert.equal(offlineCachedOk.authorized, true);
  assert.equal(offlineCachedOk.fromOfflineCache, true);

  // 8. Offline with DIFFERENT user's cached session -> MUST NOT grant access
  const offlineWrongUid = await checkOfficeOperatorAccess(
    { uid: 'otherStaffUid12345', email: 'other@example.com', emailVerified: true },
    {
      readOperatorDoc: async () => {
        throw Object.assign(new Error('offline'), { code: 'unavailable' });
      },
      isOffline: () => true,
      loadCachedSession: () => ({
        verified: true,
        uid: 'offlineOpUid123456',
        email: 'cached@example.com',
        verifiedAt: Date.now(),
      }),
    }
  );
  assert.equal(offlineWrongUid.authorized, false);
  assert.equal(offlineWrongUid.reason, 'connection-error');
});

test('buildManagedUserDirectory merges staff profiles, PII emails, operators, requests, and admin cleanly', () => {
  const records = buildManagedUserDirectory({
    staffProfiles: [
      {
        id: 'uidStaffEnabled01',
        uid: 'uidStaffEnabled01',
        officeId: SHARED_OFFICE_ID,
        name: 'Bilal Khan',
        normalizedName: 'bilal khan',
        role: 'Accounts',
        avatar: 'https://example.com/bilal.jpg',
        updatedAt: null,
      },
      {
        id: 'uidStaffMobileOnly',
        uid: 'uidStaffMobileOnly',
        officeId: SHARED_OFFICE_ID,
        name: 'Zainab Tariq',
        normalizedName: 'zainab tariq',
        role: 'Site Supervisor',
        avatar: '',
        updatedAt: null,
      },
      {
        id: 'uidStaffDisabled01',
        uid: 'uidStaffDisabled01',
        officeId: SHARED_OFFICE_ID,
        name: 'Ahsan Raza',
        normalizedName: 'ahsan raza',
        role: 'Procurement',
        avatar: '',
        updatedAt: null,
      },
    ],
    accountMetas: [
      {
        uid: 'uidStaffEnabled01',
        officeId: SHARED_OFFICE_ID,
        email: 'bilal@company.com',
        displayName: 'Bilal Khan',
        mobileActive: true,
        lastSeenAt: null,
        createdAt: null,
        updatedAt: null,
      },
      {
        uid: 'uidStaffMobileOnly',
        officeId: SHARED_OFFICE_ID,
        email: 'zainab@company.com',
        displayName: 'Zainab Tariq',
        mobileActive: true,
        lastSeenAt: null,
        createdAt: null,
        updatedAt: null,
      },
    ],
    operators: [
      {
        uid: 'uidStaffEnabled01',
        officeId: SHARED_OFFICE_ID,
        active: true,
        displayName: 'Bilal Khan',
        createdAt: null,
        updatedAt: null,
      },
      {
        uid: 'uidStaffDisabled01',
        officeId: SHARED_OFFICE_ID,
        active: false,
        displayName: 'Ahsan Raza',
        createdAt: null,
        updatedAt: null,
      },
    ],
    accessRequests: [
      {
        uid: 'uidRequesterPending',
        officeId: SHARED_OFFICE_ID,
        name: 'Subhan Ali',
        email: 'subhan@company.com',
        role: 'Engineer',
        avatar: '',
        note: 'Need Estimation PC access',
        status: 'pending',
        createdAt: null,
        updatedAt: null,
      },
    ],
    currentAdminUser: {
      uid: 'uidVerifiedAdmin01',
      email: BOOTSTRAPPED_ADMIN_EMAIL,
      displayName: 'Shehzad Rajri',
      photoURL: null,
    },
  });

  // Priority order: pending -> admin -> enabled -> disabled -> none
  assert.deepEqual(
    records.map((r) => [r.uid, r.pcAccessStatus]),
    [
      ['uidRequesterPending', 'pending'],
      ['uidVerifiedAdmin01', 'admin'],
      ['uidStaffEnabled01', 'enabled'],
      ['uidStaffDisabled01', 'disabled'],
      ['uidStaffMobileOnly', 'none'],
    ]
  );

  const pending = records[0];
  assert.equal(pending.email, 'subhan@company.com');
  assert.equal(pending.pcAccessEnabled, false);
  assert.equal(pending.accessRequest?.note, 'Need Estimation PC access');

  const admin = records[1];
  assert.equal(admin.isVerifiedAdmin, true);
  assert.equal(admin.pcAccessEnabled, true);
  assert.equal(admin.email, BOOTSTRAPPED_ADMIN_EMAIL);

  const enabled = records[2];
  assert.equal(enabled.avatar, 'https://example.com/bilal.jpg');
  assert.equal(enabled.email, 'bilal@company.com');
  assert.equal(enabled.mobileAccessActive, true);
  assert.equal(enabled.pcAccessEnabled, true);

  const mobileOnly = records[4];
  assert.equal(mobileOnly.mobileAccessActive, true);
  assert.equal(mobileOnly.pcAccessEnabled, false);
  assert.equal(mobileOnly.email, 'zainab@company.com');
});

test('sanitizePcAccessNote collapses whitespace and enforces max length', () => {
  assert.equal(sanitizePcAccessNote('  Need   PC\naccess  '), 'Need PC access');
  assert.equal(sanitizePcAccessNote('a'.repeat(500)).length, 200);
});

test('Security & source invariants: Firestore rules, admin-only User Management, real-time refresh, and no self-approval', () => {
  const read = (relPath: string) =>
    fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');

  const rulesSrc = read('firestore.rules');
  const appSrc = read('src/App.tsx');
  const loginSrc = read('src/components/OfficeLoginView.tsx');
  const desktopSrc = read('src/components/DesktopMessengerView.tsx');
  const settingsSrc = read('src/components/DesktopAccountSettingsModal.tsx');
  const userMgmtSrc = read('src/components/UserManagementModal.tsx');

  // 1. Firestore rules enforce admin-only writes on office_operators
  assert.match(rulesSrc, /match \/office_operators\/\{operatorUid\}[\s\S]*?allow create: if isGlobalAdmin\(\)/);
  assert.match(rulesSrc, /match \/office_operators\/\{operatorUid\}[\s\S]*?allow update: if isGlobalAdmin\(\)/);
  assert.match(rulesSrc, /match \/office_operators\/\{operatorUid\}[\s\S]*?allow delete: if isGlobalAdmin\(\)/);

  // 2. PII-isolated staff_account_meta readable only by owner or verified admin
  assert.match(rulesSrc, /match \/staff_account_meta\/\{metaUid\}[\s\S]*?allow list: if isGlobalAdmin\(\)/);

  // 3. pc_access_requests forbids self-approval (create/requester update strictly requires status == 'pending')
  assert.match(rulesSrc, /match \/pc_access_requests\/\{requesterUid\}[\s\S]*?incoming\(\)\.status == 'pending'/);
  assert.match(rulesSrc, /match \/pc_access_requests\/\{requesterUid\}[\s\S]*?!isOfficeOperator\(\)/);
  assert.match(rulesSrc, /match \/pc_access_requests\/\{requesterUid\}[\s\S]*?isGlobalAdmin\(\) &&[\s\S]*?incoming\(\)\.status in \['approved', 'rejected'\]/);

  // 4. App.tsx attaches real-time operator listener for automatic refresh on admin approval
  assert.match(appSrc, /subscribeMyOfficeOperatorStatus/);
  assert.match(appSrc, /OfficeAccessGateView/);
  assert.match(appSrc, /isVerifiedAdmin/);

  // 5. OfficeAccessGateView exposes Request PC Access, Retry, and diagnostic states
  assert.match(loginSrc, /Request PC Access/);
  assert.match(loginSrc, /Retry/);
  assert.match(loginSrc, /permission-denied/);
  assert.match(loginSrc, /connection-error/);

  // 6. User Management UI is strictly gated to verified admins
  assert.match(desktopSrc, /isVerifiedAdmin &&/);
  assert.match(desktopSrc, /UserManagementModal/);
  assert.match(settingsSrc, /isVerifiedAdmin && onOpenUserManagement/);
  assert.match(userMgmtSrc, /User Management/);
  assert.match(userMgmtSrc, /setUserOfficePcAccess/);
  assert.match(userMgmtSrc, /reviewPcAccessRequest/);
});
