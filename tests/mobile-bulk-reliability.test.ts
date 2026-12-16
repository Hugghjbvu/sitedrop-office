import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  LanTransferError,
  UncertainDeliveryError,
  clearCachedLanPc,
  discoverLanPcs,
  getAndroidLanErrorCode,
  isLanTransferError,
  isUncertainDeliveryError,
  parseAndroidLanErrorCode,
  resetLanTransferStateForTests,
  sendWithLanRecovery,
  resolveMatchingLanPcsAsync,
  uploadFileToLanPc,
  type AndroidLanErrorCode,
  type DiscoveredLanPc,
} from '../src/lib/lanTransfer';
import { getFriendlyErrorMessage } from '../src/lib/friendlyErrors';
import {
  deduplicateLanDestinations,
  runTransferBatch,
  type TransferQueueItem,
} from '../src/lib/transferQueueEngine';

function makeSizedFile(name: string, sizeBytes: number, type = 'image/jpeg'): File {
  const file = new File(['x'], name, { type });
  Object.defineProperty(file, 'size', {
    value: sizeBytes,
    configurable: true,
  });
  return file;
}

/**
 * Builds 35 realistic mixed gallery files totaling exactly 293.4 MB (307,652,198 bytes):
 * - 1 large 4K video (65 MB)
 * - 34 mixed photos/clips/docs (all <= 50 MB, summing to 228.4 MB)
 */
function build35MixedFilesTotaling293_4Mb(): TransferQueueItem[] {
  const targetTotalBytes = Math.round(293.4 * 1024 * 1024); // 307,652,198 bytes
  const sizes: number[] = [];

  // Index 0..14: 15 photos (4 MB each = 60 MB)
  for (let i = 0; i < 15; i++) sizes.push(4 * 1024 * 1024);
  // Index 15: 1 large video (65 MB — tests unlimited Fast LAN & per-file Cloud limit)
  sizes.push(65 * 1024 * 1024);
  // Index 16..24: 9 short videos (10 MB each = 90 MB)
  for (let i = 0; i < 9; i++) sizes.push(10 * 1024 * 1024);
  // Index 25..33: 9 site drawings/photos (7 MB each = 63 MB)
  for (let i = 0; i < 9; i++) sizes.push(7 * 1024 * 1024);

  const runningSum = sizes.reduce((acc, s) => acc + s, 0); // 278 MB
  const lastFileSize = targetTotalBytes - runningSum; // 15.4 MB
  assert.ok(lastFileSize > 0 && lastFileSize < 50 * 1024 * 1024);
  sizes.push(lastFileSize);

  assert.equal(sizes.length, 35);
  assert.equal(
    sizes.reduce((acc, s) => acc + s, 0),
    targetTotalBytes
  );

  return sizes.map((size, idx) => {
    const isVideo = idx === 15 || (idx >= 16 && idx <= 24);
    const isPdf = idx >= 25 && idx <= 28;
    const name = isVideo
      ? `VID_${String(idx + 1).padStart(3, '0')}.mp4`
      : isPdf
        ? `DRAWING_${String(idx + 1).padStart(3, '0')}.pdf`
        : `IMG_${String(idx + 1).padStart(3, '0')}.jpg`;
    const mime = isVideo ? 'video/mp4' : isPdf ? 'application/pdf' : 'image/jpeg';
    return {
      id: `item-${idx}`,
      transferId: `tid-${idx}`,
      file: makeSizedFile(name, size, mime),
      originalIndex: idx,
    };
  });
}

test('AttachPopupMenu displays exact labels Camera, Gallery, and Document', () => {
  const menuPath = path.resolve(process.cwd(), 'src/components/AttachPopupMenu.tsx');
  const source = fs.readFileSync(menuPath, 'utf8');

  assert.equal(source.includes('Files / Documents'), false, 'Must not contain Files / Documents');
  assert.ok(source.includes('>Camera<'), 'Must display Camera');
  assert.ok(source.includes('>Gallery<'), 'Must display Gallery');
  assert.ok(/>\s*Document\s*</.test(source), 'Must display Document');
});

test('All Android v1.2.2 error codes parse cleanly and map to specific user-friendly messages even when offline', async () => {
  const prevWindow = (globalThis as any).window;
  const prevNavigator = (globalThis as any).navigator;

  const pc: DiscoveredLanPc = {
    pcName: 'Desk',
    ip: '192.168.1.44',
    port: 4545,
    url: 'http://192.168.1.44:4545',
  };

  const expectedSnippets: Record<AndroidLanErrorCode, string> = {
    PICK_MISSING: 'gallery',
    SOURCE_READ: 'phone storage',
    PC_CONNECT: 'Office PC on local Wi-Fi',
    LAN_STREAM: 'interrupted while streaming',
    PC_HTTP_500: 'could not save this file',
    ACK_LOST: 'PC confirmation was lost',
  };

  try {
    // Simulate offline Office Wi-Fi router (no internet) so friendlyErrors NEVER masks LAN codes as "No internet"
    Object.defineProperty(globalThis, 'navigator', {
      value: { onLine: false },
      configurable: true,
    });

    for (const code of Object.keys(expectedSnippets) as AndroidLanErrorCode[]) {
      assert.equal(parseAndroidLanErrorCode(0, `${code}: native failure`), code);

      resetLanTransferStateForTests();
      const fakeWin: any = {
        siteDropAndroid: {
          isAndroidApp: () => true,
          uploadToLan: (
            _url: string,
            _fileName: string,
            _size: number,
            _mime: string,
            _headers: string,
            uploadId: string
          ) => {
            setTimeout(() => {
              const status = code === 'PC_HTTP_500' ? 500 : 0;
              fakeWin.__siteDropLanComplete?.(uploadId, false, status, `${code}: simulated`);
            }, 2);
            return true;
          },
        },
      };
      (globalThis as any).window = fakeWin;

      let caught: unknown;
      try {
        await uploadFileToLanPc(
          pc,
          makeSizedFile('test.jpg', 1024),
          {
            senderName: 'Ali',
            senderRole: 'HSE',
            fileName: 'test.jpg',
            mimeType: 'image/jpeg',
            fileSize: 1024,
            taskTag: 'Save',
            urgent: false,
            note: '',
            targetPc: 'Desk',
            transferId: `tid-${code}`,
          },
          { uploadId: `up-${code}` }
        );
      } catch (err) {
        caught = err;
      }

      assert.ok(caught instanceof Error, `Expected error for ${code}`);
      assert.equal(getAndroidLanErrorCode(caught), code);
      if (code === 'ACK_LOST') {
        assert.equal(isUncertainDeliveryError(caught), true);
      } else {
        assert.equal(isLanTransferError(caught), true);
      }

      const friendly = getFriendlyErrorMessage(caught);
      assert.notEqual(friendly, 'Something went wrong. Please try again.');
      assert.equal(
        friendly.toLowerCase().includes('no internet'),
        false,
        `Offline LAN code ${code} must not show "No internet"`
      );
      assert.ok(
        friendly.includes(expectedSnippets[code]),
        `Expected ${code} message "${friendly}" to include "${expectedSnippets[code]}"`
      );
    }

    // Also verify uploadToLan returning false maps to PICK_MISSING (never generic fallback)
    resetLanTransferStateForTests();
    (globalThis as any).window = {
      siteDropAndroid: {
        isAndroidApp: () => true,
        uploadToLan: () => false,
      },
    };
    let falseErr: unknown;
    try {
      await uploadFileToLanPc(
        pc,
        makeSizedFile('missing.jpg', 2048),
        {
          senderName: 'Ali',
          senderRole: 'HSE',
          fileName: 'missing.jpg',
          mimeType: 'image/jpeg',
          fileSize: 2048,
          taskTag: 'Save',
          urgent: false,
          note: '',
          targetPc: 'Desk',
          transferId: 'tid-false',
        },
        { uploadId: 'up-false' }
      );
    } catch (err) {
      falseErr = err;
    }
    assert.equal(getAndroidLanErrorCode(falseErr), 'PICK_MISSING');
    assert.notEqual(getFriendlyErrorMessage(falseErr), 'Something went wrong. Please try again.');
  } finally {
    resetLanTransferStateForTests();
    (globalThis as any).window = prevWindow;
    if (prevNavigator !== undefined) {
      Object.defineProperty(globalThis, 'navigator', {
        value: prevNavigator,
        configurable: true,
      });
    }
  }
});

test('35 mixed files totaling 293.4 MB on Fast LAN with 1 simulated failure: remaining 34 succeed, failed file retries without resending confirmed 34', async () => {
  const items = build35MixedFilesTotaling293_4Mb();
  const lanDests = deduplicateLanDestinations([
    { pcName: 'Desk', ip: '192.168.1.50', port: 4545, url: 'http://192.168.1.50:4545' },
  ]);

  const failTargetId = 'item-15'; // 65 MB video (proves unlimited LAN + mid-batch failure resilience)
  const sentCounts = new Map<string, number>();
  let failOnce = true;

  const res1 = await runTransferBatch({
    items,
    lanDestinations: lanDests,
    lanPingSucceeded: true,
    signal: new AbortController().signal,
    canUseDirectWifi: () => false,
    hasOpenWifiChannel: () => false,
    isOnline: () => false, // Works completely offline on Office Wi-Fi Fast LAN
    uploadToLan: async ({ item }) => {
      sentCounts.set(item.transferId, (sentCounts.get(item.transferId) ?? 0) + 1);
      if (item.id === failTargetId && failOnce) {
        failOnce = false;
        throw new LanTransferError('LAN_STREAM', 'LAN_STREAM: socket reset mid-stream');
      }
      return { acknowledgedBytes: item.file.size };
    },
    uploadToCloudOrWebRtc: async () => {
      throw new Error('Must NOT fall back to Cloud for per-file LAN_STREAM failure');
    },
    hydrateNativeFile: () => null,
    releaseNativeFile: () => undefined,
  });

  assert.equal(res1.confirmedItems.length, 34, 'Remaining 34 files must succeed over Fast LAN');
  assert.equal(res1.failedRetryItems.length, 1, 'Exactly 1 failed file must stay available for retry');
  assert.equal(res1.failedRetryItems[0].id, failTargetId);
  assert.equal(res1.failedRetryItems[0].file.name, 'VID_016.mp4');
  assert.equal(getAndroidLanErrorCode(res1.itemErrors[failTargetId]), 'LAN_STREAM');
  assert.ok(
    getFriendlyErrorMessage(res1.itemErrors[failTargetId]).includes('interrupted while streaming')
  );

  // Retry ONLY the failed file — confirmed 34 files must NEVER be resent
  const res2 = await runTransferBatch({
    items: res1.failedRetryItems,
    lanDestinations: lanDests,
    lanPingSucceeded: true,
    signal: new AbortController().signal,
    canUseDirectWifi: () => false,
    hasOpenWifiChannel: () => false,
    isOnline: () => false,
    uploadToLan: async ({ item }) => {
      sentCounts.set(item.transferId, (sentCounts.get(item.transferId) ?? 0) + 1);
      return { acknowledgedBytes: item.file.size };
    },
    uploadToCloudOrWebRtc: async () => ({ transferId: 'unused', mode: 'cloud' }),
    hydrateNativeFile: () => null,
    releaseNativeFile: () => undefined,
  });

  assert.equal(res2.confirmedItems.length, 1);
  assert.equal(res2.failedRetryItems.length, 0);

  for (const item of items) {
    const count = sentCounts.get(item.transferId) ?? 0;
    if (item.id === failTargetId) {
      assert.equal(count, 2, 'Failed file should be attempted once initially and once on retry');
    } else {
      assert.equal(count, 1, `Already confirmed file ${item.file.name} must NEVER be resent`);
    }
  }
});

test('35 mixed files totaling 293.4 MB on Cloud: size limits apply per file so 34 eligible files succeed and only the 65 MB file waits for Fast LAN', async () => {
  const items = build35MixedFilesTotaling293_4Mb();
  const uploadedIds: string[] = [];

  const res = await runTransferBatch({
    items,
    lanDestinations: [],
    lanPingSucceeded: false,
    signal: new AbortController().signal,
    canUseDirectWifi: () => false,
    hasOpenWifiChannel: () => false,
    isOnline: () => true,
    uploadToLan: async () => ({}),
    uploadToCloudOrWebRtc: async ({ item }) => {
      uploadedIds.push(item.id);
      return { transferId: item.transferId, mode: 'cloud' };
    },
    hydrateNativeFile: () => null,
    releaseNativeFile: () => undefined,
  });

  assert.equal(res.confirmedItems.length, 34, 'All 34 files <= 50 MB must succeed over Cloud');
  assert.equal(uploadedIds.length, 34);
  assert.equal(res.failedRetryItems.length, 1, 'Only the single 65 MB file should be held back');
  assert.equal(res.failedRetryItems[0].id, 'item-15');
  assert.equal(res.failedRetryItems[0].file.name, 'VID_016.mp4');
  assert.equal(
    getFriendlyErrorMessage(res.itemErrors['item-15']),
    'Files over 50 MB require Office Wi-Fi with the PC app open.'
  );
});

test('35 mixed files totaling 293.4 MB with 1 ACK_LOST: remaining 34 succeed and uncertain file is NEVER auto-retried', async () => {
  const items = build35MixedFilesTotaling293_4Mb();
  const lanDests = deduplicateLanDestinations([
    { pcName: 'Desk', ip: '192.168.1.50', port: 4545, url: 'http://192.168.1.50:4545' },
    { pcName: 'Desk', ip: '192.168.1.51', port: 4545, url: 'http://192.168.1.51:4545' },
  ]);

  let ackLostAttempts = 0;

  const res = await runTransferBatch({
    items,
    lanDestinations: lanDests,
    lanPingSucceeded: true,
    signal: new AbortController().signal,
    canUseDirectWifi: () => false,
    hasOpenWifiChannel: () => false,
    isOnline: () => true,
    uploadToLan: async ({ item }) => {
      if (item.id === 'item-7') {
        ackLostAttempts += 1;
        throw new UncertainDeliveryError('ACK_LOST: PC socket closed after body');
      }
      return { acknowledgedBytes: item.file.size };
    },
    uploadToCloudOrWebRtc: async () => {
      throw new Error('Must NOT auto-retry ACK_LOST over Cloud');
    },
    hydrateNativeFile: () => null,
    releaseNativeFile: () => undefined,
  });

  assert.equal(res.confirmedItems.length, 34);
  assert.equal(res.uncertainItems.length, 1);
  assert.equal(res.uncertainItems[0].id, 'item-7');
  assert.equal(res.failedRetryItems.length, 0, 'Uncertain ACK_LOST item must NOT enter automatic retry bucket');
  assert.equal(ackLostAttempts, 1, 'ACK_LOST must NEVER retry alternate IP automatically');
  assert.equal(
    getFriendlyErrorMessage(res.itemErrors['item-7']),
    'Upload finished, but PC confirmation was lost. Check the PC before resending.'
  );
});

test('Stale LAN endpoint cache is cleared and refreshed before retrying', async () => {
  const prevWindow = (globalThis as any).window;
  let currentBroadcast = [
    { pcName: 'Desk', ip: '192.168.1.10', port: 4545, url: 'http://192.168.1.10:4545' },
  ];
  const pingedIps: string[] = [];

  try {
    resetLanTransferStateForTests();
    (globalThis as any).window = {
      setTimeout,
      siteDropAndroid: {
        isAndroidApp: () => true,
        discoverLanPcs: () => JSON.stringify(currentBroadcast),
        pingLanPc: (ip: string) => {
          pingedIps.push(ip);
          // Old IP (.10) works initially, then only new IP (.99) works after IP change
          return currentBroadcast.some((pc) => pc.ip === ip);
        },
      },
    };

    // Initial resolve caches 192.168.1.10
    const first = await resolveMatchingLanPcsAsync('Desk', []);
    assert.equal(first.length, 1);
    assert.equal(first[0].ip, '192.168.1.10');

    // Simulate PC DHCP IP change on Office Wi-Fi to 192.168.1.99
    currentBroadcast = [
      { pcName: 'Desk', ip: '192.168.1.99', port: 4545, url: 'http://192.168.1.99:4545' },
    ];

    // A live broadcast invalidates the old address before the user has to retry.
    const moved = await resolveMatchingLanPcsAsync('Desk', []);
    assert.equal(moved[0].ip, '192.168.1.99');

    // Before retry: clear cache + re-discover + skipCache: true -> picks up fresh .99 immediately
    clearCachedLanPc('Desk');
    const freshBroadcast = discoverLanPcs();
    const refreshed = await resolveMatchingLanPcsAsync('Desk', [], {
      skipCache: true,
      discoveredOverride: freshBroadcast,
    });
    assert.equal(refreshed.length, 1);
    assert.equal(refreshed[0].ip, '192.168.1.99');
    assert.ok(pingedIps.includes('192.168.1.99'));
  } finally {
    resetLanTransferStateForTests();
    (globalThis as any).window = prevWindow;
  }
});

test('Automatic recovery retries only refusal before any progress and only for the same PC', async () => {
  const pc = {pcName:'Desk', ip:'192.168.1.10', port:4545, url:'http://192.168.1.10:4545'};
  for (const mode of ['refused','partial','uncertain','other','cancel']) {
    const controller = new AbortController();
    const attempts: string[] = [];
    const result = sendWithLanRecovery(pc, async (endpoint, progress) => {
      attempts.push(endpoint.ip);
      if (attempts.length === 2) return {acknowledgedBytes: 78};
      if (mode === 'partial') progress(1,1);
      if (mode === 'uncertain') throw new UncertainDeliveryError();
      if (mode === 'cancel') controller.abort();
      throw new LanTransferError('PC_CONNECT', 'refused');
    },async () => [{...pc, pcName: mode === 'other' ? 'Other' : 'Desk', ip:'192.168.1.11'}],
      controller.signal, () => {});
    if (mode === 'refused') {
      assert.equal((await result).acknowledgedBytes,78);
      assert.deepEqual(attempts,[pc.ip,'192.168.1.11']);
    } else {
      await assert.rejects(result);
      assert.equal(attempts.length,1);
    }
  }
});

test('Failed LAN ping is not cached, successful connection is reused', async () => {
  const prev = (globalThis as any).window;
  let probes = 0;
  try {
    resetLanTransferStateForTests();
    (globalThis as any).window = {setTimeout, siteDropAndroid:{
      isAndroidApp: () => true,
      discoverLanPcs: () => JSON.stringify([{pcName:'Desk',ip:'192.168.1.11',port:4545}]),
      pingLanPc: () => ++probes > 1,
    }};
    for (const n of [0,1,1]) assert.equal((await resolveMatchingLanPcsAsync('Desk',[])).length,n);
    assert.equal(probes,2);
  } finally {
    resetLanTransferStateForTests();
    (globalThis as any).window = prev;
  }
});
