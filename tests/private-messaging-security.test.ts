import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  buildPrivateStaffThreads,
  buildStaffDirectory,
  resolvePrivateSendDestination,
} from '../src/lib/privateChatModel';
import {
  buildPrivateScopedStoragePath,
  evaluatePrivateStorageAuthorization,
} from '../src/lib/privateStorageAuth';
import { isPublicSupabaseUrl } from '../src/lib/supabaseStorage';
import { isValidUid } from '../src/lib/validation';
import { DIRTY_DOZEN_PAYLOADS, TEST_ACTORS } from '../firestore.rules.test';
import type { FileTransfer, OfficeReturn, StaffProfile } from '../src/types';

// ---------------------------------------------------------------------------
// 3 Authenticated Test Users Sharing the EXACT SAME "Office Staff" Role
// (Plus 1 Authorized Office PC Operator)
// ---------------------------------------------------------------------------
const OPERATOR_UID = TEST_ACTORS.officeOperator.uid;
const USER_A_UID = TEST_ACTORS.userA_SubhanAli.uid; // "Subhan Ali" · Office Staff
const USER_B_UID = TEST_ACTORS.userB_SubhanAliDuplicate.uid; // "Subhan Ali" · Office Staff (duplicate name!)
const USER_C_UID = TEST_ACTORS.userC_BilalAhmed.uid; // "Bilal Ahmed" · Office Staff

const makeTimestamp = (ms: number) =>
  ({
    toMillis: () => ms,
    toDate: () => new Date(ms),
    seconds: Math.floor(ms / 1000),
    nanoseconds: 0,
  }) as unknown as FileTransfer['createdAt'];

test('1. 3-User Same-Role Chat Isolation: two "Subhan Ali" Office Staff + "Bilal Ahmed" stay strictly separate by UID', () => {
  const staffProfiles: StaffProfile[] = [
    {
      id: USER_A_UID,
      uid: USER_A_UID,
      name: 'Subhan Ali',
      normalizedName: 'subhan ali',
      role: 'Office Staff',
      avatar: 'data:image/png;base64,AAA',
      updatedAt: makeTimestamp(1_700_000_100_000),
    },
    {
      id: USER_B_UID,
      uid: USER_B_UID,
      name: 'Subhan Ali',
      normalizedName: 'subhan ali',
      role: 'Office Staff',
      avatar: 'data:image/png;base64,BBB',
      updatedAt: makeTimestamp(1_700_000_200_000),
    },
    {
      id: USER_C_UID,
      uid: USER_C_UID,
      name: 'Bilal Ahmed',
      normalizedName: 'bilal ahmed',
      role: 'Office Staff',
      avatar: '',
      updatedAt: makeTimestamp(1_700_000_300_000),
    },
  ];

  // Operator sends a private file ONLY to User A ("Subhan Ali" #1111)
  const privateReturnToUserA: OfficeReturn = {
    id: 'ret_private_a_001',
    officeId: 'main-site-office',
    fromPc: 'PC 1',
    senderUid: OPERATOR_UID,
    recipientUid: USER_A_UID,
    recipientName: 'Subhan Ali',
    recipientRole: 'Office Staff',
    visibility: 'private',
    fileName: 'Subhan_A_Salary_Slip.pdf',
    fileExt: 'pdf',
    mimeType: 'application/pdf',
    fileSize: 120_400,
    chunkCount: 0,
    storagePath: `private/office-returns/${USER_A_UID}/ret_private_a_001/Subhan_A_Salary_Slip.pdf`,
    storageAccess: 'private',
    note: 'Confidential for Subhan A only',
    createdAt: makeTimestamp(1_700_000_400_000),
    updatedAt: makeTimestamp(1_700_000_400_000),
  };

  // Pre-upgrade legacy role-based return (missing recipientUid)
  const legacyRoleReturn: OfficeReturn = {
    id: 'ret_legacy_shared_001',
    officeId: 'main-site-office',
    fromPc: 'PC 1',
    recipientRole: 'Office Staff',
    fileName: 'Old_Shared_Notice.pdf',
    fileExt: 'pdf',
    mimeType: 'application/pdf',
    fileSize: 8_000,
    chunkCount: 0,
    note: 'Legacy broadcast',
    createdAt: makeTimestamp(1_600_000_000_000),
    updatedAt: makeTimestamp(1_600_000_000_000),
  };

  // Pre-upgrade legacy transfer (missing senderUid) named "Subhan Ali"
  const legacyTransferNamedSubhan: FileTransfer = {
    id: 'tr_legacy_subhan_001',
    officeId: 'main-site-office',
    senderRole: 'Office Staff',
    senderName: 'Subhan Ali',
    fileName: 'old_photo.jpg',
    fileExt: 'jpg',
    mimeType: 'image/jpeg',
    fileSize: 45_000,
    chunkCount: 0,
    taskTag: 'Print',
    note: 'Old unauthenticated upload',
    status: 'done',
    targetPc: 'PC 1',
    transferMode: 'cloud',
    createdAt: makeTimestamp(1_600_000_100_000),
    updatedAt: makeTimestamp(1_600_000_100_000),
  };

  // Staff directory lists all 3 registered accounts with duplicate-name disambiguation
  const directory = buildStaffDirectory({
    staffProfiles,
    staffAvatarsByUid: {
      [USER_A_UID]: 'data:image/png;base64,AAA',
      [USER_B_UID]: 'data:image/png;base64,BBB',
    },
  });
  const dirA = directory.find((d) => d.uid === USER_A_UID);
  const dirB = directory.find((d) => d.uid === USER_B_UID);
  const dirC = directory.find((d) => d.uid === USER_C_UID);
  assert.ok(dirA && dirB && dirC, 'All 3 registered accounts must appear in staff directory');
  assert.ok(dirA.disambiguationTag && dirB.disambiguationTag);
  assert.notEqual(dirA.disambiguationTag, dirB.disambiguationTag);
  assert.equal(dirC.disambiguationTag, undefined);

  // Active threads only include users who have actual messages/files/returns (never empty accounts)
  const initialThreads = buildPrivateStaffThreads({
    staffProfiles,
    transfers: [legacyTransferNamedSubhan],
    officeReturns: [privateReturnToUserA, legacyRoleReturn],
    staffAvatarsByUid: {
      [USER_A_UID]: 'data:image/png;base64,AAA',
      [USER_B_UID]: 'data:image/png;base64,BBB',
    },
  });
  assert.ok(initialThreads.find((t) => t.key === `uid:${USER_A_UID}`));
  assert.equal(
    initialThreads.find((t) => t.key === `uid:${USER_B_UID}`),
    undefined,
    'User B with 0 messages must not create an empty visible chat'
  );
  assert.equal(
    initialThreads.find((t) => t.key === `uid:${USER_C_UID}`),
    undefined,
    'User C with 0 messages must not create an empty visible chat'
  );

  // Once User B and User C send their own verified messages, all 3 stay strictly isolated by UID
  const userBTransfer: FileTransfer = {
    id: 'tr_user_b_001',
    officeId: 'main-site-office',
    senderUid: USER_B_UID,
    senderRole: 'Office Staff',
    senderName: 'Subhan Ali',
    fileName: 'subhan_b_report.pdf',
    fileExt: 'pdf',
    mimeType: 'application/pdf',
    fileSize: 22_000,
    chunkCount: 0,
    taskTag: 'Save',
    note: 'From Subhan B',
    status: 'pending',
    targetPc: 'PC 1',
    transferMode: 'cloud',
    createdAt: makeTimestamp(1_700_000_500_000),
    updatedAt: makeTimestamp(1_700_000_500_000),
  };
  const userCTransfer: FileTransfer = {
    id: 'tr_user_c_001',
    officeId: 'main-site-office',
    senderUid: USER_C_UID,
    senderRole: 'Office Staff',
    senderName: 'Bilal Ahmed',
    fileName: 'bilal_plan.pdf',
    fileExt: 'pdf',
    mimeType: 'application/pdf',
    fileSize: 18_000,
    chunkCount: 0,
    taskTag: 'Print',
    note: 'From Bilal C',
    status: 'pending',
    targetPc: 'PC 1',
    transferMode: 'cloud',
    createdAt: makeTimestamp(1_700_000_600_000),
    updatedAt: makeTimestamp(1_700_000_600_000),
  };

  const threads = buildPrivateStaffThreads({
    staffProfiles,
    transfers: [legacyTransferNamedSubhan, userBTransfer, userCTransfer],
    officeReturns: [privateReturnToUserA, legacyRoleReturn],
    staffAvatarsByUid: {
      [USER_A_UID]: 'data:image/png;base64,AAA',
      [USER_B_UID]: 'data:image/png;base64,BBB',
    },
  });

  const threadA = threads.find((t) => t.key === `uid:${USER_A_UID}`);
  const threadB = threads.find((t) => t.key === `uid:${USER_B_UID}`);
  const threadC = threads.find((t) => t.key === `uid:${USER_C_UID}`);
  const legacyThreads = threads.filter((t) => t.isLegacy);

  assert.ok(threadA, 'User A must have its own UID thread');
  assert.ok(threadB, 'User B (same name + same role) must have a separate UID thread');
  assert.ok(threadC, 'User C (same role) must have a separate UID thread');
  assert.notEqual(threadA.key, threadB.key);

  // Duplicate names get disambiguation tags; unique name does not
  assert.ok(threadA.disambiguationTag, 'Duplicate Subhan Ali #1 must have disambiguation tag');
  assert.ok(threadB.disambiguationTag, 'Duplicate Subhan Ali #2 must have disambiguation tag');
  assert.notEqual(threadA.disambiguationTag, threadB.disambiguationTag);
  assert.equal(threadC.disambiguationTag, undefined);

  // CRITICAL: Private return for User A appears ONLY in User A's thread — NEVER in User B or User C!
  assert.equal(threadA.returns.length, 1);
  assert.equal(threadA.returns[0].id, 'ret_private_a_001');
  assert.equal(threadB.returns.length, 0, 'User B MUST NOT receive User A private return');
  assert.equal(threadC.returns.length, 0, 'User C MUST NOT receive User A private return');

  // CRITICAL: Legacy records NEVER get merged into User A or User B by name/role!
  assert.equal(threadA.transfers.length, 0, 'Legacy transfer named Subhan Ali must NOT attach to User A');
  assert.equal(threadB.transfers.length, 1, 'User B only contains its own verified transfer');
  assert.equal(threadB.transfers[0].id, 'tr_user_b_001');
  assert.ok(legacyThreads.length >= 2, 'Legacy transfer and legacy role return stay isolated in legacy threads');
  assert.ok(legacyThreads.every((t) => t.recipientUid === undefined));

  // Drag-and-drop & composer destination resolution
  const destA = resolvePrivateSendDestination(threadA, threadA.key);
  assert.equal(destA.canSend, true);
  assert.equal(destA.recipientUid, USER_A_UID);
  assert.ok(
    destA.destinationLabel.startsWith('Send privately to Subhan Ali'),
    `Expected private destination label, got: ${destA.destinationLabel}`
  );

  // Sending blocked when recipient UID is missing/ambiguous (All Inbox, null, or legacy thread)
  const destAll = resolvePrivateSendDestination(null, 'ALL');
  assert.equal(destAll.canSend, false);
  assert.equal(destAll.recipientUid, null);
  assert.ok(destAll.blockedReason);

  const destLegacy = resolvePrivateSendDestination(legacyThreads[0], legacyThreads[0].key);
  assert.equal(destLegacy.canSend, false);
  assert.equal(destLegacy.recipientUid, null);
  assert.ok(destLegacy.blockedReason);
});

test('2. Private Storage Server Authorization: ONLY User A and Office Operator can download/delete User A file; User B & User C get 403', () => {
  const storagePath = buildPrivateScopedStoragePath({
    kind: 'office-return',
    senderUid: OPERATOR_UID,
    recipientUid: USER_A_UID,
    resourceId: 'ret_private_a_001',
    fileName: 'Subhan_A_Salary_Slip.pdf',
  });
  assert.ok(
    storagePath.startsWith(`private/returns/${OPERATOR_UID}/${USER_A_UID}/ret_private_a_001_`)
  );
  assert.equal(isPublicSupabaseUrl(storagePath), false);
  assert.equal(
    isPublicSupabaseUrl('https://xyz.supabase.co/storage/v1/object/public/files/leak.pdf'),
    true
  );

  const firestoreDoc = {
    officeId: 'main-site-office',
    senderUid: OPERATOR_UID,
    recipientUid: USER_A_UID,
    storagePath,
    storageAccess: 'private',
  };

  // Unauthenticated caller -> 401
  const unauthRes = evaluatePrivateStorageAuthorization({
    action: 'sign-download',
    kind: 'office-return',
    caller: null,
    resourceId: 'ret_private_a_001',
    firestoreDoc,
    requestedStoragePath: storagePath,
  });
  assert.equal(unauthRes.allowed, false);
  assert.equal(unauthRes.status, 401);

  // User A (sole intended recipient) -> 200 ALLOWED for download AND delete
  const userADownload = evaluatePrivateStorageAuthorization({
    action: 'sign-download',
    kind: 'office-return',
    caller: { uid: USER_A_UID, email: 'subhan.a@sitedrop.test', emailVerified: true, isOperator: false },
    resourceId: 'ret_private_a_001',
    firestoreDoc,
    requestedStoragePath: storagePath,
  });
  assert.equal(userADownload.allowed, true);
  assert.equal(userADownload.status, 200);

  const userADelete = evaluatePrivateStorageAuthorization({
    action: 'delete',
    kind: 'office-return',
    caller: { uid: USER_A_UID, email: 'subhan.a@sitedrop.test', emailVerified: true, isOperator: false },
    resourceId: 'ret_private_a_001',
    firestoreDoc,
    requestedStoragePath: storagePath,
  });
  assert.equal(userADelete.allowed, true);

  // User B (SAME NAME "Subhan Ali", SAME ROLE "Office Staff", different UID) -> 403 FORBIDDEN on direct storage download & delete!
  const userBDownload = evaluatePrivateStorageAuthorization({
    action: 'sign-download',
    kind: 'office-return',
    caller: { uid: USER_B_UID, email: 'subhan.b@sitedrop.test', emailVerified: true, isOperator: false },
    resourceId: 'ret_private_a_001',
    firestoreDoc,
    requestedStoragePath: storagePath,
  });
  assert.equal(userBDownload.allowed, false);
  assert.equal(userBDownload.status, 403);

  const userBDelete = evaluatePrivateStorageAuthorization({
    action: 'delete',
    kind: 'office-return',
    caller: { uid: USER_B_UID, email: 'subhan.b@sitedrop.test', emailVerified: true, isOperator: false },
    resourceId: 'ret_private_a_001',
    firestoreDoc,
    requestedStoragePath: storagePath,
  });
  assert.equal(userBDelete.allowed, false);
  assert.equal(userBDelete.status, 403);

  // User C (SAME ROLE "Office Staff", different UID) -> 403 FORBIDDEN on direct storage download & delete!
  const userCDownload = evaluatePrivateStorageAuthorization({
    action: 'sign-download',
    kind: 'office-return',
    caller: { uid: USER_C_UID, email: 'bilal.c@sitedrop.test', emailVerified: true, isOperator: false },
    resourceId: 'ret_private_a_001',
    firestoreDoc,
    requestedStoragePath: storagePath,
  });
  assert.equal(userCDownload.allowed, false);
  assert.equal(userCDownload.status, 403);

  // Path substitution attack: User A tries to request a DIFFERENT storagePath than the document's bound storagePath -> 403!
  const pathMismatch = evaluatePrivateStorageAuthorization({
    action: 'sign-download',
    kind: 'office-return',
    caller: { uid: USER_A_UID, email: 'subhan.a@sitedrop.test', emailVerified: true, isOperator: false },
    resourceId: 'ret_private_a_001',
    firestoreDoc,
    requestedStoragePath: `private/returns/${OPERATOR_UID}/${USER_B_UID}/other_secret.pdf`,
  });
  assert.equal(pathMismatch.allowed, false);
  assert.equal(pathMismatch.status, 403);

  // Regular staff user CANNOT upload an office-return or pc-message -> 403!
  const staffUploadReturn = evaluatePrivateStorageAuthorization({
    action: 'sign-upload',
    kind: 'office-return',
    caller: { uid: USER_B_UID, email: 'subhan.b@sitedrop.test', emailVerified: true, isOperator: false },
    resourceId: 'ret_forged_001',
    fileName: 'forged.pdf',
    fileSize: 2048,
    recipientUid: USER_A_UID,
  });
  assert.equal(staffUploadReturn.allowed, false);
  assert.equal(staffUploadReturn.status, 403);

  const staffDownloadPcMsg = evaluatePrivateStorageAuthorization({
    action: 'sign-download',
    kind: 'pc-message',
    caller: { uid: USER_A_UID, email: 'subhan.a@sitedrop.test', emailVerified: true, isOperator: false },
    resourceId: 'pc_msg_001',
    firestoreDoc: {
      officeId: 'main-site-office',
      senderUid: OPERATOR_UID,
      storagePath: `private/pc-messages/${OPERATOR_UID}/pc_msg_001_plan.pdf`,
    },
    requestedStoragePath: `private/pc-messages/${OPERATOR_UID}/pc_msg_001_plan.pdf`,
  });
  assert.equal(staffDownloadPcMsg.allowed, false);
  assert.equal(staffDownloadPcMsg.status, 403);

  // Office PC operator CAN upload office-return ONLY with valid recipientUid (NOT 'All')
  const operatorUploadBroadcast = evaluatePrivateStorageAuthorization({
    action: 'sign-upload',
    kind: 'office-return',
    caller: { uid: OPERATOR_UID, email: 'shehzadrajri@gmail.com', emailVerified: true, isOperator: true },
    resourceId: 'ret_broadcast_001',
    fileName: 'broadcast.pdf',
    fileSize: 2048,
    recipientUid: 'All',
  });
  assert.equal(operatorUploadBroadcast.allowed, false);
  assert.equal(operatorUploadBroadcast.status, 400);

  const operatorUploadPrivate = evaluatePrivateStorageAuthorization({
    action: 'sign-upload',
    kind: 'office-return',
    caller: { uid: OPERATOR_UID, email: 'shehzadrajri@gmail.com', emailVerified: true, isOperator: true },
    resourceId: 'ret_private_a_002',
    fileName: 'Subhan_A_Contract.pdf',
    fileSize: 4096,
    recipientUid: USER_A_UID,
  });
  assert.equal(operatorUploadPrivate.allowed, true);
  assert.equal(operatorUploadPrivate.status, 200);
});

test('3. Firestore Rules & UI Privacy Invariants: no role-based delivery, no public URLs, strict UID enforcement', () => {
  const root = process.cwd();
  const rulesSrc = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
  const desktopSrc = fs.readFileSync(path.join(root, 'src/components/DesktopMessengerView.tsx'), 'utf8');
  const officeStoreSrc = fs.readFileSync(path.join(root, 'src/lib/officeStore.ts'), 'utf8');
  const migrationSql = fs.readFileSync(
    path.join(root, 'supabase/migrations/private_storage_rls.sql'),
    'utf8'
  );
  const edgeFnSrc = fs.readFileSync(
    path.join(root, 'supabase/functions/private-storage/index.ts'),
    'utf8'
  );

  // Dirty Dozen payload spec covers all 12 required adversarial scenarios
  assert.equal(DIRTY_DOZEN_PAYLOADS.length, 12);
  assert.ok(isValidUid(USER_A_UID) && isValidUid(USER_B_UID) && isValidUid(USER_C_UID));

  // Firestore rules enforce global default-deny, recipientUid private returns, senderUid private transfers, and operator isolation
  assert.ok(rulesSrc.includes('match /{document=**} {\n      allow read, write: if false;\n    }'));
  assert.ok(rulesSrc.includes('isOfficeOperator() || existing().recipientUid == request.auth.uid'));
  assert.ok(rulesSrc.includes('isOfficeOperator() || resource.data.recipientUid == request.auth.uid'));
  assert.ok(rulesSrc.includes('isOfficeOperator() || existing().senderUid == request.auth.uid'));
  assert.ok(rulesSrc.includes('isOfficeOperator() || resource.data.senderUid == request.auth.uid'));
  assert.ok(rulesSrc.includes("data.recipientUid.lower() != 'all'"));
  assert.ok(rulesSrc.includes("data.visibility == 'private'"));
  assert.ok(rulesSrc.includes('hasNoPublicStorageUrl(incoming())'));
  assert.ok(rulesSrc.includes('request.auth.token.email_verified == true'));
  assert.ok(rulesSrc.includes('match /office_operators/{operatorUid}'));

  // Mobile return subscription queries strictly by recipientUid (NEVER by recipientRole)
  assert.ok(officeStoreSrc.includes("where('recipientUid', '==', cleanUid)"));
  assert.ok(officeStoreSrc.includes("where('senderUid', '==', cleanUid)"));

  // Desktop UI removed the Mobile role dropdown AND the old "not privately" warning
  assert.ok(!desktopSrc.includes('To mobile role:'), 'Mobile role dropdown must be removed');
  assert.ok(!desktopSrc.includes('sitedrop-pc-recipient-select'), 'Mobile role select must be removed');
  assert.ok(!desktopSrc.includes('not privately'), 'Old shared-role warning must be removed');
  assert.ok(!desktopSrc.includes('OFFICE_RETURN_RECIPIENTS'), 'Role broadcast dropdown list must be removed');
  assert.ok(desktopSrc.includes('resolvePrivateSendDestination('));
  assert.ok(desktopSrc.includes('buildPrivateStaffThreads('));

  // Supabase private storage SQL & Edge Function lock down bucket and verify Firebase ID tokens
  assert.ok(migrationSql.includes('public = false'));
  assert.ok(migrationSql.includes('files-private'));
  assert.ok(edgeFnSrc.includes('verifyFirebaseIdToken'));
  assert.ok(edgeFnSrc.includes('createSignedUrl'));
});
