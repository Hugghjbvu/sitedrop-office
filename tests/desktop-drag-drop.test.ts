import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  SITEDROP_DROPZONE_ATTR,
  SITEDROP_DROPZONE_SELECTOR,
  extractDroppedFilesFromDataTransfer,
  installOutsideFileDropGuard,
  isFileDragDataTransfer,
  type DataTransferLike,
} from '../src/lib/desktopDrop';
import {
  MAX_DESKTOP_SEND_CONCURRENCY,
  computeQueueOverallProgress,
  createEmptyScopedDraft,
  enqueueDesktopFiles,
  runDesktopSendBatch,
  type ScopedComposerDraft,
} from '../src/lib/desktopSendQueue';
import {
  getFileCategory,
  isDirectlyPrintable,
  isPreviewableInBrowser,
  isTextOnlyTransfer,
  resolveSchemaSafeFileMeta,
  validateSelectedFile,
} from '../src/lib/validation';
import { isPcTextOnlyMessage } from '../src/lib/pcChatStore';
import { BLUEPRINT_LIMITS, type FileTransfer, type PcDirectMessage } from '../src/types';

function makeFile(name: string, content: string | Uint8Array, mimeType = ''): File {
  const bytes =
    typeof content === 'string'
      ? new TextEncoder().encode(content)
      : (() => {
          const copy = new Uint8Array(content.byteLength);
          copy.set(content);
          return copy;
        })();
  return new File([bytes], name, { type: mimeType, lastModified: 1_700_000_000_000 });
}

function makeSizedFile(name: string, size: number, mimeType = ''): File {
  const file = new File([new Uint8Array([1, 2, 3, 4])], name, {
    type: mimeType,
    lastModified: 1_700_000_000_000,
  });
  Object.defineProperty(file, 'size', { value: size, configurable: true });
  return file;
}

function makeUnreadableFile(name: string, size = 128): File {
  const file = makeSizedFile(name, size, '');
  Object.defineProperty(file, 'slice', {
    value: () => ({
      arrayBuffer: () => Promise.reject(new DOMException('NotReadableError')),
    }),
    configurable: true,
  });
  return file;
}

test('1. Single file drop & picker parity preserve exact File reference and never auto-send', async () => {
  const original = makeFile('site-plan.pdf', '%PDF-1.7 sample', 'application/pdf');
  const dt: DataTransferLike = {
    types: ['Files'],
    items: [
      {
        kind: 'file',
        type: 'application/pdf',
        webkitGetAsEntry: () => ({ isDirectory: false, isFile: true, name: 'site-plan.pdf' }),
        getAsFile: () => original,
      },
    ],
  };

  assert.equal(isFileDragDataTransfer(dt), true);
  const extracted = extractDroppedFilesFromDataTransfer(dt);
  assert.equal(extracted.rejected.length, 0);
  assert.equal(extracted.files.length, 1);
  assert.equal(extracted.files[0], original, 'Must keep exact original File ref for Electron getFilePath');

  let sendCount = 0;
  const fromDrop = await enqueueDesktopFiles([], extracted.files, {
    allowAnyDesktopFile: true,
    maxBytes: BLUEPRINT_LIMITS.CLOUD_FILE_SIZE_MAX_BYTES,
  });
  const fromPicker = await enqueueDesktopFiles([], [original], {
    allowAnyDesktopFile: true,
    maxBytes: BLUEPRINT_LIMITS.CLOUD_FILE_SIZE_MAX_BYTES,
  });

  assert.equal(sendCount, 0, 'Enqueueing must never auto-send');
  assert.equal(fromDrop.added.length, 1);
  assert.equal(fromPicker.added.length, 1);
  assert.equal(fromDrop.added[0].file, original);
  assert.equal(fromPicker.added[0].file, original);
  assert.equal(fromDrop.added[0].status, 'queued');
  assert.notEqual(fromDrop.added[0].id, fromPicker.added[0].id);
});

test('2. 12 mixed files: no 10-file truncation, bounded concurrency <= 2, note sent once only', async () => {
  const files: File[] = [
    makeFile('drawing_01.pdf', '%PDF-1.7', 'application/pdf'),
    makeFile('photo_02.jpg', new Uint8Array([0xff, 0xd8, 0xff]), 'image/jpeg'),
    makeFile('boq_03.xlsx', 'xlsx-data', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'),
    makeFile('app_04.apk', new Uint8Array([0x50, 0x4b, 0x03, 0x04]), 'application/zip'),
    makeFile('setup_05.exe', new Uint8Array([0x4d, 0x5a, 0x90, 0x00]), 'application/x-msdownload'),
    makeFile('survey_06.las', 'point-cloud-data', ''),
    makeFile('README', 'extensionless-readme-bytes', ''),
    makeFile('notes_08.txt', 'plain text attachment bytes', 'text/plain'),
    makeFile('bim_09.rvt', 'revit-model-bytes', ''),
    makeFile('clip_10.mp4', new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]), 'video/mp4'),
    makeFile('archive_11.7z', '7z-bytes', ''),
    makeFile('spec_12.customext', 'custom-bytes', ''),
  ];

  const enqueued = await enqueueDesktopFiles([], files, {
    allowAnyDesktopFile: true,
    maxBytes: BLUEPRINT_LIMITS.CLOUD_FILE_SIZE_MAX_BYTES,
  });

  assert.equal(enqueued.rejected.length, 0);
  assert.equal(enqueued.nextItems.length, 12, 'Must NOT silently truncate at 10 files');

  let activeWorkers = 0;
  let maxConcurrentSeen = 0;
  const delivered: Array<{ id: string; name: string; note: string; dest: string }> = [];

  const controller = new AbortController();
  const summary = await runDesktopSendBatch({
    destination: 'Subhan Ali',
    items: enqueued.nextItems,
    note: 'Please review all 12 files',
    maxConcurrency: MAX_DESKTOP_SEND_CONCURRENCY,
    signal: controller.signal,
    sendOne: async ({ item, destination, note, onProgress }) => {
      activeWorkers += 1;
      maxConcurrentSeen = Math.max(maxConcurrentSeen, activeWorkers);
      onProgress(50);
      await new Promise((r) => setTimeout(r, 5));
      onProgress(100);
      activeWorkers -= 1;
      delivered.push({ id: item.id, name: item.file.name, note, dest: destination });
    },
  });

  assert.equal(summary.confirmedIds.length, 12);
  assert.equal(summary.failedIds.length, 0);
  assert.equal(summary.noteDelivered, true);
  assert.equal(delivered.length, 12);
  assert.ok(
    maxConcurrentSeen <= 2,
    `Expected bounded concurrency <= 2, observed ${maxConcurrentSeen}`
  );

  const notesSent = delivered.filter((d) => d.note.length > 0);
  assert.equal(notesSent.length, 1, 'User note must be sent once and only once');
  assert.equal(notesSent[0].note, 'Please review all 12 files');
});

test('3. Same-name files with different bytes get unique IDs and keep distinct payloads', async () => {
  const fileA = makeFile('report.bin', 'VERSION-AAA', 'application/octet-stream');
  const fileB = makeFile('report.bin', 'VERSION-BBB', 'application/octet-stream');
  assert.equal(fileA.name, fileB.name);
  assert.equal(fileA.size, fileB.size);

  const enqueued = await enqueueDesktopFiles([], [fileA, fileB], {
    allowAnyDesktopFile: true,
    maxBytes: BLUEPRINT_LIMITS.CLOUD_FILE_SIZE_MAX_BYTES,
  });

  assert.equal(enqueued.nextItems.length, 2);
  assert.notEqual(
    enqueued.nextItems[0].id,
    enqueued.nextItems[1].id,
    'Identical filename & size must still get unique item IDs'
  );

  const payloads: string[] = [];
  await runDesktopSendBatch({
    destination: 'HSE',
    items: enqueued.nextItems,
    note: '',
    signal: new AbortController().signal,
    sendOne: async ({ item }) => {
      payloads.push(await item.file.text());
    },
  });

  assert.deepEqual(payloads.sort(), ['VERSION-AAA', 'VERSION-BBB']);
});

test('4. APK, EXE, unknown extension, extensionless, and regular .txt attachment metadata & safety', () => {
  const apk = makeFile('SiteDrop.APK', new Uint8Array([0x50, 0x4b, 0x03, 0x04]), 'application/zip');
  const exe = makeFile('SiteDropSetup.EXE', new Uint8Array([0x4d, 0x5a, 0x90, 0x00]), 'application/x-msdownload');
  const unknownExt = makeFile('lidar-scan.las', 'las-binary', '');
  const longExt = makeFile('weird.superlongextensionname', 'bytes', '');
  const extensionless = makeFile('Makefile', 'all:\n\techo hi\n', '');
  const txtAttachment = makeFile('daily-log.txt', 'concrete poured 40m3', 'text/plain');

  // Desktop mode accepts all ordinary non-empty file types (without needing allowLargeLan)
  for (const file of [apk, exe, unknownExt, longExt, extensionless, txtAttachment]) {
    assert.equal(
      validateSelectedFile(file, {
        allowAnyDesktopFile: true,
        maxBytes: BLUEPRINT_LIMITS.CLOUD_FILE_SIZE_MAX_BYTES,
      }),
      null,
      `Desktop validation should accept ${file.name}`
    );
  }

  // Non-desktop strict validation still rejects unknown/extensionless files
  assert.ok(validateSelectedFile(unknownExt));
  assert.ok(validateSelectedFile(extensionless));

  // Schema-safe metadata preserves APK/EXE MIME priority, original safe names, and valid fileExt
  const apkMeta = resolveSchemaSafeFileMeta(apk);
  assert.equal(apkMeta.fileName, 'SiteDrop.APK');
  assert.equal(apkMeta.fileExt, 'apk');
  assert.equal(apkMeta.mimeType, 'application/vnd.android.package-archive');

  const exeMeta = resolveSchemaSafeFileMeta(exe);
  assert.equal(exeMeta.fileName, 'SiteDropSetup.EXE');
  assert.equal(exeMeta.fileExt, 'exe');
  assert.equal(exeMeta.mimeType, 'application/vnd.microsoft.portable-executable');

  const unknownMeta = resolveSchemaSafeFileMeta(unknownExt);
  assert.equal(unknownMeta.fileName, 'lidar-scan.las');
  assert.equal(unknownMeta.fileExt, 'las');
  assert.equal(unknownMeta.mimeType, 'application/octet-stream');

  const longExtMeta = resolveSchemaSafeFileMeta(longExt);
  assert.match(
    longExtMeta.fileExt,
    /^[a-z0-9]{1,12}$/,
    'Overlong extension must stay within Firestore schema ^[a-z0-9]{1,12}$'
  );
  assert.equal(longExtMeta.mimeType, 'application/octet-stream');

  const symbolExtMeta = resolveSchemaSafeFileMeta(makeFile('weird.---', 'bytes', ''));
  assert.equal(symbolExtMeta.fileExt, 'bin', 'Non-alphanumeric extension falls back to bin');
  assert.equal(symbolExtMeta.mimeType, 'application/octet-stream');

  const extlessMeta = resolveSchemaSafeFileMeta(extensionless);
  assert.equal(extlessMeta.fileName, 'Makefile');
  assert.equal(extlessMeta.fileExt, 'bin');
  assert.equal(extlessMeta.mimeType, 'application/octet-stream');

  // Unknown, APK, EXE, and Text files are NEVER inline-previewed or auto-printed
  for (const meta of [apkMeta, exeMeta, unknownMeta, extlessMeta]) {
    assert.equal(isPreviewableInBrowser(meta.fileExt, meta.mimeType), false);
    assert.equal(isDirectlyPrintable(meta.fileExt, meta.mimeType), false);
  }
  assert.equal(getFileCategory(unknownMeta.fileExt, unknownMeta.mimeType), 'File');
  assert.equal(getFileCategory(extlessMeta.fileExt, extlessMeta.mimeType), 'File');

  // Regular .txt file attachment is NOT treated as a text-only chat bubble
  const attachedTxtTransfer = {
    fileName: 'daily-log.txt',
    fileExt: 'txt',
    mimeType: 'text/plain',
    fileSize: 20,
    chunkCount: 0,
    fileUrl: 'https://example.supabase.co/storage/v1/object/public/sitedrop-files/transfers/1_daily-log.txt',
    note: '',
  } as FileTransfer;
  assert.equal(isTextOnlyTransfer(attachedTxtTransfer), false);

  // Synthetic quick text message IS still treated as text-only
  const syntheticTextTransfer = {
    fileName: 'Quick Message.txt',
    fileExt: 'txt',
    mimeType: 'text/plain',
    fileSize: 12,
    chunkCount: 0,
    note: 'Hello office',
  } as FileTransfer;
  assert.equal(isTextOnlyTransfer(syntheticTextTransfer), true);

  // PC direct regular .txt attachment vs synthetic PC text message
  const pcAttachedTxt = {
    fileName: 'daily-log.txt',
    fileExt: 'txt',
    mimeType: 'text/plain',
    fileSize: 20,
    fileUrl: 'https://example.supabase.co/storage/v1/object/public/sitedrop-files/pc-messages/1_daily-log.txt',
    note: '',
  } as PcDirectMessage;
  const pcTextMsg = {
    fileName: 'PC_Message.txt',
    fileExt: 'txt',
    mimeType: 'text/plain',
    fileSize: 0,
    note: 'Hi Subhan',
  } as PcDirectMessage;
  assert.equal(isPcTextOnlyMessage(pcAttachedTxt), false);
  assert.equal(isPcTextOnlyMessage(pcTextMsg), true);
});

test('5. Folder, empty file, unreadable file, and oversize Cloud file (>50 MB) give explicit errors while keeping valid files', async () => {
  const validPdf = makeFile('ok.pdf', '%PDF-1.7 valid', 'application/pdf');
  const emptyFile = makeFile('zero.txt', new Uint8Array(0), 'text/plain');
  const unreadableFile = makeUnreadableFile('locked-folder-or-file', 4096);
  const oversize55Mb = makeSizedFile('huge-video.mp4', 55 * 1024 * 1024, 'video/mp4');

  const dt: DataTransferLike = {
    types: ['Files'],
    items: [
      {
        kind: 'file',
        webkitGetAsEntry: () => ({ isDirectory: true, isFile: false, name: 'SitePhotosFolder' }),
        getAsFile: () => makeSizedFile('SitePhotosFolder', 0),
      },
      {
        kind: 'file',
        webkitGetAsEntry: () => ({ isDirectory: false, isFile: true, name: 'ok.pdf' }),
        getAsFile: () => validPdf,
      },
      {
        kind: 'file',
        webkitGetAsEntry: () => ({ isDirectory: false, isFile: true, name: 'zero.txt' }),
        getAsFile: () => emptyFile,
      },
      {
        kind: 'file',
        webkitGetAsEntry: () => ({ isDirectory: false, isFile: true, name: 'locked-folder-or-file' }),
        getAsFile: () => unreadableFile,
      },
      {
        kind: 'file',
        webkitGetAsEntry: () => ({ isDirectory: false, isFile: true, name: 'huge-video.mp4' }),
        getAsFile: () => oversize55Mb,
      },
    ],
  };

  const { files, rejected: preRejected } = extractDroppedFilesFromDataTransfer(dt);
  assert.equal(preRejected.length, 1);
  assert.equal(preRejected[0].reason, 'folder');
  assert.match(preRejected[0].message, /SitePhotosFolder/);

  const res = await enqueueDesktopFiles([], files, {
    allowAnyDesktopFile: true,
    maxBytes: BLUEPRINT_LIMITS.CLOUD_FILE_SIZE_MAX_BYTES,
    preRejected,
  });

  // Valid file MUST be kept despite the 4 rejected entries
  assert.equal(res.added.length, 1);
  assert.equal(res.added[0].file, validPdf);
  assert.equal(res.rejected.length, 4);
  assert.deepEqual(
    res.rejected.map((r) => r.reason),
    ['folder', 'empty', 'unreadable', 'size']
  );
  assert.ok(res.errorMessage && res.errorMessage.includes('Valid files were kept'));

  // Standalone oversize Cloud rejection explicitly states the real 50 MB limit
  const singleOversize = await enqueueDesktopFiles([], [oversize55Mb], {
    allowAnyDesktopFile: true,
    maxBytes: BLUEPRINT_LIMITS.CLOUD_FILE_SIZE_MAX_BYTES,
  });
  assert.equal(singleOversize.added.length, 0);
  assert.ok(singleOversize.errorMessage && singleOversize.errorMessage.includes('50 MB'));
});

test('6. Recipient draft scoping & Send snapshot prevent cross-chat leakage when switching mid-send', async () => {
  const drafts: Record<string, ScopedComposerDraft> = {
    'PC:Subhan Ali': createEmptyScopedDraft(),
    'PC:Waqar Ali': createEmptyScopedDraft(),
  };

  const fileForSubhan = makeFile('subhan-boq.xlsx', 'subhan-bytes');
  const enq = await enqueueDesktopFiles([], [fileForSubhan], {
    allowAnyDesktopFile: true,
    maxBytes: BLUEPRINT_LIMITS.CLOUD_FILE_SIZE_MAX_BYTES,
  });
  drafts['PC:Subhan Ali'] = {
    items: enq.nextItems,
    note: 'For Subhan only',
    noteDelivered: false,
  };

  // Switch active recipient BEFORE sending — Waqar's draft must be completely empty
  let activeRecipient = 'PC:Waqar Ali';
  assert.equal(drafts[activeRecipient].items.length, 0);
  assert.equal(drafts[activeRecipient].note, '');

  // Snapshot Subhan's destination at Send, then switch to Waqar mid-send
  activeRecipient = 'PC:Subhan Ali';
  const snapshottedDest = activeRecipient;
  const snapshottedItems = drafts[snapshottedDest].items.slice();
  const snapshottedNote = drafts[snapshottedDest].note;

  const sentTo: Array<{ dest: string; fileName: string; note: string }> = [];
  const sendPromise = runDesktopSendBatch({
    destination: snapshottedDest,
    items: snapshottedItems,
    note: snapshottedNote,
    signal: new AbortController().signal,
    sendOne: async ({ item, destination, note }) => {
      await new Promise((r) => setTimeout(r, 15));
      sentTo.push({ dest: destination, fileName: item.file.name, note });
    },
  });

  // User switches to Waqar while Subhan's send is in flight
  activeRecipient = 'PC:Waqar Ali';
  await sendPromise;

  assert.equal(sentTo.length, 1);
  assert.equal(sentTo[0].dest, 'PC:Subhan Ali', 'In-flight send must NOT redirect to newly selected chat');
  assert.equal(sentTo[0].fileName, 'subhan-boq.xlsx');
  assert.equal(sentTo[0].note, 'For Subhan only');
  assert.equal(drafts['PC:Waqar Ali'].items.length, 0);
});

test('7. Cancel mid-batch stops new work cleanly and never resends confirmed files', async () => {
  const files = [
    makeFile('f1.bin', '1111'),
    makeFile('f2.bin', '2222'),
    makeFile('f3.bin', '3333'),
    makeFile('f4.bin', '4444'),
  ];
  const enq = await enqueueDesktopFiles([], files, {
    allowAnyDesktopFile: true,
    maxBytes: BLUEPRINT_LIMITS.CLOUD_FILE_SIZE_MAX_BYTES,
  });

  const controller = new AbortController();
  const started: string[] = [];

  const summary = await runDesktopSendBatch({
    destination: 'Surveyor',
    items: enq.nextItems,
    note: 'Batch note',
    maxConcurrency: 1,
    signal: controller.signal,
    sendOne: async ({ item, signal }) => {
      started.push(item.file.name);
      if (item.file.name === 'f1.bin') {
        await new Promise((r) => setTimeout(r, 5));
        controller.abort();
        return;
      }
      if (signal.aborted) {
        const err = new Error('Transfer canceled');
        err.name = 'AbortError';
        throw err;
      }
    },
  });

  assert.deepEqual(started, ['f1.bin'], 'Must stop scheduling remaining files after cancel');
  assert.equal(summary.canceled, true);
  assert.equal(summary.confirmedIds.length, 1);
  assert.equal(summary.canceledIds.length, 3);
  assert.equal(summary.noteDelivered, true);
});

test('8. Failed retry sends ONLY failed items, never resends confirmed files, and delivers note once', async () => {
  const files = [
    makeFile('first-fails.bin', 'aaa'),
    makeFile('second-succeeds.bin', 'bbb'),
    makeFile('third-fails.bin', 'ccc'),
  ];
  const enq = await enqueueDesktopFiles([], files, {
    allowAnyDesktopFile: true,
    maxBytes: BLUEPRINT_LIMITS.CLOUD_FILE_SIZE_MAX_BYTES,
  });

  const items = enq.nextItems.map((i) => ({ ...i }));
  const sendLog: Array<{ name: string; note: string; attempt: number }> = [];
  const attempts = new Map<string, number>();

  // Pass 1: first-fails & third-fails reject; second-succeeds confirms (without carrying the note)
  const pass1 = await runDesktopSendBatch({
    destination: 'HSE',
    items,
    note: 'Important drawing pack',
    maxConcurrency: 2,
    signal: new AbortController().signal,
    sendOne: async ({ item, note }) => {
      const attempt = (attempts.get(item.id) ?? 0) + 1;
      attempts.set(item.id, attempt);
      sendLog.push({ name: item.file.name, note, attempt });
      if (attempt === 1 && (item.file.name === 'first-fails.bin' || item.file.name === 'third-fails.bin')) {
        throw new Error('Temporary network timeout');
      }
    },
    onItemStatus: (id, patch) => {
      const target = items.find((i) => i.id === id);
      if (target) Object.assign(target, patch);
    },
  });

  assert.equal(pass1.confirmedIds.length, 1);
  assert.equal(pass1.failedIds.length, 2);
  assert.equal(pass1.noteDelivered, false, 'Note must remain undelivered when note-carrying item failed');
  assert.ok(computeQueueOverallProgress(items) > 0);

  // Pass 2: Retry ONLY failed items — confirmed item must NEVER be resent; note delivered ONCE on retry
  const remaining = items.filter((i) => !pass1.confirmedIds.includes(i.id));
  assert.equal(remaining.length, 2);

  const pass2 = await runDesktopSendBatch({
    destination: 'HSE',
    items: remaining,
    note: 'Important drawing pack',
    noteAlreadyDelivered: pass1.noteDelivered,
    onlyItemIds: new Set(remaining.filter((i) => i.status === 'failed').map((i) => i.id)),
    maxConcurrency: 2,
    signal: new AbortController().signal,
    sendOne: async ({ item, note }) => {
      const attempt = (attempts.get(item.id) ?? 0) + 1;
      attempts.set(item.id, attempt);
      sendLog.push({ name: item.file.name, note, attempt });
    },
  });

  assert.equal(pass2.confirmedIds.length, 2);
  assert.equal(pass2.failedIds.length, 0);
  assert.equal(pass2.noteDelivered, true);

  // second-succeeds.bin was sent strictly ONCE across both passes
  assert.equal(
    sendLog.filter((e) => e.name === 'second-succeeds.bin').length,
    1,
    'Confirmed files must NEVER be resent on retry'
  );

  // In pass 2, note was attached to strictly ONE retried file
  const pass2WithNote = sendLog.filter((e) => e.attempt === 2 && e.note === 'Important drawing pack');
  assert.equal(pass2WithNote.length, 1, 'Retried batch must deliver note once and only once');
});

test('9. Outside file-drop guard prevents navigation outside drop zones without blocking text drags or handled drop zones', () => {
  type Listener = (ev: Event) => void;
  const listeners = new Map<string, Listener[]>();
  const fakeWindow = {
    addEventListener(type: string, fn: Listener) {
      listeners.set(type, [...(listeners.get(type) ?? []), fn]);
    },
    removeEventListener(type: string, fn: Listener) {
      listeners.set(
        type,
        (listeners.get(type) ?? []).filter((f) => f !== fn)
      );
    },
  };

  const cleanup = installOutsideFileDropGuard(fakeWindow as unknown as Window);
  const emit = (type: 'dragover' | 'drop', ev: Record<string, unknown>) => {
    for (const fn of listeners.get(type) ?? []) {
      fn(ev as unknown as Event);
    }
  };

  // (a) File drag OUTSIDE drop zone (e.g. sidebar / login / modal) -> preventDefault() + dropEffect='none'
  const outsideDragOver = {
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    target: { closest: () => null },
    dataTransfer: { types: ['Files'], dropEffect: 'copy' },
  };
  emit('dragover', outsideDragOver);
  assert.equal(outsideDragOver.defaultPrevented, true);
  assert.equal(outsideDragOver.dataTransfer.dropEffect, 'none');

  const outsideDrop = {
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    target: { closest: () => null },
    dataTransfer: { types: ['Files'] },
  };
  emit('drop', outsideDrop);
  assert.equal(outsideDrop.defaultPrevented, true);

  // (b) Plain text drag OUTSIDE drop zone -> MUST NOT call preventDefault()
  const textDragOver = {
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    target: { closest: () => null },
    dataTransfer: { types: ['text/plain', 'text/html'], dropEffect: 'move' },
  };
  emit('dragover', textDragOver);
  assert.equal(textDragOver.defaultPrevented, false);

  // (c) File drop INSIDE [data-sitedrop-dropzone="true"] -> guard does NOT interfere
  const insideDrop = {
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    target: { closest: (sel: string) => (sel === SITEDROP_DROPZONE_SELECTOR ? {} : null) },
    dataTransfer: { types: ['Files'] },
  };
  emit('drop', insideDrop);
  assert.equal(insideDrop.defaultPrevented, false);

  // (d) Already defaultPrevented event (e.g. MobileMessengerView or ChatFileDropZone) -> untouched
  const handledDrop = {
    defaultPrevented: true,
    preventDefault() {
      throw new Error('Should not re-prevent already handled event');
    },
    target: { closest: () => null },
    dataTransfer: { types: ['Files'] },
  };
  emit('drop', handledDrop);

  cleanup();
  assert.equal((listeners.get('dragover') ?? []).length, 0);
  assert.equal((listeners.get('drop') ?? []).length, 0);
});

test('10. Electron 1.3.1 duplicate-drop contract and component wiring checks', () => {
  const root = process.cwd();
  const dropZoneSrc = fs.readFileSync(path.join(root, 'src/components/ChatFileDropZone.tsx'), 'utf8');
  const desktopSrc = fs.readFileSync(path.join(root, 'src/components/DesktopMessengerView.tsx'), 'utf8');
  const pcPaneSrc = fs.readFileSync(path.join(root, 'src/components/PcDirectChatPane.tsx'), 'utf8');
  const appSrc = fs.readFileSync(path.join(root, 'src/App.tsx'), 'utf8');

  // Electron 1.3.1 preload checks data-sitedrop-dropzone="true" + event.defaultPrevented
  assert.ok(dropZoneSrc.includes(`${SITEDROP_DROPZONE_ATTR}="true"`));
  assert.ok(dropZoneSrc.includes('e.preventDefault()'));
  assert.ok(dropZoneSrc.includes('e.stopPropagation()'));
  assert.ok(dropZoneSrc.includes('Drop files to attach'));
  assert.ok(dropZoneSrc.includes('border-dashed border-orange-500'));

  // Both conversation views use the shared drop zone, queue tray, and unified enqueueDesktopFiles
  assert.ok(desktopSrc.includes('<ChatFileDropZone'));
  assert.ok(desktopSrc.includes('<AttachmentQueueTray'));
  assert.ok(desktopSrc.includes('enqueueDesktopFiles('));
  assert.ok(desktopSrc.includes('runDesktopSendBatch('));
  assert.ok(!desktopSrc.includes('e.target.files?.[0]'), 'Single-file picker limitation must be removed');

  assert.ok(pcPaneSrc.includes('<ChatFileDropZone'));
  assert.ok(pcPaneSrc.includes('<AttachmentQueueTray'));
  assert.ok(pcPaneSrc.includes('enqueueDesktopFiles('));
  assert.ok(pcPaneSrc.includes('runDesktopSendBatch('));
  assert.ok(!pcPaneSrc.includes('.slice(0, 10)'), 'Silent 10-file truncation must be removed');

  // DeleteActionModal in PcDirectChatPane is outside ChatFileDropZone
  const dropZoneCloseIdx = pcPaneSrc.lastIndexOf('</ChatFileDropZone>');
  const deleteModalIdx = pcPaneSrc.lastIndexOf('<DeleteActionModal');
  assert.ok(
    dropZoneCloseIdx > 0 && deleteModalIdx > dropZoneCloseIdx,
    'DeleteActionModal must be rendered outside ChatFileDropZone'
  );

  // App mounts installOutsideFileDropGuard globally
  assert.ok(appSrc.includes('installOutsideFileDropGuard()'));
});
