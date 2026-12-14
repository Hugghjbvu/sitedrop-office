import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  ACCEPTED_FILE_EXTENSIONS,
  EXT_TO_SAFE_MIME,
  MIME_TO_SAFE_EXT,
  extractSafeExtension,
  getFileCategory,
  inferExtensionFromMimeType,
  inferMimeTypeFromFile,
  isDirectlyPrintable,
  isPreviewableInBrowser,
  resolveSafeMimeType,
  validateCloudFileSize,
  validateSelectedFile,
} from '../src/lib/validation';
import {
  MIME_TO_EXT,
  SHARE_CACHE_NAME,
  consumeNativeAndroidShare,
  consumeSharedFiles,
  hydrateNativeSharedFile,
  normalizeSharedFileName,
} from '../src/lib/shareTarget';
import { buildStoragePath } from '../src/lib/supabaseStorage';
import { runTransferBatch, type TransferQueueItem } from '../src/lib/transferQueueEngine';

function makeRealFile(name: string, bytes: Uint8Array, mimeType: string): File {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new File([copy], name, { type: mimeType, lastModified: 1_700_000_000_000 });
}

function makeSizedFile(name: string, size: number, mimeType: string): File {
  const file = new File([new Uint8Array([1, 2, 3, 4])], name, {
    type: mimeType,
    lastModified: 1_700_000_000_000,
  });
  Object.defineProperty(file, 'size', { value: size, configurable: true });
  return file;
}

class MemoryCache implements Cache {
  private entries = new Map<string, Response>();

  async match(request: RequestInfo | URL): Promise<Response | undefined> {
    const key = typeof request === 'string' ? request : request instanceof URL ? request.href : request.url;
    const hit = this.entries.get(key);
    return hit ? hit.clone() : undefined;
  }
  async put(request: RequestInfo | URL, response: Response): Promise<void> {
    const key = typeof request === 'string' ? request : request instanceof URL ? request.href : request.url;
    this.entries.set(key, response.clone());
  }
  async delete(request: RequestInfo | URL): Promise<boolean> {
    const key = typeof request === 'string' ? request : request instanceof URL ? request.href : request.url;
    return this.entries.delete(key);
  }
  async keys(): Promise<readonly Request[]> {
    return Array.from(this.entries.keys()).map((u) => new Request(u));
  }
  async add(): Promise<void> {
    throw new Error('not implemented');
  }
  async addAll(): Promise<void> {
    throw new Error('not implemented');
  }
  async matchAll(): Promise<readonly Response[]> {
    return [];
  }
}

class MemoryCacheStorage implements CacheStorage {
  private stores = new Map<string, MemoryCache>();

  async has(cacheName: string): Promise<boolean> {
    return this.stores.has(cacheName);
  }
  async open(cacheName: string): Promise<Cache> {
    let store = this.stores.get(cacheName);
    if (!store) {
      store = new MemoryCache();
      this.stores.set(cacheName, store);
    }
    return store;
  }
  async delete(cacheName: string): Promise<boolean> {
    return this.stores.delete(cacheName);
  }
  async keys(): Promise<string[]> {
    return Array.from(this.stores.keys());
  }
  async match(): Promise<Response | undefined> {
    return undefined;
  }
}

test('1. Validation constants and MIME mappings include APK and EXE cleanly', () => {
  assert.ok((ACCEPTED_FILE_EXTENSIONS as readonly string[]).includes('apk'));
  assert.ok((ACCEPTED_FILE_EXTENSIONS as readonly string[]).includes('exe'));

  assert.equal(EXT_TO_SAFE_MIME.apk, 'application/vnd.android.package-archive');
  assert.equal(EXT_TO_SAFE_MIME.exe, 'application/vnd.microsoft.portable-executable');

  assert.equal(MIME_TO_SAFE_EXT['application/vnd.android.package-archive'], 'apk');
  assert.equal(MIME_TO_SAFE_EXT['application/vnd.microsoft.portable-executable'], 'exe');
  assert.equal(MIME_TO_SAFE_EXT['application/x-msdownload'], 'exe');

  assert.equal(MIME_TO_EXT['application/vnd.android.package-archive'], 'apk');
  assert.equal(MIME_TO_EXT['application/vnd.microsoft.portable-executable'], 'exe');
  assert.equal(MIME_TO_EXT['application/x-msdownload'], 'exe');

  assert.equal(resolveSafeMimeType('APK'), 'application/vnd.android.package-archive');
  assert.equal(resolveSafeMimeType('EXE'), 'application/vnd.microsoft.portable-executable');
  assert.equal(inferExtensionFromMimeType('application/vnd.android.package-archive'), 'apk');
  assert.equal(inferExtensionFromMimeType('application/vnd.microsoft.portable-executable'), 'exe');
  assert.equal(inferExtensionFromMimeType('application/x-msdownload'), 'exe');
});

test('2. Uppercase .APK/.EXE extensions take priority over wrong/generic provider MIME types', () => {
  const wrongApkMimes = [
    'application/zip',
    'application/x-zip-compressed',
    'application/octet-stream',
    'text/plain',
    '',
  ];
  for (const wrongMime of wrongApkMimes) {
    assert.equal(
      inferMimeTypeFromFile('SiteDrop_Release_v2.APK', wrongMime),
      'application/vnd.android.package-archive',
      `Expected canonical APK MIME when provider sends "${wrongMime}"`
    );
    assert.equal(
      normalizeSharedFileName('SiteDrop_Release_v2.APK', wrongMime),
      'SiteDrop_Release_v2.APK',
      `Must never rename .APK to .APK.zip when provider sends "${wrongMime}"`
    );
    assert.equal(
      normalizeSharedFileName('app.apk', wrongMime),
      'app.apk',
      `Must never rename .apk to .apk.zip when provider sends "${wrongMime}"`
    );
    assert.equal(getFileCategory('APK', wrongMime), 'APK');
    assert.equal(getFileCategory('apk', wrongMime), 'APK');
    assert.equal(isPreviewableInBrowser('apk', wrongMime), false);
    assert.equal(isDirectlyPrintable('apk', wrongMime), false);
  }

  const wrongExeMimes = [
    'application/x-msdownload',
    'application/octet-stream',
    'application/zip',
    'text/plain',
    '',
  ];
  for (const wrongMime of wrongExeMimes) {
    assert.equal(
      inferMimeTypeFromFile('SiteDrop_Desktop_Setup.EXE', wrongMime),
      'application/vnd.microsoft.portable-executable',
      `Expected canonical EXE MIME when provider sends "${wrongMime}"`
    );
    assert.equal(
      normalizeSharedFileName('SiteDrop_Desktop_Setup.EXE', wrongMime),
      'SiteDrop_Desktop_Setup.EXE',
      `Must never append another extension to .EXE when provider sends "${wrongMime}"`
    );
    assert.equal(getFileCategory('EXE', wrongMime), 'EXE');
    assert.equal(getFileCategory('exe', wrongMime), 'EXE');
    assert.equal(isPreviewableInBrowser('exe', wrongMime), false);
    assert.equal(isDirectlyPrintable('exe', wrongMime), false);
  }

  // Extensionless files with valid APK/EXE MIME types get the proper extension inferred
  assert.equal(
    normalizeSharedFileName('shared_app', 'application/vnd.android.package-archive'),
    'shared_app.apk'
  );
  assert.equal(
    normalizeSharedFileName('shared_installer', 'application/vnd.microsoft.portable-executable'),
    'shared_installer.exe'
  );
  assert.equal(
    normalizeSharedFileName('legacy_installer', 'application/x-msdownload'),
    'legacy_installer.exe'
  );
});

test('3. File validation preserves size limits and security checks for APK, EXE, and rejected types', () => {
  const apkFile = makeRealFile('SiteDrop.APK', new Uint8Array([0x50, 0x4b, 0x03, 0x04]), 'application/zip');
  const exeFile = makeRealFile('Setup.EXE', new Uint8Array([0x4d, 0x5a, 0x90, 0x00]), 'application/x-msdownload');
  const genericExe = makeRealFile('tool.exe', new Uint8Array([0x4d, 0x5a, 0x00, 0x00]), 'application/octet-stream');
  const mimeOnlyApk = makeRealFile('download', new Uint8Array([0x50, 0x4b, 0x03, 0x04]), 'application/vnd.android.package-archive');

  assert.equal(validateSelectedFile(apkFile), null);
  assert.equal(validateSelectedFile(exeFile), null);
  assert.equal(validateSelectedFile(genericExe), null);
  assert.equal(validateSelectedFile(mimeOnlyApk), null);

  // Cloud size limit (50 MB) and WebRTC limit (250 MB) still enforced
  const apk60Mb = makeSizedFile('BigApp.APK', 60 * 1024 * 1024, 'application/vnd.android.package-archive');
  assert.equal(validateSelectedFile(apk60Mb), null);
  assert.ok(validateCloudFileSize(apk60Mb));

  const exe300Mb = makeSizedFile('HugeInstaller.EXE', 300 * 1024 * 1024, 'application/x-msdownload');
  assert.ok(validateSelectedFile(exe300Mb));
  assert.equal(validateSelectedFile(exe300Mb, { allowLargeLan: true }), null);

  // Unsupported dangerous script types remain rejected even if paired with x-msdownload
  const batFile = makeRealFile('script.bat', new Uint8Array([64, 101, 99, 104, 111]), 'application/x-msdownload');
  assert.ok(validateSelectedFile(batFile));

  // Storage path preserves original .APK/.EXE extension cleanly
  assert.equal(buildStoragePath('transfers', 'tx1', 'SiteDrop v2.APK'), 'transfers/tx1_SiteDrop_v2.APK');
  assert.equal(buildStoragePath('pc-messages', 'pm1', 'Setup (x64).EXE'), 'pc-messages/pm1_Setup_x64_.EXE');
});

test('4. Android APK native share preserves uppercase .APK/.EXE names, MIME, and exact bytes', async () => {
  const apkBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x08, 0x00, 0x99, 0xaa]);
  const exeBytes = new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00, 0xde, 0xad]);
  const jpgBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

  const toB64 = (arr: Uint8Array) => Buffer.from(arr).toString('base64');
  const b64Map: Record<string, string> = {
    s_apk: toB64(apkBytes),
    s_exe: toB64(exeBytes),
    s_jpg: toB64(jpgBytes),
  };

  const prevWindow = (globalThis as Record<string, unknown>).window;
  (globalThis as Record<string, unknown>).window = {
    siteDropAndroid: {
      consumePendingSharedFiles: () =>
        JSON.stringify({
          text: 'Install update',
          files: [
            {
              shareId: 's_apk',
              name: 'SiteDrop_Field.APK',
              mimeType: 'application/zip', // Common Android provider mistake
              size: apkBytes.byteLength,
            },
            {
              shareId: 's_exe',
              name: 'SiteDrop_Office.EXE',
              mimeType: 'application/x-msdownload',
              size: exeBytes.byteLength,
            },
            {
              shareId: 's_jpg',
              name: 'site_photo.jpg',
              mimeType: 'image/jpeg',
              size: jpgBytes.byteLength,
            },
          ],
        }),
      readSharedFileBase64: (id: string) => b64Map[id] ?? '',
    },
  };

  try {
    const consumed = consumeNativeAndroidShare();
    assert.equal(consumed.text, 'Install update');
    assert.equal(consumed.files.length, 3);

    const [apkLazy, exeLazy, jpgLazy] = consumed.files;
    assert.equal(apkLazy.name, 'SiteDrop_Field.APK');
    assert.equal(apkLazy.type, 'application/vnd.android.package-archive');
    assert.equal(exeLazy.name, 'SiteDrop_Office.EXE');
    assert.equal(exeLazy.type, 'application/vnd.microsoft.portable-executable');
    assert.equal(jpgLazy.name, 'site_photo.jpg');
    assert.equal(jpgLazy.type, 'image/jpeg');

    const hydratedApk = hydrateNativeSharedFile(apkLazy);
    const hydratedExe = hydrateNativeSharedFile(exeLazy);
    const hydratedJpg = hydrateNativeSharedFile(jpgLazy);

    assert.ok(hydratedApk && hydratedExe && hydratedJpg);
    assert.deepEqual(new Uint8Array(await hydratedApk.arrayBuffer()), apkBytes);
    assert.deepEqual(new Uint8Array(await hydratedExe.arrayBuffer()), exeBytes);
    assert.deepEqual(new Uint8Array(await hydratedJpg.arrayBuffer()), jpgBytes);
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      (globalThis as Record<string, unknown>).window = prevWindow;
    }
  }
});

test('5. PWA Web Share Target preserves .APK/.EXE filenames (never .apk.zip) and original bytes', async () => {
  const prevCaches = (globalThis as Record<string, unknown>).caches;
  const mockCaches = new MemoryCacheStorage();
  (globalThis as Record<string, unknown>).caches = mockCaches;

  const apkBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x01, 0x02, 0x03, 0x04]);
  const exeBytes = new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x05, 0x06, 0x07, 0x08]);

  try {
    const cache = await mockCaches.open(SHARE_CACHE_NAME);
    const origin = 'https://example.com/sitedrop-office';
    const batchId = 'apk_exe_batch_1';

    await cache.put(
      `${origin}/__sitedrop_shared_batch_${batchId}_file_0`,
      new Response(apkBytes, { headers: { 'Content-Type': 'application/zip' } })
    );
    await cache.put(
      `${origin}/__sitedrop_shared_batch_${batchId}_file_1`,
      new Response(exeBytes, { headers: { 'Content-Type': 'application/octet-stream' } })
    );
    await cache.put(
      `${origin}/__sitedrop_shared_batch_${batchId}_meta`,
      new Response(
        JSON.stringify({
          batchId,
          count: 2,
          sharedAt: 1_700_000_000_000,
          files: [
            { index: 0, name: 'FieldApp.APK', type: 'application/zip', size: apkBytes.byteLength },
            {
              index: 1,
              name: 'OfficeTool.EXE',
              type: 'application/octet-stream',
              size: exeBytes.byteLength,
            },
          ],
        }),
        { headers: { 'Content-Type': 'application/json' } }
      )
    );

    const files = await consumeSharedFiles();
    assert.equal(files.length, 2);

    assert.equal(files[0].name, 'FieldApp.APK');
    assert.equal(files[0].type, 'application/vnd.android.package-archive');
    assert.deepEqual(new Uint8Array(await files[0].arrayBuffer()), apkBytes);

    assert.equal(files[1].name, 'OfficeTool.EXE');
    assert.equal(files[1].type, 'application/vnd.microsoft.portable-executable');
    assert.deepEqual(new Uint8Array(await files[1].arrayBuffer()), exeBytes);
  } finally {
    if (prevCaches === undefined) {
      delete (globalThis as Record<string, unknown>).caches;
    } else {
      (globalThis as Record<string, unknown>).caches = prevCaches;
    }
  }
});

test('6. Mixed batch transfer queue sends APK, EXE, JPG, PDF, MP4 with exact bytes and zero duplicates', async () => {
  const apkBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 11, 22, 33]);
  const exeBytes = new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 44, 55, 66]);
  const jpgBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 77, 88]);
  const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]);
  const mp4Bytes = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]);

  const items: TransferQueueItem[] = [
    {
      id: 'item_apk',
      transferId: 'tx_apk',
      originalIndex: 0,
      file: makeRealFile('Release.APK', apkBytes, 'application/zip'),
    },
    {
      id: 'item_exe',
      transferId: 'tx_exe',
      originalIndex: 1,
      file: makeRealFile('Installer.EXE', exeBytes, 'application/x-msdownload'),
    },
    {
      id: 'item_jpg',
      transferId: 'tx_jpg',
      originalIndex: 2,
      file: makeRealFile('photo.jpg', jpgBytes, 'image/jpeg'),
    },
    {
      id: 'item_pdf',
      transferId: 'tx_pdf',
      originalIndex: 3,
      file: makeRealFile('plan.pdf', pdfBytes, 'application/pdf'),
    },
    {
      id: 'item_mp4',
      transferId: 'tx_mp4',
      originalIndex: 4,
      file: makeRealFile('walkthrough.mp4', mp4Bytes, 'video/mp4'),
    },
  ];

  for (const item of items) {
    assert.equal(validateSelectedFile(item.file), null);
  }

  const delivered: Array<{ id: string; name: string; ext: string; mime: string; bytes: Uint8Array }> = [];
  const controller = new AbortController();

  const summary = await runTransferBatch({
    items,
    lanDestinations: [
      {
        pcKey: 'office pc 1',
        pcName: 'Office PC 1',
        endpoints: [
          {
            pcName: 'Office PC 1',
            ip: '192.168.1.50',
            port: 4545,
            url: 'http://192.168.1.50:4545',
          },
        ],
      },
    ],
    lanPingSucceeded: true,
    signal: controller.signal,
    maxConcurrency: 2,
    canUseDirectWifi: () => false,
    hasOpenWifiChannel: () => false,
    isOnline: () => true,
    hydrateNativeFile: (file) => file,
    releaseNativeFile: () => {},
    uploadToLan: async ({ item, onProgress }) => {
      const bytes = new Uint8Array(await item.file.arrayBuffer());
      onProgress(100, bytes.byteLength);
      delivered.push({
        id: item.id,
        name: item.file.name,
        ext: extractSafeExtension(item.file.name),
        mime: inferMimeTypeFromFile(item.file.name, item.file.type),
        bytes,
      });
      return { ok: true, transferId: item.transferId, acknowledgedBytes: bytes.byteLength };
    },
    uploadToCloudOrWebRtc: async ({ file, item, onProgress }) => {
      const bytes = new Uint8Array(await file.arrayBuffer());
      onProgress({
        mode: 'cloud',
        stage: 'transferring',
        completedChunks: 1,
        totalChunks: 1,
        percent: 100,
        uploadedBytes: bytes.byteLength,
      });
      delivered.push({
        id: item.id,
        name: file.name,
        ext: extractSafeExtension(file.name),
        mime: inferMimeTypeFromFile(file.name, file.type),
        bytes,
      });
      return { transferId: item.transferId, mode: 'cloud' };
    },
  });

  assert.equal(summary.confirmedItems.length, 5);
  assert.equal(summary.failedRetryItems.length, 0);
  assert.equal(summary.uncertainItems.length, 0);
  assert.equal(delivered.length, 5);

  const byId = new Map(delivered.map((d) => [d.id, d]));
  assert.equal(byId.get('item_apk')?.name, 'Release.APK');
  assert.equal(byId.get('item_apk')?.ext, 'apk');
  assert.equal(byId.get('item_apk')?.mime, 'application/vnd.android.package-archive');
  assert.deepEqual(byId.get('item_apk')?.bytes, apkBytes);

  assert.equal(byId.get('item_exe')?.name, 'Installer.EXE');
  assert.equal(byId.get('item_exe')?.ext, 'exe');
  assert.equal(byId.get('item_exe')?.mime, 'application/vnd.microsoft.portable-executable');
  assert.deepEqual(byId.get('item_exe')?.bytes, exeBytes);

  assert.deepEqual(byId.get('item_jpg')?.bytes, jpgBytes);
  assert.deepEqual(byId.get('item_pdf')?.bytes, pdfBytes);
  assert.deepEqual(byId.get('item_mp4')?.bytes, mp4Bytes);
});

test('7. public/manifest.json share_target accepts APK and EXE extensions and MIME types', () => {
  const manifestPath = path.resolve(process.cwd(), 'public', 'manifest.json');
  const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
    share_target?: {
      params?: {
        files?: Array<{ name?: string; accept?: string[] }>;
      };
    };
  };

  const accept = parsed.share_target?.params?.files?.[0]?.accept ?? [];
  assert.ok(accept.includes('.apk'), 'manifest.json share_target must accept .apk');
  assert.ok(accept.includes('.exe'), 'manifest.json share_target must accept .exe');
  assert.ok(
    accept.includes('application/vnd.android.package-archive'),
    'manifest.json share_target must accept application/vnd.android.package-archive'
  );
  assert.ok(
    accept.includes('application/vnd.microsoft.portable-executable'),
    'manifest.json share_target must accept application/vnd.microsoft.portable-executable'
  );
  assert.ok(
    accept.includes('application/x-msdownload'),
    'manifest.json share_target must accept application/x-msdownload'
  );
});
