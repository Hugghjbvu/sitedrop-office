import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { AuthCredential } from 'firebase/auth';
import { Timestamp } from 'firebase/firestore';
import {
  GENERIC_PASSWORD_RESET_SUCCESS_MESSAGE,
  MIN_PASSWORD_LENGTH,
  PASSWORD_RESET_RESEND_SECONDS,
  changeCurrentUserPassword,
  clearSensitiveAccountCaches,
  getAccountPasswordCapability,
  hasCachedOfficeSession,
  loadCachedStaffSession,
  loadSavedOfficePcIdentity,
  markOfficeSessionVerified,
  markStaffSessionVerified,
  requestPasswordReset,
  saveOfficePcIdentity,
  validatePasswordChangeInputs,
} from '../src/lib/officeAuth';
import {
  loadUserProfile,
  saveUserProfile,
} from '../src/lib/profileStore';
import {
  loadLocalSentItems,
  resetLocalSentStoreCacheForTests,
  saveLocalSentItem,
  setLocalSentStoreUid,
} from '../src/lib/localSentStore';
import {
  hideMessageIdsLocally,
  loadHiddenMessageIds,
} from '../src/lib/localHiddenStore';
import {
  loadPcHistoryTransfers,
  resetPcLocalHistoryStoreCacheForTests,
  upsertPcHistoryTransfer,
} from '../src/lib/pcLocalHistoryStore';
import { SHARED_OFFICE_ID, type FileTransfer } from '../src/types';

function installMockWebStorage() {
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

test('Forgot Password: sends reset email and returns generic anti-enumeration success message', async () => {
  const sentTo: string[] = [];
  const res = await requestPasswordReset('  staff@sitedrop.test  ', {
    sendReset: async (email) => {
      sentTo.push(email);
    },
  });

  assert.deepEqual(sentTo, ['staff@sitedrop.test']);
  assert.equal(res.message, GENERIC_PASSWORD_RESET_SUCCESS_MESSAGE);
  assert.equal(PASSWORD_RESET_RESEND_SECONDS, 60);

  // Anti-enumeration: Firebase auth/user-not-found must return the exact same generic message
  const unknownRes = await requestPasswordReset('unknown@sitedrop.test', {
    sendReset: async () => {
      const err = new Error('User not found') as Error & { code: string };
      err.code = 'auth/user-not-found';
      throw err;
    },
  });
  assert.equal(unknownRes.message, GENERIC_PASSWORD_RESET_SUCCESS_MESSAGE);
});

test('Forgot Password: rejects invalid email and handles rate limits & network failures cleanly', async () => {
  let called = false;
  await assert.rejects(
    () =>
      requestPasswordReset('not-an-email', {
        sendReset: async () => {
          called = true;
        },
      }),
    /valid email/i
  );
  assert.equal(called, false);

  await assert.rejects(
    () =>
      requestPasswordReset('staff@sitedrop.test', {
        sendReset: async () => {
          const err = new Error('Too many requests') as Error & { code: string };
          err.code = 'auth/too-many-requests';
          throw err;
        },
      }),
    /too many reset requests/i
  );

  await assert.rejects(
    () =>
      requestPasswordReset('staff@sitedrop.test', {
        sendReset: async () => {
          const err = new Error('Network error') as Error & { code: string };
          err.code = 'auth/network-request-failed';
          throw err;
        },
      }),
    /no internet connection/i
  );
});

test('Change Password: validates minimum length (8+), confirmation match, and non-identical password', () => {
  assert.equal(MIN_PASSWORD_LENGTH, 8);
  assert.match(
    validatePasswordChangeInputs({
      currentPassword: '',
      newPassword: 'NewPassword123',
      confirmPassword: 'NewPassword123',
    }) || '',
    /current password/i
  );
  assert.match(
    validatePasswordChangeInputs({
      currentPassword: 'OldPassword1',
      newPassword: 'short7!',
      confirmPassword: 'short7!',
    }) || '',
    /at least 8 characters/i
  );
  assert.match(
    validatePasswordChangeInputs({
      currentPassword: 'SamePassword1',
      newPassword: 'SamePassword1',
      confirmPassword: 'SamePassword1',
    }) || '',
    /different/i
  );
  assert.match(
    validatePasswordChangeInputs({
      currentPassword: 'OldPassword1',
      newPassword: 'NewPassword123',
      confirmPassword: 'MismatchPassword',
    }) || '',
    /do not match/i
  );
  assert.equal(
    validatePasswordChangeInputs({
      currentPassword: 'OldPassword1',
      newPassword: 'NewPassword123',
      confirmPassword: 'NewPassword123',
    }),
    null
  );
});

test('Change Password: rejects incorrect current password during reauthentication and never calls updatePassword', async () => {
  const emailUser = {
    uid: 'uid_staff_alice_1001',
    email: 'alice@sitedrop.test',
    providerData: [{ providerId: 'password' }],
  };
  let updateCalled = false;

  await assert.rejects(
    () =>
      changeCurrentUserPassword(
        {
          currentPassword: 'WrongCurrentPassword',
          newPassword: 'StrongNewPassword99',
          confirmPassword: 'StrongNewPassword99',
        },
        {
          user: emailUser,
          deps: {
            createCredential: (email, password) =>
              ({ providerId: 'password', signInMethod: 'password', email, password } as unknown as AuthCredential),
            reauthenticate: async () => {
              const err = new Error('Wrong password') as Error & { code: string };
              err.code = 'auth/wrong-password';
              throw err;
            },
            updateUserPassword: async () => {
              updateCalled = true;
            },
          },
        }
      ),
    /current password is incorrect/i
  );

  assert.equal(updateCalled, false, 'updatePassword MUST NOT run when reauthentication fails');
});

test('Change Password: reauthenticates via EmailAuthProvider credential before calling updatePassword', async () => {
  const emailUser = {
    uid: 'uid_staff_alice_1001',
    email: 'alice@sitedrop.test',
    providerData: [{ providerId: 'password' }],
  };
  const callOrder: string[] = [];

  const result = await changeCurrentUserPassword(
    {
      currentPassword: 'OldPassword123',
      newPassword: 'NewPassword456',
      confirmPassword: 'NewPassword456',
    },
    {
      user: emailUser,
      deps: {
        createCredential: (email, password) => {
          callOrder.push(`credential:${email}:${password.length}`);
          return { providerId: 'password', signInMethod: 'password' } as AuthCredential;
        },
        reauthenticate: async (_user, _cred) => {
          callOrder.push('reauthenticate');
        },
        updateUserPassword: async (_user, nextPw) => {
          callOrder.push(`updatePassword:${nextPw.length}`);
        },
      },
    }
  );

  assert.match(result.message, /updated successfully/i);
  assert.deepEqual(callOrder, [
    'credential:alice@sitedrop.test:14',
    'reauthenticate',
    'updatePassword:14',
  ]);
});

test('Change Password: handles Google Sign-In accounts gracefully without attempting password reauth', async () => {
  const googleOnlyUser = {
    uid: 'uid_google_only_2002',
    email: 'google.staff@sitedrop.test',
    providerData: [{ providerId: 'google.com' }],
  };
  const capability = getAccountPasswordCapability(googleOnlyUser);
  assert.equal(capability.isGoogleOnly, true);
  assert.equal(capability.canChangePassword, false);

  let reauthCalled = false;
  await assert.rejects(
    () =>
      changeCurrentUserPassword(
        {
          currentPassword: 'AnyPassword1',
          newPassword: 'NewPassword456',
          confirmPassword: 'NewPassword456',
        },
        {
          user: googleOnlyUser,
          deps: {
            reauthenticate: async () => {
              reauthCalled = true;
            },
          },
        }
      ),
    /google sign-in/i
  );
  assert.equal(reauthCalled, false);

  // Linked account with both google.com and password provider CAN change password
  const linkedUser = {
    uid: 'uid_linked_3003',
    email: 'linked@sitedrop.test',
    providerData: [{ providerId: 'google.com' }, { providerId: 'password' }],
  };
  const linkedCap = getAccountPasswordCapability(linkedUser);
  assert.equal(linkedCap.isGoogleOnly, false);
  assert.equal(linkedCap.canChangePassword, true);
});

test('Logout & Account Switching: clears Account A sensitive caches so Account B sees zero previous-account data', () => {
  const { localMap, sessionMap } = installMockWebStorage();
  resetLocalSentStoreCacheForTests();
  resetPcLocalHistoryStoreCacheForTests();

  const uidA = 'uid_subhan_account_A_1001';
  const uidB = 'uid_bilal_account_B_2002';

  // Populate Account A session & local caches (profile, sent history, hidden IDs, office caches, sessionStorage)
  markStaffSessionVerified(uidA, 'subhan@sitedrop.test');
  markOfficeSessionVerified('office@sitedrop.test', uidA);
  saveOfficePcIdentity('Qadeer PC');
  saveUserProfile(
    { uid: uidA, name: 'Subhan Ali', role: 'Site Engineer', avatar: 'data:image/jpeg;base64,AAAA' },
    uidA
  );
  setLocalSentStoreUid(uidA);
  saveLocalSentItem(
    {
      id: 'sent_a_1',
      fileName: 'Confidential_BOQ.xlsx',
      fileExt: 'xlsx',
      fileSize: 2048,
      taskTag: 'Print',
      note: 'Private BOQ for Subhan',
      targetPc: 'Qadeer PC',
      transferMode: 'cloud',
      createdAtMs: Date.now(),
    },
    { immediate: true }
  );
  hideMessageIdsLocally(['tr_secret_a_1'], uidA);
  localStorage.setItem('sitedrop_target_pc', 'Qadeer PC');
  localStorage.setItem('sitedrop_first_joined_at', String(Date.now()));
  sessionStorage.setItem('sitedrop_pc_session_id', 'pc_session_a');

  const sampleTransfer: FileTransfer = {
    id: 'tr_office_a_1',
    officeId: SHARED_OFFICE_ID,
    senderUid: uidA,
    senderRole: 'Site Engineer',
    senderName: 'Subhan Ali',
    fileName: 'SitePlan.pdf',
    fileExt: 'pdf',
    mimeType: 'application/pdf',
    fileSize: 4096,
    chunkCount: 0,
    taskTag: 'Print',
    note: 'Print A3',
    status: 'pending',
    targetPc: 'Qadeer PC',
    transferMode: 'cloud',
    createdAt: Timestamp.fromMillis(Date.now()),
    updatedAt: Timestamp.fromMillis(Date.now()),
  };
  upsertPcHistoryTransfer(sampleTransfer, { immediate: true });

  assert.equal(loadUserProfile(uidA).name, 'Subhan Ali');
  assert.equal(loadLocalSentItems(uidA).length, 1);
  assert.equal(loadHiddenMessageIds(uidA).size, 1);
  assert.equal(loadPcHistoryTransfers().length, 1);
  assert.equal(hasCachedOfficeSession(), true);
  assert.ok(loadCachedStaffSession());

  // User A logs out -> clear sensitive caches
  clearSensitiveAccountCaches({ uid: uidA, clearOfficeCaches: true });

  // Account B logs in on the exact same device
  assert.equal(loadCachedStaffSession(), null);
  assert.equal(hasCachedOfficeSession(), false);
  assert.equal(loadSavedOfficePcIdentity(), null);
  assert.equal(sessionMap.size, 0);
  assert.equal(localMap.has('sitedrop_target_pc'), false);
  assert.equal(localMap.has('sitedrop_first_joined_at'), false);

  // Account B sees ZERO of Account A's profile, sent items, hidden IDs, or PC history
  const profileB = loadUserProfile(uidB);
  assert.equal(profileB.name, '');
  assert.equal(profileB.avatar, '');
  assert.equal(loadLocalSentItems(uidB).length, 0);
  assert.equal(loadHiddenMessageIds(uidB).size, 0);
  assert.equal(loadPcHistoryTransfers().length, 0);
});

test('Source verification: persistence, no cached-profile auth bypass, no password storage, and full UI wiring', () => {
  const read = (relPath: string) =>
    fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');

  const firebaseSrc = read('src/lib/firebase.ts');
  const officeAuthSrc = read('src/lib/officeAuth.ts');
  const appSrc = read('src/App.tsx');
  const staffAuthSrc = read('src/components/StaffAuthScreen.tsx');
  const officeLoginSrc = read('src/components/OfficeLoginView.tsx');
  const forgotModalSrc = read('src/components/ForgotPasswordModal.tsx');
  const changePwSrc = read('src/components/ChangePasswordForm.tsx');
  const profileModalSrc = read('src/components/ProfileModal.tsx');
  const desktopAccountSrc = read('src/components/DesktopAccountSettingsModal.tsx');
  const logoutModalSrc = read('src/components/LogoutConfirmModal.tsx');
  const mobileSrc = read('src/components/MobileMessengerView.tsx');
  const desktopSrc = read('src/components/DesktopMessengerView.tsx');

  // 1. Persistence & Auth Initialization Wait (no cached-profile auth bypass)
  assert.match(firebaseSrc, /browserLocalPersistence/);
  assert.match(firebaseSrc, /authPersistenceReady/);
  assert.match(appSrc, /waitForFirebaseAuthReady/);
  assert.doesNotMatch(appSrc, /offlineOfficeActive|offlineStaffSession/);
  assert.match(appSrc, /<StaffAuthenticatedApp[\s\S]*key=\{`staff:\$\{authUser\.uid\}`\}/);
  assert.match(appSrc, /<OfficeAuthenticatedApp[\s\S]*key=\{`office:\$\{authUser\.uid\}`\}/);

  // 2. Forgot Password on BOTH Mobile Staff and Office PC login screens
  assert.match(staffAuthSrc, /Forgot Password\?/);
  assert.match(staffAuthSrc, /<ForgotPasswordModal/);
  assert.match(officeLoginSrc, /Forgot Password\?/);
  assert.match(officeLoginSrc, /<ForgotPasswordModal/);
  assert.match(forgotModalSrc, /PASSWORD_RESET_RESEND_SECONDS/);
  assert.match(forgotModalSrc, /Back to Sign In/);
  assert.match(officeAuthSrc, /sendPasswordResetEmail/);

  // 3. Change Password with Firebase reauthentication & Google handling
  assert.match(officeAuthSrc, /EmailAuthProvider\.credential/);
  assert.match(officeAuthSrc, /reauthenticateWithCredential/);
  assert.match(officeAuthSrc, /updatePassword/);
  assert.match(changePwSrc, /Current Password/);
  assert.match(changePwSrc, /New Password/);
  assert.match(changePwSrc, /Confirm Password/);
  assert.match(changePwSrc, /Managed by Google Sign-In/);

  // 4. Account Settings (Mobile & Desktop) with non-editable Email/Role rows, Change Password & Safe Logout
  assert.match(profileModalSrc, /Account Settings/);
  assert.match(profileModalSrc, />Email</);
  assert.match(profileModalSrc, />Role</);
  assert.match(profileModalSrc, /aria-readonly="true"/);
  assert.match(profileModalSrc, /<ChangePasswordForm/);
  assert.match(profileModalSrc, /<LogoutConfirmModal/);
  assert.match(desktopAccountSrc, /Account Settings/);
  assert.match(desktopAccountSrc, />Email</);
  assert.match(desktopAccountSrc, />Role</);
  assert.match(desktopAccountSrc, /aria-readonly="true"/);
  assert.match(desktopAccountSrc, /<ChangePasswordForm/);
  assert.match(logoutModalSrc, /Transfers are currently active/);
  assert.match(mobileSrc, /hasActiveTransfers=\{submitting \|\| pendingOutgoing\.length > 0\}/);
  assert.match(desktopSrc, /<DesktopAccountSettingsModal/);
  assert.match(desktopSrc, /<LogoutConfirmModal/);

  // 5. Security: never store passwords in localStorage or sessionStorage anywhere in auth modules
  for (const src of [officeAuthSrc, staffAuthSrc, officeLoginSrc, changePwSrc]) {
    assert.doesNotMatch(src, /localStorage\.setItem\([^)]*password/i);
    assert.doesNotMatch(src, /sessionStorage\.setItem\([^)]*password/i);
  }

  // 6. Logout never deletes cloud records
  assert.doesNotMatch(officeAuthSrc, /permanentlyDelete|deleteDoc|deleteObject/);
});

test('UI redesign enforces minimal SiteDrop design system and removes unnecessary clutter', () => {
  const read = (relPath: string) =>
    fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');

  const staffAuthSrc = read('src/components/StaffAuthScreen.tsx');
  const officeLoginSrc = read('src/components/OfficeLoginView.tsx');
  const profileModalSrc = read('src/components/ProfileModal.tsx');
  const desktopAccountSrc = read('src/components/DesktopAccountSettingsModal.tsx');
  const changePwSrc = read('src/components/ChangePasswordForm.tsx');
  const mobileSrc = read('src/components/MobileMessengerView.tsx');
  const desktopSrc = read('src/components/DesktopMessengerView.tsx');
  const attachMenuSrc = read('src/components/AttachPopupMenu.tsx');
  const avatarSrc = read('src/components/UserAvatar.tsx');
  const indexHtmlSrc = read('index.html');

  // Consistent SiteDrop brand spelling (no "Site Drop" in visible UI)
  for (const src of [
    staffAuthSrc,
    officeLoginSrc,
    profileModalSrc,
    desktopAccountSrc,
    mobileSrc,
    desktopSrc,
    indexHtmlSrc,
  ]) {
    assert.doesNotMatch(src, /Site Drop/);
  }

  // Removed unnecessary clutter text
  assert.doesNotMatch(staffAuthSrc, /Private staff account|Create Private Account/);
  assert.doesNotMatch(profileModalSrc, /Private ID|READ-ONLY|Read-only/);
  assert.doesNotMatch(desktopAccountSrc, /Private ID|READ-ONLY|Read-only/);
  assert.doesNotMatch(officeLoginSrc, /\(optional\)/i);
  assert.doesNotMatch(mobileSrc, /Send To PC/);

  // Account Settings: 76px profile avatar, Change Photo / Remove Photo menu, Log Out
  assert.match(avatarSrc, /profile:\s*'w-\[76px\] h-\[76px\]/);
  assert.match(profileModalSrc, /size="profile"/);
  assert.match(profileModalSrc, /Change Photo/);
  assert.match(profileModalSrc, /Remove Photo/);
  assert.match(profileModalSrc, /Log Out/);

  // Change Password: compact placeholder & password visibility toggles
  assert.match(changePwSrc, /Minimum \$\{MIN_PASSWORD_LENGTH\} characters/);
  assert.match(changePwSrc, /Update Password/);

  // Mobile Header & PC Dropdown: 40px avatar, Monitor + Wifi/Cloud icons, orange checkmark
  assert.match(avatarSrc, /md:\s*'w-10 h-10/);
  assert.match(mobileSrc, /<Monitor/);
  assert.match(mobileSrc, /<Wifi/);
  assert.match(mobileSrc, /<Cloud/);
  assert.match(mobileSrc, /text-\[#F97316\]/);

  // Attachment menu preserves exact three labels
  assert.match(attachMenuSrc, />\s*Camera\s*</);
  assert.match(attachMenuSrc, />\s*Gallery\s*</);
  assert.match(attachMenuSrc, />\s*Document\s*</);
});

