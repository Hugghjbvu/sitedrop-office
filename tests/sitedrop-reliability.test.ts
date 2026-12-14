import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

import {
  NativeShareUnavailableError,
  TransferCanceledError,
  TransferTimeoutError,
  UncertainDeliveryError,
  isNativeShareUnavailableError,
  isTransferCanceledError,
  isTransferTimeoutError,
  parseAckBytesFromBody,
  resetLanTransferStateForTests,
  uploadFileToLanPc,
  type DiscoveredLanPc,
} from '../src/lib/lanTransfer';
import { uploadPrivateFileToStorage } from '../src/lib/supabaseStorage';
import {
  BatchProgressTracker,
  deduplicateLanDestinations,
  isUnknownSizeFile,
  runTransferBatch,
  type TransferQueueItem,
} from '../src/lib/transferQueueEngine';
import {
  SHARE_CACHE_NAME,
  consumeNativeAndroidShare,
  consumeSharedFiles,
  consumeSharedFilesWithDetails,
  hydrateNativeSharedFile,
  type NativeLazySharedFile,
} from '../src/lib/shareTarget';
import { validateSelectedFile } from '../src/lib/validation';
import {
  MAX_STORED_LOCAL_SENT_ITEMS,
  flushLocalSentStore,
  loadLocalSentItems,
  resetLocalSentStoreCacheForTests,
  saveLocalSentItem,
} from '../src/lib/localSentStore';
import {
  MAX_PC_HISTORY_ITEMS,
  flushPcLocalHistoryStore,
  loadPcHistoryTransfers,
  resetPcLocalHistoryStoreCacheForTests,
  upsertPcHistoryTransfer,
  upsertPcHistoryTransfersBatch,
} from '../src/lib/pcLocalHistoryStore';
import { Timestamp } from 'firebase/firestore';
import type { FileTransfer } from '../src/types';

// ---------------------------------------------------------------------------
// Test Helpers & Mocks
// ---------------------------------------------------------------------------

function makeNativeLazyFile(
  name: string,
  shareId: string,
  size: number,
  opts?: { mimeType?: string; isLarge?: boolean; sizeUnknown?: boolean }
): NativeLazySharedFile {
  const file = new File([], name, {
    type: opts?.mimeType ?? 'image/jpeg',
    lastModified: 1_700_000_000_000,
  }) as NativeLazySharedFile;
  Object.defineProperty(file, 'size', {
    value: size,
    configurable: true,
  });
  file.__nativeShareId = shareId;
  file.__nativeIsLarge = Boolean(opts?.isLarge);
  file.__nativeSizeUnknown = Boolean(opts?.sizeUnknown);
  return file;
}

function makeRealFile(name: string, content: string | Uint8Array, mimeType = 'image/jpeg'): File {
  const raw = typeof content === 'string' ? new TextEncoder().encode(content) : content;
  const copy = new Uint8Array(raw.byteLength);
  copy.set(raw);
  return new File([copy], name, { type: mimeType, lastModified: 1_700_000_000_000 });
}

function createDeferred<T>() {
  let resolve!: (val: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  public setItemCalls = 0;

  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    this.setItemCalls += 1;
    this.map.set(key, String(value));
  }
}

class MockCache {
  private entries = new Map<string, Response>();
  public failOnPutCount: number | null = null;
  private putCounter = 0;

  async put(request: RequestInfo | URL, response: Response): Promise<void> {
    this.putCounter += 1;
    if (this.failOnPutCount !== null && this.putCounter >= this.failOnPutCount) {
      const err = new Error('Storage quota exceeded');
      err.name = 'QuotaExceededError';
      throw err;
    }
    const url = typeof request === 'string' ? request : request instanceof URL ? request.href : request.url;
    // Clone body bytes so repeated reads work like real Cache Storage
    const buf = await response.arrayBuffer();
    const headers = new Headers(response.headers);
    this.entries.set(url, new Response(buf, { status: response.status, headers }));
  }

  async match(request: RequestInfo | URL): Promise<Response | undefined> {
    const url = typeof request === 'string' ? request : request instanceof URL ? request.href : request.url;
    const hit = this.entries.get(url);
    return hit ? hit.clone() : undefined;
  }

  async delete(request: RequestInfo | URL): Promise<boolean> {
    const url = typeof request === 'string' ? request : request instanceof URL ? request.href : request.url;
    return this.entries.delete(url);
  }

  async keys(): Promise<Request[]> {
    return Array.from(this.entries.keys()).map((url) => new Request(url));
  }

  rawKeys(): string[] {
    return Array.from(this.entries.keys());
  }
}

class MockCacheStorage {
  public cachesMap = new Map<string, MockCache>();

  async open(name: string): Promise<MockCache> {
    let c = this.cachesMap.get(name);
    if (!c) {
      c = new MockCache();
      this.cachesMap.set(name, c);
    }
    return c;
  }

  async has(name: string): Promise<boolean> {
    return this.cachesMap.has(name);
  }

  async keys(): Promise<string[]> {
    return Array.from(this.cachesMap.keys());
  }

  async delete(name: string): Promise<boolean> {
    return this.cachesMap.delete(name);
  }
}

function loadServiceWorkerHarness(cacheStorage: MockCacheStorage) {
  const swPath = path.resolve(process.cwd(), 'public/sw.js');
  const code = fs.readFileSync(swPath, 'utf8');
  const listeners = new Map<string, Array<(event: any) => void>>();

  const sandbox: Record<string, any> = {
    URL,
    Request,
    Response,
    Headers,
    Blob,
    File,
    FormData,
    Uint8Array,
    crypto: globalThis.crypto,
    caches: cacheStorage,
    fetch: async () => new Response('ok', { status: 200 }),
    setTimeout,
    clearTimeout,
    console,
    self: {
      location: { origin: 'https://example.github.io', href: 'https://example.github.io/sitedrop-office/sw.js' },
      registration: { scope: 'https://example.github.io/sitedrop-office/' },
      skipWaiting: async () => undefined,
      clients: {
        claim: async () => undefined,
        matchAll: async () => [],
      },
      addEventListener: (type: string, fn: (event: any) => void) => {
        const list = listeners.get(type) ?? [];
        list.push(fn);
        listeners.set(type, list);
      },
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: 'public/sw.js' });

  return {
    async dispatchFetch(request: Request): Promise<{ response: Response | undefined; waitUntilPromises: Promise<unknown>[] }> {
      let respondPromise: Promise<Response> | Response | undefined;
      const waitUntilPromises: Promise<unknown>[] = [];
      const event = {
        request,
        respondWith: (p: Promise<Response> | Response) => {
          respondPromise = p;
        },
        waitUntil: (p: Promise<unknown>) => {
          waitUntilPromises.push(Promise.resolve(p));
        },
      };
      for (const fn of listeners.get('fetch') ?? []) {
        fn(event);
      }
      const response = respondPromise ? await respondPromise : undefined;
      await Promise.allSettled(waitUntilPromises);
      return { response, waitUntilPromises };
    },
    async dispatchActivate(): Promise<void> {
      const waitUntilPromises: Promise<unknown>[] = [];
      const event = {
        waitUntil: (p: Promise<unknown>) => {
          waitUntilPromises.push(Promise.resolve(p));
        },
      };
      for (const fn of listeners.get('activate') ?? []) {
        fn(event);
      }
      await Promise.all(waitUntilPromises);
    },
  };
}

// ---------------------------------------------------------------------------
// 1. Two-worker LAN fallback race — BOTH failure orders + empty remaining queue
// ---------------------------------------------------------------------------

test('LAN fallback race Order 1: A rejects first, B succeeds later -> B is NOT resent or re-read; only A enters Cloud with note', async () => {
  const fileA = makeNativeLazyFile('A.jpg', 'share-A', 2048);
  const fileB = makeNativeLazyFile('B.jpg', 'share-B', 3072);

  const items: TransferQueueItem[] = [
    { id: 'item-A', transferId: 'tid-A', file: fileA, originalIndex: 0 },
    { id: 'item-B', transferId: 'tid-B', file: fileB, originalIndex: 1 },
  ];
  const lanDests = deduplicateLanDestinations([
    { pcName: 'Main Desk', ip: '192.168.1.20', port: 4545, url: 'http://192.168.1.20:4545' },
  ]);

  const defA = createDeferred<{ acknowledgedBytes?: number }>();
  const defB = createDeferred<{ acknowledgedBytes?: number }>();
  const lanCalls: string[] = [];
  const cloudCalls: Array<{ id: string; transferId: string; includeNote: boolean }> = [];
  const releasedShareIds: string[] = [];
  const hydratedShareIds: string[] = [];

  const batchPromise = runTransferBatch({
    items,
    lanDestinations: lanDests,
    lanPingSucceeded: false,
    signal: new AbortController().signal,
    canUseDirectWifi: () => false,
    hasOpenWifiChannel: () => false,
    isOnline: () => true,
    uploadToLan: ({ item }) => {
      lanCalls.push(item.id);
      return item.id === 'item-A' ? defA.promise : defB.promise;
    },
    uploadToCloudOrWebRtc: async ({ item, includeNote }) => {
      cloudCalls.push({ id: item.id, transferId: item.transferId, includeNote });
      return { transferId: item.transferId, mode: 'cloud' };
    },
    hydrateNativeFile: (f) => {
      assert.ok(!releasedShareIds.includes(f.__nativeShareId!), 'Must NEVER hydrate a released native URI');
      hydratedShareIds.push(f.__nativeShareId!);
      return makeRealFile(f.name, 'hydrated-bytes-A');
    },
    releaseNativeFile: (f) => {
      if (f.__nativeShareId) releasedShareIds.push(f.__nativeShareId);
    },
    yieldBeforeHydrate: async () => undefined,
  });

  // Both workers start A and B concurrently
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(lanCalls.sort(), ['item-A', 'item-B']);

  // A rejects FIRST, triggering LAN fallback stop-scheduling
  defA.reject(new Error('LAN socket reset'));
  await new Promise((r) => setTimeout(r, 10));
  // Cloud must NOT start until in-flight B settles!
  assert.equal(cloudCalls.length, 0);

  // B succeeds LATER while in-flight
  defB.resolve({ acknowledgedBytes: 3072 });

  const result = await batchPromise;
  assert.equal(result.confirmedItems.length, 2);
  assert.equal(result.failedRetryItems.length, 0);
  assert.equal(result.fellBackFromLan, true);
  assert.deepEqual(hydratedShareIds, ['share-A']);
  assert.deepEqual(cloudCalls, [{ id: 'item-A', transferId: 'tid-A', includeNote: true }]);
  assert.deepEqual(releasedShareIds.sort(), ['share-A', 'share-B']);
});

test('LAN fallback race Order 2: B rejects first, A succeeds later -> A is NOT resent and first note is NOT duplicated on B', async () => {
  const fileA = makeNativeLazyFile('A.jpg', 'share-A', 2048);
  const fileB = makeNativeLazyFile('B.jpg', 'share-B', 3072);

  const items: TransferQueueItem[] = [
    { id: 'item-A', transferId: 'tid-A', file: fileA, originalIndex: 0 },
    { id: 'item-B', transferId: 'tid-B', file: fileB, originalIndex: 1 },
  ];
  const lanDests = deduplicateLanDestinations([
    { pcName: 'Main Desk', ip: '192.168.1.20', port: 4545, url: 'http://192.168.1.20:4545' },
  ]);

  const defA = createDeferred<{ acknowledgedBytes?: number }>();
  const defB = createDeferred<{ acknowledgedBytes?: number }>();
  const lanNotes: Record<string, boolean> = {};
  const cloudCalls: Array<{ id: string; transferId: string; includeNote: boolean }> = [];
  const releasedShareIds: string[] = [];

  const batchPromise = runTransferBatch({
    items,
    lanDestinations: lanDests,
    lanPingSucceeded: false,
    signal: new AbortController().signal,
    canUseDirectWifi: () => false,
    hasOpenWifiChannel: () => false,
    isOnline: () => true,
    uploadToLan: ({ item, includeNote }) => {
      lanNotes[item.id] = includeNote;
      return item.id === 'item-A' ? defA.promise : defB.promise;
    },
    uploadToCloudOrWebRtc: async ({ item, includeNote }) => {
      cloudCalls.push({ id: item.id, transferId: item.transferId, includeNote });
      return { transferId: item.transferId, mode: 'cloud' };
    },
    hydrateNativeFile: (f) => {
      assert.ok(!releasedShareIds.includes(f.__nativeShareId!), 'Must NEVER hydrate a released native URI');
      return makeRealFile(f.name, 'hydrated-bytes-B');
    },
    releaseNativeFile: (f) => {
      if (f.__nativeShareId) releasedShareIds.push(f.__nativeShareId);
    },
    yieldBeforeHydrate: async () => undefined,
  });

  await new Promise((r) => setTimeout(r, 10));
  // B rejects FIRST
  defB.reject(new Error('LAN timeout'));
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(cloudCalls.length, 0);

  // A succeeds LATER (delivers the note!)
  defA.resolve({ acknowledgedBytes: 2048 });

  const result = await batchPromise;
  assert.equal(result.confirmedItems.length, 2);
  assert.equal(lanNotes['item-A'], true);
  assert.equal(lanNotes['item-B'], false);
  // Only B enters Cloud, and includeNote MUST be false (no duplicate first note!)
  assert.deepEqual(cloudCalls, [{ id: 'item-B', transferId: 'tid-B', includeNote: false }]);
  assert.deepEqual(releasedShareIds.sort(), ['share-A', 'share-B']);
});

// ---------------------------------------------------------------------------
// 2. Destination deduplication, multi-PC partial retry, uncertain delivery
// ---------------------------------------------------------------------------

test('Multi-PC destination deduplication tries alternate IP only on failure and retries only missing PCs with <=2 concurrency', async () => {
  const deduped = deduplicateLanDestinations([
    { pcName: 'Office PC 1', ip: '192.168.1.10', port: 4545, url: 'http://192.168.1.10:4545' },
    { pcName: 'office pc 1', ip: '192.168.1.11', port: 4545, url: 'http://192.168.1.11:4545' },
    { pcName: 'Office PC 1', ip: '192.168.1.10', port: 4545, url: 'http://192.168.1.10:4545' },
    { pcName: 'Office PC 2', ip: '192.168.1.20', port: 4545, url: 'http://192.168.1.20:4545' },
  ]);

  assert.equal(deduped.length, 2);
  assert.equal(deduped[0].endpoints.length, 2);
  assert.equal(deduped[1].endpoints.length, 1);

  const file = makeNativeLazyFile('plan.pdf', 'share-plan', 5000, { mimeType: 'application/pdf' });
  const item: TransferQueueItem = { id: 'p1', transferId: 'tid-plan', file, originalIndex: 0 };

  const attempts: string[] = [];
  const released: string[] = [];

  // Attempt 1: PC 1 primary (.10) fails, PC 1 alternate (.11) succeeds, PC 2 (.20) fails
  const res1 = await runTransferBatch({
    items: [item],
    lanDestinations: deduped,
    lanPingSucceeded: true,
    signal: new AbortController().signal,
    canUseDirectWifi: () => false,
    hasOpenWifiChannel: () => false,
    isOnline: () => true,
    uploadToLan: async ({ endpoint }) => {
      attempts.push(endpoint.ip);
      if (endpoint.ip === '192.168.1.10') throw new Error('primary IP unreachable');
      if (endpoint.ip === '192.168.1.11') return { acknowledgedBytes: 5000 };
      throw new Error('PC 2 offline');
    },
    uploadToCloudOrWebRtc: async () => {
      throw new Error('Should not fall back to Cloud when PC 1 already confirmed');
    },
    hydrateNativeFile: () => makeRealFile('plan.pdf', 'pdf'),
    releaseNativeFile: (f) => {
      if (f.__nativeShareId) released.push(f.__nativeShareId);
    },
  });

  assert.deepEqual(attempts, ['192.168.1.10', '192.168.1.11', '192.168.1.20']);
  assert.equal(res1.failedRetryItems.length, 1);
  assert.equal(released.length, 0, 'Must NOT release native handle until ALL destinations confirm');
  assert.ok(item.confirmedDestinations?.has('office pc 1'));
  assert.ok(!item.confirmedDestinations?.has('office pc 2'));

  // Attempt 2 (Retry): ONLY PC 2 (.20) is retried — PC 1 is skipped!
  const retryAttempts: string[] = [];
  const res2 = await runTransferBatch({
    items: [res1.failedRetryItems[0]],
    lanDestinations: deduped,
    lanPingSucceeded: true,
    signal: new AbortController().signal,
    canUseDirectWifi: () => false,
    hasOpenWifiChannel: () => false,
    isOnline: () => true,
    uploadToLan: async ({ endpoint, item: qItem }) => {
      assert.equal(qItem.transferId, 'tid-plan', 'Must keep stable transferId across retries');
      retryAttempts.push(endpoint.ip);
      return { acknowledgedBytes: 5000 };
    },
    uploadToCloudOrWebRtc: async () => ({ transferId: 'unused', mode: 'cloud' }),
    hydrateNativeFile: () => makeRealFile('plan.pdf', 'pdf'),
    releaseNativeFile: (f) => {
      if (f.__nativeShareId) released.push(f.__nativeShareId);
    },
  });

  assert.deepEqual(retryAttempts, ['192.168.1.20']);
  assert.equal(res2.confirmedItems.length, 1);
  assert.deepEqual(released, ['share-plan']);
});

test('Uncertain delivery (ack lost) is marked separately and never silently resent', async () => {
  const file = makeNativeLazyFile('invoice.pdf', 'share-inv', 4096, { mimeType: 'application/pdf' });
  const item: TransferQueueItem = { id: 'i1', transferId: 'tid-inv', file, originalIndex: 0 };
  const cloudCalls: string[] = [];
  const lanDests = deduplicateLanDestinations([
    { pcName: 'Desk', ip: '192.168.1.30', port: 4545, url: 'http://192.168.1.30:4545' },
  ]);

  const res = await runTransferBatch({
    items: [item],
    lanDestinations: lanDests,
    lanPingSucceeded: true,
    signal: new AbortController().signal,
    canUseDirectWifi: () => false,
    hasOpenWifiChannel: () => false,
    isOnline: () => true,
    uploadToLan: async () => {
      throw new UncertainDeliveryError();
    },
    uploadToCloudOrWebRtc: async ({ item: q }) => {
      cloudCalls.push(q.id);
      return { transferId: q.transferId, mode: 'cloud' };
    },
    hydrateNativeFile: () => makeRealFile('invoice.pdf', 'pdf'),
    releaseNativeFile: () => undefined,
  });

  assert.equal(res.uncertainItems.length, 1);
  assert.equal(res.failedRetryItems.length, 0);
  assert.equal(cloudCalls.length, 0, 'Must NEVER silently resend an uncertain delivery');
});

// ---------------------------------------------------------------------------
// 3. Cancellation & Retry after native failure & Oversized shared video
// ---------------------------------------------------------------------------

test('Cancellation awaits in-flight workers before releasing native handles and settles once', async () => {
  const fileA = makeNativeLazyFile('A.jpg', 'share-cA', 1000);
  const fileB = makeNativeLazyFile('B.jpg', 'share-cB', 1000);
  const controller = new AbortController();
  const events: string[] = [];

  const items: TransferQueueItem[] = [
    { id: 'cA', transferId: 'tid-cA', file: fileA, originalIndex: 0 },
    { id: 'cB', transferId: 'tid-cB', file: fileB, originalIndex: 1 },
  ];
  const lanDests = deduplicateLanDestinations([
    { pcName: 'Desk', ip: '192.168.1.40', port: 4545, url: 'http://192.168.1.40:4545' },
  ]);

  const batchPromise = runTransferBatch({
    items,
    lanDestinations: lanDests,
    lanPingSucceeded: true,
    signal: controller.signal,
    canUseDirectWifi: () => false,
    hasOpenWifiChannel: () => false,
    isOnline: () => true,
    uploadToLan: ({ item, signal }) =>
      new Promise((_, reject) => {
        const onAbort = () => {
          signal.removeEventListener('abort', onAbort);
          setTimeout(() => {
            events.push(`worker-settled:${item.id}`);
            reject(new TransferCanceledError());
          }, 15);
        };
        signal.addEventListener('abort', onAbort, { once: true });
      }),
    uploadToCloudOrWebRtc: async () => ({ transferId: 'none', mode: 'cloud' }),
    hydrateNativeFile: () => null,
    releaseNativeFile: (f) => {
      events.push(`released:${f.__nativeShareId}`);
    },
  });

  await new Promise((r) => setTimeout(r, 10));
  controller.abort();
  const res = await batchPromise;

  assert.equal(res.canceled, true);
  // Every worker settled BEFORE any native handle was released!
  const firstReleaseIdx = events.findIndex((e) => e.startsWith('released:'));
  const lastWorkerSettledIdx = events.reduce(
    (max, e, idx) => (e.startsWith('worker-settled:') ? idx : max),
    -1
  );
  assert.ok(firstReleaseIdx > lastWorkerSettledIdx, `Expected releases after worker settle: ${events.join(', ')}`);
});

test('Retry after retryable Cloud failure preserves native handle; oversized shared video stays available for LAN retry', async () => {
  const smallNative = makeNativeLazyFile('small.jpg', 'share-small', 1024);
  const hugeVideo = makeNativeLazyFile('site_walkthrough.mp4', 'share-huge', 120 * 1024 * 1024, {
    mimeType: 'video/mp4',
    isLarge: true,
  });

  const released: string[] = [];
  const items: TransferQueueItem[] = [
    { id: 's1', transferId: 'tid-small', file: smallNative, originalIndex: 0 },
    { id: 'h1', transferId: 'tid-huge', file: hugeVideo, originalIndex: 1 },
  ];

  // Attempt 1 on Cloud: small file fails with transient network error; huge video is skipped
  const res1 = await runTransferBatch({
    items,
    lanDestinations: [],
    lanPingSucceeded: false,
    signal: new AbortController().signal,
    canUseDirectWifi: () => false,
    hasOpenWifiChannel: () => false,
    isOnline: () => true,
    uploadToLan: async () => ({}),
    uploadToCloudOrWebRtc: async () => {
      throw new Error('503 temporary outage');
    },
    hydrateNativeFile: (f) => makeRealFile(f.name, 'small-original-bytes'),
    releaseNativeFile: (f) => {
      if (f.__nativeShareId) released.push(f.__nativeShareId);
    },
    yieldBeforeHydrate: async () => undefined,
  });

  assert.equal(res1.failedRetryItems.length, 1);
  assert.equal(res1.skippedLargeNativeItems.length, 1);
  assert.equal(released.length, 0, 'Neither failed small file nor skipped huge video may be released');

  // Attempt 2 on Fast LAN: both retry cleanly and release after confirmation
  const lanDests = deduplicateLanDestinations([
    { pcName: 'Desk', ip: '192.168.1.50', port: 4545, url: 'http://192.168.1.50:4545' },
  ]);
  const res2 = await runTransferBatch({
    items: [...res1.failedRetryItems, ...res1.skippedLargeNativeItems],
    lanDestinations: lanDests,
    lanPingSucceeded: true,
    signal: new AbortController().signal,
    canUseDirectWifi: () => false,
    hasOpenWifiChannel: () => false,
    isOnline: () => true,
    uploadToLan: async ({ item }) => ({ acknowledgedBytes: item.file.size }),
    uploadToCloudOrWebRtc: async () => ({ transferId: 'unused', mode: 'cloud' }),
    hydrateNativeFile: () => null,
    releaseNativeFile: (f) => {
      if (f.__nativeShareId) released.push(f.__nativeShareId);
    },
  });

  assert.equal(res2.confirmedItems.length, 2);
  assert.deepEqual(released.sort(), ['share-huge', 'share-small']);
});

// ---------------------------------------------------------------------------
// 4. Android bridge variants (new 5-arg, old 6-arg, no bridge) + duplicate filenames
// ---------------------------------------------------------------------------

test('Android bridge: new uploadSharedToLan (5-arg), false rejects without filename guessing, old uploadToLan (6-arg), and no bridge', async () => {
  const prevWindow = (globalThis as any).window;
  const prevXhr = (globalThis as any).XMLHttpRequest;

  const pc: DiscoveredLanPc = {
    pcName: 'Desk',
    ip: '192.168.1.77',
    port: 4545,
    url: 'http://192.168.1.77:4545',
  };

  try {
    resetLanTransferStateForTests();

    // Case A: New APK bridge with duplicate filenames, identical sizes, different shareIds
    const sharedCalls: Array<{ shareId: string; mimeType: string; uploadId: string }> = [];
    let legacyUploadToLanCalled = false;
    let ackFired = false;
    const preAckPcts: number[] = [];

    const fakeWin: any = {
      siteDropAndroid: {
        isAndroidApp: () => true,
        uploadSharedToLan: (
          _url: string,
          shareId: string,
          mimeType: string,
          _headersJson: string,
          uploadId: string
        ) => {
          sharedCalls.push({ shareId, mimeType, uploadId });
          if (shareId === 'share-missing') return false;
          setTimeout(() => {
            ackFired = false;
            fakeWin.__siteDropLanProgress?.(uploadId, 100, 4096); // must be clamped to 99 before ack
            ackFired = true;
            fakeWin.__siteDropLanComplete?.(
              uploadId,
              true,
              200,
              JSON.stringify({ ok: true, fileSize: 4096 })
            );
          }, 5);
          return true;
        },
        uploadToLan: () => {
          legacyUploadToLanCalled = true;
          return true;
        },
      },
    };
    (globalThis as any).window = fakeWin;

    const dup1 = makeNativeLazyFile('photo.jpg', 'share-dup-1', 4096);
    const dup2 = makeNativeLazyFile('photo.jpg', 'share-dup-2', 4096);
    const missing = makeNativeLazyFile('photo.jpg', 'share-missing', 4096);

    const r1 = await uploadFileToLanPc(
      pc,
      dup1,
      {
        senderName: 'Ali',
        senderRole: 'HSE',
        fileName: 'photo.jpg',
        mimeType: 'image/jpeg',
        fileSize: 4096,
        taskTag: 'Save',
        urgent: false,
        note: '',
        targetPc: 'Desk',
        transferId: 'tid-1',
      },
      {
        uploadId: 'up-1',
        onProgress: (pct) => {
          if (!ackFired) preAckPcts.push(pct);
        },
      }
    );

    const r2 = await uploadFileToLanPc(
      pc,
      dup2,
      {
        senderName: 'Ali',
        senderRole: 'HSE',
        fileName: 'photo.jpg',
        mimeType: 'image/jpeg',
        fileSize: 4096,
        taskTag: 'Save',
        urgent: false,
        note: '',
        targetPc: 'Desk',
        transferId: 'tid-2',
      },
      { uploadId: 'up-2' }
    );

    assert.equal(r1.acknowledgedBytes, 4096);
    assert.equal(r2.acknowledgedBytes, 4096);
    assert.ok(preAckPcts.length > 0 && preAckPcts.every((p) => p <= 99), `In-flight percent must never reach 100 before ack: ${preAckPcts}`);
    assert.deepEqual(
      sharedCalls.map((c) => c.shareId),
      ['share-dup-1', 'share-dup-2']
    );
    assert.equal(legacyUploadToLanCalled, false);

    // When uploadSharedToLan returns false -> MUST reject with NativeShareUnavailableError and NOT guess by filename
    await assert.rejects(
      () =>
        uploadFileToLanPc(
          pc,
          missing,
          {
            senderName: 'Ali',
            senderRole: 'HSE',
            fileName: 'photo.jpg',
            mimeType: 'image/jpeg',
            fileSize: 4096,
            taskTag: 'Save',
            urgent: false,
            note: '',
            targetPc: 'Desk',
            transferId: 'tid-missing',
          },
          { uploadId: 'up-missing' }
        ),
      (err: unknown) => isNativeShareUnavailableError(err)
    );
    assert.equal(legacyUploadToLanCalled, false, 'Must NOT fall back to filename-based uploadToLan');

    // Case B: Old APK bridge (only 6-arg uploadToLan)
    resetLanTransferStateForTests();
    const legacyCalls: string[] = [];
    const oldWin: any = {
      siteDropAndroid: {
        isAndroidApp: () => true,
        uploadToLan: (
          _url: string,
          fileName: string,
          _size: number,
          _mimeType: string,
          _headersJson: string,
          uploadId: string
        ) => {
          legacyCalls.push(fileName);
          setTimeout(() => {
            oldWin.__siteDropLanComplete?.(uploadId, true, 200, JSON.stringify({ ok: true, fileSize: 1234 }));
          }, 5);
          return true;
        },
      },
    };
    (globalThis as any).window = oldWin;

    const oldRes = await uploadFileToLanPc(
      pc,
      makeRealFile('legacy.pdf', 'pdf-bytes', 'application/pdf'),
      {
        senderName: 'Ali',
        senderRole: 'HSE',
        fileName: 'legacy.pdf',
        mimeType: 'application/pdf',
        fileSize: 9,
        taskTag: 'Save',
        urgent: false,
        note: '',
        targetPc: 'Desk',
        transferId: 'tid-old',
      },
      { uploadId: 'up-old' }
    );
    assert.deepEqual(legacyCalls, ['legacy.pdf']);
    assert.equal(oldRes.acknowledgedBytes, 1234);

    // Case C: No Android bridge (Browser PWA) -> zero-byte native placeholder blocked; real file uses XHR
    (globalThis as any).window = {};
    assert.deepEqual(consumeNativeAndroidShare(), { files: [], text: '' });

    await assert.rejects(
      () =>
        uploadFileToLanPc(
          pc,
          makeNativeLazyFile('ghost.jpg', 'share-ghost', 0, { sizeUnknown: true }),
          {
            senderName: 'Ali',
            senderRole: 'HSE',
            fileName: 'ghost.jpg',
            mimeType: 'image/jpeg',
            fileSize: 0,
            taskTag: 'Save',
            urgent: false,
            note: '',
            targetPc: 'Desk',
            transferId: 'tid-ghost',
          }
        ),
      (err: unknown) => isNativeShareUnavailableError(err)
    );

    await assert.rejects(
      () =>
        uploadPrivateFileToStorage({
          file: makeNativeLazyFile('ghost.jpg', 'share-ghost', 0, { sizeUnknown: true }),
          kind: 'transfer',
          resourceId: 'tid-ghost',
          fileName: 'ghost.jpg',
          mimeType: 'image/jpeg',
        }),
      (err: unknown) => isNativeShareUnavailableError(err)
    );
  } finally {
    resetLanTransferStateForTests();
    (globalThis as any).window = prevWindow;
    (globalThis as any).XMLHttpRequest = prevXhr;
  }
});

// ---------------------------------------------------------------------------
// 5. XHR inactivity watchdog resets on progress vs user cancel
// ---------------------------------------------------------------------------

test('XHR inactivity watchdog resets on progress (no fixed total duration) and distinguishes timeout vs cancel', async () => {
  const prevWindow = (globalThis as any).window;
  const prevXhr = (globalThis as any).XMLHttpRequest;

  const pc: DiscoveredLanPc = {
    pcName: 'Desk',
    ip: '192.168.1.88',
    port: 4545,
    url: 'http://192.168.1.88:4545',
  };

  let xhrMode: 'progress-then-complete' | 'stall' | 'wait-cancel' = 'progress-then-complete';

  class FakeXHR {
    public status = 200;
    public responseText = JSON.stringify({ ok: true, fileSize: 500 });
    public timeout = 0;
    public upload = { onprogress: null as ((ev: any) => void) | null };
    public onload: (() => void) | null = null;
    public onerror: (() => void) | null = null;
    public onabort: (() => void) | null = null;
    public ontimeout: (() => void) | null = null;
    private timers: ReturnType<typeof setTimeout>[] = [];

    open() {}
    setRequestHeader() {}
    abort() {
      for (const t of this.timers) clearTimeout(t);
      this.onabort?.();
    }
    send() {
      assert.equal(this.timeout, 0, 'Must never set a fixed total xhr.timeout');
      if (xhrMode === 'progress-then-complete') {
        // Emit progress every 20ms for 100ms total (> 50ms inactivity watchdog)
        this.timers.push(setTimeout(() => this.upload.onprogress?.({ lengthComputable: true, loaded: 150, total: 500 }), 20));
        this.timers.push(setTimeout(() => this.upload.onprogress?.({ lengthComputable: true, loaded: 300, total: 500 }), 45));
        this.timers.push(setTimeout(() => this.upload.onprogress?.({ lengthComputable: true, loaded: 450, total: 500 }), 70));
        this.timers.push(setTimeout(() => this.onload?.(), 95));
      }
      // stall & wait-cancel emit nothing
    }
  }

  try {
    (globalThis as any).window = {};
    (globalThis as any).XMLHttpRequest = FakeXHR;

    // 1) Making progress past inactivityTimeoutMs (50ms) MUST succeed
    xhrMode = 'progress-then-complete';
    const res = await uploadFileToLanPc(
      pc,
      makeRealFile('video.mp4', new Uint8Array(500), 'video/mp4'),
      {
        senderName: 'Ali',
        senderRole: 'HSE',
        fileName: 'video.mp4',
        mimeType: 'video/mp4',
        fileSize: 500,
        taskTag: 'Save',
        urgent: false,
        note: '',
        targetPc: 'Desk',
        transferId: 'tid-prog',
      },
      { inactivityTimeoutMs: 50 }
    );
    assert.equal(res.acknowledgedBytes, 500);

    // 2) Stalled with zero progress -> TransferTimeoutError
    xhrMode = 'stall';
    await assert.rejects(
      () =>
        uploadFileToLanPc(
          pc,
          makeRealFile('stall.mp4', new Uint8Array(500), 'video/mp4'),
          {
            senderName: 'Ali',
            senderRole: 'HSE',
            fileName: 'stall.mp4',
            mimeType: 'video/mp4',
            fileSize: 500,
            taskTag: 'Save',
            urgent: false,
            note: '',
            targetPc: 'Desk',
            transferId: 'tid-stall',
          },
          { inactivityTimeoutMs: 40 }
        ),
      (err: unknown) => isTransferTimeoutError(err) && !isTransferCanceledError(err)
    );

    // 3) User cancel -> TransferCanceledError (distinct from timeout)
    xhrMode = 'wait-cancel';
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 15);
    await assert.rejects(
      () =>
        uploadFileToLanPc(
          pc,
          makeRealFile('cancel.mp4', new Uint8Array(500), 'video/mp4'),
          {
            senderName: 'Ali',
            senderRole: 'HSE',
            fileName: 'cancel.mp4',
            mimeType: 'video/mp4',
            fileSize: 500,
            taskTag: 'Save',
            urgent: false,
            note: '',
            targetPc: 'Desk',
            transferId: 'tid-cancel',
          },
          { signal: ac.signal, inactivityTimeoutMs: 200 }
        ),
      (err: unknown) => isTransferCanceledError(err) && !isTransferTimeoutError(err)
    );
  } finally {
    (globalThis as any).window = prevWindow;
    (globalThis as any).XMLHttpRequest = prevXhr;
  }
});

// ---------------------------------------------------------------------------
// 6. Unknown size, PC ack byte parsing, validation, 12 vs 13 threshold
// ---------------------------------------------------------------------------

test('Unknown size native placeholder never treated as 1 byte, passes validation, and updates from PC ack', () => {
  const prevWindow = (globalThis as any).window;
  try {
    (globalThis as any).window = {
      siteDropAndroid: {
        consumePendingSharedFiles: () =>
          JSON.stringify({
            files: [
              { shareId: 'sh-unknown', name: 'scan.pdf', mimeType: 'application/pdf', size: 0 },
              { shareId: 'sh-known', name: 'photo.jpg', mimeType: 'image/jpeg', size: 8192 },
            ],
            text: '',
          }),
      },
    };

    const { files } = consumeNativeAndroidShare();
    assert.equal(files.length, 2);
    assert.equal(files[0].size, 0, 'Unknown size must NOT be coerced to 1 byte');
    assert.equal(files[0].__nativeSizeUnknown, true);
    assert.equal(isUnknownSizeFile(files[0]), true);
    assert.equal(validateSelectedFile(files[0], { allowLargeLan: true }), null);

    // Ordinary 0-byte picked file is still rejected
    const emptyPicked = new File([], 'empty.txt', { type: 'text/plain' });
    assert.notEqual(validateSelectedFile(emptyPicked), null);

    // Ack parser extracts real bytes from PC JSON response
    assert.equal(parseAckBytesFromBody('{"ok":true,"fileSize":482910}'), 482910);
    assert.equal(parseAckBytesFromBody('{"ok":true,"bytesReceived":12345}'), 12345);
    assert.equal(parseAckBytesFromBody('not-json'), undefined);

    // BatchProgressTracker transitions unknown size to real acknowledgedBytes on ack
    const snapshots: Array<{ percent: number; totalKnownBytes: number; hasUnknownSizes: boolean }> = [];
    const tracker = new BatchProgressTracker(
      files,
      (snap) =>
        snapshots.push({
          percent: snap.percent,
          totalKnownBytes: snap.totalKnownBytes,
          hasUnknownSizes: snap.hasUnknownSizes,
        }),
      { throttleMs: 0 }
    );

    tracker.updateItemProgress(0, 100);
    assert.ok(tracker.getSnapshot().percent <= 99, 'Never 100% before ack');
    tracker.markItemCompleted(0, 482910, 'wifi');
    assert.equal(tracker.getSnapshot().totalKnownBytes, 482910 + 8192);
    assert.equal(tracker.getSnapshot().hasUnknownSizes, false);
    assert.ok(tracker.getSnapshot().percent <= 99, 'Still <= 99% while item 1 pending');

    tracker.markItemCompleted(1, 8192, 'wifi');
    assert.equal(tracker.getSnapshot().percent, 100);
    tracker.dispose();
  } finally {
    (globalThis as any).window = prevWindow;
  }
});

test('Duplicate filenames with identical sizes and different bytes hydrate distinctly by shareId', () => {
  const prevWindow = (globalThis as any).window;
  try {
    const map: Record<string, string> = {
      'id-1': Buffer.from('AAAA1111').toString('base64'),
      'id-2': Buffer.from('BBBB2222').toString('base64'),
    };
    (globalThis as any).window = {
      siteDropAndroid: {
        readSharedFileBase64: (id: string) => map[id] ?? '',
      },
    };

    const f1 = makeNativeLazyFile('IMG_001.jpg', 'id-1', 8);
    const f2 = makeNativeLazyFile('IMG_001.jpg', 'id-2', 8);

    const h1 = hydrateNativeSharedFile(f1)!;
    const h2 = hydrateNativeSharedFile(f2)!;
    assert.equal(h1.size, 8);
    assert.equal(h2.size, 8);
    return Promise.all([h1.text(), h2.text()]).then(([t1, t2]) => {
      assert.equal(t1, 'AAAA1111');
      assert.equal(t2, 'BBBB2222');
    });
  } finally {
    (globalThis as any).window = prevWindow;
  }
});

// ---------------------------------------------------------------------------
// 7. Two simultaneous PWA shares, quota rollback, legacy reads, SW activate
// ---------------------------------------------------------------------------

test('PWA Share Target (public/sw.js + shareTarget.ts): two simultaneous POSTs, duplicate names/sizes, quota rollback, legacy read, safe activate', async () => {
  const prevCaches = (globalThis as any).caches;
  const cacheStorage = new MockCacheStorage();
  const sw = loadServiceWorkerHarness(cacheStorage);

  try {
    (globalThis as any).caches = cacheStorage;

    // Seed caches to verify activate deletes ONLY obsolete sitedrop-app-cache-*
    await cacheStorage.open('sitedrop-app-cache-v0');
    await cacheStorage.open('sitedrop-app-cache-v1');
    await cacheStorage.open(SHARE_CACHE_NAME);
    await cacheStorage.open('unrelated-same-origin-cache-v9');

    await sw.dispatchActivate();
    const remainingCaches = await cacheStorage.keys();
    assert.ok(!remainingCaches.includes('sitedrop-app-cache-v0'), 'Obsolete app cache should be pruned');
    assert.ok(remainingCaches.includes('sitedrop-app-cache-v1'), 'Current app cache preserved');
    assert.ok(remainingCaches.includes(SHARE_CACHE_NAME), 'Share target cache preserved');
    assert.ok(
      remainingCaches.includes('unrelated-same-origin-cache-v9'),
      'Unrelated same-origin cache MUST be preserved'
    );

    // Fire TWO simultaneous Share Target POSTs (including duplicate filenames with same byte length & different bytes)
    const fd1 = new FormData();
    fd1.append('files', makeRealFile('dup.jpg', 'BATCH1-A'));
    fd1.append('files', makeRealFile('dup.jpg', 'BATCH1-B'));
    fd1.append('text', 'First share note');

    const fd2 = new FormData();
    fd2.append('files', makeRealFile('report.pdf', 'BATCH2-PDF', 'application/pdf'));

    const req1 = new Request('https://example.github.io/sitedrop-office/share-target', {
      method: 'POST',
      body: fd1,
    });
    const req2 = new Request('https://example.github.io/sitedrop-office/share-target', {
      method: 'POST',
      body: fd2,
    });

    const [res1, res2] = await Promise.all([sw.dispatchFetch(req1), sw.dispatchFetch(req2)]);
    assert.equal(res1.response?.status, 303);
    assert.equal(res2.response?.status, 303);

    const loc1 = new URL(res1.response!.headers.get('location')!);
    const loc2 = new URL(res2.response!.headers.get('location')!);
    assert.equal(loc1.pathname, '/sitedrop-office/');
    assert.equal(loc1.searchParams.get('shared'), '1');
    const batchId1 = loc1.searchParams.get('shareBatch')!;
    const batchId2 = loc2.searchParams.get('shareBatch')!;
    assert.ok(batchId1 && batchId2 && batchId1 !== batchId2, 'Simultaneous POSTs must get unique batchIds');

    // Simulate quota error on a 3rd POST — MUST clean ONLY partial keys of batch 3, preserving batches 1 & 2!
    const shareCache = await cacheStorage.open(SHARE_CACHE_NAME);
    const keysBeforeQuotaFail = shareCache.rawKeys().slice();
    shareCache.failOnPutCount = 2; // fail on 2nd file of batch 3

    const fd3 = new FormData();
    fd3.append('files', makeRealFile('ok1.jpg', 'PARTIAL-1'));
    fd3.append('files', makeRealFile('boom2.jpg', 'PARTIAL-2'));
    const req3 = new Request('https://example.github.io/sitedrop-office/share-target', {
      method: 'POST',
      body: fd3,
    });
    const res3 = await sw.dispatchFetch(req3);
    shareCache.failOnPutCount = null;

    const loc3 = new URL(res3.response!.headers.get('location')!);
    assert.equal(loc3.searchParams.get('shareError'), 'quota');
    assert.deepEqual(
      shareCache.rawKeys().sort(),
      keysBeforeQuotaFail.sort(),
      'Quota rollback must remove ONLY failed partial batch writes and keep unread batches intact'
    );

    // Consume ONLY batch 1 first -> batch 2 MUST remain intact in cache
    let acceptedBatch1Count = 0;
    const only1 = await consumeSharedFilesWithDetails({
      onlyBatchId: batchId1,
      onAccepted: (files) => {
        acceptedBatch1Count = files.length;
        // Keys still exist during onAccepted (deleted only AFTER acceptance)
        assert.ok(shareCache.rawKeys().some((k) => k.includes(batchId1)));
      },
    });
    assert.equal(acceptedBatch1Count, 2);
    assert.equal(only1.files.length, 2);
    assert.equal(only1.text, 'First share note');
    assert.deepEqual(
      await Promise.all(only1.files.map((f) => f.text())),
      ['BATCH1-A', 'BATCH1-B']
    );
    assert.ok(!shareCache.rawKeys().some((k) => k.includes(batchId1)), 'Consumed batch 1 keys removed');
    assert.ok(shareCache.rawKeys().some((k) => k.includes(batchId2)), 'Unread batch 2 preserved');

    // Also test legacy cache entry coexistence + consumption alongside batch 2
    await shareCache.put(
      'https://example.github.io/sitedrop-office/__sitedrop_shared_file_0',
      new Response('LEGACY-BYTES', { headers: { 'Content-Type': 'text/plain' } })
    );
    await shareCache.put(
      'https://example.github.io/sitedrop-office/__sitedrop_shared_meta',
      new Response(
        JSON.stringify({
          count: 1,
          sharedAt: Date.now(),
          files: [{ index: 0, name: 'legacy.txt', type: 'text/plain', size: 12 }],
        }),
        { headers: { 'Content-Type': 'application/json' } }
      )
    );

    const remainingFiles = await consumeSharedFiles();
    assert.equal(remainingFiles.length, 2);
    assert.deepEqual(
      await Promise.all(remainingFiles.map((f) => f.text())),
      ['BATCH2-PDF', 'LEGACY-BYTES']
    );
    assert.equal(shareCache.rawKeys().length, 0);
  } finally {
    (globalThis as any).caches = prevCaches;
  }
});

// ---------------------------------------------------------------------------
// 8. History stores batching, limits (65 / 600), savedPath, immediate vs pagehide flush
// ---------------------------------------------------------------------------

test('History stores cache in memory, batch writes, preserve limits/savedPaths, and support immediate + pagehide flush', () => {
  const prevStorage = (globalThis as any).localStorage;
  const mockStorage = new MemoryStorage();

  try {
    (globalThis as any).localStorage = mockStorage;
    resetLocalSentStoreCacheForTests();
    resetPcLocalHistoryStoreCacheForTests();

    // Mobile localSentStore: 80 rapid writes -> 0 immediate localStorage writes until flush, cap at 65
    for (let i = 0; i < 80; i++) {
      saveLocalSentItem({
        id: `sent-${i}`,
        fileName: `f-${i}.jpg`,
        fileExt: 'jpg',
        fileSize: 1000 + i,
        note: '',
        taskTag: 'Save',
        targetPc: 'Desk',
        transferMode: 'wifi',
        createdAtMs: 1_700_000_000_000 + i,
      });
    }
    assert.equal(mockStorage.setItemCalls, 0, 'Rapid saves should be debounced, not written synchronously');
    assert.equal(loadLocalSentItems().length, MAX_STORED_LOCAL_SENT_ITEMS);

    flushLocalSentStore();
    assert.equal(mockStorage.setItemCalls, 1, 'Single flush serializes entire batch once');
    resetLocalSentStoreCacheForTests();
    const reloadedSent = loadLocalSentItems();
    assert.equal(reloadedSent.length, 65);
    assert.equal(reloadedSent[0].id, 'sent-15');
    assert.equal(reloadedSent[64].id, 'sent-79');

    // PC pcLocalHistoryStore: batch 650 items -> cap at 600, preserve savedPath, immediate flush for Cloud relay
    mockStorage.setItemCalls = 0;
    const makeTransfer = (idx: number, savedPath?: string): FileTransfer => ({
      id: `pc-t-${idx}`,
      officeId: 'main-site-office',
      senderRole: 'HSE',
      senderName: 'Qadeer',
      fileName: `doc_${idx}.pdf`,
      fileExt: 'pdf',
      mimeType: 'application/pdf',
      fileSize: 2048,
      chunkCount: 0,
      savedPath,
      savedLocally: Boolean(savedPath),
      taskTag: 'Save',
      note: '',
      status: 'pending',
      targetPc: 'Desk',
      transferMode: 'wifi',
      createdAt: Timestamp.fromMillis(1_700_000_000_000 + idx),
      updatedAt: Timestamp.fromMillis(1_700_000_000_000 + idx),
    });

    const batch650 = Array.from({ length: 650 }, (_, i) =>
      makeTransfer(i, `C:\\SiteDrop\\Qadeer - HSE\\doc_${i}.pdf`)
    );
    const updated = upsertPcHistoryTransfersBatch(batch650);
    assert.equal(updated.length, MAX_PC_HISTORY_ITEMS);
    assert.equal(mockStorage.setItemCalls, 0, 'LAN batch upsert should debounce localStorage write');

    // Cloud relay immediate flush writes synchronously before Firestore/Supabase deletion
    upsertPcHistoryTransfer(makeTransfer(999, 'C:\\SiteDrop\\Qadeer - HSE\\cloud.pdf'), {
      immediate: true,
    });
    assert.equal(mockStorage.setItemCalls, 1, 'Cloud relay immediate save must persist synchronously');

    flushPcLocalHistoryStore();
    resetPcLocalHistoryStoreCacheForTests();
    const reloadedPc = loadPcHistoryTransfers();
    assert.equal(reloadedPc.length, 600);
    assert.equal(reloadedPc[0].id, 'pc-t-999');
    assert.equal(reloadedPc[0].savedPath, 'C:\\SiteDrop\\Qadeer - HSE\\cloud.pdf');
  } finally {
    resetLocalSentStoreCacheForTests();
    resetPcLocalHistoryStoreCacheForTests();
    (globalThis as any).localStorage = prevStorage;
  }
});

// ---------------------------------------------------------------------------
// 9. 12 vs 13 files boundary & 400 mixed files 2-worker simulation
// ---------------------------------------------------------------------------

test('12 vs 13 files smart summary boundary check', () => {
  const SMART_SUMMARY_THRESHOLD = 12;
  const MAX_PREVIEW_THUMBNAILS = 8;

  const computeAllowedPreviews = (totalFiles: number) => {
    const allowForBatch = totalFiles <= SMART_SUMMARY_THRESHOLD;
    let previews = 0;
    for (let i = 0; i < totalFiles; i++) {
      if (allowForBatch && previews < MAX_PREVIEW_THUMBNAILS) previews += 1;
    }
    return { summaryMode: !allowForBatch, previews };
  };

  assert.deepEqual(computeAllowedPreviews(12), { summaryMode: false, previews: 8 });
  assert.deepEqual(computeAllowedPreviews(13), { summaryMode: true, previews: 0 });
});

test('400 mixed files simulation with 2 workers: all 400 IDs, exact bytes, <=2 concurrency, throttled progress, zero duplicates', async () => {
  const TOTAL = 400;
  const items: TransferQueueItem[] = [];
  const expectedBytesById = new Map<string, number>();

  for (let i = 0; i < TOTAL; i++) {
    const isUnknown = i % 25 === 0;
    const realSize = 50_000 + (i % 17) * 12_345;
    const isPdf = i % 5 === 0;
    const isVideo = i % 19 === 0;
    const name =
      i % 40 === 0
        ? 'duplicate_name.jpg'
        : isVideo
          ? `clip_${i}.mp4`
          : isPdf
            ? `drawing_${i}.pdf`
            : `photo_${i}.jpg`;
    const mime = isVideo ? 'video/mp4' : isPdf ? 'application/pdf' : 'image/jpeg';
    const file = makeNativeLazyFile(name, `share-400-${i}`, isUnknown ? 0 : realSize, {
      mimeType: mime,
      sizeUnknown: isUnknown,
    });
    const transferId = `tid-400-${i}`;
    items.push({ id: `item-400-${i}`, transferId, file, originalIndex: i });
    expectedBytesById.set(transferId, realSize);
  }

  const lanDests = deduplicateLanDestinations([
    { pcName: 'Main Desk', ip: '192.168.1.99', port: 4545, url: 'http://192.168.1.99:4545' },
  ]);

  let currentActive = 0;
  let maxObservedConcurrency = 0;
  const deliveredCounts = new Map<string, number>();
  const deliveredBytes = new Map<string, number>();
  const releasedShareIds = new Set<string>();
  const progressEmits: Array<{ completedCount: number; percent: number }> = [];
  let noteDeliveries = 0;

  let fakeClock = 1000;

  const res = await runTransferBatch({
    items,
    lanDestinations: lanDests,
    lanPingSucceeded: true,
    signal: new AbortController().signal,
    maxConcurrency: 2,
    progressThrottleMs: 120,
    nowFn: () => {
      fakeClock += 5;
      return fakeClock;
    },
    canUseDirectWifi: () => false,
    hasOpenWifiChannel: () => false,
    isOnline: () => true,
    uploadToLan: async ({ item, includeNote, onProgress }) => {
      currentActive += 1;
      if (currentActive > maxObservedConcurrency) maxObservedConcurrency = currentActive;
      try {
        const realBytes = expectedBytesById.get(item.transferId)!;
        onProgress(35, Math.round(realBytes * 0.35));
        await Promise.resolve();
        onProgress(85, Math.round(realBytes * 0.85));
        await Promise.resolve();

        if (includeNote) noteDeliveries += 1;
        deliveredCounts.set(item.transferId, (deliveredCounts.get(item.transferId) ?? 0) + 1);
        deliveredBytes.set(item.transferId, realBytes);
        return { acknowledgedBytes: realBytes };
      } finally {
        currentActive -= 1;
      }
    },
    uploadToCloudOrWebRtc: async () => {
      throw new Error('Should not fall back to Cloud');
    },
    hydrateNativeFile: () => {
      throw new Error('Must NEVER hydrate Base64 on Fast LAN');
    },
    releaseNativeFile: (f) => {
      if (f.__nativeShareId) releasedShareIds.add(f.__nativeShareId);
    },
    onProgress: (snap) => {
      progressEmits.push({ completedCount: snap.completedCount, percent: snap.percent });
    },
  });

  assert.equal(res.confirmedItems.length, TOTAL);
  assert.equal(res.failedRetryItems.length, 0);
  assert.equal(res.uncertainItems.length, 0);
  assert.equal(maxObservedConcurrency, 2, 'Concurrency must stay strictly <= 2');
  assert.equal(noteDeliveries, 1, 'First note must be delivered exactly once');
  assert.equal(deliveredCounts.size, TOTAL, 'All 400 unique transferIds must be delivered');
  assert.equal(releasedShareIds.size, TOTAL, 'All 400 native shared files released after confirmation');

  for (const [tid, count] of deliveredCounts.entries()) {
    assert.equal(count, 1, `Duplicate delivery detected for ${tid}`);
    assert.equal(deliveredBytes.get(tid), expectedBytesById.get(tid), `Byte mismatch for ${tid}`);
  }

  // Progress throttling check: far fewer UI paints than 400 * 3 raw callbacks, and NEVER 100% before 400/400
  assert.ok(
    progressEmits.length < TOTAL,
    `Expected throttled progress emits (< ${TOTAL}), got ${progressEmits.length}`
  );
  for (const emit of progressEmits) {
    if (emit.completedCount < TOTAL) {
      assert.ok(emit.percent < 100, `Saw 100% prematurely at ${emit.completedCount}/${TOTAL}`);
    }
  }
  assert.equal(progressEmits[progressEmits.length - 1].percent, 100);
});
