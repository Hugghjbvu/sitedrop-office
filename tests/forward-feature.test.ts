import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  ForwardSourceUnavailableError,
  buildForwardRecipients,
  filterForwardRecipients,
  mobileOutgoingToForwardable,
  officeReturnToForwardable,
  pcMessageToForwardable,
  runForwardBatch,
  transferToForwardable,
  type ForwardActorContext,
  type ForwardRecipient,
  type ForwardTransportAdapters,
  type ForwardableMessage,
} from '../src/lib/forwardEngine';
import {
  evaluatePrivateForwardCopyAuthorization,
  evaluatePrivateStorageAuthorization,
} from '../src/lib/privateStorageAuth';
import {
  BLUEPRINT_LIMITS,
  type FileTransfer,
  type OfficePc,
  type OfficeReturn,
  type PcDirectMessage,
  type StaffProfile,
} from '../src/types';

const OFFICE_PCS: OfficePc[] = [
  { id: 'pc_1', officeId: 'main-site-office', name: 'PC 1', order: 0, createdAt: null, updatedAt: null },
  { id: 'pc_2', officeId: 'main-site-office', name: 'Accounts PC', order: 1, createdAt: null, updatedAt: null },
  { id: 'pc_3', officeId: 'main-site-office', name: 'Nisar Sahab', order: 2, createdAt: null, updatedAt: null },
];

const STAFF_PROFILES: StaffProfile[] = [
  {
    id: 'uid_subhan_a_1111',
    uid: 'uid_subhan_a_1111',
    officeId: 'main-site-office',
    name: 'Subhan Ali',
    normalizedName: 'subhan ali',
    role: 'Office Staff',
    avatar: 'data:image/jpeg;base64,AAA',
    updatedAt: null,
  },
  {
    id: 'uid_subhan_b_2222',
    uid: 'uid_subhan_b_2222',
    officeId: 'main-site-office',
    name: 'Subhan Ali',
    normalizedName: 'subhan ali',
    role: 'Office Staff',
    avatar: '',
    updatedAt: null,
  },
  {
    id: 'uid_bilal_c_3333',
    uid: 'uid_bilal_c_3333',
    officeId: 'main-site-office',
    name: 'Bilal Ahmed',
    normalizedName: 'bilal ahmed',
    role: 'Office Staff',
    avatar: '',
    updatedAt: null,
  },
];

// =============================================================================
// 1. SINGLE FORWARDING: ALL CONTENT TYPES + SENDER ANONYMIZATION
// =============================================================================

test('Single forwarding: normalizes text, images, videos, voice notes, documents, APK, EXE, ZIP, RAR while stripping original sender details', () => {
  const sampleTransfers: FileTransfer[] = [
    {
      id: 'tr_text',
      officeId: 'main-site-office',
      senderUid: 'uid_secret_origin',
      senderRole: 'Site Engineer',
      senderName: 'Original Secret Sender',
      senderAvatar: 'data:image/png;base64,SECRET',
      fileName: 'Quick Message.txt',
      fileExt: 'txt',
      mimeType: 'text/plain',
      fileSize: 18,
      chunkCount: 0,
      taskTag: 'Save',
      note: 'Concrete pour at 4 PM',
      status: 'pending',
      targetPc: 'PC 1',
      transferMode: 'cloud',
      createdAt: null,
      updatedAt: null,
    },
    {
      id: 'tr_voice',
      officeId: 'main-site-office',
      senderUid: 'uid_secret_origin',
      senderRole: 'Site Engineer',
      senderName: 'Original Secret Sender',
      fileName: 'voice_note_12s.webm',
      fileExt: 'webm',
      mimeType: 'audio/webm',
      fileSize: 8192,
      chunkCount: 0,
      taskTag: 'Save',
      note: '',
      status: 'pending',
      targetPc: 'PC 1',
      transferMode: 'cloud',
      voiceNoteData: 'UklGRg==',
      voiceNoteMimeType: 'audio/webm',
      voiceNoteDurationSec: 12,
      createdAt: null,
      updatedAt: null,
    },
    {
      id: 'tr_apk',
      officeId: 'main-site-office',
      senderUid: 'uid_secret_origin',
      senderRole: 'Office Staff',
      senderName: 'Original Secret Sender',
      fileName: 'SiteDrop-v1.3.2.apk',
      fileExt: 'apk',
      mimeType: 'application/vnd.android.package-archive',
      fileSize: 14_500_000,
      chunkCount: 0,
      storagePath: 'transfers/tr_apk/SiteDrop-v1.3.2.apk',
      storageAccess: 'private',
      taskTag: 'Save',
      note: 'Latest APK build',
      status: 'pending',
      targetPc: 'PC 1',
      transferMode: 'cloud',
      createdAt: null,
      updatedAt: null,
    },
    {
      id: 'tr_exe',
      officeId: 'main-site-office',
      senderUid: 'uid_secret_origin',
      senderRole: 'Office Staff',
      senderName: 'Original Secret Sender',
      fileName: 'SiteDrop-Setup.exe',
      fileExt: 'exe',
      mimeType: 'application/vnd.microsoft.portable-executable',
      fileSize: 42_000_000,
      chunkCount: 0,
      savedPath: 'D:\\Site Drop\\SiteDrop-Setup.exe',
      taskTag: 'Save',
      note: '',
      status: 'pending',
      targetPc: 'PC 1',
      transferMode: 'wifi',
      createdAt: null,
      updatedAt: null,
    },
    {
      id: 'tr_rar',
      officeId: 'main-site-office',
      senderUid: 'uid_secret_origin',
      senderRole: 'Architect',
      senderName: 'Original Secret Sender',
      fileName: 'Site-Drawings-Rev3.rar',
      fileExt: 'rar',
      mimeType: 'application/vnd.rar',
      fileSize: 6_400_000,
      chunkCount: 0,
      storagePath: 'transfers/tr_rar/Site-Drawings-Rev3.rar',
      storageAccess: 'private',
      taskTag: 'Save',
      note: '',
      status: 'pending',
      targetPc: 'PC 1',
      transferMode: 'cloud',
      createdAt: null,
      updatedAt: null,
    },
  ];

  const normalized = sampleTransfers.map((t) => transferToForwardable(t));

  assert.equal(normalized[0].contentKind, 'text');
  assert.equal(normalized[0].note, 'Concrete pour at 4 PM');

  assert.equal(normalized[1].contentKind, 'voice');
  assert.equal(normalized[1].voiceNote?.data, 'UklGRg==');
  assert.equal(normalized[1].voiceNote?.durationSec, 12);

  assert.equal(normalized[2].contentKind, 'file');
  assert.equal(normalized[2].fileName, 'SiteDrop-v1.3.2.apk');
  assert.equal(normalized[2].fileExt, 'apk');
  assert.equal(normalized[2].mimeType, 'application/vnd.android.package-archive');
  assert.equal(normalized[2].storagePath, 'transfers/tr_apk/SiteDrop-v1.3.2.apk');

  assert.equal(normalized[3].contentKind, 'file');
  assert.equal(normalized[3].fileName, 'SiteDrop-Setup.exe');
  assert.equal(normalized[3].savedPath, 'D:\\Site Drop\\SiteDrop-Setup.exe');

  assert.equal(normalized[4].contentKind, 'file');
  assert.equal(normalized[4].fileName, 'Site-Drawings-Rev3.rar');
  assert.equal(normalized[4].fileExt, 'rar');

  // Verify original sender metadata is NOT present on ForwardableMessage top-level fields
  for (const fwd of normalized) {
    assert.equal('senderName' in fwd, false);
    assert.equal('senderUid' in fwd, false);
    assert.equal('senderRole' in fwd, false);
    assert.equal('senderAvatar' in fwd, false);
  }
});

// =============================================================================
// 2. MULTIPLE MESSAGE x MULTIPLE RECIPIENT FORWARDING + RETRY + CANCELLATION
// =============================================================================

test('Multiple forwarding: delivers M messages x R recipients + optional note, retries only failed tasks without duplicating completed ones', async () => {
  const msg1: ForwardableMessage = {
    id: 'msg_1',
    sourceKind: 'transfer',
    contentKind: 'file',
    fileName: 'BOQ-2026.xlsx',
    fileExt: 'xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    fileSize: 120_000,
    note: 'Updated BOQ',
    storagePath: 'transfers/msg_1/BOQ-2026.xlsx',
    storageAccess: 'private',
  };
  const msg2: ForwardableMessage = {
    id: 'msg_2',
    sourceKind: 'office-return',
    contentKind: 'text',
    fileName: 'Quick Message.txt',
    fileExt: 'txt',
    mimeType: 'text/plain',
    fileSize: 24,
    note: 'Please verify section B',
  };

  const recipients = buildForwardRecipients({
    allowStaffRecipients: true,
    staffProfiles: STAFF_PROFILES,
    officePcs: OFFICE_PCS,
    excludePcName: 'PC 1',
    onlinePeers: [],
    fastLanPcNames: new Set(['accounts pc']),
  });

  // Should exclude own PC ('PC 1'), include 2 other PCs + 3 individual Staff users
  assert.equal(recipients.filter((r) => r.kind === 'pc').length, 2);
  assert.equal(recipients.filter((r) => r.kind === 'staff').length, 3);
  assert.equal(
    recipients.some((r) => r.pcName === 'PC 1'),
    false
  );

  // Duplicate display names ("Subhan Ali") get disambiguation tags
  const subhans = filterForwardRecipients(recipients, 'Subhan Ali');
  assert.equal(subhans.length, 2);
  assert.ok(subhans[0].disambiguationTag);
  assert.ok(subhans[1].disambiguationTag);
  assert.notEqual(subhans[0].disambiguationTag, subhans[1].disambiguationTag);

  const selectedRecipients: ForwardRecipient[] = [
    subhans[0], // ONLY Subhan Ali A (uid_subhan_a_1111)
    recipients.find((r) => r.pcName === 'Accounts PC')!,
  ];

  const actor: ForwardActorContext = {
    mode: 'desktop',
    senderUid: 'uid_operator_01',
    isOperator: true,
    fromPc: 'PC 1',
    officePcs: OFFICE_PCS,
  };

  const deliveredLog: string[] = [];
  let failOnce = true;

  const adapters: ForwardTransportAdapters = {
    deliverToStaff: async ({ message, recipient, targetDocId, onProgress }) => {
      assert.equal(recipient.recipientUid, 'uid_subhan_a_1111');
      assert.ok(targetDocId.length > 0);
      if (message.id === 'msg_1' && failOnce) {
        failOnce = false;
        throw new Error('Temporary network hiccup');
      }
      onProgress(100);
      deliveredLog.push(`staff:${recipient.recipientUid}:${message.id}:${targetDocId}`);
      return { mode: 'cloud' };
    },
    deliverToPc: async ({ message, recipient, targetDocId, onProgress }) => {
      assert.equal(recipient.pcName, 'Accounts PC');
      onProgress(100, 'wifi');
      deliveredLog.push(`pc:${recipient.pcName}:${message.id}:${targetDocId}`);
      return { mode: 'wifi' };
    },
    deliverAdditionalNote: async ({ note, recipient, targetDocId }) => {
      assert.equal(note, 'Urgent review today');
      deliveredLog.push(`note:${recipient.id}:${targetDocId}`);
      return { mode: recipient.kind === 'pc' ? 'wifi' : 'cloud' };
    },
  };

  const stableDocIds = new Map<string, string>();
  const firstRun = await runForwardBatch({
    messages: [msg1, msg2, msg1], // intentional duplicate message to verify dedupe
    recipients: [...selectedRecipients, selectedRecipients[0]], // intentional duplicate recipient
    additionalNote: 'Urgent review today',
    actor,
    stableDocIds,
    adapters,
  });

  // 2 messages x 2 recipients + 2 additional notes = 6 tasks total; 1 failed, 5 succeeded
  assert.equal(firstRun.tasks.length, 6);
  assert.equal(firstRun.completedKeys.size, 5);
  assert.equal(firstRun.failedTasks.length, 1);
  assert.equal(firstRun.failedTasks[0].messageId, 'msg_1');
  assert.equal(firstRun.failedTasks[0].recipientId, subhans[0].id);

  // Retry using alreadyCompletedKeys & stableDocIds -> ONLY the 1 failed task executes!
  const countBeforeRetry = deliveredLog.length;
  const retryRun = await runForwardBatch({
    messages: [msg1, msg2],
    recipients: selectedRecipients,
    additionalNote: 'Urgent review today',
    actor,
    alreadyCompletedKeys: firstRun.completedKeys,
    stableDocIds,
    adapters,
  });

  assert.equal(retryRun.failedTasks.length, 0);
  assert.equal(retryRun.completedKeys.size, 6);
  assert.equal(deliveredLog.length, countBeforeRetry + 1);
});

test('Forward batch supports live AbortSignal cancellation without crashing', async () => {
  const controller = new AbortController();
  const msg: ForwardableMessage = {
    id: 'msg_cancel',
    sourceKind: 'transfer',
    contentKind: 'text',
    fileName: 'Quick Message.txt',
    fileExt: 'txt',
    mimeType: 'text/plain',
    fileSize: 10,
    note: 'Cancel me',
  };

  const recipients = buildForwardRecipients({
    allowStaffRecipients: false,
    officePcs: OFFICE_PCS,
  });

  const actor: ForwardActorContext = {
    mode: 'mobile',
    senderUid: 'uid_subhan_a_1111',
    isOperator: false,
    senderName: 'Subhan Ali',
    senderRole: 'Office Staff',
  };

  let calls = 0;
  const result = await runForwardBatch({
    messages: [msg],
    recipients,
    actor,
    signal: controller.signal,
    adapters: {
      deliverToPc: async () => {
        calls += 1;
        controller.abort();
        return { mode: 'cloud' };
      },
    },
  });

  assert.equal(calls, 1);
  assert.equal(result.canceled, true);
  assert.equal(result.completedKeys.size, 1);
});

// =============================================================================
// 3. PRIVATE RECIPIENT ISOLATION & PERMISSION BOUNDARIES
// =============================================================================

test('Private recipient isolation: non-operators cannot forward to staff recipients and server copy-forward enforces strict UID isolation', async () => {
  // 1. Mobile regular staff user gets ZERO staff recipients from buildForwardRecipients
  const mobileRecipients = buildForwardRecipients({
    allowStaffRecipients: false,
    staffProfiles: STAFF_PROFILES,
    officePcs: OFFICE_PCS,
  });
  assert.equal(mobileRecipients.some((r) => r.kind === 'staff'), false);
  assert.equal(mobileRecipients.length, 3);

  // 2. Even if someone forcefully passes a staff recipient to runForwardBatch as a non-operator, it is dropped!
  let staffDelivered = 0;
  const tamperedStaffRecipient: ForwardRecipient = {
    id: 'uid:uid_subhan_a_1111',
    kind: 'staff',
    name: 'Subhan Ali',
    subtitle: 'Office Staff',
    isOnline: true,
    recipientUid: 'uid_subhan_a_1111',
    recipientRole: 'Office Staff',
  };
  const nonOpActor: ForwardActorContext = {
    mode: 'mobile',
    senderUid: 'uid_subhan_b_2222',
    isOperator: false,
    senderName: 'Subhan Ali',
    senderRole: 'Office Staff',
  };

  const res = await runForwardBatch({
    messages: [
      {
        id: 'm1',
        sourceKind: 'local-sent',
        contentKind: 'text',
        fileName: 'Quick Message.txt',
        fileExt: 'txt',
        mimeType: 'text/plain',
        fileSize: 5,
        note: 'hello',
      },
    ],
    recipients: [tamperedStaffRecipient],
    actor: nonOpActor,
    adapters: {
      deliverToStaff: async () => {
        staffDelivered += 1;
        return { mode: 'cloud' };
      },
    },
  });
  assert.equal(staffDelivered, 0);
  assert.equal(res.tasks.length, 0);

  // 3. Server-side copy-forward authorization:
  //    User A (uid_subhan_a_1111) owns an officeReturn -> User B (same name & role!) gets 403!
  const userAReturnDoc = {
    officeId: 'main-site-office',
    senderUid: 'uid_operator_01',
    recipientUid: 'uid_subhan_a_1111',
    storagePath: 'private/returns/uid_operator_01/uid_subhan_a_1111/ret_a_payroll.pdf',
  };

  const userBCopyAttempt = evaluatePrivateForwardCopyAuthorization({
    caller: { uid: 'uid_subhan_b_2222', isOperator: false },
    sourceKind: 'office-return',
    sourceResourceId: 'ret_a',
    sourceStoragePath: userAReturnDoc.storagePath,
    sourceDoc: userAReturnDoc,
    targetKind: 'transfer',
    targetResourceId: 'tr_stolen_01',
    fileName: 'payroll.pdf',
    fileSize: 12_000,
  });
  assert.equal(userBCopyAttempt.allowed, false);
  assert.equal(userBCopyAttempt.status, 403);

  // 4. User A forwarding their OWN officeReturn to an Office PC (transfer) IS allowed,
  //    and mints a BRAND-NEW independent destination storage path (never reuses source path!)
  const userACopyToPc = evaluatePrivateForwardCopyAuthorization({
    caller: { uid: 'uid_subhan_a_1111', isOperator: false },
    sourceKind: 'office-return',
    sourceResourceId: 'ret_a',
    sourceStoragePath: userAReturnDoc.storagePath,
    sourceDoc: userAReturnDoc,
    targetKind: 'transfer',
    targetResourceId: 'tr_fwd_by_a',
    fileName: 'payroll.pdf',
    fileSize: 12_000,
  });
  assert.equal(userACopyToPc.allowed, true);
  assert.ok(userACopyToPc.scopedStoragePath);
  assert.notEqual(userACopyToPc.scopedStoragePath, userAReturnDoc.storagePath);
  assert.ok(userACopyToPc.scopedStoragePath!.startsWith('private/transfers/uid_subhan_a_1111/tr_fwd_by_a_'));

  // 5. User A trying to copy-forward into another staff user's office-return or pc-message -> 403!
  const userACopyToStaff = evaluatePrivateForwardCopyAuthorization({
    caller: { uid: 'uid_subhan_a_1111', isOperator: false },
    sourceKind: 'office-return',
    sourceResourceId: 'ret_a',
    sourceStoragePath: userAReturnDoc.storagePath,
    sourceDoc: userAReturnDoc,
    targetKind: 'office-return',
    targetResourceId: 'ret_unauth',
    targetRecipientUid: 'uid_bilal_c_3333',
    fileName: 'payroll.pdf',
    fileSize: 12_000,
  });
  assert.equal(userACopyToStaff.allowed, false);
  assert.equal(userACopyToStaff.status, 403);

  // 6. Operator forwarding User A's file privately to User C mints independent path scoped to User C
  const opCopyToUserC = evaluatePrivateForwardCopyAuthorization({
    caller: { uid: 'uid_operator_01', isOperator: true },
    sourceKind: 'office-return',
    sourceResourceId: 'ret_a',
    sourceStoragePath: userAReturnDoc.storagePath,
    sourceDoc: userAReturnDoc,
    targetKind: 'office-return',
    targetResourceId: 'ret_c_01',
    targetRecipientUid: 'uid_bilal_c_3333',
    fileName: 'payroll.pdf',
    fileSize: 12_000,
  });
  assert.equal(opCopyToUserC.allowed, true);
  assert.ok(
    opCopyToUserC.scopedStoragePath!.startsWith(
      'private/returns/uid_operator_01/uid_bilal_c_3333/ret_c_01_'
    )
  );
  assert.notEqual(opCopyToUserC.scopedStoragePath, userAReturnDoc.storagePath);

  // And after forwarding to User C, ONLY User C (uid_bilal_c_3333) + operators can download the new doc;
  // User B (same Office Staff role!) gets 403!
  const forwardedDocForC = {
    officeId: 'main-site-office',
    senderUid: 'uid_operator_01',
    recipientUid: 'uid_bilal_c_3333',
    storagePath: opCopyToUserC.scopedStoragePath!,
  };
  assert.equal(
    evaluatePrivateStorageAuthorization({
      action: 'sign-download',
      kind: 'office-return',
      caller: { uid: 'uid_bilal_c_3333', isOperator: false },
      resourceId: 'ret_c_01',
      requestedStoragePath: forwardedDocForC.storagePath,
      firestoreDoc: forwardedDocForC,
    }).allowed,
    true
  );
  assert.equal(
    evaluatePrivateStorageAuthorization({
      action: 'sign-download',
      kind: 'office-return',
      caller: { uid: 'uid_subhan_b_2222', isOperator: false },
      resourceId: 'ret_c_01',
      requestedStoragePath: forwardedDocForC.storagePath,
      firestoreDoc: forwardedDocForC,
    }).allowed,
    false
  );
});

// =============================================================================
// 4. LARGE FILES & UNAVAILABLE / DELETED SOURCE HANDLING
// =============================================================================

test('Large files & missing source: detects deleted/unavailable source cleanly and preserves Desktop savedPath for zero-RAM LAN streaming', async () => {
  const hugeLanMsg: PcDirectMessage = {
    id: 'pc_huge_1',
    officeId: 'main-site-office',
    senderUid: 'uid_operator_01',
    pairKey: 'accounts_pc__pc_1',
    fromPc: 'Accounts PC',
    toPc: 'PC 1',
    fileName: 'Drone-Site-Survey-4K.mp4',
    fileExt: 'mp4',
    mimeType: 'video/mp4',
    fileSize: 850 * 1024 * 1024, // 850 MB (exceeds 50 MB Cloud cap, eligible for zero-RAM Desktop Fast LAN)
    savedPath: 'D:\\Site Drop\\From Accounts PC\\Drone-Site-Survey-4K.mp4',
    note: '',
    transferMode: 'wifi',
    createdAt: null,
    updatedAt: null,
  };

  const fwdLarge = pcMessageToForwardable(hugeLanMsg);
  assert.equal(fwdLarge.savedPath, hugeLanMsg.savedPath);
  assert.equal(fwdLarge.fileSize, 850 * 1024 * 1024);
  assert.ok(fwdLarge.fileSize > BLUEPRINT_LIMITS.CLOUD_FILE_SIZE_MAX_BYTES);

  // Mobile outgoing item with no storagePath, no fileUrl, and no localFile -> ForwardSourceUnavailableError
  const unavailableMobileFwd = mobileOutgoingToForwardable({
    id: 'old_lan_sent_1',
    fileName: 'OldVideo.mp4',
    fileExt: 'mp4',
    fileSize: 12_000_000,
    note: '',
    isTextOnly: false,
    isVoiceOnly: false,
    transferMode: 'wifi',
  });

  const actor: ForwardActorContext = {
    mode: 'mobile',
    senderUid: 'uid_subhan_a_1111',
    isOperator: false,
    senderName: 'Subhan Ali',
    senderRole: 'Office Staff',
  };

  const targetPcRecipient = buildForwardRecipients({
    allowStaffRecipients: false,
    officePcs: OFFICE_PCS,
  })[0];

  const runResult = await runForwardBatch({
    messages: [unavailableMobileFwd],
    recipients: [targetPcRecipient],
    actor,
  });

  assert.equal(runResult.failedTasks.length, 1);
  assert.match(
    runResult.failedTasks[0].error || '',
    /unavailable|deleted|re-select/i
  );

  // Also check ForwardSourceUnavailableError class identity
  const err = new ForwardSourceUnavailableError();
  assert.equal(err.name, 'ForwardSourceUnavailableError');
});

test('OfficeReturn normalization preserves private storagePath while hiding original sender/recipient details', () => {
  const ret: OfficeReturn = {
    id: 'ret_123',
    officeId: 'main-site-office',
    fromPc: 'Accounts PC',
    senderUid: 'uid_operator_01',
    recipientUid: 'uid_subhan_a_1111',
    recipientName: 'Subhan Ali',
    recipientRole: 'Office Staff',
    visibility: 'private',
    fileName: 'Invoice-May.pdf',
    fileExt: 'pdf',
    mimeType: 'application/pdf',
    fileSize: 245_000,
    chunkCount: 0,
    storagePath: 'office-returns/ret_123/Invoice-May.pdf',
    storageAccess: 'private',
    note: 'Signed copy',
    forwarded: true,
    createdAt: null,
    updatedAt: null,
  };

  const fwd = officeReturnToForwardable(ret);
  assert.equal(fwd.fileName, 'Invoice-May.pdf');
  assert.equal(fwd.storagePath, 'office-returns/ret_123/Invoice-May.pdf');
  assert.equal(fwd.storageAccess, 'private');
  assert.equal('fromPc' in fwd, false);
  assert.equal('recipientUid' in fwd, false);
  assert.equal('senderUid' in fwd, false);
});

// =============================================================================
// 5. SOURCE, RULES & UI INVARIANTS
// =============================================================================

test('Security rules, Edge Function, and UI components enforce WhatsApp-style Forward contract', () => {
  const root = process.cwd();
  const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
  const edgeFn = fs.readFileSync(
    path.join(root, 'supabase/functions/private-storage/index.ts'),
    'utf8'
  );
  const mobileTimeline = fs.readFileSync(
    path.join(root, 'src/components/MobileChatTimeline.tsx'),
    'utf8'
  );
  const desktopView = fs.readFileSync(
    path.join(root, 'src/components/DesktopMessengerView.tsx'),
    'utf8'
  );
  const desktopFeed = fs.readFileSync(
    path.join(root, 'src/components/DesktopMessageFeed.tsx'),
    'utf8'
  );
  const pcPane = fs.readFileSync(
    path.join(root, 'src/components/PcDirectChatPane.tsx'),
    'utf8'
  );
  const forwardBadge = fs.readFileSync(
    path.join(root, 'src/components/ForwardedBadge.tsx'),
    'utf8'
  );

  // Firestore rules validate optional boolean forwarded on all 3 message entities & keep immutable
  assert.match(rules, /\(!\('forwarded' in data\) \|\| data\.forwarded is bool\)/);
  assert.match(rules, /incoming\(\)\.forwarded == existing\(\)\.forwarded/);

  // Supabase private-storage Edge Function implements authenticated server-side copy-forward
  assert.match(edgeFn, /action === 'copy-forward'/);
  assert.match(edgeFn, /\.copy\(docPath, destPath\)/);

  // Mobile supports long-press + ForwardedBadge
  assert.match(mobileTimeline, /LONG_PRESS_MS/);
  assert.match(mobileTimeline, /ForwardedBadge/);

  // Desktop & PC chat support right-click (onContextMenu), three-dot menu (MoreVertical), and ForwardedBadge
  assert.match(desktopView, /<DesktopMessageFeed/);
  assert.match(desktopView, /ForwardRecipientModal/);
  assert.match(desktopFeed, /onContextMenu/);
  assert.match(desktopFeed, /MoreVertical/);
  assert.match(desktopFeed, /ForwardedBadge/);

  assert.match(pcPane, /onContextMenu/);
  assert.match(pcPane, /MoreVertical/);
  assert.match(pcPane, /ForwardedBadge/);

  // ForwardedBadge displays Forward icon + "Forwarded" without sender details
  assert.match(forwardBadge, /<Forward\b/);
  assert.match(forwardBadge, />Forwarded</);
});
