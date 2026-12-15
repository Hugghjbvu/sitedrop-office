import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  buildPrivateStaffThreads,
  buildStaffDirectory,
  createDraftPrivateThread,
} from '../src/lib/privateChatModel';
import {
  preserveVerifiedSenderUid,
  reconcileTransfersWithTrustedOwners,
  resolveIncomingLanIdentity,
} from '../src/lib/lanIdentityVerification';
import {
  flushPcLocalHistoryStore,
  loadPcHistoryTransfers,
  resetPcLocalHistoryStoreCacheForTests,
  updatePcHistoryTransferFields,
  upsertPcHistoryTransfer,
} from '../src/lib/pcLocalHistoryStore';
import type { FileTransfer, OfficeReturn, StaffProfile } from '../src/types';

const makeTimestamp = (ms: number) =>
  ({
    toMillis: () => ms,
    toDate: () => new Date(ms),
    seconds: Math.floor(ms / 1000),
    nanoseconds: 0,
  }) as unknown as FileTransfer['createdAt'];

function installMockLocalStorage(): Map<string, string> {
  const store = new Map<string, string>();
  const mockStorage = {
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
  Object.defineProperty(globalThis, 'window', {
    value: {
      localStorage: mockStorage,
      addEventListener: () => {},
      removeEventListener: () => {},
    },
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'localStorage', {
    value: mockStorage,
    configurable: true,
    writable: true,
  });
  return store;
}

test('1. Creating accounts never creates empty visible chats; registered users stay available in New Chat directory', () => {
  const profiles: StaffProfile[] = [
    {
      id: 'uid_alice_001',
      uid: 'uid_alice_001',
      name: 'Alice Khan',
      normalizedName: 'alice khan',
      role: 'Site Supervisor',
      avatar: 'data:image/png;base64,ALICE',
      updatedAt: makeTimestamp(9_999_999_999_999),
    },
    {
      id: 'uid_bob_002',
      uid: 'uid_bob_002',
      name: 'Bob Malik',
      normalizedName: 'bob malik',
      role: 'Office Staff',
      avatar: 'data:image/png;base64,BOB',
      updatedAt: makeTimestamp(9_999_999_999_000),
    },
  ];

  const activeThreads = buildPrivateStaffThreads({
    staffProfiles: profiles,
    transfers: [],
    officeReturns: [],
    staffAvatarsByUid: {},
  });

  assert.equal(activeThreads.length, 0, 'No messages must produce zero visible conversations');

  const directory = buildStaffDirectory({
    staffProfiles: profiles,
    staffAvatarsByUid: {},
  });
  assert.equal(directory.length, 2, 'All registered staff remain available in New Chat directory');
  assert.equal(directory[0].displayName, 'Alice Khan');
  assert.equal(directory[0].avatar, 'data:image/png;base64,ALICE');

  const draft = createDraftPrivateThread(directory[0]);
  assert.equal(draft.key, 'uid:uid_alice_001');
  assert.equal(draft.recipientUid, 'uid_alice_001');
  assert.equal(draft.latestMs, 0, 'Draft thread must not use profile.updatedAt as message time');
});

test('2. Conversations sort strictly by actual latest message time (never profile.updatedAt) and show correct profile photo', () => {
  const profiles: StaffProfile[] = [
    {
      id: 'uid_older_msg',
      uid: 'uid_older_msg',
      name: 'Zainab',
      normalizedName: 'zainab',
      role: 'Office Staff',
      avatar: 'data:image/png;base64,ZAINAB_PHOTO',
      // Newer profile update timestamp should NOT push an older message above a newer message!
      updatedAt: makeTimestamp(5_000_000_000_000),
    },
    {
      id: 'uid_newer_msg',
      uid: 'uid_newer_msg',
      name: 'Hamza',
      normalizedName: 'hamza',
      role: 'Site Engineer',
      avatar: 'data:image/png;base64,HAMZA_PHOTO',
      updatedAt: makeTimestamp(1_000_000_000_000),
    },
  ];

  const olderTransfer: FileTransfer = {
    id: 'tx_older',
    officeId: 'main-site-office',
    senderUid: 'uid_older_msg',
    senderName: 'Zainab',
    senderRole: 'Office Staff',
    fileName: 'older.pdf',
    fileExt: 'pdf',
    mimeType: 'application/pdf',
    fileSize: 1024,
    chunkCount: 0,
    taskTag: 'Save',
    note: '',
    status: 'pending',
    targetPc: 'PC 1',
    transferMode: 'wifi',
    createdAt: makeTimestamp(1_700_000_100_000),
    updatedAt: makeTimestamp(1_700_000_100_000),
  };

  const newerReturn: OfficeReturn = {
    id: 'ret_newer',
    officeId: 'main-site-office',
    fromPc: 'PC 1',
    senderUid: 'uid_operator_001',
    recipientUid: 'uid_newer_msg',
    recipientName: 'Hamza',
    recipientRole: 'Site Engineer',
    visibility: 'private',
    fileName: 'Quick Message.txt',
    fileExt: 'txt',
    mimeType: 'text/plain',
    fileSize: 12,
    chunkCount: 0,
    note: 'Please verify BOQ',
    createdAt: makeTimestamp(1_700_000_500_000),
    updatedAt: makeTimestamp(1_700_000_500_000),
  };

  const threads = buildPrivateStaffThreads({
    staffProfiles: profiles,
    transfers: [olderTransfer],
    officeReturns: [newerReturn],
    staffAvatarsByUid: {},
  });

  assert.equal(threads.length, 2);
  assert.equal(threads[0].key, 'uid:uid_newer_msg', 'Newer actual message must appear first');
  assert.equal(threads[0].latestMs, 1_700_000_500_000);
  assert.equal(threads[0].senderAvatar, 'data:image/png;base64,HAMZA_PHOTO');
  assert.equal(threads[1].key, 'uid:uid_older_msg');
  assert.equal(threads[1].latestMs, 1_700_000_100_000);
  assert.equal(threads[1].senderAvatar, 'data:image/png;base64,ZAINAB_PHOTO');
});

test('3. Local history preserves verified senderUid across simulated Desktop restarts and never overwrites with empty value', () => {
  installMockLocalStorage();
  resetPcLocalHistoryStoreCacheForTests();

  const initialTransfer: FileTransfer = {
    id: 'tx_persist_001',
    officeId: 'main-site-office',
    senderUid: 'uid_staff_verified_99',
    senderName: 'Usman',
    senderRole: 'Office Staff',
    fileName: 'invoice_2026.pdf',
    fileExt: 'pdf',
    mimeType: 'application/pdf',
    fileSize: 20_480,
    chunkCount: 0,
    savedPath: 'C:\\SiteDrop\\invoice_2026.pdf',
    savedLocally: true,
    isLanDirect: true,
    taskTag: 'Print',
    note: '2 copies',
    status: 'pending',
    targetPc: 'PC 1',
    transferMode: 'wifi',
    pcReply: '',
    createdAt: makeTimestamp(1_700_001_000_000),
    updatedAt: makeTimestamp(1_700_001_000_000),
  };

  upsertPcHistoryTransfer(initialTransfer);

  // Merge an incoming record with empty/undefined senderUid — must NEVER erase verified senderUid!
  upsertPcHistoryTransfer({
    ...initialTransfer,
    senderUid: undefined,
    status: 'done',
    pcReply: 'Printed',
  });

  // Also test updatePcHistoryTransferFields with empty string — must NEVER erase verified senderUid!
  updatePcHistoryTransferFields(initialTransfer.id, { senderUid: '   ' });
  flushPcLocalHistoryStore();

  // Simulate full Desktop EXE restart by clearing the in-memory store cache
  resetPcLocalHistoryStoreCacheForTests();
  const reloaded = loadPcHistoryTransfers();

  assert.equal(reloaded.length, 1);
  assert.equal(reloaded[0].id, 'tx_persist_001');
  assert.equal(
    reloaded[0].senderUid,
    'uid_staff_verified_99',
    'Verified senderUid must survive restart and empty-UID merges'
  );
  assert.equal(reloaded[0].status, 'done');
  assert.equal(reloaded[0].pcReply, 'Printed');
  assert.equal(preserveVerifiedSenderUid('', 'uid_staff_verified_99'), 'uid_staff_verified_99');
  assert.equal(preserveVerifiedSenderUid('uid_staff_verified_99', ''), 'uid_staff_verified_99');
});

test('4. Wi-Fi LAN and Cloud transfers for the same verified account appear in ONE conversation with accurate pending count', () => {
  const uid = 'uid_farhan_777';
  const profiles: StaffProfile[] = [
    {
      id: uid,
      uid,
      name: 'Farhan',
      normalizedName: 'farhan',
      role: 'Site Engineer',
      avatar: 'data:image/png;base64,FARHAN',
      updatedAt: makeTimestamp(1_700_000_000_000),
    },
  ];

  const lanTransfer: FileTransfer = {
    id: 'tx_lan_1',
    officeId: 'main-site-office',
    senderUid: uid,
    senderName: 'Farhan',
    senderRole: 'Site Engineer',
    fileName: 'site_photo.jpg',
    fileExt: 'jpg',
    mimeType: 'image/jpeg',
    fileSize: 550_000,
    chunkCount: 0,
    taskTag: 'Print',
    note: 'Wi-Fi upload',
    status: 'pending',
    targetPc: 'PC 1',
    transferMode: 'wifi',
    isLanDirect: true,
    createdAt: makeTimestamp(1_700_002_000_000),
    updatedAt: makeTimestamp(1_700_002_000_000),
  };

  const cloudTransfer: FileTransfer = {
    id: 'tx_cloud_2',
    officeId: 'main-site-office',
    senderUid: uid,
    senderName: 'Farhan',
    senderRole: 'Site Engineer',
    fileName: 'boq.xlsx',
    fileExt: 'xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    fileSize: 82_000,
    chunkCount: 0,
    taskTag: 'Save',
    note: 'Cloud upload',
    status: 'done',
    targetPc: 'PC 1',
    transferMode: 'cloud',
    createdAt: makeTimestamp(1_700_002_100_000),
    updatedAt: makeTimestamp(1_700_002_100_000),
  };

  const threads = buildPrivateStaffThreads({
    staffProfiles: profiles,
    transfers: [lanTransfer, cloudTransfer],
    officeReturns: [],
    staffAvatarsByUid: {},
  });

  assert.equal(threads.length, 1, 'LAN and Cloud transfers for same UID must produce 1 conversation');
  assert.equal(threads[0].key, `uid:${uid}`);
  assert.equal(threads[0].transfers.length, 2);
  assert.equal(threads[0].pendingCount, 1);
  assert.equal(threads[0].senderAvatar, 'data:image/png;base64,FARHAN');
});

test('5. Incoming LAN identity verification: accepts Desktop EXE v1.4.32 verified UID, rejects unverified/untrusted raw UIDs', () => {
  // Desktop EXE v1.4.32 explicit verified payload -> accepted immediately without receipt fallback
  const explicitVerified = resolveIncomingLanIdentity(
    { verifiedSenderUid: 'uid_verified_v1432', senderUidVerified: true },
    { trustedDesktopBridge: true }
  );
  assert.equal(explicitVerified.senderUid, 'uid_verified_v1432');
  assert.equal(explicitVerified.needsReceiptVerification, false);

  // Desktop EXE v1.4.32 trusted IPC bridge senderUid -> preserved + cross-checked against sentReceipts
  const bridgeVerified = resolveIncomingLanIdentity(
    { senderUid: 'uid_bridge_01' },
    { trustedDesktopBridge: true }
  );
  assert.equal(bridgeVerified.senderUid, 'uid_bridge_01');
  assert.equal(bridgeVerified.needsReceiptVerification, true);

  // Explicitly unverified LAN upload -> rejected (never trusts raw UID)
  const rejectedUnverified = resolveIncomingLanIdentity(
    { senderUid: 'uid_spoofed_123', senderUidVerified: false },
    { trustedDesktopBridge: true }
  );
  assert.equal(rejectedUnverified.senderUid, undefined);
  assert.equal(rejectedUnverified.explicitlyUnverified, true);
  assert.equal(rejectedUnverified.needsReceiptVerification, true);

  // Untrusted non-desktop source -> rejected (never trusts raw UID)
  const rejectedUntrusted = resolveIncomingLanIdentity(
    { senderUid: 'uid_spoofed_456', verifiedSenderUid: 'uid_spoofed_456', senderUidVerified: true },
    { trustedDesktopBridge: false }
  );
  assert.equal(rejectedUntrusted.senderUid, undefined);
  assert.equal(rejectedUntrusted.needsReceiptVerification, true);
});

test('6. Historical archived identity recovery matches ONLY exact trusted transfer IDs and NEVER merges by display name', () => {
  const profiles: StaffProfile[] = [
    {
      id: 'uid_ali_real',
      uid: 'uid_ali_real',
      name: 'Ali Raza',
      normalizedName: 'ali raza',
      role: 'Office Staff',
      avatar: 'data:image/png;base64,ALI',
      updatedAt: makeTimestamp(1_700_000_000_000),
    },
  ];

  const matchingHistoric: FileTransfer = {
    id: 'tx_hist_verified_id',
    officeId: 'main-site-office',
    senderName: 'Ali Raza',
    senderRole: 'Office Staff',
    fileName: 'verified_old.pdf',
    fileExt: 'pdf',
    mimeType: 'application/pdf',
    fileSize: 4096,
    chunkCount: 0,
    taskTag: 'Save',
    note: '',
    status: 'done',
    targetPc: 'PC 1',
    transferMode: 'cloud',
    createdAt: makeTimestamp(1_690_000_000_000),
    updatedAt: makeTimestamp(1_690_000_000_000),
  };

  const unverifiedSameName: FileTransfer = {
    id: 'tx_hist_unverified_id',
    officeId: 'main-site-office',
    senderName: 'Ali Raza',
    senderRole: 'Office Staff',
    fileName: 'legacy_unverified.pdf',
    fileExt: 'pdf',
    mimeType: 'application/pdf',
    fileSize: 4096,
    chunkCount: 0,
    taskTag: 'Save',
    note: '',
    status: 'done',
    targetPc: 'PC 1',
    transferMode: 'cloud',
    createdAt: makeTimestamp(1_680_000_000_000),
    updatedAt: makeTimestamp(1_680_000_000_000),
  };

  const trustedOwners = new Map<string, string>([['tx_hist_verified_id', 'uid_ali_real']]);

  const { transfers: reconciled, recoveredIds } = reconcileTransfersWithTrustedOwners(
    [matchingHistoric, unverifiedSameName],
    trustedOwners
  );

  assert.deepEqual(recoveredIds, ['tx_hist_verified_id']);
  assert.equal(reconciled[0].senderUid, 'uid_ali_real');
  assert.equal(
    reconciled[1].senderUid,
    undefined,
    'Unverified record with identical display name must NOT be merged'
  );

  const threads = buildPrivateStaffThreads({
    staffProfiles: profiles,
    transfers: reconciled,
    officeReturns: [],
    staffAvatarsByUid: {},
  });

  const verifiedThread = threads.find((t) => t.key === 'uid:uid_ali_real');
  const legacyThreads = threads.filter((t) => t.isLegacy);
  assert.ok(verifiedThread);
  assert.equal(verifiedThread.transfers.length, 1);
  assert.equal(verifiedThread.transfers[0].id, 'tx_hist_verified_id');
  assert.equal(legacyThreads.length, 1);
  assert.equal(legacyThreads[0].transfers[0].id, 'tx_hist_unverified_id');
});

test('7. Security & routing invariants: no plain-HTTP bearer tokens, no untrusted WebRTC UID fallback, New Chat & Archived Chats collapsed', () => {
  const root = process.cwd();
  const lanSrc = fs.readFileSync(path.join(root, 'src/lib/lanTransfer.ts'), 'utf8');
  const pcChatSrc = fs.readFileSync(path.join(root, 'src/lib/pcChatStore.ts'), 'utf8');
  const mobileSrc = fs.readFileSync(path.join(root, 'src/components/MobileMessengerView.tsx'), 'utf8');
  const forwardSrc = fs.readFileSync(path.join(root, 'src/lib/forwardEngine.ts'), 'utf8');
  const webrtcSrc = fs.readFileSync(path.join(root, 'src/lib/webrtcP2P.ts'), 'utf8');
  const appSrc = fs.readFileSync(path.join(root, 'src/App.tsx'), 'utf8');
  const desktopSrc = fs.readFileSync(path.join(root, 'src/components/DesktopMessengerView.tsx'), 'utf8');

  // Never transmit Firebase bearer tokens over plain HTTP LAN
  assert.equal(lanSrc.includes("headers['X-Auth-Token'] ="), false);
  assert.equal(lanSrc.includes('authToken?:'), false);
  assert.equal(pcChatSrc.includes('getCurrentFirebaseIdToken'), false);
  assert.equal(mobileSrc.includes('getCurrentFirebaseIdToken'), false);
  assert.equal(forwardSrc.includes('getCurrentFirebaseIdToken'), false);

  // Fast LAN mobile uploads & forwards record TLS-protected sentReceipts in Firestore
  assert.ok(mobileSrc.includes('writeSentReceiptBestEffort'));
  assert.ok(forwardSrc.includes('writeSentReceiptBestEffort'));

  // Never fall back to raw DataChannel claimedSenderUid in WebRTC
  assert.equal(webrtcSrc.includes('authenticatedSignalSenderUid || claimedSenderUid'), false);

  // App.tsx preserves verified senderUid on LAN arrival & merges
  assert.ok(appSrc.includes('resolveIncomingLanIdentity'));
  assert.ok(appSrc.includes('preserveVerifiedSenderUid'));
  assert.ok(appSrc.includes('fetchVerifiedSentReceiptSenderUid'));

  // DesktopMessengerView provides New Chat picker and keeps Archived Chats collapsed by default
  assert.ok(desktopSrc.includes('buildStaffDirectory'));
  assert.ok(desktopSrc.includes('aria-label="New chat"'));
  assert.ok(desktopSrc.includes('useState(false)'));
});
