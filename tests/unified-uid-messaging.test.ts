import test from 'node:test';
import assert from 'node:assert/strict';
import { Timestamp } from 'firebase/firestore';
import type {
  FileTransfer,
  LocalSentItem,
  OfficePc,
  OfficeReturn,
  SentReceipt,
  StaffProfile,
} from '../src/types';
import {
  buildCanonicalConversationId,
  formatSiteDropDisplayId,
  matchesDestinationPcIdentity,
  resolveStableDestinationPcId,
} from '../src/lib/sitedropIdentity';
import {
  buildPrivateStaffThreads,
  buildStaffDirectory,
} from '../src/lib/privateChatModel';
import {
  buildMobileConversationTimeline,
  resolveStableTargetPc,
  type MobilePendingOutgoingInput,
} from '../src/lib/mobileConversation';
import {
  ReceiptReconciliationTracker,
  reconcileTransfersWithTrustedOwners,
  resolveIncomingLanIdentity,
  runReceiptReconciliationBatch,
} from '../src/lib/lanIdentityVerification';
import {
  clearPcLocalHistoryStore,
  flushPcLocalHistoryStore,
  loadPcHistoryTransfers,
  resetPcLocalHistoryStoreCacheForTests,
  setPcLocalHistoryStoreUid,
  updatePcHistoryTransferFields,
  upsertPcHistoryTransfersBatch,
} from '../src/lib/pcLocalHistoryStore';
import {
  clearLocalSentStoreForUid,
  flushLocalSentStore,
  loadLocalSentItems,
  resetLocalSentStoreCacheForTests,
  saveLocalSentItem,
  setLocalSentStoreUid,
} from '../src/lib/localSentStore';
import {
  dequeuePendingSentReceipt,
  enqueuePendingSentReceipt,
  loadPendingSentReceipts,
  markPendingSentReceiptRetry,
  resetPendingSentReceiptsBackoff,
  selectDuePendingSentReceipts,
} from '../src/lib/sentReceiptOutbox';

class MemoryStorage {
  private readonly store = new Map<string, string>();
  getItem(key: string): string | null {
    return this.store.has(key) ? this.store.get(key)! : null;
  }
  setItem(key: string, value: string): void {
    this.store.set(key, String(value));
  }
  removeItem(key: string): void {
    this.store.delete(key);
  }
  clear(): void {
    this.store.clear();
  }
}

function installMemoryStorage(): MemoryStorage {
  const storage = new MemoryStorage();
  Object.defineProperty(globalThis, 'localStorage', {
    value: storage,
    configurable: true,
    writable: true,
  });
  return storage;
}

function makeOfficePcs(nisarName = 'Nisar Sahab'): OfficePc[] {
  const ts = Timestamp.fromMillis(1_740_000_000_000);
  return [
    {
      id: 'pc_nisar_sahab',
      officeId: 'main-site-office',
      name: nisarName,
      order: 1,
      createdAt: ts,
      updatedAt: ts,
    },
    {
      id: 'pc_subhan_ali',
      officeId: 'main-site-office',
      name: 'Subhan Ali',
      order: 2,
      createdAt: ts,
      updatedAt: ts,
    },
  ];
}

test('Permanent SiteDrop ID is deterministic, display-only, immutable across profile updates, and unique per UID', () => {
  const uidA = 'firebaseUid_Subhan_001_Alpha';
  const uidB = 'firebaseUid_Subhan_002_Beta';

  const idA1 = formatSiteDropDisplayId(uidA);
  const idA2 = formatSiteDropDisplayId(uidA);
  const idB = formatSiteDropDisplayId(uidB);

  assert.match(idA1, /^SD-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
  assert.equal(idA1, idA2, 'Same immutable Firebase UID must always yield the exact same SiteDrop ID');
  assert.notEqual(idA1, idB, 'Different accounts must have distinct SiteDrop IDs');
  assert.equal(formatSiteDropDisplayId(''), '');
  assert.equal(formatSiteDropDisplayId('   '), '');
  assert.equal(formatSiteDropDisplayId('short'), '');

  // Profile name & role changes must never alter canonical conversation ID or SiteDrop ID
  const pcId = resolveStableDestinationPcId('Nisar Sahab', makeOfficePcs());
  assert.equal(pcId, 'pc_nisar_sahab');
  const convId = buildCanonicalConversationId(uidA, pcId);
  assert.equal(convId, `conv:${uidA}::pc_nisar_sahab`);

  const profileBefore: StaffProfile = {
    id: uidA,
    uid: uidA,
    name: 'Subhan Ali',
    normalizedName: 'subhan ali',
    role: 'Office Staff',
    avatar: '',
    updatedAt: Timestamp.fromMillis(1_740_000_000_000),
  };
  const profileRenamed: StaffProfile = {
    ...profileBefore,
    name: 'Subhan A. Khan',
    normalizedName: 'subhan a. khan',
    role: 'Supervisor',
    updatedAt: Timestamp.fromMillis(1_740_005_000_000),
  };

  const dirBefore = buildStaffDirectory({ staffProfiles: [profileBefore], staffAvatarsByUid: {} });
  const dirAfter = buildStaffDirectory({ staffProfiles: [profileRenamed], staffAvatarsByUid: {} });
  assert.equal(dirBefore[0].siteDropId, idA1);
  assert.equal(dirAfter[0].siteDropId, idA1);
  assert.equal(dirBefore[0].uid, dirAfter[0].uid);
});

test('50 mixed files (large PDFs, Excel, Word, images, voice notes, forwarded, text) + replies unify into exact-once single conversation across Wi-Fi/LAN, WebRTC, and Cloud', () => {
  installMemoryStorage();
  resetLocalSentStoreCacheForTests();
  resetPcLocalHistoryStoreCacheForTests();

  const uid = 'uid_field_engineer_50files';
  const officePcs = makeOfficePcs('Nisar Sahab');
  const pcId = resolveStableDestinationPcId('Nisar Sahab', officePcs);
  const expectedConvId = buildCanonicalConversationId(uid, pcId);
  const baseMs = 1_740_100_000_000;

  setLocalSentStoreUid(uid);
  setPcLocalHistoryStoreUid('uid_desktop_operator_01');

  const specs: Array<{
    fileName: string;
    fileExt: string;
    mimeType: string;
    fileSize: number;
    transferMode: 'wifi' | 'cloud';
    isLanDirect?: boolean;
    isTextOnly?: boolean;
    isVoiceOnly?: boolean;
    forwarded?: boolean;
    note: string;
  }> = [];

  for (let i = 0; i < 50; i++) {
    const kind = i % 7;
    if (kind === 0) {
      // Large PDFs (up to 210 MB over LAN/WebRTC, 45 MB over Cloud)
      const isWifi = i % 2 === 0;
      specs.push({
        fileName: `Structural_Drawing_Rev${i}.pdf`,
        fileExt: 'pdf',
        mimeType: 'application/pdf',
        fileSize: isWifi ? 120 * 1024 * 1024 + i * 1024 : 45 * 1024 * 1024,
        transferMode: isWifi ? 'wifi' : 'cloud',
        isLanDirect: isWifi && i % 4 === 0,
        note: i === 0 ? 'URGENT · Print A1 sheets' : '',
      });
    } else if (kind === 1) {
      specs.push({
        fileName: `BOQ_Estimate_${i}.xlsx`,
        fileExt: 'xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        fileSize: 2_400_000 + i * 500,
        transferMode: i % 2 === 0 ? 'cloud' : 'wifi',
        isLanDirect: i % 2 === 1,
        note: '',
      });
    } else if (kind === 2) {
      specs.push({
        fileName: `Site_Inspection_Report_${i}.docx`,
        fileExt: 'docx',
        mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        fileSize: 840_000,
        transferMode: i % 3 === 0 ? 'cloud' : 'wifi',
        note: 'Review before client meeting',
      });
    } else if (kind === 3) {
      specs.push({
        fileName: `Site_Photo_${i}.jpg`,
        fileExt: 'jpg',
        mimeType: 'image/jpeg',
        fileSize: 4_800_000,
        transferMode: 'wifi',
        isLanDirect: true,
        note: '',
      });
    } else if (kind === 4) {
      specs.push({
        fileName: `Voice Note (0:14)`,
        fileExt: 'webm',
        mimeType: 'audio/webm',
        fileSize: 0,
        transferMode: i % 2 === 0 ? 'wifi' : 'cloud',
        isVoiceOnly: true,
        note: '',
      });
    } else if (kind === 5) {
      specs.push({
        fileName: `Forwarded_Permit_${i}.pdf`,
        fileExt: 'pdf',
        mimeType: 'application/pdf',
        fileSize: 3_100_000,
        transferMode: i % 2 === 0 ? 'cloud' : 'wifi',
        forwarded: true,
        note: 'Forwarded from QC',
      });
    } else {
      specs.push({
        fileName: `Concrete pour approved for Block ${i}`,
        fileExt: 'txt',
        mimeType: 'text/plain',
        fileSize: 0,
        transferMode: i % 2 === 0 ? 'cloud' : 'wifi',
        isTextOnly: true,
        note: `Concrete pour approved for Block ${i}`,
      });
    }
  }

  const desktopTransfers: FileTransfer[] = [];
  const mobileReceipts: SentReceipt[] = [];
  const pendingOutgoing: MobilePendingOutgoingInput[] = [];

  specs.forEach((spec, idx) => {
    const transferId = `tr_mixed_${String(idx + 1).padStart(2, '0')}`;
    const tsMs = baseMs + idx * 1_000;
    const ts = Timestamp.fromMillis(tsMs);

    const ft: FileTransfer = {
      id: transferId,
      officeId: 'main-site-office',
      senderUid: uid,
      identityVerificationState: 'verified',
      senderRole: 'Supervisor',
      senderName: 'Imran Qureshi',
      fileName: spec.fileName,
      fileExt: spec.fileExt,
      mimeType: spec.mimeType,
      fileSize: spec.fileSize,
      chunkCount: 0,
      savedLocally: spec.transferMode === 'wifi',
      isLanDirect: spec.isLanDirect,
      taskTag: idx % 3 === 0 ? 'Print' : 'Save',
      note: spec.note,
      status: idx < 10 ? 'done' : 'pending',
      targetPc: idx % 5 === 0 ? 'nisar sahab' : 'Nisar Sahab', // mixed casing from LAN discovery
      targetPcId: pcId,
      conversationId: expectedConvId,
      transferMode: spec.transferMode,
      forwarded: spec.forwarded,
      voiceNoteData: spec.isVoiceOnly ? 'dGVzdA==' : undefined,
      voiceNoteMimeType: spec.isVoiceOnly ? 'audio/webm' : undefined,
      voiceNoteDurationSec: spec.isVoiceOnly ? 14 : undefined,
      pcReply: idx === 0 ? 'Printed and filed' : '',
      createdAt: ts,
      updatedAt: ts,
    };
    desktopTransfers.push(ft);

    saveLocalSentItem(
      {
        id: transferId,
        senderUid: uid,
        fileName: spec.fileName,
        fileExt: spec.fileExt,
        mimeType: spec.mimeType,
        fileSize: spec.fileSize,
        note: spec.note,
        taskTag: ft.taskTag,
        targetPc: ft.targetPc,
        targetPcId: pcId,
        transferMode: spec.transferMode,
        isTextOnly: spec.isTextOnly,
        isVoiceOnly: spec.isVoiceOnly,
        forwarded: spec.forwarded,
        createdAtMs: tsMs,
      },
      { immediate: false }
    );

    mobileReceipts.push({
      id: transferId,
      officeId: 'main-site-office',
      transferId,
      senderUid: uid,
      senderDeviceId: 'dev_mobile_01',
      senderRole: 'Supervisor',
      fileName: spec.fileName,
      taskTag: ft.taskTag,
      targetPc: 'Nisar Sahab',
      transferMode: spec.transferMode,
      status: ft.status,
      pcReply: ft.pcReply || '',
      createdAt: ts,
      updatedAt: ts,
    });

    // Simulate overlapping in-flight optimistic row still mounted during confirmation race
    if (idx < 5) {
      pendingOutgoing.push({
        tempId: `tmp_${idx}`,
        transferId,
        createdAtMs: tsMs,
        fileName: spec.fileName,
        fileExt: spec.fileExt,
        fileSize: spec.fileSize,
        note: spec.note,
        taskTag: ft.taskTag,
        targetPc: 'Nisar Sahab',
        targetPcId: pcId,
        transferMode: spec.transferMode,
        previewUrl: null,
        percent: 100,
      });
    }
  });

  flushLocalSentStore();
  upsertPcHistoryTransfersBatch(desktopTransfers, { immediate: true });

  const officeReturns: OfficeReturn[] = [
    {
      id: 'ret_reply_01',
      officeId: 'main-site-office',
      fromPc: 'Nisar Sahab',
      fromPcId: pcId,
      recipientUid: uid,
      recipientName: 'Imran Qureshi',
      recipientRole: 'Supervisor',
      fileName: 'Signed_Drawing_01.pdf',
      fileExt: 'pdf',
      mimeType: 'application/pdf',
      fileSize: 2_100_000,
      chunkCount: 0,
      note: 'Signed copy attached',
      createdAt: Timestamp.fromMillis(baseMs + 60_000),
      updatedAt: Timestamp.fromMillis(baseMs + 60_000),
    },
    {
      id: 'ret_reply_02',
      officeId: 'main-site-office',
      fromPc: 'Nisar Sahab',
      fromPcId: pcId,
      recipientUid: uid,
      recipientName: 'Imran Qureshi',
      recipientRole: 'Supervisor',
      fileName: 'All 50 files received',
      fileExt: 'txt',
      mimeType: 'text/plain',
      fileSize: 0,
      chunkCount: 0,
      note: 'All 50 files received',
      createdAt: Timestamp.fromMillis(baseMs + 65_000),
      updatedAt: Timestamp.fromMillis(baseMs + 65_000),
    },
  ];

  // Duplicate inputs intentionally injected to prove exact-once deduplication
  const duplicatedTransfers = [...desktopTransfers, desktopTransfers[0], desktopTransfers[25]];
  const duplicatedReturns = [...officeReturns, officeReturns[0]];

  const threads = buildPrivateStaffThreads({
    staffProfiles: [
      {
        id: uid,
        uid,
        name: 'Imran Qureshi',
        normalizedName: 'imran qureshi',
        role: 'Supervisor',
        avatar: '',
        updatedAt: Timestamp.fromMillis(baseMs),
      },
    ],
    transfers: duplicatedTransfers,
    officeReturns: duplicatedReturns,
    staffAvatarsByUid: {},
    destinationPcId: pcId,
  });

  assert.equal(threads.length, 1, 'All 50 mixed files + replies must stay in ONE single thread');
  assert.equal(threads[0].key, `uid:${uid}`);
  assert.equal(threads[0].conversationId, expectedConvId);
  assert.equal(threads[0].destinationPcId, pcId);
  assert.equal(threads[0].siteDropId, formatSiteDropDisplayId(uid));
  assert.equal(threads[0].transfers.length, 50, 'All 50 files must appear exact once');
  assert.equal(new Set(threads[0].transfers.map((t) => t.id)).size, 50);
  assert.equal(threads[0].returns.length, 2, 'Office replies must appear exact once');

  // Verify Mobile unified timeline renders all 50 outgoing + 2 incoming exact once (zero pending duplicates)
  const localSentReloaded = loadLocalSentItems(uid);
  assert.equal(localSentReloaded.length, 50);

  const mobileTimeline = buildMobileConversationTimeline({
    targetPc: 'Nisar Sahab',
    targetPcId: pcId,
    officePcs,
    currentUserUid: uid,
    localSentItems: localSentReloaded,
    sentReceipts: mobileReceipts,
    pendingOutgoing,
    sessionPreviewUrls: {},
    officeReturns: duplicatedReturns,
    hiddenIds: new Set(),
    firstJoinedAt: baseMs - 60_000,
  });

  assert.equal(mobileTimeline.length, 52, '50 outgoing + 2 incoming = 52 exact-once entries');
  assert.equal(
    mobileTimeline.filter((e) => e.kind === 'outgoing').length,
    50,
    'In-flight pendingOutgoing with matching transferId must NOT duplicate confirmed rows'
  );
  assert.equal(mobileTimeline.filter((e) => e.kind === 'incoming').length, 2);

  // Verify Office PC rename invariance: renaming pc_nisar_sahab -> "Nisar Desk 2" preserves 100% of Mobile & Desktop history!
  const renamedOfficePcs = makeOfficePcs('Nisar Desk 2');
  const resolvedTargetAfterRename = resolveStableTargetPc({
    currentTargetPc: 'Nisar Sahab',
    currentTargetPcId: pcId,
    officePcs: renamedOfficePcs,
    targetPcOptions: renamedOfficePcs.map((p) => p.name),
  });
  assert.equal(resolvedTargetAfterRename, 'Nisar Desk 2');

  const mobileTimelineAfterRename = buildMobileConversationTimeline({
    targetPc: 'Nisar Desk 2',
    targetPcId: pcId,
    officePcs: renamedOfficePcs,
    currentUserUid: uid,
    localSentItems: localSentReloaded,
    sentReceipts: mobileReceipts,
    pendingOutgoing: [],
    sessionPreviewUrls: {},
    officeReturns,
    hiddenIds: new Set(),
    firstJoinedAt: baseMs - 60_000,
  });
  assert.equal(
    mobileTimelineAfterRename.length,
    52,
    'Renaming destination Office PC must keep all 50 sent items + 2 replies in the same conversation'
  );

  const desktopStillMatchesAfterRename = desktopTransfers.every((item) =>
    matchesDestinationPcIdentity({
      itemPcName: item.targetPc,
      itemPcId: item.targetPcId,
      activePcName: 'Nisar Desk 2',
      activePcId: pcId,
      officePcs: renamedOfficePcs,
    })
  );
  assert.equal(desktopStillMatchesAfterRename, true);
});

test('Delayed receipts, durable verification-pending queue, offline reconnect, and app restarts reconcile into the single verified conversation without ever entering Archived Chats', async () => {
  installMemoryStorage();
  resetPcLocalHistoryStoreCacheForTests();

  const operatorUid = 'uid_operator_nisar_01';
  const staffUid = 'uid_staff_waqar_99';
  const pcId = 'pc_nisar_sahab';
  const ts = Timestamp.fromMillis(1_740_200_000_000);

  setPcLocalHistoryStoreUid(operatorUid);

  // 1. Mobile sends while offline -> receipt queued with exponential backoff
  enqueuePendingSentReceipt(
    {
      transferId: 'tr_delayed_lan_01',
      senderUid: staffUid,
      senderDeviceId: 'dev_01',
      senderRole: 'HSE',
      displayLabel: 'Safety_Audit.pdf',
      taskTag: 'Print',
      targetPc: 'Nisar Sahab',
      targetPcId: pcId,
      mode: 'wifi',
    },
    1_000
  );
  markPendingSentReceiptRetry(staffUid, 'tr_delayed_lan_01', 1_000);
  assert.equal(selectDuePendingSentReceipts(staffUid, 1_500).due.length, 0);

  // 2. Desktop receives unverified LAN transfer (explicitly unverified) -> MUST enter durable pending queue, NOT legacy archive
  const lanIdCheck = resolveIncomingLanIdentity(
    { senderUid: staffUid, senderUidVerified: false },
    { trustedDesktopBridge: true }
  );
  assert.equal(lanIdCheck.senderUid, undefined, 'Never trust unverified senderUid');
  assert.equal(lanIdCheck.needsReceiptVerification, true);

  const pendingLanTransfer: FileTransfer = {
    id: 'tr_delayed_lan_01',
    officeId: 'main-site-office',
    senderUid: undefined,
    identityVerificationState: 'pending',
    senderRole: 'HSE',
    senderName: 'Waqar Ali',
    fileName: 'Safety_Audit.pdf',
    fileExt: 'pdf',
    mimeType: 'application/pdf',
    fileSize: 12_500_000,
    chunkCount: 0,
    savedPath: 'C:\\SiteDrop\\Safety_Audit.pdf',
    savedLocally: true,
    isLanDirect: true,
    taskTag: 'Print',
    note: '',
    status: 'pending',
    targetPc: 'Nisar Sahab',
    targetPcId: pcId,
    transferMode: 'wifi',
    createdAt: ts,
    updatedAt: ts,
  };

  upsertPcHistoryTransfersBatch([pendingLanTransfer], { immediate: true });
  flushPcLocalHistoryStore();

  // Simulate full Desktop app restart BEFORE receipt arrives
  resetPcLocalHistoryStoreCacheForTests();
  setPcLocalHistoryStoreUid(operatorUid);
  const reloadedBeforeVerify = loadPcHistoryTransfers();
  assert.equal(reloadedBeforeVerify.length, 1);
  assert.equal(reloadedBeforeVerify[0].identityVerificationState, 'pending');
  assert.equal(reloadedBeforeVerify[0].targetPcId, pcId);

  const threadsBefore = buildPrivateStaffThreads({
    staffProfiles: [
      {
        id: staffUid,
        uid: staffUid,
        name: 'Waqar Ali',
        normalizedName: 'waqar ali',
        role: 'HSE',
        avatar: '',
        updatedAt: ts,
      },
    ],
    transfers: reloadedBeforeVerify,
    officeReturns: [],
    staffAvatarsByUid: {},
    destinationPcId: pcId,
  });
  assert.equal(threadsBefore.length, 1);
  assert.equal(threadsBefore[0].isPendingVerification, true, 'Must stay in verification-pending queue');
  assert.equal(threadsBefore[0].isLegacy, false, 'Must NEVER route new unverified transfer into Legacy Archived Chats');

  // 3. Offline lookup fails / returns missing -> must NOT mark reconciled or leave stuck in-flight
  const tracker = new ReceiptReconciliationTracker([100, 300, 1000]);
  const offlineBatch = await runReceiptReconciliationBatch({
    tracker,
    dueIds: ['tr_delayed_lan_01'],
    batchSize: 5,
    lookup: async () => ({ status: 'missing' }),
  });
  assert.equal(offlineBatch.verifiedCount, 0);
  assert.equal(tracker.isVerified('tr_delayed_lan_01'), false);
  assert.equal(tracker.getInFlightCount(), 0);

  // 4. Mobile reconnects -> backoff resets -> outbox flushes -> Desktop reconnects & reconciles!
  resetPendingSentReceiptsBackoff(staffUid, 2_000);
  const dueMobile = selectDuePendingSentReceipts(staffUid, 2_000);
  assert.equal(dueMobile.due.length, 1);
  dequeuePendingSentReceipt(staffUid, 'tr_delayed_lan_01');
  assert.equal(loadPendingSentReceipts(staffUid).length, 0);

  tracker.resetBackoffForReconnect(2_100);
  const verifiedOwners = new Map<string, string>();
  const reconnectBatch = await runReceiptReconciliationBatch({
    tracker,
    dueIds: ['tr_delayed_lan_01'],
    batchSize: 5,
    lookup: async () => ({ status: 'verified', senderUid: staffUid }),
    onVerifiedBatch: (batch) => {
      for (const [k, v] of batch.entries()) verifiedOwners.set(k, v);
    },
  });
  assert.equal(reconnectBatch.verifiedCount, 1);
  assert.equal(verifiedOwners.get('tr_delayed_lan_01'), staffUid);

  const reconciled = reconcileTransfersWithTrustedOwners(reloadedBeforeVerify, verifiedOwners);
  assert.deepEqual(reconciled.recoveredIds, ['tr_delayed_lan_01']);

  updatePcHistoryTransferFields('tr_delayed_lan_01', {
    senderUid: staffUid,
    targetPcId: pcId,
    identityVerificationState: 'verified',
  });
  flushPcLocalHistoryStore();

  // Simulate second Desktop restart -> verified identity + canonical conversationId must persist!
  resetPcLocalHistoryStoreCacheForTests();
  setPcLocalHistoryStoreUid(operatorUid);
  const reloadedAfterVerify = loadPcHistoryTransfers();
  assert.equal(reloadedAfterVerify[0].senderUid, staffUid);
  assert.equal(reloadedAfterVerify[0].identityVerificationState, 'verified');
  assert.equal(
    reloadedAfterVerify[0].conversationId,
    buildCanonicalConversationId(staffUid, pcId)
  );

  const threadsAfter = buildPrivateStaffThreads({
    staffProfiles: [
      {
        id: staffUid,
        uid: staffUid,
        name: 'Waqar Ali',
        normalizedName: 'waqar ali',
        role: 'HSE',
        avatar: '',
        updatedAt: ts,
      },
    ],
    transfers: reloadedAfterVerify,
    officeReturns: [],
    staffAvatarsByUid: {},
    destinationPcId: pcId,
  });
  assert.equal(threadsAfter.length, 1);
  assert.equal(threadsAfter[0].key, `uid:${staffUid}`);
  assert.equal(threadsAfter[0].conversationId, `conv:${staffUid}::${pcId}`);
  assert.equal(threadsAfter[0].isPendingVerification, false);
  assert.equal(threadsAfter[0].isLegacy, false);
});

test('Identical display names remain strictly isolated, registered users without messages stay in New Chat only, and local stores isolate accounts', () => {
  installMemoryStorage();
  resetLocalSentStoreCacheForTests();
  resetPcLocalHistoryStoreCacheForTests();

  const uid1 = 'uid_subhan_account_1111';
  const uid2 = 'uid_subhan_account_2222';
  const uidIdle = 'uid_ahmed_no_messages_3333';
  const pcId = 'pc_nisar_sahab';
  const ts = Timestamp.fromMillis(1_740_300_000_000);

  const staffProfiles: StaffProfile[] = [
    {
      id: uid1,
      uid: uid1,
      name: 'Subhan Ali',
      normalizedName: 'subhan ali',
      role: 'Office Staff',
      avatar: '',
      updatedAt: ts,
    },
    {
      id: uid2,
      uid: uid2,
      name: 'Subhan Ali',
      normalizedName: 'subhan ali',
      role: 'Office Staff',
      avatar: '',
      updatedAt: ts,
    },
    {
      id: uidIdle,
      uid: uidIdle,
      name: 'Ahmed Khan',
      normalizedName: 'ahmed khan',
      role: 'QC',
      avatar: '',
      updatedAt: ts,
    },
  ];

  // Directory includes all 3 registered users with unique SiteDrop IDs
  const directory = buildStaffDirectory({ staffProfiles, staffAvatarsByUid: {} });
  assert.equal(directory.length, 3);
  const subhanEntries = directory.filter((d) => d.displayName === 'Subhan Ali');
  assert.equal(subhanEntries.length, 2);
  assert.notEqual(subhanEntries[0].siteDropId, subhanEntries[1].siteDropId);
  assert.ok(subhanEntries[0].disambiguationTag && subhanEntries[1].disambiguationTag);

  const transfers: FileTransfer[] = [
    {
      id: 'tr_subhan_1',
      officeId: 'main-site-office',
      senderUid: uid1,
      identityVerificationState: 'verified',
      senderRole: 'Office Staff',
      senderName: 'Subhan Ali',
      fileName: 'Invoice_A.pdf',
      fileExt: 'pdf',
      mimeType: 'application/pdf',
      fileSize: 50_000,
      chunkCount: 0,
      taskTag: 'Print',
      note: '',
      status: 'pending',
      targetPc: 'Nisar Sahab',
      targetPcId: pcId,
      transferMode: 'cloud',
      createdAt: ts,
      updatedAt: ts,
    },
    {
      id: 'tr_subhan_2',
      officeId: 'main-site-office',
      senderUid: uid2,
      identityVerificationState: 'verified',
      senderRole: 'Office Staff',
      senderName: 'Subhan Ali',
      fileName: 'Invoice_B.pdf',
      fileExt: 'pdf',
      mimeType: 'application/pdf',
      fileSize: 60_000,
      chunkCount: 0,
      taskTag: 'Print',
      note: '',
      status: 'pending',
      targetPc: 'Nisar Sahab',
      targetPcId: pcId,
      transferMode: 'wifi',
      createdAt: Timestamp.fromMillis(1_740_300_010_000),
      updatedAt: Timestamp.fromMillis(1_740_300_010_000),
    },
  ];

  const threads = buildPrivateStaffThreads({
    staffProfiles,
    transfers,
    officeReturns: [],
    staffAvatarsByUid: {},
    destinationPcId: pcId,
  });

  // Zero empty chats: Ahmed Khan (uidIdle) MUST NOT appear in active conversations
  assert.equal(threads.length, 2);
  assert.equal(threads.some((t) => t.recipientUid === uidIdle), false);

  const t1 = threads.find((t) => t.recipientUid === uid1)!;
  const t2 = threads.find((t) => t.recipientUid === uid2)!;
  assert.ok(t1 && t2);
  assert.notEqual(t1.conversationId, t2.conversationId);
  assert.notEqual(t1.siteDropId, t2.siteDropId);
  assert.deepEqual(
    t1.transfers.map((x) => x.id),
    ['tr_subhan_1']
  );
  assert.deepEqual(
    t2.transfers.map((x) => x.id),
    ['tr_subhan_2']
  );

  // Account isolation in mobile localSentStore + desktop pcLocalHistoryStore
  setLocalSentStoreUid(uid1);
  saveLocalSentItem(
    {
      id: 'tr_subhan_1',
      senderUid: uid1,
      fileName: 'Invoice_A.pdf',
      fileExt: 'pdf',
      fileSize: 50_000,
      note: '',
      taskTag: 'Print',
      targetPc: 'Nisar Sahab',
      targetPcId: pcId,
      transferMode: 'cloud',
      createdAtMs: 1_740_300_000_000,
    },
    { immediate: true }
  );

  setLocalSentStoreUid(uid2);
  assert.equal(
    loadLocalSentItems(uid2).length,
    0,
    'Switching to another account on mobile must never expose previous account history'
  );

  // Mobile timeline also enforces UID isolation even if foreign items are passed in-memory
  const foreignLocal: LocalSentItem = {
    id: 'tr_subhan_1',
    senderUid: uid1,
    fileName: 'Invoice_A.pdf',
    fileExt: 'pdf',
    fileSize: 50_000,
    note: '',
    taskTag: 'Print',
    targetPc: 'Nisar Sahab',
    targetPcId: pcId,
    transferMode: 'cloud',
    createdAtMs: 1_740_300_000_000,
  };
  const uid2Timeline = buildMobileConversationTimeline({
    targetPc: 'Nisar Sahab',
    targetPcId: pcId,
    currentUserUid: uid2,
    localSentItems: [foreignLocal],
    sentReceipts: [],
    pendingOutgoing: [],
    sessionPreviewUrls: {},
    officeReturns: [],
    hiddenIds: new Set(),
    firstJoinedAt: 1_740_000_000_000,
  });
  assert.equal(uid2Timeline.length, 0);

  // Desktop operator isolation
  setPcLocalHistoryStoreUid('operator_uid_A');
  upsertPcHistoryTransfersBatch([transfers[0]], { immediate: true });
  setPcLocalHistoryStoreUid('operator_uid_B');
  assert.equal(loadPcHistoryTransfers().length, 0);
  clearPcLocalHistoryStore('operator_uid_A');
  clearLocalSentStoreForUid(uid1);
});
