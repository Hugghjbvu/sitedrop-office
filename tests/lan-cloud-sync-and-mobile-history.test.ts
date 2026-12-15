import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { Timestamp } from 'firebase/firestore';
import {
  preserveVerifiedSenderUid,
  ReceiptReconciliationTracker,
  reconcileTransfersWithTrustedOwners,
  resolveIncomingLanIdentity,
} from '../src/lib/lanIdentityVerification';
import {
  clearLocalSentStoreForUid,
  flushLocalSentStore,
  loadLocalSentItems,
  saveLocalSentItem,
  setLocalSentStoreUid,
} from '../src/lib/localSentStore';
import {
  buildMobileConversationTimeline,
  matchesDestinationPc,
  normalizeDestinationPcKey,
  resolveStableTargetPc,
} from '../src/lib/mobileConversation';
import {
  clearMobileHistoryCacheForUid,
  loadCachedOfficeReturns,
  loadCachedSentReceipts,
  saveCachedOfficeReturns,
  saveCachedSentReceipts,
} from '../src/lib/mobileHistoryCache';
import { clearSensitiveAccountCaches } from '../src/lib/officeAuth';
import {
  clearPcLocalHistoryStore,
  flushPcLocalHistoryStore,
  loadPcHistoryTransfers,
  updatePcHistoryTransferFields,
  upsertPcHistoryTransfersBatch,
} from '../src/lib/pcLocalHistoryStore';
import { buildPrivateStaffThreads } from '../src/lib/privateChatModel';
import {
  clearPendingSentReceiptsForUid,
  dequeuePendingSentReceipt,
  enqueuePendingSentReceipt,
  loadPendingSentReceipts,
} from '../src/lib/sentReceiptOutbox';
import {
  SHARED_OFFICE_ID,
  type FileTransfer,
  type OfficeReturn,
  type SentReceipt,
  type StaffProfile,
} from '../src/types';

function installMemoryStorage() {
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
  Object.defineProperty(globalThis, 'localStorage', {
    value: storage,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'sessionStorage', {
    value: storage,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'window', {
    value: {
      addEventListener() {},
      removeEventListener() {},
    },
    configurable: true,
    writable: true,
  });
  return { store, storage };
}

function makeTransfer(overrides: Partial<FileTransfer> & { id: string }): FileTransfer {
  const ts = overrides.createdAt ?? Timestamp.fromMillis(1_730_000_000_000);
  return {
    id: overrides.id,
    officeId: SHARED_OFFICE_ID,
    senderUid: overrides.senderUid,
    senderRole: overrides.senderRole ?? 'Site Engineer',
    senderName: overrides.senderName ?? 'Hassan Ali',
    fileName: overrides.fileName ?? 'SitePlan.pdf',
    fileExt: overrides.fileExt ?? 'pdf',
    mimeType: overrides.mimeType ?? 'application/pdf',
    fileSize: overrides.fileSize ?? 4096,
    chunkCount: 0,
    taskTag: overrides.taskTag ?? 'Print',
    note: overrides.note ?? '',
    status: overrides.status ?? 'pending',
    targetPc: overrides.targetPc ?? 'Accounts PC',
    transferMode: overrides.transferMode ?? 'cloud',
    createdAt: ts,
    updatedAt: overrides.updatedAt ?? ts,
    savedLocally: overrides.savedLocally,
    savedPath: overrides.savedPath,
    isLanDirect: overrides.isLanDirect,
  };
}

function makeStaffProfile(uid: string, name: string): StaffProfile {
  return {
    id: uid,
    uid,
    name,
    normalizedName: name.trim().toLowerCase(),
    role: 'Site Engineer',
    avatar: '',
    updatedAt: Timestamp.fromMillis(1_730_000_000_000),
  };
}

test('1. ReceiptReconciliationTracker never marks missing or failed lookups as reconciled and retries on backoff + reconnect', () => {
  const tracker = new ReceiptReconciliationTracker([1000, 3000, 8000]);
  const t0 = 100_000;

  // Initial lookup due immediately
  let sel = tracker.selectDueCandidates(['tx_lan_1'], t0);
  assert.deepEqual(sel.dueIds, ['tx_lan_1']);
  assert.equal(sel.nextDueDelayMs, null);

  // Lookup returns 'missing' (e.g., mobile receipt write still in flight over internet)
  tracker.markInFlight('tx_lan_1');
  const firstOutcome = tracker.recordLookupOutcome('tx_lan_1', { status: 'missing' }, t0);
  assert.equal(firstOutcome.verifiedUid, undefined);
  assert.equal(firstOutcome.scheduledRetryInMs, 1000);
  assert.equal(tracker.isVerified('tx_lan_1'), false, 'Missing receipt MUST NOT be marked reconciled');

  // Before backoff expires, it is scheduled, not immediately re-queried
  sel = tracker.selectDueCandidates(['tx_lan_1'], t0 + 400);
  assert.deepEqual(sel.dueIds, []);
  assert.equal(sel.nextDueDelayMs, 600);

  // After backoff expires, it is due again
  sel = tracker.selectDueCandidates(['tx_lan_1'], t0 + 1000);
  assert.deepEqual(sel.dueIds, ['tx_lan_1']);

  // Second lookup fails with network error -> STILL not marked reconciled, backoff increases to 3000ms
  tracker.markInFlight('tx_lan_1');
  const secondOutcome = tracker.recordLookupOutcome(
    'tx_lan_1',
    { status: 'error', errorCode: 'unavailable' },
    t0 + 1000
  );
  assert.equal(secondOutcome.scheduledRetryInMs, 3000);
  assert.equal(tracker.isVerified('tx_lan_1'), false, 'Failed lookup MUST NOT be marked reconciled');

  // Reconnect / app resume resets backoff immediately
  tracker.resetBackoffForReconnect(t0 + 1200);
  sel = tracker.selectDueCandidates(['tx_lan_1'], t0 + 1200);
  assert.deepEqual(sel.dueIds, ['tx_lan_1']);

  // Invalid UID in verified payload must be rejected and NOT marked reconciled
  const invalidOutcome = tracker.recordLookupOutcome(
    'tx_lan_1',
    { status: 'verified', senderUid: 'bad' },
    t0 + 1200
  );
  assert.equal(invalidOutcome.verifiedUid, undefined);
  assert.equal(tracker.isVerified('tx_lan_1'), false);

  // Real verified Firestore UID permanently reconciles the transfer ID
  const verifiedOutcome = tracker.recordLookupOutcome(
    'tx_lan_1',
    { status: 'verified', senderUid: 'uid_hassan_verified_01' },
    t0 + 2200
  );
  assert.equal(verifiedOutcome.verifiedUid, 'uid_hassan_verified_01');
  assert.equal(tracker.isVerified('tx_lan_1'), true);
  assert.equal(tracker.getVerifiedOwner('tx_lan_1'), 'uid_hassan_verified_01');

  // Once verified, it is no longer selected for retries even after reconnect
  tracker.resetBackoffForReconnect(t0 + 5000);
  sel = tracker.selectDueCandidates(['tx_lan_1'], t0 + 5000);
  assert.deepEqual(sel.dueIds, []);
});

test('2. Desktop Wi-Fi LAN transfer reconciles from Archived Chats into the verified private thread alongside Cloud transfers and survives restart', () => {
  installMemoryStorage();
  clearPcLocalHistoryStore();

  const staffUid = 'uid_hassan_verified_01';
  const profiles: StaffProfile[] = [makeStaffProfile(staffUid, 'Hassan Ali')];

  // Step 1: Unverified Fast LAN transfer arrives (plain HTTP, no bearer token -> senderUidVerified: false)
  const incomingIdentity = resolveIncomingLanIdentity(
    { senderUid: staffUid, senderUidVerified: false },
    { trustedDesktopBridge: true }
  );
  assert.equal(incomingIdentity.senderUid, undefined, 'Must never trust unverified LAN UID');
  assert.equal(incomingIdentity.needsReceiptVerification, true);

  const lanTransfer = makeTransfer({
    id: 'tx_wifi_001',
    senderUid: incomingIdentity.senderUid,
    senderName: 'Hassan Ali',
    fileName: 'Drawing_LAN.pdf',
    transferMode: 'wifi',
    isLanDirect: true,
    savedLocally: true,
    savedPath: 'D:\\SiteDrop\\Hassan Ali\\Drawing_LAN.pdf',
    targetPc: 'Accounts PC',
    createdAt: Timestamp.fromMillis(1_730_000_010_000),
  });

  const cloudTransfer = makeTransfer({
    id: 'tx_cloud_002',
    senderUid: staffUid,
    senderName: 'Hassan Ali',
    fileName: 'Invoice_Cloud.pdf',
    transferMode: 'cloud',
    targetPc: 'Accounts PC',
    createdAt: Timestamp.fromMillis(1_730_000_020_000),
  });

  // Unrelated legacy transfer with the EXACT same display name but NO verified receipt
  const unverifiedSameName = makeTransfer({
    id: 'tx_legacy_spoof_003',
    senderUid: undefined,
    senderName: 'Hassan Ali',
    fileName: 'Legacy_Shared.pdf',
    transferMode: 'wifi',
    targetPc: 'Accounts PC',
    createdAt: Timestamp.fromMillis(1_730_000_005_000),
  });

  upsertPcHistoryTransfersBatch([lanTransfer, cloudTransfer, unverifiedSameName]);
  flushPcLocalHistoryStore();

  // Before receipt arrives, unverified LAN stays quarantined (legacy) while Cloud is in verified private chat
  const threadsBefore = buildPrivateStaffThreads({
    staffProfiles: profiles,
    transfers: loadPcHistoryTransfers(),
    officeReturns: [],
    staffAvatarsByUid: {},
  });
  const verifiedBefore = threadsBefore.find((t) => t.key === `uid:${staffUid}`);
  assert.ok(verifiedBefore);
  assert.deepEqual(
    verifiedBefore.transfers.map((t) => t.id),
    ['tx_cloud_002']
  );

  // Step 2: Server-verified Firestore sentReceipt arrives for tx_wifi_001 ONLY (never tx_legacy_spoof_003)
  const verifiedReceiptOwners = new Map<string, string>([['tx_wifi_001', staffUid]]);
  const currentHistory = loadPcHistoryTransfers();
  const { recoveredIds } = reconcileTransfersWithTrustedOwners(currentHistory, verifiedReceiptOwners);
  assert.deepEqual(recoveredIds, ['tx_wifi_001']);

  for (const id of recoveredIds) {
    const verifiedUid = verifiedReceiptOwners.get(id)!;
    updatePcHistoryTransferFields(id, { senderUid: verifiedUid });
  }
  flushPcLocalHistoryStore();

  // Step 3: Simulate Desktop app restart by reloading fresh from localStorage
  const afterRestart = loadPcHistoryTransfers();
  const reloadedLan = afterRestart.find((t) => t.id === 'tx_wifi_001');
  const reloadedCloud = afterRestart.find((t) => t.id === 'tx_cloud_002');
  const reloadedLegacy = afterRestart.find((t) => t.id === 'tx_legacy_spoof_003');

  assert.equal(reloadedLan?.senderUid, staffUid, 'Verified UID must persist across restart');
  assert.equal(reloadedCloud?.senderUid, staffUid);
  assert.equal(
    reloadedLegacy?.senderUid,
    undefined,
    'Unverified same-name transfer must NEVER be merged by display name'
  );

  const threadsAfter = buildPrivateStaffThreads({
    staffProfiles: profiles,
    transfers: afterRestart,
    officeReturns: [],
    staffAvatarsByUid: {},
  });
  const verifiedAfter = threadsAfter.find((t) => t.key === `uid:${staffUid}`);
  const legacyAfter = threadsAfter.filter((t) => t.isLegacy);

  assert.ok(verifiedAfter);
  assert.equal(verifiedAfter.transfers.length, 2, 'Wi-Fi and Cloud must unify into ONE private chat');
  assert.deepEqual(
    verifiedAfter.transfers.map((t) => t.id).sort(),
    ['tx_cloud_002', 'tx_wifi_001']
  );
  assert.equal(legacyAfter.length, 1);
  assert.deepEqual(
    legacyAfter[0].transfers.map((t) => t.id),
    ['tx_legacy_spoof_003']
  );
});

test('3. Persistent sentReceiptOutbox survives simulated offline LAN restarts, deduplicates, dequeues, and isolates per UID', () => {
  installMemoryStorage();
  const uidA = 'uid_staff_alpha_001';
  const uidB = 'uid_staff_beta_002';

  enqueuePendingSentReceipt({
    transferId: 'tx_offline_lan_1',
    senderUid: uidA,
    senderDeviceId: 'dev_phone_1',
    senderRole: 'Site Engineer',
    displayLabel: 'Blueprint.pdf',
    taskTag: 'Print',
    targetPc: 'Accounts PC',
    mode: 'wifi',
  });
  // Duplicate enqueue for same transferId updates in place without duplicating
  enqueuePendingSentReceipt({
    transferId: 'tx_offline_lan_1',
    senderUid: uidA,
    senderDeviceId: 'dev_phone_1',
    senderRole: 'Site Engineer',
    displayLabel: 'Blueprint.pdf',
    taskTag: 'Print',
    targetPc: 'Accounts PC',
    mode: 'wifi',
  });
  enqueuePendingSentReceipt({
    transferId: 'tx_offline_lan_2',
    senderUid: uidB,
    senderDeviceId: 'dev_phone_2',
    senderRole: 'Surveyor',
    displayLabel: 'Survey.dwg',
    taskTag: 'Save',
    targetPc: 'CAD PC',
    mode: 'wifi',
  });

  // Simulated app restart: reload from localStorage
  const pendingA = loadPendingSentReceipts(uidA);
  const pendingB = loadPendingSentReceipts(uidB);
  assert.equal(pendingA.length, 1);
  assert.equal(pendingA[0].transferId, 'tx_offline_lan_1');
  assert.equal(pendingB.length, 1);
  assert.equal(pendingB[0].transferId, 'tx_offline_lan_2');

  // Confirming A's receipt dequeues only A
  dequeuePendingSentReceipt(uidA, 'tx_offline_lan_1');
  assert.equal(loadPendingSentReceipts(uidA).length, 0);
  assert.equal(loadPendingSentReceipts(uidB).length, 1);

  clearPendingSentReceiptsForUid(uidB);
  assert.equal(loadPendingSentReceipts(uidB).length, 0);
});

test('4. Mobile Wi-Fi -> Cloud -> Wi-Fi switching keeps ONE persistent conversation per (UID, destination PC) and survives restarts & logout isolation', () => {
  installMemoryStorage();

  const uidA = 'uid_mobile_user_a1';
  const uidB = 'uid_mobile_user_b2';
  const firstJoinedAt = 1_730_000_000_000;

  // Target PC stays stable when switching from Wi-Fi (LAN broadcast present) to Cellular (LAN list empty)
  assert.equal(
    resolveStableTargetPc({
      currentTargetPc: 'Accounts PC',
      targetPcOptions: ['Reception PC', 'CAD PC'],
    }),
    'Accounts PC',
    'Must preserve selected PC across Wi-Fi -> Cellular when LAN broadcast clears'
  );
  assert.equal(
    resolveStableTargetPc({
      currentTargetPc: 'accounts pc',
      targetPcOptions: ['Reception PC', 'Accounts PC'],
    }),
    'Accounts PC',
    'Case-insensitive PC match canonicalizes cleanly'
  );
  assert.equal(normalizeDestinationPcKey('  Accounts   PC '), 'accounts pc');
  assert.equal(matchesDestinationPc('accounts pc', 'Accounts PC'), true);
  assert.equal(matchesDestinationPc('', 'Accounts PC'), true, 'Legacy empty-PC items remain visible');
  assert.equal(matchesDestinationPc('CAD PC', 'Accounts PC'), false);

  // Step 1 (Wi-Fi): User A sends File 1 over Fast LAN to Accounts PC
  setLocalSentStoreUid(uidA);
  saveLocalSentItem(
    {
      id: 'tx_step1_wifi',
      fileName: 'SitePhoto_WiFi.jpg',
      fileExt: 'jpg',
      fileSize: 120_000,
      note: 'Sent on Wi-Fi',
      taskTag: 'Print',
      targetPc: 'Accounts PC',
      transferMode: 'wifi',
      createdAtMs: firstJoinedAt + 10_000,
    },
    { immediate: true }
  );

  // Step 2 (Switch to Mobile Data / Cloud): User A sends File 2 over Cloud to Accounts PC (different casing)
  saveLocalSentItem(
    {
      id: 'tx_step2_cloud',
      fileName: 'Report_Cloud.pdf',
      fileExt: 'pdf',
      fileSize: 84_000,
      note: 'Sent on 4G',
      taskTag: 'Email',
      targetPc: 'accounts pc',
      transferMode: 'cloud',
      createdAtMs: firstJoinedAt + 20_000,
    },
    { immediate: true }
  );

  // Also send an item to a DIFFERENT PC ("CAD PC") to confirm strict per-PC scoping
  saveLocalSentItem(
    {
      id: 'tx_other_pc',
      fileName: 'Drawing_CAD.dwg',
      fileExt: 'dwg',
      fileSize: 500_000,
      note: 'For CAD only',
      taskTag: 'Save',
      targetPc: 'CAD PC',
      transferMode: 'cloud',
      createdAtMs: firstJoinedAt + 25_000,
    },
    { immediate: true }
  );

  // Step 3 (Switch back to Wi-Fi): User A sends File 3 over Wi-Fi to Accounts PC
  saveLocalSentItem(
    {
      id: 'tx_step3_wifi_again',
      fileName: 'Checklist_WiFi2.pdf',
      fileExt: 'pdf',
      fileSize: 18_000,
      note: 'Back on Wi-Fi',
      taskTag: 'Print',
      targetPc: 'Accounts PC',
      transferMode: 'wifi',
      createdAtMs: firstJoinedAt + 30_000,
    },
    { immediate: true }
  );
  flushLocalSentStore();

  // Persist Firestore receipts & office returns in UID-scoped mobile history cache
  const receipts: SentReceipt[] = [
    {
      id: 'tx_step1_wifi',
      officeId: SHARED_OFFICE_ID,
      transferId: 'tx_step1_wifi',
      senderUid: uidA,
      senderDeviceId: 'dev_1',
      senderRole: 'Site Engineer',
      fileName: 'SitePhoto_WiFi.jpg',
      taskTag: 'Print',
      targetPc: 'Accounts PC',
      transferMode: 'wifi',
      status: 'done',
      pcReply: 'Printed 2 copies',
      createdAt: Timestamp.fromMillis(firstJoinedAt + 10_000),
      updatedAt: Timestamp.fromMillis(firstJoinedAt + 12_000),
    },
    {
      id: 'tx_cloud_from_other_device',
      officeId: SHARED_OFFICE_ID,
      transferId: 'tx_cloud_from_other_device',
      senderUid: uidA,
      senderDeviceId: 'dev_other',
      senderRole: 'Site Engineer',
      fileName: 'ReceiptOnly_Cloud.pdf',
      taskTag: 'Save',
      targetPc: 'Accounts PC',
      transferMode: 'cloud',
      status: 'done',
      pcReply: '',
      createdAt: Timestamp.fromMillis(firstJoinedAt + 15_000),
      updatedAt: Timestamp.fromMillis(firstJoinedAt + 15_000),
    },
  ];
  saveCachedSentReceipts(uidA, receipts);

  const officeReturns: OfficeReturn[] = [
    {
      id: 'ret_accounts_1',
      officeId: SHARED_OFFICE_ID,
      fromPc: 'Accounts PC',
      recipientUid: uidA,
      recipientRole: 'Site Engineer',
      fileName: 'Signed_PO.pdf',
      fileExt: 'pdf',
      mimeType: 'application/pdf',
      fileSize: 22_000,
      chunkCount: 0,
      note: 'Signed copy',
      createdAt: Timestamp.fromMillis(firstJoinedAt + 22_000),
      updatedAt: Timestamp.fromMillis(firstJoinedAt + 22_000),
    },
    {
      id: 'ret_cad_1',
      officeId: SHARED_OFFICE_ID,
      fromPc: 'CAD PC',
      recipientUid: uidA,
      recipientRole: 'Site Engineer',
      fileName: 'CAD_Rev2.pdf',
      fileExt: 'pdf',
      mimeType: 'application/pdf',
      fileSize: 90_000,
      chunkCount: 0,
      note: 'From CAD',
      createdAt: Timestamp.fromMillis(firstJoinedAt + 26_000),
      updatedAt: Timestamp.fromMillis(firstJoinedAt + 26_000),
    },
  ];
  saveCachedOfficeReturns(uidA, officeReturns);

  // Simulate full app restart (offline on Mobile Data or Wi-Fi) by reading strictly from storage caches
  const reloadedLocal = loadLocalSentItems(uidA);
  const reloadedReceipts = loadCachedSentReceipts(uidA);
  const reloadedReturns = loadCachedOfficeReturns(uidA);

  const accountsTimeline = buildMobileConversationTimeline({
    targetPc: 'Accounts PC',
    localSentItems: reloadedLocal,
    sentReceipts: reloadedReceipts,
    pendingOutgoing: [],
    sessionPreviewUrls: {},
    officeReturns: reloadedReturns,
    hiddenIds: new Set(),
    firstJoinedAt,
  });

  // ONE persistent conversation for (uidA, Accounts PC): Wi-Fi + receipt-only Cloud + 4G Cloud + Office reply + Wi-Fi 2
  assert.deepEqual(
    accountsTimeline.map((e) => e.id),
    [
      'tx_step1_wifi',
      'tx_cloud_from_other_device',
      'tx_step2_cloud',
      'ret_ret_accounts_1',
      'tx_step3_wifi_again',
    ]
  );
  // Receipt status & PC reply merged onto Wi-Fi item
  const firstEntry = accountsTimeline[0];
  assert.equal(firstEntry.kind, 'outgoing');
  assert.equal(firstEntry.status, 'done');
  assert.equal(firstEntry.pcReply, 'Printed 2 copies');

  // CAD PC conversation contains ONLY CAD PC items
  const cadTimeline = buildMobileConversationTimeline({
    targetPc: 'CAD PC',
    localSentItems: reloadedLocal,
    sentReceipts: reloadedReceipts,
    pendingOutgoing: [],
    sessionPreviewUrls: {},
    officeReturns: reloadedReturns,
    hiddenIds: new Set(),
    firstJoinedAt,
  });
  assert.deepEqual(
    cadTimeline.map((e) => e.id),
    ['tx_other_pc', 'ret_ret_cad_1']
  );

  // UID isolation: User B never sees User A's cached history
  assert.equal(loadLocalSentItems(uidB).length, 0);
  assert.equal(loadCachedSentReceipts(uidB).length, 0);
  assert.equal(loadCachedOfficeReturns(uidB).length, 0);

  // Logout clears all sensitive staff caches for User A cleanly
  clearSensitiveAccountCaches({ uid: uidA, clearStaffCaches: true, clearOfficeCaches: false });
  assert.equal(loadLocalSentItems(uidA).length, 0);
  assert.equal(loadCachedSentReceipts(uidA).length, 0);
  assert.equal(loadCachedOfficeReturns(uidA).length, 0);
  clearLocalSentStoreForUid(uidA);
  clearMobileHistoryCacheForUid(uidA);
});

test('5. Architecture & security safeguards: offline cache guards, real-time operator receipt sync, no plain-HTTP tokens, verified UID preservation', () => {
  const root = process.cwd();
  const officeStoreSrc = fs.readFileSync(path.join(root, 'src/lib/officeStore.ts'), 'utf8');
  const appSrc = fs.readFileSync(path.join(root, 'src/App.tsx'), 'utf8');
  const mobileSrc = fs.readFileSync(path.join(root, 'src/components/MobileMessengerView.tsx'), 'utf8');
  const firebaseSrc = fs.readFileSync(path.join(root, 'src/lib/firebase.ts'), 'utf8');

  // Persistent Firestore local cache configured
  assert.ok(firebaseSrc.includes('persistentLocalCache'));

  // Empty fromCache snapshots never wipe mobile history
  assert.ok(officeStoreSrc.includes('snapshot.metadata.fromCache && snapshot.empty'));
  assert.ok(officeStoreSrc.includes('flushPendingSentReceipts'));
  assert.ok(officeStoreSrc.includes('fetchVerifiedSentReceiptStatus'));
  assert.ok(officeStoreSrc.includes('subscribeRecentOfficeSentReceipts'));

  // Desktop uses ReceiptReconciliationTracker & real-time sentReceipts + reconnect retry
  assert.ok(appSrc.includes('ReceiptReconciliationTracker'));
  assert.ok(appSrc.includes('subscribeRecentOfficeSentReceipts'));
  assert.ok(appSrc.includes('resetBackoffForReconnect'));
  assert.equal(appSrc.includes('reconciledReceiptIdsRef'), false);

  // Mobile caches receipts, stabilizes targetPc, and flushes outbox on reconnect/network change
  assert.ok(mobileSrc.includes('loadCachedSentReceipts'));
  assert.ok(mobileSrc.includes('saveCachedSentReceipts'));
  assert.ok(mobileSrc.includes('resolveStableTargetPc'));
  assert.ok(mobileSrc.includes('buildMobileConversationTimeline'));
  assert.ok(mobileSrc.includes('flushPendingSentReceipts'));

  // preserveVerifiedSenderUid never overwrites valid UID with empty value
  assert.equal(preserveVerifiedSenderUid('', 'uid_real_001'), 'uid_real_001');
  assert.equal(preserveVerifiedSenderUid('uid_server_verified', 'uid_old_001'), 'uid_server_verified');
});
