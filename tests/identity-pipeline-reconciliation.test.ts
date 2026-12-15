import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { Timestamp } from 'firebase/firestore';
import type { FileTransfer, StaffProfile } from '../src/types';
import {
  ReceiptReconciliationTracker,
  reconcileTransfersWithTrustedOwners,
  resolveIncomingLanIdentity,
  runReceiptReconciliationBatch,
  type SentReceiptLookupOutcome,
} from '../src/lib/lanIdentityVerification';
import {
  createDeduplicatedReceiptWriter,
  validateServerSentReceiptData,
} from '../src/lib/officeStore';
import {
  flushPcLocalHistoryStore,
  loadPcHistoryTransfers,
  resetPcLocalHistoryStoreCacheForTests,
  updatePcHistoryTransferFields,
  upsertPcHistoryTransfersBatch,
} from '../src/lib/pcLocalHistoryStore';
import {
  buildPrivateStaffThreads,
  resolvePrivateSendDestination,
} from '../src/lib/privateChatModel';
import {
  clearPendingSentReceiptsForUid,
  dequeuePendingSentReceipt,
  enqueuePendingSentReceipt,
  getNextPendingSentReceiptDelayMs,
  loadPendingSentReceipts,
  markPendingSentReceiptRetry,
  resetPendingSentReceiptsBackoff,
  selectDuePendingSentReceipts,
  type PendingSentReceiptRecord,
} from '../src/lib/sentReceiptOutbox';
import {
  deduplicateLanDestinations,
  runTransferBatch,
  type TransferQueueItem,
} from '../src/lib/transferQueueEngine';

class MemoryStorage {
  private readonly store = new Map<string, string>();
  get length(): number {
    return this.store.size;
  }
  key(index: number): string | null {
    return Array.from(this.store.keys())[index] ?? null;
  }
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

function installLocalStorage(): MemoryStorage {
  const mem = new MemoryStorage();
  Object.defineProperty(globalThis, 'localStorage', {
    value: mem,
    configurable: true,
    writable: true,
  });
  return mem;
}

function makeTransfer(overrides: Partial<FileTransfer> = {}): FileTransfer {
  const now = Timestamp.fromMillis(1_735_000_000_000);
  return {
    id: overrides.id ?? 'tr_test_1',
    officeId: 'main-site-office',
    senderUid: undefined,
    senderRole: 'Office Staff',
    senderName: 'Subhan Ali',
    fileName: 'Site_Plan.pdf',
    fileExt: 'pdf',
    mimeType: 'application/pdf',
    fileSize: 2048,
    chunkCount: 0,
    taskTag: 'Print',
    note: '',
    status: 'pending',
    targetPc: 'Nisar Sahab',
    transferMode: 'wifi',
    savedLocally: true,
    isLanDirect: true,
    pcReply: '',
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeProfile(uid: string, name: string, role = 'Office Staff'): StaffProfile {
  return {
    id: uid,
    uid,
    name,
    normalizedName: name.toLowerCase(),
    role,
    avatar: '',
    updatedAt: Timestamp.fromMillis(1_735_000_000_000),
  };
}

test('REGRESSION: cancelling mid-batch of 20 items releases active slice and never leaves future IDs stuck in-flight', async () => {
  const tracker = new ReceiptReconciliationTracker([100, 300, 1000]);
  const all20Ids = Array.from({ length: 20 }, (_, i) => `lan_batch_${String(i + 1).padStart(2, '0')}`);

  let cancelled = false;
  const startedLookups: string[] = [];
  const resolvers: Array<() => void> = [];

  // Run 1: cancel while Batch 1 (first 5 items) is still awaiting Firestore
  const firstRunPromise = runReceiptReconciliationBatch({
    tracker,
    dueIds: all20Ids,
    batchSize: 5,
    isCancelled: () => cancelled,
    lookup: (id) => {
      startedLookups.push(id);
      return new Promise<SentReceiptLookupOutcome>((resolve) => {
        resolvers.push(() => resolve({ status: 'verified', senderUid: 'uidStaffSubhan001' }));
      });
    },
  });

  // Yield microtask so Batch 1 starts
  await Promise.resolve();

  // Only Batch 1 (5 items) must be marked in-flight — items 6..20 MUST NOT be pre-marked!
  assert.equal(startedLookups.length, 5);
  assert.equal(tracker.getInFlightCount(), 5);
  for (let i = 0; i < 5; i++) {
    assert.equal(tracker.isInFlight(all20Ids[i]), true);
  }
  for (let i = 5; i < 20; i++) {
    assert.equal(tracker.isInFlight(all20Ids[i]), false);
  }

  // Trigger effect cancellation mid-Batch 1 (e.g. another LAN file arrived)
  cancelled = true;
  for (const finish of resolvers) finish();

  const firstResult = await firstRunPromise;
  assert.equal(firstResult.cancelled, true);

  // CRITICAL: ZERO IDs may remain stuck in-flight after cancellation
  assert.equal(tracker.getInFlightCount(), 0);
  for (const id of all20Ids) {
    assert.equal(tracker.isInFlight(id), false);
  }

  // Run 2: selectDueCandidates returns ALL 20 IDs and completes full reconciliation
  const { dueIds } = tracker.selectDueCandidates(all20Ids, Date.now(), 40);
  assert.equal(dueIds.length, 20);

  const verifiedCollected = new Map<string, string>();
  const secondResult = await runReceiptReconciliationBatch({
    tracker,
    dueIds,
    batchSize: 5,
    lookup: async () => ({ status: 'verified', senderUid: 'uidStaffSubhan001' }),
    onVerifiedBatch: (batch) => {
      for (const [id, uid] of batch.entries()) verifiedCollected.set(id, uid);
    },
  });

  assert.equal(secondResult.cancelled, false);
  assert.equal(secondResult.verifiedCount, 20);
  assert.equal(verifiedCollected.size, 20);
  assert.equal(tracker.getInFlightCount(), 0);
  for (const id of all20Ids) {
    assert.equal(tracker.getVerifiedOwner(id), 'uidStaffSubhan001');
  }
});

test('runReceiptReconciliationBatch releases IDs on lookup timeout and thrown errors via finally cleanup', async () => {
  const tracker = new ReceiptReconciliationTracker([100, 300, 1000]);
  const ids = ['tr_hang_timeout', 'tr_throw_error', 'tr_ok_verified'];

  const result = await runReceiptReconciliationBatch({
    tracker,
    dueIds: ids,
    batchSize: 5,
    lookupTimeoutMs: 25,
    lookup: async (id) => {
      if (id === 'tr_hang_timeout') {
        return new Promise<SentReceiptLookupOutcome>(() => {
          // Intentionally never resolves to simulate hung mobile/Windows socket
        });
      }
      if (id === 'tr_throw_error') {
        throw new Error('simulated network drop');
      }
      return { status: 'verified', senderUid: 'uidStaffNisar002' };
    },
  });

  assert.equal(result.verifiedCount, 1);
  assert.equal(tracker.getInFlightCount(), 0);
  assert.equal(tracker.isVerified('tr_ok_verified'), true);
  // Timed-out and errored lookups are NEVER marked reconciled
  assert.equal(tracker.isVerified('tr_hang_timeout'), false);
  assert.equal(tracker.isVerified('tr_throw_error'), false);
  assert.equal(result.soonestRetryMs, 100);
});

test('ReceiptReconciliationTracker recovers stale in-flight lookups on timeout and reconnect without stale-response corruption', () => {
  const tracker = new ReceiptReconciliationTracker([1000, 3000], { staleInFlightMs: 5000 });
  const t0 = 1_000_000;

  const staleToken = tracker.markInFlight('tr_stuck_1', t0);
  assert.ok(staleToken !== null);
  assert.equal(tracker.isInFlight('tr_stuck_1', t0 + 2000), true);

  // Automatic stale reaping after staleInFlightMs
  const dueAfterStale = tracker.selectDueCandidates(['tr_stuck_1'], t0 + 6000);
  assert.deepEqual(dueAfterStale.dueIds, ['tr_stuck_1']);
  assert.equal(tracker.isInFlight('tr_stuck_1', t0 + 6000), false);

  // Explicit reconnect recovery clears active stalled in-flight entries AND backoff
  const tokenBeforeDrop = tracker.markInFlight('tr_reconn_1', t0 + 7000);
  assert.ok(tokenBeforeDrop !== null);
  tracker.recordLookupOutcome('tr_backoff_1', { status: 'error', errorCode: 'offline' }, t0 + 7000);

  const recovered = tracker.resetBackoffForReconnect(t0 + 7500);
  assert.deepEqual(recovered, ['tr_reconn_1']);
  assert.equal(tracker.getInFlightCount(t0 + 7500), 0);

  // Fresh reconnect attempt gets a newer token
  const freshToken = tracker.markInFlight('tr_reconn_1', t0 + 7600);
  assert.ok(freshToken !== null && freshToken !== tokenBeforeDrop);

  // Abandoned pre-reconnect promise finally fails -> MUST NOT clear or clobber freshToken!
  assert.equal(tracker.clearInFlight('tr_reconn_1', tokenBeforeDrop), false);
  const staleRes = tracker.recordLookupOutcome(
    'tr_reconn_1',
    { status: 'error', errorCode: 'timeout' },
    t0 + 7700,
    tokenBeforeDrop
  );
  assert.equal(staleRes.ignoredStale, true);
  assert.equal(tracker.isInFlight('tr_reconn_1', t0 + 7700), true);

  // Fresh reconnect attempt succeeds
  const freshRes = tracker.recordLookupOutcome(
    'tr_reconn_1',
    { status: 'verified', senderUid: 'uidStaffRecovered01' },
    t0 + 7800,
    freshToken
  );
  assert.equal(freshRes.verifiedUid, 'uidStaffRecovered01');
  assert.equal(tracker.getVerifiedOwner('tr_reconn_1'), 'uidStaffRecovered01');
});

test('sentReceiptOutbox exponential backoff retries, reconnect reset, and deduplicated concurrent writes', async () => {
  installLocalStorage();
  const uid = 'uidMobileSender001';
  clearPendingSentReceiptsForUid(uid);

  const t0 = 2_000_000;
  const queued = enqueuePendingSentReceipt(
    {
      transferId: 'tr_outbox_1',
      senderUid: uid,
      senderRole: 'Supervisor',
      displayLabel: 'Drawing_Rev3.pdf',
      taskTag: 'Print',
      targetPc: 'Nisar Sahab',
      mode: 'wifi',
    },
    t0
  );
  assert.ok(queued);

  // First failure -> backoff 1500ms
  const r1 = markPendingSentReceiptRetry(uid, 'tr_outbox_1', t0);
  assert.deepEqual(r1, { attempts: 1, delayMs: 1500 });

  // Not due yet at t0 + 500
  const checkEarly = selectDuePendingSentReceipts(uid, t0 + 500);
  assert.equal(checkEarly.due.length, 0);
  assert.equal(checkEarly.nextRetryInMs, 1000);
  assert.equal(getNextPendingSentReceiptDelayMs(uid, t0 + 500), 1000);

  // Due at t0 + 1600
  const checkDue = selectDuePendingSentReceipts(uid, t0 + 1600);
  assert.equal(checkDue.due.length, 1);

  // Second failure -> backoff 4000ms
  const r2 = markPendingSentReceiptRetry(uid, 'tr_outbox_1', t0 + 1600);
  assert.deepEqual(r2, { attempts: 2, delayMs: 4000 });

  // Reconnect resets backoff immediately
  const resetCount = resetPendingSentReceiptsBackoff(uid, t0 + 2000);
  assert.equal(resetCount, 1);
  assert.equal(selectDuePendingSentReceipts(uid, t0 + 2000).due.length, 1);

  // Concurrent duplicate writes for same uid:transferId share ONE execution
  let underlyingCalls = 0;
  const writer = createDeduplicatedReceiptWriter<string>(async (rec: PendingSentReceiptRecord) => {
    underlyingCalls += 1;
    await new Promise((r) => setTimeout(r, 10));
    return `ok:${rec.transferId}`;
  });

  const [a, b, c] = await Promise.all([writer(queued), writer(queued), writer(queued)]);
  assert.equal(underlyingCalls, 1);
  assert.equal(a, 'ok:tr_outbox_1');
  assert.equal(b, 'ok:tr_outbox_1');
  assert.equal(c, 'ok:tr_outbox_1');

  // After completion, cleanup allows a fresh call if needed
  await writer(queued);
  assert.equal(underlyingCalls, 2);

  dequeuePendingSentReceipt(uid, 'tr_outbox_1');
  assert.equal(loadPendingSentReceipts(uid).length, 0);
});

test('validateServerSentReceiptData strictly enforces matching transferId, officeId, and valid senderUid', () => {
  // Valid server-confirmed receipt
  assert.deepEqual(
    validateServerSentReceiptData('tr_valid_123', {
      officeId: 'main-site-office',
      transferId: 'tr_valid_123',
      senderUid: 'uidVerifiedStaff99',
    }),
    { status: 'verified', senderUid: 'uidVerifiedStaff99' }
  );

  // Mismatched transferId MUST be rejected
  assert.deepEqual(
    validateServerSentReceiptData('tr_valid_123', {
      officeId: 'main-site-office',
      transferId: 'tr_DIFFERENT_999',
      senderUid: 'uidVerifiedStaff99',
    }),
    { status: 'missing' }
  );

  // Wrong officeId MUST be rejected
  assert.deepEqual(
    validateServerSentReceiptData('tr_valid_123', {
      officeId: 'other-office',
      transferId: 'tr_valid_123',
      senderUid: 'uidVerifiedStaff99',
    }),
    { status: 'missing' }
  );

  // Invalid / missing senderUid MUST be rejected
  assert.deepEqual(
    validateServerSentReceiptData('tr_valid_123', {
      officeId: 'main-site-office',
      transferId: 'tr_valid_123',
      senderUid: 'bad',
    }),
    { status: 'missing' }
  );
});

test('New unverified LAN files enter temporary pending-verification state (NOT legacy archives) and reconcile BOTH pending and previously archived transfers', () => {
  installLocalStorage();
  resetPcLocalHistoryStoreCacheForTests();

  const staffUid = 'uidSubhanVerified01';
  const profiles = [makeProfile(staffUid, 'Subhan Ali', 'Office Staff')];

  // Unverified incoming LAN payload (raw UID explicitly unverified must NOT be trusted)
  const rawIdentity = resolveIncomingLanIdentity(
    { senderUid: 'uidSpoofed99999', senderUidVerified: false },
    { trustedDesktopBridge: true }
  );
  assert.equal(rawIdentity.senderUid, undefined);
  assert.equal(rawIdentity.needsReceiptVerification, true);

  // 1. Existing Cloud transfer (verified), 2. New unverified LAN files across PDF/Excel/Word/JPG/Voice, 3. Previously archived legacy transfer
  const existingCloud = makeTransfer({
    id: 'tr_cloud_existing',
    senderUid: staffUid,
    identityVerificationState: 'verified',
    transferMode: 'cloud',
    isLanDirect: false,
    fileName: 'Morning_Report.pdf',
    createdAt: Timestamp.fromMillis(1_735_000_001_000),
  });
  const pendingFiles: FileTransfer[] = [
    makeTransfer({
      id: 'tr_lan_pdf',
      identityVerificationState: 'pending',
      fileName: 'Structural_Plan.pdf',
      fileExt: 'pdf',
      mimeType: 'application/pdf',
      createdAt: Timestamp.fromMillis(1_735_000_002_000),
    }),
    makeTransfer({
      id: 'tr_lan_xlsx',
      identityVerificationState: 'pending',
      fileName: 'BOQ_Concrete.xlsx',
      fileExt: 'xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      createdAt: Timestamp.fromMillis(1_735_000_003_000),
    }),
    makeTransfer({
      id: 'tr_lan_docx',
      identityVerificationState: 'pending',
      fileName: 'Inspection_Report.docx',
      fileExt: 'docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      createdAt: Timestamp.fromMillis(1_735_000_004_000),
    }),
    makeTransfer({
      id: 'tr_lan_jpg',
      identityVerificationState: 'pending',
      fileName: 'Site_Photo.jpg',
      fileExt: 'jpg',
      mimeType: 'image/jpeg',
      createdAt: Timestamp.fromMillis(1_735_000_005_000),
    }),
    makeTransfer({
      id: 'tr_lan_voice',
      identityVerificationState: 'pending',
      fileName: 'Voice_Note_120102.webm',
      fileExt: 'webm',
      mimeType: 'audio/webm',
      voiceNoteData: 'UklGRg==',
      voiceNoteMimeType: 'audio/webm',
      voiceNoteDurationSec: 5,
      createdAt: Timestamp.fromMillis(1_735_000_006_000),
    }),
  ];
  const previouslyArchived = makeTransfer({
    id: 'tr_legacy_archived_lan',
    senderUid: undefined,
    identityVerificationState: undefined, // Pre-upgrade archived record
    fileName: 'Old_Wifi_Invoice.pdf',
    createdAt: Timestamp.fromMillis(1_734_999_000_000),
  });

  // Persist to PC local history BEFORE verification and simulate an app restart
  upsertPcHistoryTransfersBatch([existingCloud, ...pendingFiles, previouslyArchived], {
    immediate: true,
  });
  flushPcLocalHistoryStore();
  resetPcLocalHistoryStoreCacheForTests();
  const afterRestartBeforeVerify = loadPcHistoryTransfers();

  const threadsBefore = buildPrivateStaffThreads({
    staffProfiles: profiles,
    transfers: afterRestartBeforeVerify,
    officeReturns: [],
    staffAvatarsByUid: {},
  });

  // Verify separation BEFORE server receipt arrives:
  // - Verified chat has ONLY existingCloud (never merged by display name!)
  // - New LAN files are in temporary pending-verification (NOT legacy archive!)
  // - Pre-upgrade record stays in legacy archive
  const verifiedBefore = threadsBefore.filter((t) => !t.isLegacy && !t.isPendingVerification);
  const pendingBefore = threadsBefore.filter((t) => Boolean(t.isPendingVerification));
  const legacyBefore = threadsBefore.filter((t) => t.isLegacy);

  assert.equal(verifiedBefore.length, 1);
  assert.equal(verifiedBefore[0].transfers.length, 1);
  assert.equal(pendingBefore.length, 1);
  assert.equal(pendingBefore[0].transfers.length, 5);
  assert.equal(pendingBefore[0].isLegacy, false);
  assert.equal(legacyBefore.length, 1);
  assert.equal(legacyBefore[0].transfers.length, 1);

  // Private replies remain strictly blocked for pending-verification threads
  const pendingDest = resolvePrivateSendDestination(pendingBefore[0], pendingBefore[0].key);
  assert.equal(pendingDest.canSend, false);
  assert.equal(pendingDest.recipientUid, null);

  // Now server-confirmed Firestore receipts arrive for ALL 5 pending files AND the previously archived file
  const serverVerifiedOwners = new Map<string, string>([
    ['tr_lan_pdf', staffUid],
    ['tr_lan_xlsx', staffUid],
    ['tr_lan_docx', staffUid],
    ['tr_lan_jpg', staffUid],
    ['tr_lan_voice', staffUid],
    ['tr_legacy_archived_lan', staffUid],
  ]);

  const { recoveredIds } = reconcileTransfersWithTrustedOwners(
    afterRestartBeforeVerify,
    serverVerifiedOwners
  );
  assert.equal(recoveredIds.length, 6);

  // Persist verified identity back into pcLocalHistoryStore
  for (const id of recoveredIds) {
    updatePcHistoryTransferFields(id, {
      senderUid: staffUid,
      identityVerificationState: 'verified',
    });
  }
  flushPcLocalHistoryStore();

  // Simulate a SECOND full application restart and reload from localStorage
  resetPcLocalHistoryStoreCacheForTests();
  const afterSecondRestart = loadPcHistoryTransfers();

  const threadsAfter = buildPrivateStaffThreads({
    staffProfiles: profiles,
    transfers: afterSecondRestart,
    officeReturns: [],
    staffAvatarsByUid: {},
  });

  // ONE single verified conversation containing all 7 items across Cloud + Wi-Fi + Voice + previously archived!
  assert.equal(threadsAfter.length, 1);
  assert.equal(threadsAfter[0].key, `uid:${staffUid}`);
  assert.equal(threadsAfter[0].isLegacy, false);
  assert.equal(threadsAfter[0].isPendingVerification, false);
  assert.equal(threadsAfter[0].transfers.length, 7);
});

test('20-file mixed Android native share + multi-type batch transfers cleanly with stable transferIds and zero duplicate conversations', async () => {
  const extensions = [
    ['pdf', 'application/pdf'],
    ['xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    ['docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    ['jpg', 'image/jpeg'],
    ['webm', 'audio/webm'],
  ] as const;

  const queueItems: TransferQueueItem<undefined>[] = Array.from({ length: 20 }, (_, i) => {
    const [ext, mime] = extensions[i % extensions.length];
    const file = new File([`payload-${i}`], `Batch_${i + 1}.${ext}`, { type: mime }) as File & {
      __nativeShareId?: string;
    };
    if (i % 4 === 0) {
      file.__nativeShareId = `android_share_${i}`;
    }
    return {
      id: `q_${i}`,
      transferId: `tr_batch20_${String(i + 1).padStart(2, '0')}`,
      file,
      originalIndex: i,
    };
  });

  const confirmedIds: string[] = [];
  const releasedNativeIds: string[] = [];

  const batchResult = await runTransferBatch({
    items: queueItems,
    lanDestinations: deduplicateLanDestinations([
      { pcName: 'Nisar Sahab', ip: '192.168.1.50', port: 45454, url: 'http://192.168.1.50:45454' },
    ]),
    lanPingSucceeded: true,
    signal: new AbortController().signal,
    maxConcurrency: 3,
    canUseDirectWifi: () => false,
    hasOpenWifiChannel: () => false,
    waitForOpenWifiChannelOnce: async () => false,
    isOnline: () => true,
    onClearLanCache: () => {},
    onResolvedFallbackMode: () => {},
    uploadToLan: async ({ item }) => {
      await new Promise((r) => setTimeout(r, 2));
      return { statusCode: 200, acknowledgedBytes: item.file.size };
    },
    uploadToCloudOrWebRtc: async ({ item }) => ({ transferId: item.transferId, mode: 'cloud' }),
    hydrateNativeFile: (f) => f,
    releaseNativeFile: (f) => {
      const shareId = (f as File & { __nativeShareId?: string }).__nativeShareId;
      if (shareId) releasedNativeIds.push(shareId);
    },
    onProgress: () => {},
    onItemConfirmed: (_item, info) => {
      confirmedIds.push(info.transferId);
    },
  });

  assert.equal(batchResult.canceled, false);
  assert.equal(batchResult.confirmedItems.length, 20);
  assert.equal(confirmedIds.length, 20);
  assert.equal(releasedNativeIds.length, 5);

  // Simulate delayed receipt reconciliation after Wi-Fi -> Cloud -> Wi-Fi network switching
  const staffUid = 'uidBatchStaff020';
  const tracker = new ReceiptReconciliationTracker([50, 150, 500]);
  let serverReady = false;

  // First pass while mobile receipt is still delayed (missing)
  const pass1 = await runReceiptReconciliationBatch({
    tracker,
    dueIds: confirmedIds,
    batchSize: 5,
    lookup: async () =>
      serverReady
        ? { status: 'verified', senderUid: staffUid }
        : { status: 'missing' },
  });
  assert.equal(pass1.verifiedCount, 0);
  assert.equal(tracker.getInFlightCount(), 0);

  // Mobile reconnects and receipts land; desktop reconnects and resets backoff
  serverReady = true;
  tracker.resetBackoffForReconnect();

  const { dueIds: retryDue } = tracker.selectDueCandidates(confirmedIds, Date.now(), 40);
  assert.equal(retryDue.length, 20);

  const pass2 = await runReceiptReconciliationBatch({
    tracker,
    dueIds: retryDue,
    batchSize: 5,
    lookup: async () => ({ status: 'verified', senderUid: staffUid }),
  });
  assert.equal(pass2.verifiedCount, 20);

  // Build threads across 20 LAN files + 1 Cloud file -> MUST collapse to 1 single verified chat
  const allTransfers: FileTransfer[] = [
    ...confirmedIds.map((id, idx) =>
      makeTransfer({
        id,
        senderUid: undefined,
        identityVerificationState: 'pending',
        transferMode: 'wifi',
        fileName: queueItems[idx].file.name,
        createdAt: Timestamp.fromMillis(1_735_000_000_000 + idx * 1000),
      })
    ),
    makeTransfer({
      id: 'tr_cloud_followup',
      senderUid: staffUid,
      identityVerificationState: 'verified',
      transferMode: 'cloud',
      isLanDirect: false,
      fileName: 'Cellular_Followup.pdf',
      createdAt: Timestamp.fromMillis(1_735_000_099_000),
    }),
  ];

  const threads = buildPrivateStaffThreads({
    staffProfiles: [makeProfile(staffUid, 'Subhan Ali')],
    transfers: allTransfers,
    officeReturns: [],
    staffAvatarsByUid: {},
    trustedSenderUidByTransferId: tracker.getVerifiedOwnersSnapshot(),
  });

  assert.equal(threads.length, 1);
  assert.equal(threads[0].key, `uid:${staffUid}`);
  assert.equal(threads[0].transfers.length, 21);
});

test('Source-level regression guards: App.tsx, DesktopMessengerView.tsx, and MobileMessengerView.tsx wire safe batching, pending UI, and scheduled retries', () => {
  const root = process.cwd();
  const appSrc = fs.readFileSync(path.join(root, 'src/App.tsx'), 'utf8');
  const desktopSrc = fs.readFileSync(
    path.join(root, 'src/components/DesktopMessengerView.tsx'),
    'utf8'
  );
  const mobileSrc = fs.readFileSync(
    path.join(root, 'src/components/MobileMessengerView.tsx'),
    'utf8'
  );

  // App.tsx must use runReceiptReconciliationBatch and MUST NOT pre-mark all dueIds before batching
  assert.equal(appSrc.includes('runReceiptReconciliationBatch'), true);
  assert.equal(appSrc.includes('for (const id of dueIds)'), false);

  // DesktopMessengerView.tsx must separate pendingVerificationThreads from archivedSidebarThreads
  assert.equal(desktopSrc.includes('pendingVerificationThreads'), true);
  assert.equal(desktopSrc.includes('Verifying sender'), true);

  // MobileMessengerView.tsx must run automatic exponential-backoff retry timers for queued receipts
  assert.equal(mobileSrc.includes('scheduleReceiptOutboxRetry'), true);
  assert.equal(mobileSrc.includes('forceAll: true'), true);
});
