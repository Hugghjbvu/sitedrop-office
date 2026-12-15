import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildPrivateStaffThreads,
  buildStaffDirectory,
  createDraftPrivateThread,
  resolvePrivateSendDestination,
} from '../src/lib/privateChatModel';
import type { FileTransfer, StaffProfile } from '../src/types';

test('Sidebar model separates registered directory from active chats, removes "Private chat ready", and isolates legacy chats without merging by name', () => {
  const profiles: StaffProfile[] = [
    {
      id: 'uid_subhan_1',
      uid: 'uid_subhan_1',
      name: 'Subhan Ali',
      normalizedName: 'subhan ali',
      role: 'Office Staff',
      avatar: '',
      updatedAt: { toMillis: () => 1000 } as StaffProfile['updatedAt'],
    },
    {
      id: 'uid_subhan_2',
      uid: 'uid_subhan_2',
      name: 'Subhan Ali',
      normalizedName: 'subhan ali',
      role: 'Office Staff',
      avatar: '',
      updatedAt: { toMillis: () => 2000 } as StaffProfile['updatedAt'],
    },
  ];

  const legacyTransfer = {
    id: 'legacy_tx_1',
    fileName: 'old-invoice.pdf',
    fileSize: 1024,
    fileType: 'application/pdf',
    fileUrl: '',
    senderName: 'Subhan Ali',
    senderRole: 'Office Staff',
    note: '',
    status: 'pending',
    createdAt: { toMillis: () => 1500 },
  } as unknown as FileTransfer;

  const threads = buildPrivateStaffThreads({
    staffProfiles: profiles,
    transfers: [legacyTransfer],
    officeReturns: [],
    staffAvatarsByUid: {},
  });

  // Registered accounts with 0 messages must NOT create empty visible chats; legacy transfer stays isolated
  const privateThreads = threads.filter((t) => !t.isLegacy);
  const legacyThreads = threads.filter((t) => t.isLegacy);

  assert.equal(privateThreads.length, 0);
  assert.equal(legacyThreads.length, 1);

  // Directory still lists both registered users with disambiguation tags for New Chat
  const directory = buildStaffDirectory({ staffProfiles: profiles, staffAvatarsByUid: {} });
  assert.equal(directory.length, 2);
  for (const entry of directory) {
    assert.ok(entry.disambiguationTag, 'Same-name UIDs must keep disambiguation tag');
    const draft = createDraftPrivateThread(entry);
    assert.equal(draft.lastPreview, '', 'Draft private chat must not display "Private chat ready"');
  }

  // Legacy thread stays strictly read-only and blocked from private sending
  const legacyDest = resolvePrivateSendDestination(legacyThreads[0], legacyThreads[0].key);
  assert.equal(legacyDest.canSend, false);
  assert.equal(legacyDest.recipientUid, null);

  // Private UID draft thread targets exact UID
  const draftThread = createDraftPrivateThread(directory[0]);
  const privateDest = resolvePrivateSendDestination(draftThread, draftThread.key);
  assert.equal(privateDest.canSend, true);
  assert.equal(privateDest.recipientUid, directory[0].uid);
  assert.match(privateDest.destinationLabel, /^Send privately to Subhan Ali/);
});

test('DesktopMessengerView enforces clean sidebar, collapsible Archived Chats, minimal header, and read-only composer rules', () => {
  const root = process.cwd();
  const desktopSrc = fs.readFileSync(
    path.join(root, 'src/components/DesktopMessengerView.tsx'),
    'utf8'
  );
  const modelSrc = fs.readFileSync(
    path.join(root, 'src/lib/privateChatModel.ts'),
    'utf8'
  );

  // 1. Sidebar: no "Private chat ready", simplified Auto-Save icon control, Staff & Office PCs tabs
  assert.equal(modelSrc.includes('Private chat ready'), false);
  assert.equal(desktopSrc.includes('Private chat ready'), false);
  assert.match(desktopSrc, /aria-pressed=\{autoSaveActive\}/);
  assert.match(desktopSrc, /FolderCheck/);
  assert.match(desktopSrc, /FolderDown/);
  assert.match(desktopSrc, /Staff/);
  assert.match(desktopSrc, /Office PCs/);

  // 2. Legacy Chat Handling: separate collapsible Archived Chats section + Lock icon tooltip
  assert.match(desktopSrc, /privateSidebarThreads/);
  assert.match(desktopSrc, /archivedSidebarThreads/);
  assert.match(desktopSrc, /Archived Chats/);
  assert.match(desktopSrc, /archivedExpanded/);
  assert.match(desktopSrc, /aria-expanded=\{isArchivedSectionOpen\}/);

  // 3. Chat Header: removes "Private 1-to-1" and "Legacy shared (read-only)" subtitle clutter
  assert.equal(desktopSrc.includes('Private 1-to-1'), false);
  assert.equal(desktopSrc.includes('Legacy shared (read-only)'), false);

  // 5. Composer: removes long yellow legacy warning banner, shows concise "Read-only" with info popover, hides composer for archived chats
  assert.equal(desktopSrc.includes('Read-only legacy conversation'), false);
  assert.match(desktopSrc, /activeThread\?\.isLegacy \? \(/);
  assert.match(desktopSrc, /Read-only<\/span>/);
  assert.match(desktopSrc, /aria-expanded=\{readOnlyInfoOpen\}/);
  assert.match(desktopSrc, /placeholder=\{replyTarget \? 'Reply\.\.\.' : 'Message'\}/);
  assert.match(desktopSrc, /label:\s*'Resend',\s*replyText:\s*'Resend clear photo'/);
});

test('DesktopMessageFeed enforces single Print button, icon-only Open Folder/Copy, green Saved check, hover/focus reveal, and windowed rendering', () => {
  const root = process.cwd();
  const feedSrc = fs.readFileSync(
    path.join(root, 'src/components/DesktopMessageFeed.tsx'),
    'utf8'
  );

  // Single primary Print button without duplicate Print badge when direct print is shown
  assert.match(feedSrc, /const showTopTaskTag = !\(item\.taskTag === 'Print' && canDirectPrint\)/);

  // Icon-only Open Folder and Copy (no redundant text button labels) and green checkmark for Saved
  assert.equal(feedSrc.includes('>Open Folder<'), false);
  assert.equal(feedSrc.includes('>Copy<'), false);
  assert.equal(feedSrc.includes('>Saved<'), false);
  assert.match(feedSrc, /aria-label=\{`Open folder for \$\{item\.fileName\}`\}/);
  assert.match(feedSrc, /aria-label=\{isCopied \? 'Copied' : isImage \? 'Copy image' : 'Copy filename'\}/);
  assert.match(feedSrc, /title="Auto-saved to PC folder"/);

  // Hover AND keyboard focus reveal for secondary actions
  assert.match(feedSrc, /group-hover\/bubble:opacity-100/);
  assert.match(feedSrc, /group-focus-within\/bubble:opacity-100/);

  // Performance: memoized rows + progressive windowed rendering + content-visibility
  assert.match(feedSrc, /INITIAL_VISIBLE_MESSAGES/);
  assert.match(feedSrc, /Show earlier/);
  assert.match(feedSrc, /memo\(/);
  assert.match(feedSrc, /content-visibility:auto/);
});

test('TransferImageThumb lazy-loads previews via IntersectionObserver and preserves uncropped aspect ratio', () => {
  const root = process.cwd();
  const thumbSrc = fs.readFileSync(
    path.join(root, 'src/components/TransferImageThumb.tsx'),
    'utf8'
  );

  assert.match(thumbSrc, /memo\(/);
  assert.match(thumbSrc, /IntersectionObserver/);
  assert.match(thumbSrc, /loading="lazy"/);
  assert.match(thumbSrc, /decoding="async"/);
  assert.match(thumbSrc, /object-contain/);
});
