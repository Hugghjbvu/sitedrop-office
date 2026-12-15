import { memo, useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  AlertTriangle,
  Archive,
  Bell,
  BellOff,
  Check,
  ChevronDown,
  ChevronRight,
  FolderCheck,
  FolderDown,
  Forward,
  Inbox,
  Info,
  Loader2,
  Lock,
  LogOut,
  Mic,
  Monitor,
  Plus,
  Reply,
  Search,
  Send,
  SlidersHorizontal,
  SquarePen,
  Trash2,
  UserCircle,
  Users,
  X,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import { copyLoadedImageToClipboard, copyTextToClipboard } from '../lib/copyImage';
import { downloadTransferDirectly, printTransferDirectly } from '../lib/directPrint';
import type { RejectedFileEntry } from '../lib/desktopDrop';
import {
  createEmptyScopedDraft,
  enqueueDesktopFiles,
  runDesktopSendBatch,
  type ScopedComposerDraft,
} from '../lib/desktopSendQueue';
import { loadHiddenMessageIds } from '../lib/localHiddenStore';
import {
  downloadOfficeReturnBlob,
  downloadTransferBlob,
  sendOfficeReturnFile,
  sendOfficeReturnTextMessage,
  sendOfficeReturnVoiceNote,
  type ClearStaffChatScope,
} from '../lib/officeStore';
import {
  isUrgentTransfer,
  type DesktopNotificationPermission,
} from '../lib/pcAlerts';
import {
  buildPrivateStaffThreads,
  buildStaffDirectory,
  createDraftPrivateThread,
  getPrivatePreviewSummary,
  resolvePrivateSendDestination,
  type PrivateStaffThread,
  type StaffDirectoryEntry,
} from '../lib/privateChatModel';
import {
  matchesDestinationPcIdentity,
  resolveStableDestinationPcId,
} from '../lib/sitedropIdentity';
import {
  IMAGE_INPUT_ACCEPT,
  formatRelativeTime,
  isTextOnlyTransfer,
  visibleTask,
} from '../lib/validation';
import { formatVoiceDuration } from '../lib/voiceNote';
import { useAnimatedMount } from '../hooks/useAnimatedMount';
import { useHoldToRecordVoice } from '../hooks/useHoldToRecordVoice';
import {
  VoiceHoldRecordingBar,
  VoiceLockHintBadge,
  VoiceLockedRecordingRow,
} from './VoiceRecordingControls';
import {
  buildPcPairKey,
  discoverDesktopLanPcs,
  findCachedOrDiscoveredDesktopLanEndpoint,
  getOtherOfficePcs,
  isPcTextOnlyMessage,
  isPcVoiceOnlyMessage,
  loadPcReadTimestamps,
  savePcReadTimestamps,
  type DesktopLanPcEndpoint,
} from '../lib/pcChatStore';
import { filterExactPcPeers, type OnlineOfficePeer } from '../lib/webrtcP2P';
import {
  BLUEPRINT_LIMITS,
  type FileTransfer,
  type OfficePc,
  type OfficePcName,
  type OfficeReturn,
  type PcDirectMessage,
  type StaffProfile,
  type VoiceNoteAttachment,
} from '../types';
import { auth } from '../lib/firebase';
import {
  buildForwardRecipients,
  officeReturnToForwardable,
  transferToForwardable,
  type ForwardActorContext,
  type ForwardableMessage,
} from '../lib/forwardEngine';
import { getFriendlyErrorMessage } from '../lib/friendlyErrors';
import {
  isDesktopAutoSaveAvailable,
  openDesktopSavedFileOrFolder,
} from '../lib/pcAutoSave';
import { subscribeAdminPcAccessRequests } from '../lib/officeAccessStore';
import { AttachmentQueueTray } from './AttachmentQueueTray';
import { AttachPopupMenu } from './AttachPopupMenu';
import { AutoGrowTextarea } from './AutoGrowTextarea';
import { ChatFileDropZone } from './ChatFileDropZone';
import { DeleteActionModal } from './DeleteActionModal';
import { DesktopAccountSettingsModal } from './DesktopAccountSettingsModal';
import { DesktopMessageFeed, type DesktopChatFeedItem } from './DesktopMessageFeed';
import { ErrorBanner } from './ErrorBanner';
import { ForwardRecipientModal } from './ForwardRecipientModal';
import { LogoutConfirmModal } from './LogoutConfirmModal';
import { ManageOfficePcsModal } from './ManageOfficePcsModal';
import {
  MessageContextMenu,
  type MessageContextMenuAnchor,
} from './MessageContextMenu';
import { PcDirectChatPane } from './PcDirectChatPane';
import { PWAInstallButton } from './PWAInstallButton';
import { UserAvatar } from './UserAvatar';
import { UserManagementModal } from './UserManagementModal';

type QuickFilter = 'all' | 'pending' | 'print' | 'urgent';

const QUICK_REPLY_CHIPS = [
  { label: 'Done', replyText: 'Done', markDone: true },
  { label: 'Emailed', replyText: 'Emailed', markDone: true },
  { label: 'Resend', replyText: 'Resend clear photo', markDone: false },
] as const;

interface DesktopMessengerViewProps {
  myPc: OfficePcName;
  destinationPcId?: string;
  officePcs: OfficePc[];
  staffProfiles: StaffProfile[];
  staffAvatars: Readonly<Record<string, string>>;
  onSelectMyPc: (pc: OfficePcName) => void;
  onAddPc: (name: string) => Promise<OfficePc>;
  onRenamePc: (pc: OfficePc, nextName: string) => Promise<string>;
  onDeletePc: (pc: OfficePc) => Promise<void>;
  onSignOut: () => void | Promise<void>;
  operatorEmail?: string;
  operatorUid?: string;
  operatorDisplayName?: string;
  operatorPhotoUrl?: string;
  authUser?: User | null;
  isVerifiedAdmin?: boolean;
  isFirebaseAuthed?: boolean;
  onlinePeers: OnlineOfficePeer[];
  mySessionId: string;
  pcMessages: PcDirectMessage[];
  onLocalPcWifiMessageSent: (message: PcDirectMessage) => void;
  autoSaveActive: boolean;
  autoSaveFolderName: string | null;
  onToggleAutoSave: () => void;
  alertsEnabled: boolean;
  notificationPermission: DesktopNotificationPermission;
  showNotificationsBlockedHint: boolean;
  onDismissNotificationsBlockedHint: () => void;
  onToggleAlerts: () => void;
  transfers: FileTransfer[];
  officeReturns: OfficeReturn[];
  savedTransferIds: ReadonlySet<string>;
  autoSaveError: string | null;
  onDismissAutoSaveError: () => void;
  loading: boolean;
  hasOpenModal?: boolean;
  onOpenPreview: (transfer: FileTransfer) => void;
  onToggleStatus: (transfer: FileTransfer) => Promise<void>;
  onSendReply: (transfer: FileTransfer, replyText: string, markDone?: boolean) => Promise<void>;
  onDeleteStaffItems: (params: {
    transfers: readonly FileTransfer[];
    returns: readonly OfficeReturn[];
    clearScope?: Omit<ClearStaffChatScope, 'maybeTruncatedTransfers' | 'maybeTruncatedReturns'>;
  }) => Promise<void>;
  onDeletePcMessages: (params: {
    messages: readonly PcDirectMessage[];
    peerPc: OfficePcName;
    isClearChat: boolean;
  }) => Promise<void>;
}

type ChatFeedItem = DesktopChatFeedItem;

function formatCleanThreadName(thread: PrivateStaffThread): string {
  return thread.displayName.replace(/\s*\(Legacy shared\)$/i, '').trim() || thread.displayName;
}

interface SidebarThreadRowProps {
  unreadCount: number;
  thread: PrivateStaffThread;
  active: boolean;
  onSelect: (threadKey: string) => void;
}

const SidebarThreadRow = memo(function SidebarThreadRow({
  unreadCount,
  thread,
  active,
  onSelect,
}: SidebarThreadRowProps) {
  const clock =
    thread.latestMs > 0 ? formatRelativeTime(new Date(thread.latestMs)).clock : '';
  const cleanName = formatCleanThreadName(thread);

  return (
    <button
      type="button"
      onClick={() => onSelect(thread.key)}
      className={`w-full px-2.5 py-2 rounded-xl flex items-center gap-2.5 text-left transition-colors duration-150 cursor-pointer ${
        active ? 'bg-slate-100' : 'hover:bg-slate-50'
      }`}
    >
      <UserAvatar
        name={thread.senderName || cleanName}
        role={thread.senderRole}
        avatarUrl={thread.senderAvatar}
        size="sm"
      />
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1 min-w-0">
            <span className="text-[13px] font-semibold text-[#0F172A] truncate">
              {cleanName}
            </span>
            {thread.disambiguationTag && (
              <span className="text-[10px] font-mono font-semibold text-slate-500 bg-slate-100 px-1 py-0.5 rounded shrink-0">
                {thread.disambiguationTag}
              </span>
            )}
            {thread.isPendingVerification && (
              <span
                title="Verifying sender identity via SiteDrop"
                aria-label="Verifying sender identity"
                className="text-amber-500 inline-flex items-center shrink-0"
              >
                <Loader2 className="w-3 h-3 animate-spin" />
              </span>
            )}
            {thread.isLegacy && (
              <span
                title="Read-only archived conversation from before private UID messaging"
                aria-label="Read-only archived conversation"
                className="text-slate-400 inline-flex items-center shrink-0"
              >
                <Lock className="w-3 h-3" />
              </span>
            )}
          </div>
          {clock && (
            <span className="text-[11px] text-slate-400 font-mono tabular-nums shrink-0">
              {clock}
            </span>
          )}
        </div>
        {(thread.lastPreview || unreadCount > 0) && (
          <div className="mt-0.5 flex items-center justify-between gap-2 min-h-[16px]">
            <p className="text-xs text-slate-500 truncate">{thread.lastPreview}</p>
            {unreadCount > 0 && (
              <span
                className={`min-w-[18px] h-[18px] px-1 rounded-full text-[10px] font-bold font-mono tabular-nums inline-flex items-center justify-center shrink-0 ${
                  thread.urgentPendingCount > 0
                    ? 'bg-red-600 text-white'
                    : 'bg-[#0F172A] text-white'
                }`}
              >
                {unreadCount}
              </span>
            )}
          </div>
        )}
      </div>
    </button>
  );
});

export function DesktopMessengerView({
  myPc,
  destinationPcId,
  officePcs,
  staffProfiles,
  staffAvatars,
  onSelectMyPc,
  onAddPc,
  onRenamePc,
  onDeletePc,
  onSignOut,
  operatorEmail,
  operatorUid,
  operatorDisplayName,
  operatorPhotoUrl,
  authUser,
  isVerifiedAdmin = false,
  isFirebaseAuthed = true,
  onlinePeers,
  mySessionId,
  pcMessages,
  onLocalPcWifiMessageSent,
  autoSaveActive,
  autoSaveFolderName,
  onToggleAutoSave,
  alertsEnabled,
  notificationPermission,
  showNotificationsBlockedHint,
  onDismissNotificationsBlockedHint,
  onToggleAlerts,
  transfers,
  officeReturns,
  savedTransferIds,
  autoSaveError,
  onDismissAutoSaveError,
  loading,
  hasOpenModal = false,
  onOpenPreview,
  onToggleStatus,
  onSendReply,
  onDeleteStaffItems,
  onDeletePcMessages,
}: DesktopMessengerViewProps) {
  const receivingPc = myPc;
  const [sidebarTab, setSidebarTab] = useState<'staff' | 'office'>('staff');
  const [showAllInbox, setShowAllInbox] = useState(false);
  const [archivedExpanded, setArchivedExpanded] = useState(false);
  const [readOnlyInfoOpen, setReadOnlyInfoOpen] = useState(false);
  const [selectedThreadKey, setSelectedThreadKey] = useState<string>('');
  const [draftChatUid, setDraftChatUid] = useState<string | null>(null);
  const [newChatOpen, setNewChatOpen] = useState(false);
  const [newChatQuery, setNewChatQuery] = useState('');
  const [quickFilter, setQuickFilter] = useState<QuickFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [pcReadTimestamps, setPcReadTimestamps] = useState<Record<string, number>>(() =>
    loadPcReadTimestamps()
  );
  const [discoveredLanPcs, setDiscoveredLanPcs] = useState<DesktopLanPcEndpoint[]>([]);

  // Poll local LAN peer Office PCs every 10s in the background (non-blocking, works even offline)
  useEffect(() => {
    if (
      typeof window === 'undefined' ||
      typeof window.siteDropDesktop?.discoverLanPcs !== 'function'
    ) {
      return;
    }

    let cancelled = false;
    let inFlight = false;

    const runDiscovery = async () => {
      if (cancelled || inFlight) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      inFlight = true;
      try {
        const found = await discoverDesktopLanPcs();
        if (!cancelled) {
          setDiscoveredLanPcs(found);
        }
      } finally {
        inFlight = false;
      }
    };

    void runDiscovery();
    const intervalId = window.setInterval(() => {
      void runDiscovery();
    }, 10_000);
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void runDiscovery();
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  // Per-bubble actions & Delete state
  const [hiddenIds] = useState<Set<string>>(() => loadHiddenMessageIds());
  const [deletingIds, setDeletingIds] = useState<Set<string>>(() => new Set());
  const [pcSelectorOpen, setPcSelectorOpen] = useState(false);
  const { mounted: pcSelectorMounted, closing: pcSelectorClosing } = useAnimatedMount(
    pcSelectorOpen,
    155
  );
  const [busyId, setBusyId] = useState<string | null>(null);
  const [printingId, setPrintingId] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [copyingImageId, setCopyingImageId] = useState<string | null>(null);
  const [deleteDialog, setDeleteDialog] = useState<
    | { mode: 'message'; entry: ChatFeedItem }
    | { mode: 'chat' }
    | null
  >(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // WhatsApp-style Forward & Multi-Select state (shared across Staff and PC-to-PC chats)
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedForwardIds, setSelectedForwardIds] = useState<Set<string>>(() => new Set());
  const [messageMenu, setMessageMenu] = useState<{
    entry: ChatFeedItem;
    anchor: MessageContextMenuAnchor;
  } | null>(null);
  const [forwardModalMessages, setForwardModalMessages] = useState<ForwardableMessage[] | null>(
    null
  );
  const [forwardToast, setForwardToast] = useState<string | null>(null);
  const [accountSettingsOpen, setAccountSettingsOpen] = useState(false);
  const [userManagementOpen, setUserManagementOpen] = useState(false);
  const [pendingPcRequestCount, setPendingPcRequestCount] = useState(0);
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false);

  // Live pending PC access request counter for verified administrators only
  useEffect(() => {
    if (!isVerifiedAdmin || !isFirebaseAuthed) {
      setPendingPcRequestCount(0);
      return;
    }
    return subscribeAdminPcAccessRequests(
      (requests) => {
        setPendingPcRequestCount(requests.filter((r) => r.status === 'pending').length);
      },
      () => {
        // Ignore transient badge read error; UserManagementModal surfaces detailed diagnostics on open
      }
    );
  }, [isVerifiedAdmin, isFirebaseAuthed]);

  // Bottom WhatsApp-style Reply & Private File composer state (scoped per authenticated recipient thread)
  const [replyTarget, setReplyTarget] = useState<FileTransfer | null>(null);
  const [staffDrafts, setStaffDrafts] = useState<Record<string, ScopedComposerDraft>>(() => ({}));
  const [staffSendingKeys, setStaffSendingKeys] = useState<Set<string>>(() => new Set());
  const staffAbortControllersRef = useRef<Map<string, AbortController>>(new Map());
  const staffDraftsRef = useRef(staffDrafts);
  staffDraftsRef.current = staffDrafts;

  // Scoped drafts & send state for PC-to-PC chats (survives switching between Staff and Office PCs)
  const [pcDrafts, setPcDrafts] = useState<Record<string, ScopedComposerDraft>>(() => ({}));
  const [pcSendingPeers, setPcSendingPeers] = useState<Set<string>>(() => new Set());
  const pcAbortControllersRef = useRef<Map<string, AbortController>>(new Map());

  const handleUpdatePcDraft = useCallback(
    (peerPc: OfficePcName, updater: (prev: ScopedComposerDraft) => ScopedComposerDraft) => {
      setPcDrafts((prev) => {
        const current = prev[peerPc] ?? createEmptyScopedDraft();
        return { ...prev, [peerPc]: updater(current) };
      });
    },
    []
  );

  const handleSetPcSending = useCallback((peerPc: OfficePcName, isSending: boolean) => {
    setPcSendingPeers((prev) => {
      const next = new Set(prev);
      if (isSending) {
        next.add(peerPc);
      } else {
        next.delete(peerPc);
      }
      return next;
    });
  }, []);

  const updateStaffDraft = useCallback(
    (draftKey: string, updater: (prev: ScopedComposerDraft) => ScopedComposerDraft) => {
      setStaffDrafts((prev) => {
        const current = prev[draftKey] ?? createEmptyScopedDraft();
        return { ...prev, [draftKey]: updater(current) };
      });
    },
    []
  );

  const setStaffDraftSending = useCallback((draftKey: string, isSending: boolean) => {
    setStaffSendingKeys((prev) => {
      const next = new Set(prev);
      if (isSending) {
        next.add(draftKey);
      } else {
        next.delete(draftKey);
      }
      return next;
    });
  }, []);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const galleryInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const composerInputRef = useRef<HTMLTextAreaElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const readOnlyInfoRef = useRef<HTMLDivElement | null>(null);
  const newChatRef = useRef<HTMLDivElement | null>(null);
  const newChatInputRef = useRef<HTMLInputElement | null>(null);

  const [managePcsModal, setManagePcsModal] = useState<{
    open: boolean;
    focusAdd: boolean;
  }>({ open: false, focusAdd: false });

  useEffect(() => {
    if (!pcSelectorOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPcSelectorOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pcSelectorOpen]);

  const allPcNames = useMemo(() => officePcs.map((pc) => pc.name), [officePcs]);
  const otherOfficePcs = useMemo(
    () => getOtherOfficePcs(myPc, allPcNames),
    [myPc, allPcNames]
  );

  const activePeerPc = useMemo<OfficePcName | null>(() => {
    if (!selectedThreadKey.startsWith('PC:')) return null;
    const candidate = selectedThreadKey.slice(3) as OfficePcName;
    return otherOfficePcs.includes(candidate) ? candidate : null;
  }, [selectedThreadKey, otherOfficePcs]);

  const resolvedDestinationPcId = useMemo(
    () => resolveStableDestinationPcId(receivingPc, officePcs, destinationPcId),
    [receivingPc, officePcs, destinationPcId]
  );

  // Filter transfers strictly matching this specific Office PC (by stable PC ID first, then name) and not hidden locally
  const pcTransfers = useMemo(() => {
    return transfers.filter(
      (item) =>
        matchesDestinationPcIdentity({
          itemPcName: item.targetPc,
          itemPcId: item.targetPcId,
          activePcName: receivingPc,
          activePcId: resolvedDestinationPcId,
          officePcs,
        }) && !hiddenIds.has(`tr_${item.id}`)
    );
  }, [transfers, receivingPc, resolvedDestinationPcId, officePcs, hiddenIds]);

  const visibleOfficeReturns = useMemo(() => {
    return officeReturns.filter((ret) => !hiddenIds.has(`ret_${ret.id}`));
  }, [officeReturns, hiddenIds]);

  const visiblePcMessages = useMemo(() => {
    return pcMessages.filter((msg) => !hiddenIds.has(`pc_${msg.id}`));
  }, [pcMessages, hiddenIds]);

  // Global counts for sidebar quick filters
  const globalCounts = useMemo(() => {
    let pending = 0;
    let print = 0;
    let urgent = 0;
    for (const item of pcTransfers) {
      if (item.status === 'pending') {
        pending += 1;
        if (item.taskTag === 'Print') print += 1;
        if (isUrgentTransfer(item)) urgent += 1;
      }
    }
    return { all: pcTransfers.length, pending, print, urgent };
  }, [pcTransfers]);

  // Registered staff directory (used by New Chat picker, separate from active conversations)
  const staffDirectory = useMemo<StaffDirectoryEntry[]>(
    () =>
      buildStaffDirectory({
        staffProfiles,
        staffAvatarsByUid: staffAvatars,
      }),
    [staffProfiles, staffAvatars]
  );

  const filteredStaffDirectory = useMemo(() => {
    const q = newChatQuery.trim().toLowerCase();
    if (!q) return staffDirectory;
    return staffDirectory.filter((entry) =>
      `${entry.displayName} ${entry.role} ${entry.disambiguationTag || ''} ${entry.siteDropId}`
        .toLowerCase()
        .includes(q)
    );
  }, [staffDirectory, newChatQuery]);

  // Group authenticated users strictly by persistent Firebase UID (never merging identical names or roles)
  // and keep legacy unauthenticated shared records cleanly separated as read-only threads.
  // Only conversations with actual messages, files, voice notes, or office replies appear here.
  const senderThreads = useMemo<PrivateStaffThread[]>(
    () =>
      buildPrivateStaffThreads({
        staffProfiles,
        transfers: pcTransfers,
        officeReturns: visibleOfficeReturns,
        staffAvatarsByUid: staffAvatars,
        destinationPcId: resolvedDestinationPcId,
      }),
    [staffProfiles, pcTransfers, visibleOfficeReturns, staffAvatars, resolvedDestinationPcId]
  );

  // Close New Chat popover on outside click or Escape, and focus search when opened
  useEffect(() => {
    if (!newChatOpen) return;
    window.setTimeout(() => {
      newChatInputRef.current?.focus();
    }, 0);
    const onPointerDown = (e: PointerEvent) => {
      if (newChatRef.current && !newChatRef.current.contains(e.target as Node)) {
        setNewChatOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setNewChatOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [newChatOpen]);

  // Once a draft conversation gains its first real message/file/reply, promote it cleanly to senderThreads
  useEffect(() => {
    if (!draftChatUid) return;
    const draftKey = `uid:${draftChatUid}`;
    if (senderThreads.some((t) => t.key === draftKey)) {
      setDraftChatUid(null);
    }
  }, [draftChatUid, senderThreads]);

  // Filter sidebar sender list by search query and active quick filter
  const visibleSidebarThreads = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return senderThreads.filter((thread) => {
      if (quickFilter === 'pending' && thread.pendingCount === 0) return false;
      if (
        quickFilter === 'print' &&
        !thread.transfers.some((t) => t.taskTag === 'Print' && t.status === 'pending')
      ) {
        return false;
      }
      if (quickFilter === 'urgent' && thread.urgentPendingCount === 0) return false;
      if (q) {
        const matchesHeader =
          `${thread.displayName} ${thread.senderRole} ${thread.lastPreview}`
            .toLowerCase()
            .includes(q);
        const matchesAnyTransfer = thread.transfers.some((t) =>
          `${t.fileName} ${t.note} ${visibleTask(t.id, t.taskTag)}`.toLowerCase().includes(q)
        );
        if (!matchesHeader && !matchesAnyTransfer) return false;
      }
      return true;
    });
  }, [senderThreads, quickFilter, searchQuery]);

  // Separate verified private UID conversations, temporary pending-verification LAN threads,
  // and legacy shared read-only archived conversations.
  const privateSidebarThreads = useMemo(
    () =>
      visibleSidebarThreads.filter(
        (thread) => !thread.isLegacy && !thread.isPendingVerification
      ),
    [visibleSidebarThreads]
  );
  const pendingVerificationThreads = useMemo(
    () => visibleSidebarThreads.filter((thread) => Boolean(thread.isPendingVerification)),
    [visibleSidebarThreads]
  );
  const archivedSidebarThreads = useMemo(
    () =>
      visibleSidebarThreads.filter(
        (thread) => thread.isLegacy && !thread.isPendingVerification
      ),
    [visibleSidebarThreads]
  );
  // A read receipt follows the incoming transfer across LAN reconciliation.
  // Reading never completes a print job or counts an outgoing office reply.
  const readKey = JSON.stringify(['sitedrop.read.v1', operatorUid, resolvedDestinationPcId || receivingPc]);
  const readIds = useMemo(() => {
    try {
      const ids = JSON.parse(localStorage.getItem(readKey) || '[]');
      return new Set<string>(Array.isArray(ids) ? ids : []);
    } catch { return new Set<string>(); }
  }, [readKey]);
  const [readRevision, setReadRevision] = useState(0);
  const unread = useMemo(() => {
    const counts = new Map<string, number>();
    for (const thread of senderThreads) {
      counts.set(thread.key, thread.transfers.filter(item => !readIds.has(item.id)).length);
    }
    return counts;
  }, [senderThreads, readIds, readRevision]);
  const totalUnread = Array.from(unread.values()).reduce((a, b) => a + b, 0);
  const archivedUnreadTotal = useMemo(
    () => archivedSidebarThreads.reduce((sum, t) => sum + (unread.get(t.key) ?? 0), 0),
    [archivedSidebarThreads, unread]
  );
  const isArchivedSectionOpen =
    archivedExpanded ||
    (searchQuery.trim().length > 0 &&
      privateSidebarThreads.length === 0 &&
      pendingVerificationThreads.length === 0 &&
      archivedSidebarThreads.length > 0);
  const selectedPendingTransferIdsRef = useRef<string[]>([]);

  // Group PC-to-PC messages per peer PC + compute online status & unread counts
  const officePcThreads = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return otherOfficePcs
      .map((peerPc) => {
        const pairKey = buildPcPairKey(myPc, peerPc);
        const threadMsgs = visiblePcMessages.filter((m) => m.pairKey === pairKey);
        const lastMsg = threadMsgs.length > 0 ? threadMsgs[threadMsgs.length - 1] : null;
        const lastMs = lastMsg
          ? lastMsg.createdAt
            ? lastMsg.createdAt.toMillis()
            : Date.now()
          : 0;
        const lastReadMs = pcReadTimestamps[pairKey] ?? 0;

        let unreadCount = 0;
        for (const msg of threadMsgs) {
          if (msg.fromPc === peerPc && msg.toPc === myPc) {
            const msgMs = msg.createdAt ? msg.createdAt.toMillis() : Date.now();
            if (msgMs > lastReadMs) unreadCount += 1;
          }
        }

        const isOnline = filterExactPcPeers(onlinePeers, peerPc, mySessionId).length > 0;
        const isFastLan = Boolean(findCachedOrDiscoveredDesktopLanEndpoint(peerPc, discoveredLanPcs));
        let lastPreview = isFastLan ? 'Fast LAN' : isOnline ? 'Online' : 'Offline';
        if (lastMsg) {
          const prefix = lastMsg.fromPc === myPc ? 'You: ' : '';
          if (isPcVoiceOnlyMessage(lastMsg)) {
            lastPreview = `${prefix}Voice note (${formatVoiceDuration(
              lastMsg.voiceNoteDurationSec ?? 0
            )})`;
          } else if (isPcTextOnlyMessage(lastMsg)) {
            lastPreview = `${prefix}${lastMsg.note}`;
          } else {
            lastPreview = `${prefix}${lastMsg.fileName}`;
          }
        }

        return {
          peerPc,
          pairKey,
          messages: threadMsgs,
          lastMs,
          lastPreview,
          unreadCount,
          isOnline,
          isFastLan,
        };
      })
      .filter((entry) => {
        if (!q) return true;
        if (entry.peerPc.toLowerCase().includes(q)) return true;
        return entry.messages.some((m) =>
          `${m.fileName} ${m.note}`.toLowerCase().includes(q)
        );
      });
  }, [
    otherOfficePcs,
    myPc,
    visiblePcMessages,
    pcReadTimestamps,
    onlinePeers,
    mySessionId,
    searchQuery,
    discoveredLanPcs,
  ]);

  const totalPcUnreadCount = useMemo(() => {
    let total = 0;
    for (const peerPc of otherOfficePcs) {
      const pairKey = buildPcPairKey(myPc, peerPc);
      const lastReadMs = pcReadTimestamps[pairKey] ?? 0;
      for (const msg of visiblePcMessages) {
        if (msg.pairKey === pairKey && msg.fromPc === peerPc && msg.toPc === myPc) {
          const msgMs = msg.createdAt ? msg.createdAt.toMillis() : Date.now();
          if (msgMs > lastReadMs) total += 1;
        }
      }
    }
    return total;
  }, [otherOfficePcs, myPc, visiblePcMessages, pcReadTimestamps]);

  const activePcThread = useMemo(
    () =>
      activePeerPc
        ? officePcThreads.find((t) => t.peerPc === activePeerPc) ?? null
        : null,
    [activePeerPc, officePcThreads]
  );

  // Mark currently opened PC-to-PC chat as read whenever opened or when new incoming messages arrive
  useEffect(() => {
    if (!activePeerPc) return;
    const pairKey = buildPcPairKey(myPc, activePeerPc);
    const threadMsgs = pcMessages.filter((m) => m.pairKey === pairKey);
    const latestMs = threadMsgs.reduce((max, m) => {
      const ms = m.createdAt ? m.createdAt.toMillis() : Date.now();
      return Math.max(max, ms);
    }, Date.now());

    setPcReadTimestamps((prev) => {
      if ((prev[pairKey] ?? 0) >= latestMs) return prev;
      const next = { ...prev, [pairKey]: latestMs };
      savePcReadTimestamps(next);
      return next;
    });
  }, [activePeerPc, myPc, pcMessages]);

  const handleSelectSidebarTab = (nextTab: 'staff' | 'office') => {
    setSidebarTab(nextTab);
    setNewChatOpen(false);
    if (nextTab === 'office') {
      setDraftChatUid(null);
      if (!activePeerPc && otherOfficePcs.length > 0) {
        const unreadFirst = officePcThreads.find((t) => t.unreadCount > 0);
        setSelectedThreadKey(`PC:${unreadFirst?.peerPc ?? otherOfficePcs[0]}`);
      }
    } else {
      if (selectedThreadKey.startsWith('PC:') || !selectedThreadKey) {
        if (privateSidebarThreads.length > 0) {
          setSelectedThreadKey(privateSidebarThreads[0].key);
        } else if (showAllInbox) {
          setSelectedThreadKey('ALL');
        } else {
          setSelectedThreadKey('');
        }
      }
    }
  };

  // Auto-select the active thread within the current sidebar tab.
  // Prioritizes active verified private conversations with real messages; never auto-selects
  // empty staff profiles or archived legacy conversations.
  useEffect(() => {
    if (sidebarTab === 'office') {
      if (activePeerPc) return;
      if (otherOfficePcs.length > 0) {
        setSelectedThreadKey(`PC:${otherOfficePcs[0]}`);
      } else {
        setSelectedThreadKey('');
      }
      return;
    }

    if (showAllInbox && selectedThreadKey === 'ALL') return;
    if (selectedThreadKey && selectedThreadKey !== 'ALL' && !selectedThreadKey.startsWith('PC:')) {
      const existingSelected = senderThreads.find((t) => t.key === selectedThreadKey);
      if (existingSelected) {
        if (existingSelected.isPendingVerification) {
          selectedPendingTransferIdsRef.current = existingSelected.transfers.map((t) => t.id);
        } else {
          selectedPendingTransferIdsRef.current = [];
        }
        return;
      }
      // If a viewed pending-verification thread was just reconciled into a verified private chat,
      // follow its transfer smoothly into the verified `uid:${uid}` conversation.
      if (selectedThreadKey.startsWith('pending:') && selectedPendingTransferIdsRef.current.length > 0) {
        const trackedIds = new Set(selectedPendingTransferIdsRef.current);
        const reconciledThread = senderThreads.find(
          (t) =>
            !t.isLegacy &&
            !t.isPendingVerification &&
            t.transfers.some((tr) => trackedIds.has(tr.id))
        );
        selectedPendingTransferIdsRef.current = [];
        if (reconciledThread) {
          setSelectedThreadKey(reconciledThread.key);
          return;
        }
      }
      if (
        draftChatUid &&
        selectedThreadKey === `uid:${draftChatUid}` &&
        staffDirectory.some((entry) => entry.uid === draftChatUid)
      ) {
        return;
      }
    }
    if (privateSidebarThreads.length > 0) {
      setSelectedThreadKey(privateSidebarThreads[0].key);
    } else if (showAllInbox) {
      setSelectedThreadKey('ALL');
    } else {
      setSelectedThreadKey('');
    }
  }, [
    sidebarTab,
    activePeerPc,
    showAllInbox,
    selectedThreadKey,
    draftChatUid,
    staffDirectory,
    senderThreads,
    privateSidebarThreads,
    otherOfficePcs,
  ]);

  const activeThread = useMemo(() => {
    if (selectedThreadKey === 'ALL' || !selectedThreadKey || selectedThreadKey.startsWith('PC:')) {
      return null;
    }
    const existing = senderThreads.find((t) => t.key === selectedThreadKey);
    if (existing) return existing;
    if (draftChatUid && selectedThreadKey === `uid:${draftChatUid}`) {
      const entry = staffDirectory.find((item) => item.uid === draftChatUid);
      if (entry) return createDraftPrivateThread(entry, resolvedDestinationPcId);
    }
    return null;
  }, [selectedThreadKey, senderThreads, draftChatUid, staffDirectory, resolvedDestinationPcId]);

  // Reset transient quote/delete/popover state when switching sender threads
  useEffect(() => {
    setReplyTarget(null);
    setDeleteDialog(null);
    setReadOnlyInfoOpen(false);
  }, [activeThread?.key]);

  // Close read-only explanation popover on outside click or Escape
  useEffect(() => {
    if (!readOnlyInfoOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (readOnlyInfoRef.current && !readOnlyInfoRef.current.contains(e.target as Node)) {
        setReadOnlyInfoOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setReadOnlyInfoOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [readOnlyInfoOpen]);

  // Resolve exact authenticated recipient UID for the currently selected chat (never falls back to role)
  const privateDestination = useMemo(
    () => resolvePrivateSendDestination(activeThread, selectedThreadKey),
    [activeThread, selectedThreadKey]
  );

  // Items belonging to the currently opened chat (used by Delete Chat)
  const activeChatTransfers = useMemo(() => {
    if (activeThread) return activeThread.transfers;
    if (selectedThreadKey === 'ALL') return pcTransfers;
    return [];
  }, [activeThread, selectedThreadKey, pcTransfers]);

  const activeChatReturns = useMemo(() => {
    if (activeThread) {
      return activeThread.returns;
    }
    if (selectedThreadKey === 'ALL') {
      return visibleOfficeReturns;
    }
    return [];
  }, [activeThread, selectedThreadKey, visibleOfficeReturns]);

  const activeChatItemCount = activeChatTransfers.length + activeChatReturns.length;

  // Build filtered chronological chat feed for the right main pane
  const chatFeed = useMemo<ChatFeedItem[]>(() => {
    if (!activeThread && selectedThreadKey !== 'ALL') {
      return [];
    }

    const q = searchQuery.trim().toLowerCase();
    const baseTransfers = activeThread ? activeThread.transfers : pcTransfers;

    const matchingTransfers = baseTransfers.filter((item) => {
      if (quickFilter === 'pending' && item.status !== 'pending') return false;
      if (quickFilter === 'print' && item.taskTag !== 'Print') return false;
      if (quickFilter === 'urgent' && !isUrgentTransfer(item)) return false;
      if (q) {
        const hay =
          `${item.fileName} ${item.note} ${item.senderName} ${item.senderRole} ${visibleTask(item.id, item.taskTag)} ${item.targetPc}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const entries: ChatFeedItem[] = matchingTransfers.map((item) => ({
      kind: 'transfer',
      id: `tr_${item.id}`,
      createdAtMs: item.createdAt ? item.createdAt.toMillis() : Date.now(),
      item,
    }));

    // Include PC -> Mobile private returns strictly belonging to this recipient UID (or legacy bucket)
    if (quickFilter === 'all') {
      const baseReturns = activeThread ? activeThread.returns : visibleOfficeReturns;
      const matchingReturns = baseReturns.filter((ret) => {
        if (q) {
          const hay =
            `${ret.fileName} ${ret.note} ${ret.recipientName || ''} ${ret.recipientRole} ${ret.fromPc}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
      for (const ret of matchingReturns) {
        entries.push({
          kind: 'return',
          id: `ret_${ret.id}`,
          createdAtMs: ret.createdAt ? ret.createdAt.toMillis() : Date.now(),
          item: ret,
        });
      }
    }

    entries.sort((a, b) => a.createdAtMs - b.createdAtMs);
    return entries;
  }, [activeThread, selectedThreadKey, pcTransfers, visibleOfficeReturns, quickFilter, searchQuery]);

  useEffect(() => {
    if (sidebarTab !== 'staff' || !operatorUid || !chatFeed.length) return;
    const markOpenFeed = () => {
      if (document.hidden || !document.hasFocus()) return;
      const previousSize = readIds.size;
      for (const entry of chatFeed) {
        if (entry.kind === 'transfer') readIds.add(entry.item.id);
      }
      if (previousSize === readIds.size) return;
      try { localStorage.setItem(readKey, JSON.stringify(Array.from(readIds).slice(-20000))); }
      catch { /* Retain session reads if storage is unavailable. */ }
      setReadRevision(n => n + 1);
    };
    const frame = requestAnimationFrame(markOpenFeed);
    window.addEventListener('focus', markOpenFeed);
    document.addEventListener('visibilitychange', markOpenFeed);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('focus', markOpenFeed);
      document.removeEventListener('visibilitychange', markOpenFeed);
    };
  }, [sidebarTab, operatorUid, readIds, readKey, chatFeed]);

  // Keep latest pending transfer handy for 1-click quick reply chips even when replyTarget isn't explicitly clicked
  const latestPendingInView = useMemo<FileTransfer | null>(() => {
    const source = activeThread ? activeThread.transfers : selectedThreadKey === 'ALL' ? pcTransfers : [];
    let latest: FileTransfer | null = null;
    let latestMs = -1;
    for (const item of source) {
      if (item.status !== 'pending') continue;
      const ms = item.createdAt ? item.createdAt.toMillis() : Date.now();
      if (ms >= latestMs) {
        latest = item;
        latestMs = ms;
      }
    }
    return latest;
  }, [activeThread, selectedThreadKey, pcTransfers]);

  // Clear Staff multi-select when switching threads
  useEffect(() => {
    setSelectionMode(false);
    setSelectedForwardIds(new Set());
    setMessageMenu(null);
  }, [selectedThreadKey]);

  useEffect(() => {
    if (!forwardToast) return;
    const t = window.setTimeout(() => setForwardToast(null), 3_500);
    return () => window.clearTimeout(t);
  }, [forwardToast]);

  const chatEntryToForwardable = useCallback((entry: ChatFeedItem): ForwardableMessage => {
    if (entry.kind === 'return') {
      return officeReturnToForwardable(entry.item);
    }
    return transferToForwardable(entry.item);
  }, []);

  const handleToggleSelectChatEntry = useCallback((entryId: string) => {
    setSelectedForwardIds((prev) => {
      const next = new Set(prev);
      if (next.has(entryId)) {
        next.delete(entryId);
      } else {
        next.add(entryId);
      }
      if (next.size === 0) {
        setSelectionMode(false);
      }
      return next;
    });
  }, []);

  const handleCancelForwardSelection = useCallback(() => {
    setSelectionMode(false);
    setSelectedForwardIds(new Set());
  }, []);

  const handleForwardSelectedStaffEntries = useCallback(() => {
    if (selectedForwardIds.size === 0) return;
    const ordered: ForwardableMessage[] = [];
    for (const entry of chatFeed) {
      if (!selectedForwardIds.has(entry.id)) continue;
      ordered.push(chatEntryToForwardable(entry));
    }
    if (ordered.length === 0) return;
    setForwardModalMessages(ordered);
  }, [chatEntryToForwardable, chatFeed, selectedForwardIds]);

  const forwardRecipients = useMemo(() => {
    const fastLanPcNames = new Set(
      discoveredLanPcs.map((pc) => pc.pcName.trim().toLowerCase())
    );
    return buildForwardRecipients({
      allowStaffRecipients: true,
      staffProfiles,
      staffAvatarsByUid: staffAvatars,
      officePcs,
      excludePcName: myPc,
      onlinePeers,
      fastLanPcNames,
      mySessionId,
    });
  }, [discoveredLanPcs, staffProfiles, staffAvatars, officePcs, myPc, onlinePeers, mySessionId]);

  const forwardActor = useMemo<ForwardActorContext>(
    () => ({
      mode: 'desktop',
      senderUid: auth.currentUser?.uid || '',
      isOperator: true,
      fromPc: myPc,
      officePcs,
      discoveredDesktopLanPcs: discoveredLanPcs,
      onlinePeers,
      mySessionId,
      onLocalPcWifiMessageSent,
    }),
    [myPc, officePcs, discoveredLanPcs, onlinePeers, mySessionId, onLocalPcWifiMessageSent]
  );

  const handleToggle = useCallback(
    async (item: FileTransfer) => {
      setBusyId(item.id);
      setActionError(null);
      try {
        await onToggleStatus(item);
      } catch (err) {
        setActionError(getFriendlyErrorMessage(err));
      } finally {
        setBusyId(null);
      }
    },
    [onToggleStatus]
  );

  const handleOpenMessageContextMenu = useCallback(
    (entry: ChatFeedItem, anchor: MessageContextMenuAnchor) => {
      setMessageMenu({ entry, anchor });
    },
    []
  );

  const handleRequestDeleteMessage = useCallback((entry: ChatFeedItem) => {
    setDeleteDialog({ mode: 'message', entry });
  }, []);

  const handleReplyToTransfer = useCallback((item: FileTransfer) => {
    setReplyTarget(item);
    composerInputRef.current?.focus();
  }, []);

  const handleSelectThreadKey = useCallback((key: string) => {
    setDraftChatUid(null);
    setSelectedThreadKey(key);
  }, []);

  const handleStartNewChat = useCallback(
    (entry: StaffDirectoryEntry) => {
      setNewChatOpen(false);
      setNewChatQuery('');
      setSidebarTab('staff');
      const existing = senderThreads.some((t) => t.key === entry.key);
      setDraftChatUid(existing ? null : entry.uid);
      setSelectedThreadKey(entry.key);
      window.setTimeout(() => {
        composerInputRef.current?.focus();
      }, 0);
    },
    [senderThreads]
  );

  const handleConfirmDelete = () => {
    if (!deleteDialog) return;
    setActionError(null);

    if (deleteDialog.mode === 'message') {
      const entry = deleteDialog.entry;
      setDeleteDialog(null);
      if (entry.kind === 'transfer' && replyTarget?.id === entry.item.id) {
        setReplyTarget(null);
      }
      setDeletingIds((prev) => {
        const next = new Set(prev);
        next.add(entry.id);
        return next;
      });
      window.setTimeout(() => {
        setDeletingIds((prev) => {
          const next = new Set(prev);
          next.delete(entry.id);
          return next;
        });
        void onDeleteStaffItems({
          transfers: entry.kind === 'transfer' ? [entry.item] : [],
          returns: entry.kind === 'return' ? [entry.item] : [],
        }).catch((err) => {
          setActionError(getFriendlyErrorMessage(err));
        });
      }, 190);
      return;
    }

    // Permanently clear active chat from Firestore + Supabase Cloud + local state/localStorage
    const transfersToDelete = activeChatTransfers.slice();
    const returnsToDelete = activeChatReturns.slice();
    const idsToAnimate = [
      ...transfersToDelete.map((t) => `tr_${t.id}`),
      ...returnsToDelete.map((r) => `ret_${r.id}`),
    ];
    const clearScope: Omit<
      ClearStaffChatScope,
      'maybeTruncatedTransfers' | 'maybeTruncatedReturns'
    > = {
      receivingPc,
      threadKey: activeThread ? activeThread.key : 'ALL',
      recipientUid: activeThread?.recipientUid,
      isLegacyThread: activeThread?.isLegacy,
      senderRole: activeThread?.senderRole,
    };

    setReplyTarget(null);
    setDeleteDialog(null);
    if (idsToAnimate.length === 0) return;

    setDeletingIds((prev) => {
      const next = new Set(prev);
      for (const id of idsToAnimate) next.add(id);
      return next;
    });
    window.setTimeout(() => {
      setDeletingIds((prev) => {
        const next = new Set(prev);
        for (const id of idsToAnimate) next.delete(id);
        return next;
      });
      void onDeleteStaffItems({
        transfers: transfersToDelete,
        returns: returnsToDelete,
        clearScope,
      }).catch((err) => {
        setActionError(getFriendlyErrorMessage(err));
      });
    }, 190);
  };

  const handleCopyText = useCallback(async (item: FileTransfer) => {
    const textToCopy = item.note.trim() || item.fileName;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(textToCopy);
      } else {
        const ta = document.createElement('textarea');
        ta.value = textToCopy;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      setCopiedId(item.id);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedId((cur) => (cur === item.id ? null : cur));
      }, 2_000);
    } catch (err) {
      setActionError(getFriendlyErrorMessage(err));
    }
  }, []);

  const copyingImageIdRef = useRef<string | null>(null);
  copyingImageIdRef.current = copyingImageId;

  const handleCopyTransferImage = useCallback(async (item: FileTransfer) => {
    if (copyingImageIdRef.current === item.id) return;
    setActionError(null);
    setCopyingImageId(item.id);
    try {
      await copyLoadedImageToClipboard(() => downloadTransferBlob(item));
      setCopiedId(item.id);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedId((cur) => (cur === item.id ? null : cur));
      }, 1_500);
    } catch (err) {
      setActionError(getFriendlyErrorMessage(err));
    } finally {
      setCopyingImageId((cur) => (cur === item.id ? null : cur));
    }
  }, []);

  const handleCopyReturnImage = useCallback(async (ret: OfficeReturn) => {
    if (copyingImageIdRef.current === ret.id) return;
    setActionError(null);
    setCopyingImageId(ret.id);
    try {
      await copyLoadedImageToClipboard(() => downloadOfficeReturnBlob(ret));
      setCopiedId(ret.id);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedId((cur) => (cur === ret.id ? null : cur));
      }, 1_500);
    } catch (err) {
      setActionError(getFriendlyErrorMessage(err));
    } finally {
      setCopyingImageId((cur) => (cur === ret.id ? null : cur));
    }
  }, []);

  const handleCopyFileLink = useCallback(
    async (id: string, fileUrl?: string, note?: string, fileName?: string) => {
      setActionError(null);
      const payload = fileUrl?.trim() || note?.trim() || fileName?.trim() || '';
      if (!payload) return;
      try {
        await copyTextToClipboard(payload);
        setCopiedId(id);
        if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = window.setTimeout(() => {
          setCopiedId((cur) => (cur === id ? null : cur));
        }, 1_500);
      } catch (err) {
        setActionError(getFriendlyErrorMessage(err));
      }
    },
    []
  );

  const handleDirectPrint = useCallback(async (item: FileTransfer) => {
    setActionError(null);
    setPrintingId(item.id);
    try {
      await printTransferDirectly(item);
    } catch (err) {
      setActionError(getFriendlyErrorMessage(err));
    } finally {
      setPrintingId((cur) => (cur === item.id ? null : cur));
    }
  }, []);

  const handleDirectDownload = useCallback(async (item: FileTransfer) => {
    setActionError(null);
    setDownloadingId(item.id);
    try {
      await downloadTransferDirectly(item);
    } catch (err) {
      setActionError(getFriendlyErrorMessage(err));
    } finally {
      setDownloadingId((cur) => (cur === item.id ? null : cur));
    }
  }, []);

  const handleOpenAutoSaveFolder = useCallback(async (savedPath?: string) => {
    setActionError(null);
    try {
      await openDesktopSavedFileOrFolder(savedPath);
    } catch (err) {
      setActionError(getFriendlyErrorMessage(err));
    }
  }, []);

  // Draft key scoped strictly to the selected authenticated UID thread so switching chats never mixes attachments.
  const staffDraftKey = activeThread ? activeThread.key : selectedThreadKey || 'NONE';
  const activeStaffDraft = staffDrafts[staffDraftKey] ?? createEmptyScopedDraft();
  const composerText = activeStaffDraft.note;
  const queuedStaffItems = activeStaffDraft.items;
  const composerSending = staffSendingKeys.has(staffDraftKey);

  const handleQuickChipClick = async (label: string, markDone: boolean) => {
    const target = replyTarget ?? latestPendingInView;
    if (!target) return;
    const targetKey = staffDraftKey;
    setActionError(null);
    setStaffDraftSending(targetKey, true);
    try {
      await onSendReply(target, label, markDone);
      setReplyTarget(null);
    } catch (err) {
      setActionError(getFriendlyErrorMessage(err));
    } finally {
      setStaffDraftSending(targetKey, false);
    }
  };

  const handleEnqueueStaffFiles = useCallback(
    async (incomingFiles: File[], preRejected: RejectedFileEntry[] = []) => {
      if (composerSending) return;
      if (!privateDestination.canSend || !privateDestination.recipientUid) {
        setActionError(
          privateDestination.blockedReason ||
            'Select a specific person from the sidebar before attaching files.'
        );
        return;
      }
      const targetKey = staffDraftKey;
      setActionError(null);

      const currentItems = staffDraftsRef.current[targetKey]?.items ?? [];
      const result = await enqueueDesktopFiles(currentItems, incomingFiles, {
        allowAnyDesktopFile: true,
        maxBytes: BLUEPRINT_LIMITS.WIFI_FILE_SIZE_MAX_BYTES,
        preRejected,
      });

      if (result.added.length > 0) {
        setReplyTarget(null);
        updateStaffDraft(targetKey, (prev) => ({
          ...prev,
          items: [...prev.items, ...result.added],
        }));
      }
      if (result.errorMessage) {
        setActionError(result.errorMessage);
      }
    },
    [
      composerSending,
      privateDestination.blockedReason,
      privateDestination.canSend,
      privateDestination.recipientUid,
      staffDraftKey,
      updateStaffDraft,
    ]
  );

  const handleComposerFilePick = (e: ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(e.target.files || []);
    e.target.value = '';
    if (picked.length === 0) return;
    void handleEnqueueStaffFiles(picked);
  };

  const runStaffBatchSend = useCallback(
    async (onlyItemIds?: ReadonlySet<string>) => {
      if (composerSending) return;
      if (!privateDestination.canSend || !privateDestination.recipientUid) {
        setActionError(
          privateDestination.blockedReason ||
            'Select a specific person from the sidebar to send privately.'
        );
        return;
      }

      const targetKey = staffDraftKey;
      const destinationSnapshot = {
        recipientUid: privateDestination.recipientUid,
        recipientName: privateDestination.recipientName,
        recipientRole: privateDestination.recipientRole,
      };
      const fromPc = receivingPc;
      const snapshotDraft = staffDraftsRef.current[targetKey] ?? createEmptyScopedDraft();
      const snapshotItems = snapshotDraft.items.slice();
      if (snapshotItems.length === 0) return;

      const snapshotNote = snapshotDraft.note;
      const snapshotNoteDelivered = snapshotDraft.noteDelivered;

      const controller = new AbortController();
      staffAbortControllersRef.current.set(targetKey, controller);
      setStaffDraftSending(targetKey, true);
      setActionError(null);

      try {
        const summary = await runDesktopSendBatch({
          destination: destinationSnapshot,
          items: snapshotItems,
          note: snapshotNote,
          noteAlreadyDelivered: snapshotNoteDelivered,
          onlyItemIds,
          signal: controller.signal,
          sendOne: ({ item, destination, note, signal, onProgress }) =>
            sendOfficeReturnFile(
              {
                file: item.file,
                fromPc,
                recipientUid: destination.recipientUid,
                recipientName: destination.recipientName,
                recipientRole: destination.recipientRole,
                note,
                signal,
              },
              onProgress
            ),
          onItemStatus: (itemId, patch) => {
            updateStaffDraft(targetKey, (prev) => ({
              ...prev,
              items: prev.items.map((entry) =>
                entry.id === itemId ? { ...entry, ...patch } : entry
              ),
            }));
          },
        });

        const confirmedSet = new Set(summary.confirmedIds);
        updateStaffDraft(targetKey, (prev) => {
          const remaining = prev.items.filter((entry) => !confirmedSet.has(entry.id));
          if (remaining.length === 0) {
            return {
              items: [],
              note: '',
              noteDelivered: false,
            };
          }
          return {
            items: remaining,
            note: summary.noteDelivered ? '' : prev.note,
            noteDelivered: summary.noteDelivered,
          };
        });

        if (summary.firstError && !summary.canceled) {
          setActionError(summary.firstError);
        }
      } catch (err) {
        setActionError(getFriendlyErrorMessage(err));
      } finally {
        if (staffAbortControllersRef.current.get(targetKey) === controller) {
          staffAbortControllersRef.current.delete(targetKey);
        }
        setStaffDraftSending(targetKey, false);
      }
    },
    [
      composerSending,
      privateDestination.blockedReason,
      privateDestination.canSend,
      privateDestination.recipientName,
      privateDestination.recipientRole,
      privateDestination.recipientUid,
      receivingPc,
      setStaffDraftSending,
      staffDraftKey,
      updateStaffDraft,
    ]
  );

  const handleCancelStaffSending = useCallback(() => {
    staffAbortControllersRef.current.get(staffDraftKey)?.abort();
  }, [staffDraftKey]);

  const handleRemoveStaffItem = useCallback(
    (itemId: string) => {
      if (composerSending) return;
      updateStaffDraft(staffDraftKey, (prev) => {
        const nextItems = prev.items.filter((entry) => entry.id !== itemId);
        return {
          ...prev,
          items: nextItems,
          noteDelivered: nextItems.length === 0 ? false : prev.noteDelivered,
        };
      });
    },
    [composerSending, staffDraftKey, updateStaffDraft]
  );

  const handleClearStaffQueue = useCallback(() => {
    if (composerSending) return;
    updateStaffDraft(staffDraftKey, (prev) => ({
      ...prev,
      items: [],
      noteDelivered: false,
    }));
  }, [composerSending, staffDraftKey, updateStaffDraft]);

  const handleRetryFailedStaff = useCallback(() => {
    const failedIds = new Set(
      queuedStaffItems.filter((item) => item.status === 'failed').map((item) => item.id)
    );
    if (failedIds.size === 0) return;
    void runStaffBatchSend(failedIds);
  }, [queuedStaffItems, runStaffBatchSend]);

  const handleRetrySingleStaffItem = useCallback(
    (itemId: string) => {
      void runStaffBatchSend(new Set([itemId]));
    },
    [runStaffBatchSend]
  );

  const handleComposerSubmit = async (e?: FormEvent) => {
    e?.preventDefault();
    const trimmed = composerText.trim();
    if (composerSending || (!trimmed && queuedStaffItems.length === 0)) return;

    if (queuedStaffItems.length > 0) {
      await runStaffBatchSend();
      return;
    }

    const targetKey = staffDraftKey;
    setActionError(null);

    if (replyTarget) {
      setStaffDraftSending(targetKey, true);
      try {
        await onSendReply(replyTarget, trimmed, false);
        setReplyTarget(null);
        updateStaffDraft(targetKey, (prev) => ({ ...prev, note: '' }));
      } catch (err) {
        setActionError(getFriendlyErrorMessage(err));
      } finally {
        setStaffDraftSending(targetKey, false);
      }
      return;
    }

    if (!privateDestination.canSend || !privateDestination.recipientUid) {
      setActionError(
        privateDestination.blockedReason ||
          'Select a specific person from the sidebar to send privately.'
      );
      return;
    }

    const destinationSnapshot = {
      recipientUid: privateDestination.recipientUid,
      recipientName: privateDestination.recipientName,
      recipientRole: privateDestination.recipientRole,
    };

    setStaffDraftSending(targetKey, true);
    try {
      await sendOfficeReturnTextMessage({
        fromPc: receivingPc,
        recipientUid: destinationSnapshot.recipientUid,
        recipientName: destinationSnapshot.recipientName,
        recipientRole: destinationSnapshot.recipientRole,
        note: trimmed,
      });
      updateStaffDraft(targetKey, (prev) => ({ ...prev, note: '' }));
    } catch (err) {
      setActionError(getFriendlyErrorMessage(err));
    } finally {
      setStaffDraftSending(targetKey, false);
    }
  };

  const handleAutoSendOfficeVoice = useCallback(
    async (voiceNote: VoiceNoteAttachment) => {
      if (composerSending) return;
      if (!privateDestination.canSend || !privateDestination.recipientUid) {
        setActionError(
          privateDestination.blockedReason ||
            'Select a specific person from the sidebar to send privately.'
        );
        return;
      }

      const targetKey = staffDraftKey;
      const destinationSnapshot = {
        recipientUid: privateDestination.recipientUid,
        recipientName: privateDestination.recipientName,
        recipientRole: privateDestination.recipientRole,
      };
      setActionError(null);
      setStaffDraftSending(targetKey, true);
      try {
        await sendOfficeReturnVoiceNote({
          fromPc: receivingPc,
          recipientUid: destinationSnapshot.recipientUid,
          recipientName: destinationSnapshot.recipientName,
          recipientRole: destinationSnapshot.recipientRole,
          voiceNote,
        });
      } catch (err) {
        setActionError(getFriendlyErrorMessage(err));
      } finally {
        setStaffDraftSending(targetKey, false);
      }
    },
    [
      composerSending,
      privateDestination.blockedReason,
      privateDestination.canSend,
      privateDestination.recipientName,
      privateDestination.recipientRole,
      privateDestination.recipientUid,
      receivingPc,
      setStaffDraftSending,
      staffDraftKey,
    ]
  );

  const {
    voiceSupported: officeVoiceSupported,
    isRecording: officeRecording,
    isLocked: officeRecordingLocked,
    recordingSec: officeRecordingSec,
    dragLeftPx: officeDragLeftPx,
    dragUpPx: officeDragUpPx,
    hintText: officeVoiceHint,
    cancelLockedRecording: cancelOfficeLockedRecording,
    sendLockedRecording: sendOfficeLockedRecording,
    micButtonHandlers: officeMicHandlers,
  } = useHoldToRecordVoice({
    disabled: composerSending || !privateDestination.canSend,
    onSendVoiceNote: handleAutoSendOfficeVoice,
    onError: setActionError,
  });

  const allLatestPreview = pcTransfers[0]
    ? getPrivatePreviewSummary(pcTransfers[0])
    : 'No files received yet';
  const allLatestTime = pcTransfers[0]?.createdAt
    ? formatRelativeTime(pcTransfers[0].createdAt.toDate()).clock
    : '';

  const effectiveReplyTarget = replyTarget ?? latestPendingInView;

  return (
    <div className="h-screen w-full flex overflow-hidden bg-[#F8FAFC]">
      {/* ================================================================= */}
      {/* LEFT SIDEBAR (Clean Compact Desktop Messenger Sidebar)            */}
      {/* ================================================================= */}
      <aside className="w-[292px] xl:w-[312px] shrink-0 bg-white border-r border-slate-200/80 flex flex-col">
        {/* Sidebar Header: Brand + Simplified Icon Controls + Search + Tabs */}
        <div className="px-3 py-2.5 border-b border-slate-200/70 space-y-2 shrink-0">
          <div className="pwa-titlebar-drag flex items-center justify-between gap-2 min-h-[32px]">
            <div className="flex items-center gap-2 shrink-0">
              <img
                src="./icon.svg"
                alt="SiteDrop"
                width={26}
                height={26}
                draggable={false}
                className="w-[26px] h-[26px] rounded-lg shrink-0 select-none"
              />
              <h1 className="font-display text-[15px] font-bold tracking-[-0.02em] text-[#0F172A] leading-none whitespace-nowrap antialiased">
                SiteDrop
              </h1>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              {/* Simplified Compact Auto-Save Toggle Icon */}
              <button
                type="button"
                onClick={onToggleAutoSave}
                aria-pressed={autoSaveActive}
                aria-label={
                  autoSaveActive
                    ? `Auto-Save active (${autoSaveFolderName || 'selected folder'})`
                    : 'Enable Auto-Save folder'
                }
                title={
                  isDesktopAutoSaveAvailable()
                    ? autoSaveActive
                      ? `Auto-Save ON: ${autoSaveFolderName || 'selected folder'} (click to change)`
                      : 'Auto-Save OFF: Click to choose folder'
                    : autoSaveActive
                      ? `Auto-Save ON: ${autoSaveFolderName || 'SiteDrop'} (click to turn off)`
                      : 'Auto-Save OFF: Click to choose Downloads folder'
                }
                className={`w-8 h-8 rounded-lg flex items-center justify-center transition-colors duration-150 shrink-0 cursor-pointer ${
                  autoSaveActive
                    ? 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                    : 'text-slate-500 hover:text-[#0F172A] hover:bg-slate-100'
                }`}
              >
                {autoSaveActive ? (
                  <FolderCheck className="w-4 h-4 shrink-0" />
                ) : (
                  <FolderDown className="w-4 h-4 shrink-0" />
                )}
              </button>

              <button
                type="button"
                onClick={onToggleAlerts}
                aria-pressed={alertsEnabled}
                aria-label={
                  alertsEnabled && notificationPermission === 'default'
                    ? 'Enable desktop popup notifications'
                    : alertsEnabled
                      ? 'Mute sound and desktop alerts'
                      : 'Enable sound and desktop alerts'
                }
                title={
                  alertsEnabled
                    ? notificationPermission === 'default'
                      ? 'Sound ON · Click to allow desktop popups'
                      : notificationPermission === 'denied'
                        ? 'Sound ON · Desktop popups blocked (click to mute)'
                        : 'Alerts ON (click to mute)'
                    : 'Alerts OFF (click to enable)'
                }
                className={`relative w-8 h-8 rounded-lg flex items-center justify-center transition-colors duration-150 shrink-0 cursor-pointer ${
                  alertsEnabled
                    ? 'bg-orange-50 text-[#F97316] hover:bg-orange-100'
                    : 'text-slate-400 hover:text-[#0F172A] hover:bg-slate-100'
                }`}
              >
                {alertsEnabled ? <Bell className="w-4 h-4" /> : <BellOff className="w-4 h-4" />}
                {alertsEnabled && notificationPermission === 'default' && (
                  <span
                    aria-hidden="true"
                    className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-[#F97316]"
                  />
                )}
              </button>

              <PWAInstallButton />

              {isVerifiedAdmin && (
                <button
                  type="button"
                  onClick={() => setUserManagementOpen(true)}
                  aria-label="User Management"
                  title={
                    pendingPcRequestCount > 0
                      ? `User Management (${pendingPcRequestCount} pending)`
                      : 'User Management'
                  }
                  className="relative w-8 h-8 rounded-lg text-slate-600 hover:text-[#0F172A] hover:bg-slate-100 flex items-center justify-center shrink-0 transition-colors duration-150 cursor-pointer"
                >
                  <Users className="w-4 h-4" />
                  {pendingPcRequestCount > 0 && (
                    <span className="absolute -top-0.5 -right-0.5 min-w-[15px] h-[15px] px-1 rounded-full bg-[#F97316] text-[9.5px] font-bold text-white flex items-center justify-center tabular-nums ring-2 ring-white">
                      {pendingPcRequestCount > 9 ? '9+' : pendingPcRequestCount}
                    </span>
                  )}
                </button>
              )}

              <button
                type="button"
                onClick={() => setAccountSettingsOpen(true)}
                aria-label="Account settings"
                title="Account Settings"
                className="w-8 h-8 rounded-lg text-slate-500 hover:text-[#0F172A] hover:bg-slate-100 flex items-center justify-center shrink-0 transition-colors duration-150 cursor-pointer"
              >
                <UserCircle className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={() => setLogoutConfirmOpen(true)}
                aria-label="Log out"
                title="Log out"
                className="w-8 h-8 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 flex items-center justify-center shrink-0 transition-colors duration-150 cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {showNotificationsBlockedHint && (
            <div
              role="status"
              className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-amber-50 border border-amber-200/80 text-[11px] text-amber-900"
            >
              <span className="truncate">
                Popups blocked — allow notifications in browser settings.
              </span>
              <button
                type="button"
                onClick={onDismissNotificationsBlockedHint}
                aria-label="Dismiss notification hint"
                className="text-amber-600 hover:text-amber-950 shrink-0 cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          )}

          {/* Row 2: Compact PC Identity Selector + Search + All Inbox Toggle */}
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <div className="relative shrink-0">
              <button
                type="button"
                onClick={() => setPcSelectorOpen((v) => !v)}
                aria-expanded={pcSelectorOpen}
                aria-haspopup="menu"
                aria-label={`This PC: ${myPc}`}
                title="This Office PC"
                className="relative z-40 inline-flex items-center gap-1.5 h-8 px-2 bg-[#F8FAFC] hover:bg-slate-100 border border-slate-200/80 rounded-lg text-xs font-semibold text-[#0F172A] transition-colors duration-150 cursor-pointer"
              >
                <Monitor className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                <span className="max-w-[84px] truncate">{myPc}</span>
                <ChevronDown
                  className={`w-3.5 h-3.5 text-slate-400 shrink-0 transition-transform duration-150 ${
                    pcSelectorOpen ? 'rotate-180' : ''
                  }`}
                />
              </button>

              {pcSelectorMounted && (
                <>
                  <div
                    aria-hidden="true"
                    onClick={() => setPcSelectorOpen(false)}
                    className={`fixed inset-0 z-30 bg-transparent ${
                      pcSelectorClosing ? 'animate-backdrop-out' : 'animate-backdrop-in'
                    }`}
                  />
                  <div
                    role="menu"
                    aria-label="Select this PC identity"
                    className={`absolute left-0 top-full mt-1.5 w-48 bg-white border border-slate-200/90 rounded-2xl shadow-lg p-1.5 z-40 origin-top-left space-y-0.5 ${
                      pcSelectorClosing ? 'animate-dropdown-left-out' : 'animate-dropdown-left-in'
                    }`}
                  >
                    {!allPcNames.includes(myPc) && (
                      <button
                        type="button"
                        role="menuitemradio"
                        aria-checked={true}
                        onClick={() => {
                          onSelectMyPc(myPc);
                          setPcSelectorOpen(false);
                        }}
                        className="w-full px-2.5 py-2 rounded-xl text-left text-xs flex items-center gap-2 bg-slate-100 text-[#0F172A] font-semibold cursor-pointer"
                      >
                        <Monitor className="w-3.5 h-3.5 text-[#0F172A] shrink-0" />
                        <span className="truncate flex-1">{myPc}</span>
                        <Check className="w-3.5 h-3.5 text-[#F97316] shrink-0" />
                      </button>
                    )}
                    {officePcs.map((pc) => {
                      const active = myPc === pc.name;
                      return (
                        <button
                          key={pc.id}
                          type="button"
                          role="menuitemradio"
                          aria-checked={active}
                          onClick={() => {
                            onSelectMyPc(pc.name);
                            setPcSelectorOpen(false);
                          }}
                          className={`w-full px-2.5 py-2 rounded-xl text-left text-xs flex items-center gap-2 transition-colors duration-150 cursor-pointer ${
                            active
                              ? 'bg-slate-100 text-[#0F172A] font-semibold'
                              : 'text-slate-700 hover:bg-slate-50 font-medium'
                          }`}
                        >
                          <Monitor
                            className={`w-3.5 h-3.5 shrink-0 ${
                              active ? 'text-[#0F172A]' : 'text-slate-400'
                            }`}
                          />
                          <span className="truncate flex-1">{pc.name}</span>
                          {active && <Check className="w-3.5 h-3.5 text-[#F97316] shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
            </div>

            <div className="relative order-last w-full min-w-0">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search"
                aria-label="Search chats or files"
                className="w-full h-9 pl-8 pr-3 bg-[#F8FAFC] border border-slate-200/80 rounded-lg text-xs text-[#0F172A] placeholder:text-slate-400 focus:bg-white focus:outline-none focus:border-[#0F172A] transition-colors"
              />
            </div>

            {sidebarTab === 'staff' && (
              <div ref={newChatRef} className="relative flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setNewChatOpen((prev) => !prev);
                    setNewChatQuery('');
                  }}
                  aria-expanded={newChatOpen}
                  aria-haspopup="dialog"
                  aria-label="New chat"
                  title="New chat"
                  className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 transition-colors duration-150 cursor-pointer ${
                    newChatOpen
                      ? 'bg-[#F97316] text-white'
                      : 'text-slate-500 hover:text-[#0F172A] hover:bg-slate-100'
                  }`}
                >
                  <SquarePen className="w-3.5 h-3.5" />
                </button>

                <button
                  type="button"
                  onClick={() => setShowAllInbox((prev) => !prev)}
                  aria-pressed={showAllInbox}
                  aria-label={showAllInbox ? 'Hide All Inbox' : 'Show All Inbox'}
                  title={showAllInbox ? 'Hide All Inbox' : 'Show All Inbox'}
                  className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 transition-colors duration-150 cursor-pointer ${
                    showAllInbox
                      ? 'bg-[#0F172A] text-white'
                      : 'text-slate-400 hover:text-[#0F172A] hover:bg-slate-100'
                  }`}
                >
                  <Inbox className="w-3.5 h-3.5" />
                </button>

                {newChatOpen && (
                  <div
                    role="dialog"
                    aria-label="Start new chat"
                    className="absolute right-0 top-full mt-1.5 w-64 bg-white border border-slate-200 rounded-xl shadow-lg z-40 overflow-hidden animate-pop-up"
                  >
                    <div className="p-2 border-b border-slate-100 space-y-1.5">
                      <div className="flex items-center justify-between px-1">
                        <span className="text-xs font-semibold text-[#0F172A]">New Chat</span>
                        <button
                          type="button"
                          onClick={() => setNewChatOpen(false)}
                          aria-label="Close new chat"
                          className="w-6 h-6 rounded-md text-slate-400 hover:text-[#0F172A] hover:bg-slate-100 flex items-center justify-center cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      <div className="relative">
                        <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          ref={newChatInputRef}
                          type="search"
                          value={newChatQuery}
                          onChange={(e) => setNewChatQuery(e.target.value)}
                          placeholder="Search staff"
                          aria-label="Search registered users"
                          className="w-full h-8 pl-8 pr-2 bg-[#F8FAFC] border border-slate-200/80 rounded-lg text-xs text-[#0F172A] placeholder:text-slate-400 focus:bg-white focus:outline-none focus:border-[#0F172A]"
                        />
                      </div>
                    </div>

                    <div className="max-h-64 overflow-y-auto p-1">
                      {filteredStaffDirectory.length === 0 ? (
                        <p className="px-3 py-4 text-center text-xs text-slate-400">
                          {staffDirectory.length === 0
                            ? 'No registered users yet'
                            : 'No matching users'}
                        </p>
                      ) : (
                        filteredStaffDirectory.map((entry) => {
                          const hasExistingChat = senderThreads.some((t) => t.key === entry.key);
                          return (
                            <button
                              key={entry.uid}
                              type="button"
                              onClick={() => handleStartNewChat(entry)}
                              className="w-full px-2 py-1.5 rounded-lg flex items-center gap-2.5 text-left hover:bg-slate-50 transition-colors duration-150 cursor-pointer"
                            >
                              <UserAvatar
                                name={entry.displayName}
                                role={entry.role}
                                avatarUrl={entry.avatar}
                                size="sm"
                              />
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <span className="text-xs font-semibold text-[#0F172A] truncate">
                                    {entry.displayName}
                                  </span>
                                  {entry.disambiguationTag && (
                                    <span className="text-[10px] font-mono text-slate-500 bg-slate-100 px-1 rounded shrink-0">
                                      {entry.disambiguationTag}
                                    </span>
                                  )}
                                </div>
                                {hasExistingChat && (
                                  <span className="text-[10.5px] text-slate-400">Active chat</span>
                                )}
                              </div>
                            </button>
                          );
                        })
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* 2-Tab Switcher: Staff | Office PCs */}
          <div
            role="tablist"
            aria-label="Chat sections"
            className="grid grid-cols-2 gap-1 p-0.5 bg-slate-100 rounded-xl"
          >
            <button
              type="button"
              role="tab"
              aria-selected={sidebarTab === 'staff'}
              onClick={() => handleSelectSidebarTab('staff')}
              className={`h-7 px-2.5 rounded-[10px] text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors duration-150 cursor-pointer ${
                sidebarTab === 'staff'
                  ? 'bg-white text-[#0F172A] shadow-2xs'
                  : 'text-slate-500 hover:text-[#0F172A]'
              }`}
            >
              <span>Staff</span>
              {totalUnread > 0 && (
                <span
                  className={`min-w-[16px] h-[16px] px-1 rounded-full text-[10px] font-bold font-mono tabular-nums inline-flex items-center justify-center shrink-0 ${
                    globalCounts.urgent > 0
                      ? 'bg-red-600 text-white'
                      : sidebarTab === 'staff'
                        ? 'bg-[#0F172A] text-white'
                        : 'bg-slate-300 text-slate-800'
                  }`}
                >
                  {totalUnread}
                </span>
              )}
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={sidebarTab === 'office'}
              onClick={() => handleSelectSidebarTab('office')}
              className={`h-7 px-2.5 rounded-[10px] text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors duration-150 cursor-pointer ${
                sidebarTab === 'office'
                  ? 'bg-white text-[#0F172A] shadow-2xs'
                  : 'text-slate-500 hover:text-[#0F172A]'
              }`}
            >
              <span>Office PCs</span>
              {totalPcUnreadCount > 0 && (
                <span className="min-w-[16px] h-[16px] px-1 rounded-full bg-[#F97316] text-white text-[10px] font-bold font-mono tabular-nums inline-flex items-center justify-center shrink-0">
                  {totalPcUnreadCount}
                </span>
              )}
            </button>
          </div>

          {/* Compact Quick Filters (Staff tab only) */}
          {sidebarTab === 'staff' && (
            <div
              role="group"
              aria-label="Quick filter"
              className="grid grid-cols-4 gap-0.5 p-0.5 bg-slate-100/80 rounded-lg"
            >
              {(
                [
                  { id: 'all', label: 'All', count: globalCounts.all },
                  { id: 'pending', label: 'Pending', count: globalCounts.pending },
                  { id: 'print', label: 'Print', count: globalCounts.print },
                  { id: 'urgent', label: 'Urgent', count: globalCounts.urgent },
                ] as const
              ).map((tab) => {
                const active = quickFilter === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setQuickFilter(tab.id)}
                    className={`py-1 px-1 rounded-md text-[11px] font-semibold transition-colors duration-150 inline-flex items-center justify-center gap-1 whitespace-nowrap cursor-pointer ${
                      active
                        ? tab.id === 'urgent'
                          ? 'bg-red-600 text-white'
                          : 'bg-white text-[#0F172A] shadow-2xs'
                        : tab.id === 'urgent' && tab.count > 0
                          ? 'text-red-600 hover:bg-red-50'
                          : 'text-slate-500 hover:text-[#0F172A]'
                    }`}
                  >
                    <span>{tab.label}</span>
                    {tab.count > 0 && (
                      <span
                        className={`font-mono tabular-nums text-[10px] ${
                          active
                            ? tab.id === 'urgent'
                              ? 'text-red-100'
                              : 'text-slate-500'
                            : tab.id === 'urgent'
                              ? 'text-red-600'
                              : 'text-slate-400'
                        }`}
                      >
                        {tab.count}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Dedicated Sidebar Chat List (Staff Tab OR Office PCs Tab — never mixed) */}
        <div key={sidebarTab} className="flex-1 overflow-y-auto p-1.5 animate-tab-fade">
          {sidebarTab === 'office' ? (
            <div className="space-y-1">
              <div className="px-1.5 pb-1.5 flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setManagePcsModal({ open: true, focusAdd: true })}
                  className="h-7 px-2.5 rounded-lg bg-[#F8FAFC] hover:bg-slate-100 border border-slate-200/80 text-xs font-semibold text-[#0F172A] inline-flex items-center gap-1 whitespace-nowrap transition-colors duration-150 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5 shrink-0" />
                  <span>Add PC</span>
                </button>
                <button
                  type="button"
                  onClick={() => setManagePcsModal({ open: true, focusAdd: false })}
                  aria-label="Manage Office PCs"
                  title="Rename or remove Office PCs"
                  className="w-7 h-7 rounded-lg text-slate-500 hover:text-[#0F172A] hover:bg-slate-100 flex items-center justify-center shrink-0 transition-colors duration-150 cursor-pointer"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                </button>
              </div>

              {officePcThreads.length === 0 ? (
                <div className="px-4 py-6 text-center">
                  <p className="text-xs text-slate-400">No Office PCs</p>
                </div>
              ) : (
                <div className="space-y-0.5">
                  {officePcThreads.map((entry) => {
                    const key = `PC:${entry.peerPc}`;
                    const active = selectedThreadKey === key;
                    const clock =
                      entry.lastMs > 0 ? formatRelativeTime(new Date(entry.lastMs)).clock : '';

                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setSelectedThreadKey(key)}
                        className={`w-full px-2.5 py-2 rounded-xl flex items-center gap-2.5 text-left transition-colors duration-150 cursor-pointer ${
                          active ? 'bg-slate-100' : 'hover:bg-slate-50'
                        }`}
                      >
                        <div className="relative w-9 h-9 rounded-full bg-slate-100 text-[#0F172A] flex items-center justify-center shrink-0">
                          <Monitor className="w-4 h-4" />
                          <span
                            aria-label={
                              entry.isFastLan
                                ? 'Fast LAN'
                                : entry.isOnline
                                  ? 'Online'
                                  : 'Offline'
                            }
                            className={`absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full ring-2 ring-white ${
                              entry.isFastLan || entry.isOnline ? 'bg-emerald-500' : 'bg-slate-300'
                            }`}
                          />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[13px] font-semibold text-[#0F172A] truncate">
                              {entry.peerPc}
                            </span>
                            {clock && (
                              <span className="text-[11px] text-slate-400 font-mono tabular-nums shrink-0">
                                {clock}
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 flex items-center justify-between gap-2">
                            <p className="text-xs text-slate-500 truncate">{entry.lastPreview}</p>
                            {entry.unreadCount > 0 && (
                              <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-[#F97316] text-white text-[10px] font-bold font-mono tabular-nums inline-flex items-center justify-center shrink-0">
                                {entry.unreadCount}
                              </span>
                            )}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-0.5">
              {/* Optional "All Inbox" Conversation (hidden by default) */}
              {showAllInbox && (
                <button
                  type="button"
                  onClick={() => setSelectedThreadKey('ALL')}
                  className={`w-full px-2.5 py-2 rounded-xl flex items-center gap-2.5 text-left transition-colors duration-150 cursor-pointer ${
                    selectedThreadKey === 'ALL' ? 'bg-slate-100' : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="w-9 h-9 rounded-full bg-[#0F172A] text-white flex items-center justify-center shrink-0">
                    <Inbox className="w-4 h-4" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-display text-[13px] font-semibold text-[#0F172A] truncate">
                        All Inbox
                      </span>
                      {allLatestTime && (
                        <span className="text-[11px] text-slate-400 font-mono tabular-nums shrink-0">
                          {allLatestTime}
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 flex items-center justify-between gap-2">
                      <p className="text-xs text-slate-500 truncate">{allLatestPreview}</p>
                      {totalUnread > 0 && (
                        <span
                          className={`min-w-[18px] h-[18px] px-1 rounded-full text-[10px] font-bold font-mono tabular-nums inline-flex items-center justify-center shrink-0 ${
                            globalCounts.urgent > 0
                              ? 'bg-red-600 text-white'
                              : 'bg-[#F97316] text-white'
                          }`}
                        >
                          {totalUnread}
                        </span>
                      )}
                    </div>
                  </div>
                </button>
              )}

              {/* Verified Private Staff Conversations */}
              {loading ? (
                <div className="p-2.5 space-y-3">
                  {[1, 2, 3].map((n) => (
                    <div key={n} className="flex items-center gap-2.5">
                      <div className="w-9 h-9 rounded-full bg-slate-100 shrink-0" />
                      <div className="flex-1 space-y-1.5">
                        <div className="h-3.5 w-28 bg-slate-100 rounded" />
                        <div className="h-3 w-36 bg-slate-100 rounded" />
                      </div>
                    </div>
                  ))}
                </div>
              ) : privateSidebarThreads.length === 0 &&
                pendingVerificationThreads.length === 0 &&
                archivedSidebarThreads.length === 0 ? (
                <div className="px-4 py-8 text-center space-y-2.5">
                  <p className="text-xs text-slate-400">No active chats</p>
                  {staffDirectory.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setNewChatOpen(true);
                        setNewChatQuery('');
                      }}
                      className="h-8 px-3 rounded-lg bg-[#0F172A] hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                    >
                      <SquarePen className="w-3.5 h-3.5" />
                      <span>New Chat</span>
                    </button>
                  )}
                </div>
              ) : (
                <>
                  {privateSidebarThreads.map((thread) => (
                    <SidebarThreadRow
                      key={thread.key}
                      thread={thread}
                      unreadCount={unread.get(thread.key) ?? 0}
                      active={selectedThreadKey === thread.key}
                      onSelect={handleSelectThreadKey}
                    />
                  ))}

                  {/* Temporary Verification-Pending LAN Transfers (Never classified as Legacy Archived) */}
                  {pendingVerificationThreads.length > 0 && (
                    <div
                      className={
                        privateSidebarThreads.length > 0
                          ? 'pt-2 mt-2 border-t border-slate-100'
                          : ''
                      }
                    >
                      <div className="px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px] font-semibold text-amber-700">
                        <span className="inline-flex items-center gap-1.5 min-w-0">
                          <Loader2 className="w-3 h-3 animate-spin text-amber-500 shrink-0" />
                          <span className="truncate">Verifying sender</span>
                        </span>
                        <span className="font-mono tabular-nums text-amber-600/80">
                          {pendingVerificationThreads.length}
                        </span>
                      </div>
                      <div className="mt-0.5 space-y-0.5">
                        {pendingVerificationThreads.map((thread) => (
                          <SidebarThreadRow
                            key={thread.key}
                            thread={thread}
                            unreadCount={unread.get(thread.key) ?? 0}
                            active={selectedThreadKey === thread.key}
                            onSelect={handleSelectThreadKey}
                          />
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Collapsible Archived Chats Section (Legacy Read-Only History) */}
                  {archivedSidebarThreads.length > 0 && (
                    <div className="pt-2 mt-2 border-t border-slate-100">
                      <button
                        type="button"
                        onClick={() => setArchivedExpanded((v) => !v)}
                        aria-expanded={isArchivedSectionOpen}
                        className="w-full px-2.5 py-2 rounded-xl flex items-center justify-between gap-2 text-left text-xs font-semibold text-slate-500 hover:text-[#0F172A] hover:bg-slate-50 transition-colors duration-150 cursor-pointer"
                      >
                        <span className="inline-flex items-center gap-2 min-w-0">
                          <Archive className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          <span className="truncate">Archived Chats</span>
                          <span className="text-[11px] font-mono tabular-nums text-slate-400">
                            {archivedSidebarThreads.length}
                          </span>
                        </span>
                        <span className="inline-flex items-center gap-1.5 shrink-0">
                          {archivedUnreadTotal > 0 && !isArchivedSectionOpen && (
                            <span className="min-w-[16px] h-[16px] px-1 rounded-full bg-slate-200 text-slate-700 text-[10px] font-bold font-mono tabular-nums inline-flex items-center justify-center">
                              {archivedUnreadTotal}
                            </span>
                          )}
                          {isArchivedSectionOpen ? (
                            <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                          ) : (
                            <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                          )}
                        </span>
                      </button>

                      {isArchivedSectionOpen && (
                        <div className="mt-0.5 space-y-0.5">
                          {archivedSidebarThreads.map((thread) => (
                            <SidebarThreadRow
                              key={thread.key}
                              thread={thread}
                              unreadCount={unread.get(thread.key) ?? 0}
                              active={selectedThreadKey === thread.key}
                              onSelect={handleSelectThreadKey}
                            />
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </aside>

      {/* ================================================================= */}
      {/* RIGHT MAIN CHAT AREA (Private PC-to-PC Chat OR Staff & Site Chat) */}
      {/* ================================================================= */}
      {activePcThread ? (
        <PcDirectChatPane
          myPc={myPc}
          peerPc={activePcThread.peerPc}
          isPeerOnline={activePcThread.isOnline}
          isPeerFastLan={activePcThread.isFastLan}
          officePcs={officePcs}
          discoveredLanPcs={discoveredLanPcs}
          onlinePeers={onlinePeers}
          mySessionId={mySessionId}
          messages={activePcThread.messages}
          savedIds={savedTransferIds}
          autoSaveError={autoSaveError}
          hasOpenModal={
            hasOpenModal ||
            managePcsModal.open ||
            pcSelectorOpen ||
            forwardModalMessages !== null ||
            accountSettingsOpen ||
            logoutConfirmOpen
          }
          draftsByPeer={pcDrafts}
          onUpdatePeerDraft={handleUpdatePcDraft}
          sendingPeers={pcSendingPeers}
          onSetPeerSending={handleSetPcSending}
          abortControllersRef={pcAbortControllersRef}
          onDismissAutoSaveError={onDismissAutoSaveError}
          onOpenPreview={onOpenPreview}
          onLocalWifiMessageSent={onLocalPcWifiMessageSent}
          onOpenForward={(items) => setForwardModalMessages(items)}
          onDeleteMessages={onDeletePcMessages}
        />
      ) : (
      <ChatFileDropZone
        destinationLabel={privateDestination.destinationLabel}
        transportHint="Direct Wi-Fi up to 250 MB · Cloud up to 50 MB"
        sharedWarning={null}
        disabled={
          !privateDestination.canSend ||
          composerSending ||
          officeRecording ||
          officeRecordingLocked ||
          deleteDialog !== null ||
          managePcsModal.open ||
          pcSelectorOpen ||
          forwardModalMessages !== null ||
          accountSettingsOpen ||
          logoutConfirmOpen ||
          hasOpenModal
        }
        onDropFiles={(files, rejected) => void handleEnqueueStaffFiles(files, rejected)}
        className="flex-1 flex flex-col min-w-0 bg-[#F8FAFC]"
      >
        {/* Minimal Chat Header: Profile Photo + Name + Small Pending Badge + Compact Action Icons */}
        <header className="pwa-titlebar-drag pwa-wco-right-safe h-14 shrink-0 bg-white border-b border-slate-200/80 px-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            {activeThread ? (
              <UserAvatar
                name={activeThread.senderName || formatCleanThreadName(activeThread)}
                role={activeThread.senderRole}
                avatarUrl={activeThread.senderAvatar}
                size="sm"
              />
            ) : (
              <div className="w-9 h-9 rounded-full bg-[#0F172A] text-white flex items-center justify-center shrink-0">
                <Inbox className="w-4 h-4" />
              </div>
            )}
            <div className="flex items-center gap-2 min-w-0">
              <h1 className="font-display text-[15px] font-semibold text-[#0F172A] truncate leading-tight">
                {activeThread
                  ? formatCleanThreadName(activeThread)
                  : selectedThreadKey === 'ALL'
                    ? 'All Inbox'
                    : 'Messages'}
              </h1>
              {activeThread?.disambiguationTag && (
                <span className="text-[10.5px] font-mono font-semibold text-slate-500 bg-slate-100 px-1.5 py-0.5 rounded shrink-0">
                  {activeThread.disambiguationTag}
                </span>
              )}
              {activeThread?.isPendingVerification && (
                <span
                  title="Verifying sender identity via SiteDrop"
                  aria-label="Verifying sender identity"
                  className="text-[11px] font-medium text-amber-700 bg-amber-50 px-1.5 py-0.5 rounded-md inline-flex items-center gap-1 shrink-0"
                >
                  <Loader2 className="w-3 h-3 animate-spin" />
                  <span>Verifying</span>
                </span>
              )}
              {activeThread?.isLegacy && (
                <span
                  title="Read-only archived conversation from before private UID messaging"
                  aria-label="Read-only archived conversation"
                  className="text-slate-400 inline-flex items-center shrink-0"
                >
                  <Lock className="w-3.5 h-3.5" />
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {globalCounts.urgent > 0 && quickFilter !== 'urgent' && (
              <button
                type="button"
                onClick={() => setQuickFilter('urgent')}
                title={`Filter ${globalCounts.urgent} urgent`}
                aria-label={`Filter ${globalCounts.urgent} urgent`}
                className="h-8 px-2 rounded-lg bg-red-50 hover:bg-red-100 text-red-600 text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap transition-colors duration-150 cursor-pointer"
              >
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span className="font-mono tabular-nums">{globalCounts.urgent}</span>
              </button>
            )}
            {(quickFilter !== 'all' || searchQuery.trim()) && (
              <button
                type="button"
                onClick={() => {
                  setQuickFilter('all');
                  setSearchQuery('');
                }}
                aria-label="Clear filter"
                title="Show all messages"
                className="w-8 h-8 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-600 hover:text-[#0F172A] flex items-center justify-center transition-colors duration-150 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
            {activeChatItemCount > 0 && (
              <button
                type="button"
                onClick={() => setDeleteDialog({ mode: 'chat' })}
                aria-label="Clear or delete chat"
                title={`Clear chat (${activeChatItemCount})`}
                className="w-8 h-8 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 flex items-center justify-center transition-colors duration-150 cursor-pointer"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            )}
          </div>
        </header>

        {/* Multi-Select Forward Toolbar */}
        {selectionMode && (
          <div className="shrink-0 px-4 py-2 bg-[#0F172A] text-white border-b border-slate-800 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <button
                type="button"
                onClick={handleCancelForwardSelection}
                aria-label="Cancel selection"
                className="w-7 h-7 rounded-lg hover:bg-white/10 flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
              <span className="text-xs font-bold tabular-nums">
                {selectedForwardIds.size} selected
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleCancelForwardSelection}
                className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={selectedForwardIds.size === 0}
                onClick={handleForwardSelectedStaffEntries}
                className="px-3.5 py-1.5 rounded-lg bg-[#F97316] hover:bg-orange-600 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <Forward className="w-3.5 h-3.5" />
                <span>Forward ({selectedForwardIds.size})</span>
              </button>
            </div>
          </div>
        )}

        {/* Forward Confirmation Toast */}
        {forwardToast && (
          <div
            role="status"
            aria-live="polite"
            className="mx-4 mt-2.5 px-3 py-2 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-semibold flex items-center justify-between gap-2"
          >
            <span className="inline-flex items-center gap-1.5 truncate">
              <Forward className="w-3.5 h-3.5 shrink-0 text-emerald-600" />
              <span className="truncate">{forwardToast}</span>
            </span>
            <button
              type="button"
              onClick={() => setForwardToast(null)}
              aria-label="Dismiss"
              className="text-emerald-600 hover:text-emerald-800 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Auto-Save / Action Error Notice */}
        <ErrorBanner
          message={actionError || autoSaveError}
          onDismiss={() => {
            if (actionError) setActionError(null);
            if (autoSaveError) onDismissAutoSaveError();
          }}
          variant="amber"
          className="mx-4 mt-2.5"
        />

        {/* Memoized Windowed Message Feed OR Clean Empty State */}
        {!activeThread && selectedThreadKey !== 'ALL' ? (
          <div className="flex-1 flex flex-col items-center justify-center px-6 text-center gap-3">
            <div className="w-11 h-11 rounded-2xl bg-white border border-slate-200/80 text-slate-400 flex items-center justify-center">
              <SquarePen className="w-5 h-5" />
            </div>
            <p className="text-sm font-medium text-slate-500">
              {privateSidebarThreads.length > 0
                ? 'Select a conversation'
                : 'No active conversations'}
            </p>
            {staffDirectory.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setSidebarTab('staff');
                  setNewChatOpen(true);
                  setNewChatQuery('');
                }}
                className="h-9 px-3.5 rounded-xl bg-[#F97316] hover:bg-orange-600 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <SquarePen className="w-3.5 h-3.5" />
                <span>New Chat</span>
              </button>
            )}
          </div>
        ) : (
          <DesktopMessageFeed
            threadKey={selectedThreadKey}
            chatFeed={chatFeed}
            showSenderIdentity={!activeThread}
            isReadOnlyThread={Boolean(activeThread?.isLegacy)}
            staffAvatars={staffAvatars}
            savedTransferIds={savedTransferIds}
            deletingIds={deletingIds}
            selectionMode={selectionMode}
            selectedForwardIds={selectedForwardIds}
            busyId={busyId}
            printingId={printingId}
            downloadingId={downloadingId}
            copiedId={copiedId}
            copyingImageId={copyingImageId}
            onToggleSelect={handleToggleSelectChatEntry}
            onOpenContextMenu={handleOpenMessageContextMenu}
            onOpenPreview={onOpenPreview}
            onDirectPrint={handleDirectPrint}
            onDirectDownload={handleDirectDownload}
            onOpenAutoSaveFolder={handleOpenAutoSaveFolder}
            onCopyText={handleCopyText}
            onCopyTransferImage={handleCopyTransferImage}
            onCopyReturnImage={handleCopyReturnImage}
            onCopyFileLink={handleCopyFileLink}
            onReply={handleReplyToTransfer}
            onToggleStatus={handleToggle}
            onRequestDelete={handleRequestDeleteMessage}
          />
        )}

        {/* Bottom Area: Read-only Footer for Pending Verification / Archived Chats OR Compact Active Composer */}
        {activeThread?.isPendingVerification ? (
          <div className="shrink-0 bg-white border-t border-slate-200/80 px-4 py-2.5 flex items-center justify-center">
            <div ref={readOnlyInfoRef} className="relative inline-flex items-center gap-1.5 text-xs text-amber-700">
              <Loader2 className="w-3.5 h-3.5 text-amber-500 animate-spin shrink-0" aria-hidden="true" />
              <span className="font-medium">Verifying sender identity…</span>
              <button
                type="button"
                onClick={() => setReadOnlyInfoOpen((v) => !v)}
                aria-expanded={readOnlyInfoOpen}
                aria-label="About sender verification"
                title="About sender verification"
                className="w-6 h-6 rounded-md text-amber-600/80 hover:text-[#0F172A] hover:bg-slate-100 inline-flex items-center justify-center transition-colors duration-150 cursor-pointer"
              >
                <Info className="w-3.5 h-3.5" />
              </button>
              {readOnlyInfoOpen && (
                <div
                  role="tooltip"
                  className="absolute bottom-full mb-2 left-1/2 -translate-x-1/2 w-72 rounded-xl bg-[#0F172A] text-white text-xs leading-relaxed px-3 py-2.5 shadow-lg z-30 animate-pop-up"
                >
                  {privateDestination.blockedReason ||
                    'Verifying sender identity with SiteDrop. Once confirmed, this transfer will move into the sender’s verified private chat automatically.'}
                </div>
              )}
            </div>
          </div>
        ) : activeThread?.isLegacy ? (
          <div className="shrink-0 bg-white border-t border-slate-200/80 px-4 py-2.5 flex items-center justify-center">
            <div ref={readOnlyInfoRef} className="relative inline-flex items-center gap-1.5 text-xs text-slate-500">
              <Lock className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />
              <span className="font-medium">Read-only</span>
              <button
                type="button"
                onClick={() => setReadOnlyInfoOpen((v) => !v)}
                aria-expanded={readOnlyInfoOpen}
                aria-label="Why is this conversation read-only?"
                title="Why is this conversation read-only?"
                className="w-6 h-6 rounded-md text-slate-400 hover:text-[#0F172A] hover:bg-slate-100 inline-flex items-center justify-center transition-colors duration-150 cursor-pointer"
              >
                <Info className="w-3.5 h-3.5" />
              </button>
              {readOnlyInfoOpen && (
                <div
                  role="tooltip"
                  className="absolute bottom-full mb-2 left-1/2 -translate-x-1/2 w-72 rounded-xl bg-[#0F172A] text-white text-xs leading-relaxed px-3 py-2.5 shadow-lg z-30 animate-pop-up"
                >
                  {privateDestination.blockedReason ||
                    'Archived conversation has no verified user ID. Ask this person to sign in to SiteDrop to message them privately.'}
                </div>
              )}
            </div>
          </div>
        ) : !activeThread && selectedThreadKey !== 'ALL' ? null : !privateDestination.canSend && !replyTarget ? (
          <div className="shrink-0 bg-white border-t border-slate-200/80 px-4 py-2.5 flex items-center justify-center">
            <span className="text-xs text-slate-400">Select a conversation to message</span>
          </div>
        ) : (
          <div className="shrink-0 bg-white border-t border-slate-200/80 px-4 py-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] space-y-2">
            {/* Quoted Reply Context & Compact 1-Tap Quick Reply Chips */}
            {(replyTarget && queuedStaffItems.length === 0) ||
            (effectiveReplyTarget && queuedStaffItems.length === 0) ? (
              <div className="flex items-center justify-between gap-2 flex-wrap">
                {replyTarget && queuedStaffItems.length === 0 ? (
                  <div className="flex items-center gap-1.5 bg-slate-100 rounded-lg px-2.5 py-1 text-xs text-slate-700 min-w-0 max-w-md">
                    <Reply className="w-3.5 h-3.5 text-[#F97316] shrink-0" />
                    <span className="truncate">
                      <strong className="text-[#0F172A]">
                        {replyTarget.senderName.trim() || replyTarget.senderRole}
                      </strong>{' '}
                      · {isTextOnlyTransfer(replyTarget) ? replyTarget.note : replyTarget.fileName}
                    </span>
                    <button
                      type="button"
                      onClick={() => setReplyTarget(null)}
                      aria-label="Cancel reply"
                      className="text-slate-400 hover:text-[#0F172A] cursor-pointer shrink-0"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ) : (
                  <div />
                )}

                {effectiveReplyTarget && queuedStaffItems.length === 0 && (
                  <div className="flex items-center gap-1 flex-wrap">
                    {QUICK_REPLY_CHIPS.map((chip) => (
                      <button
                        key={chip.label}
                        type="button"
                        disabled={composerSending}
                        title={chip.replyText}
                        onClick={() => void handleQuickChipClick(chip.replyText, chip.markDone)}
                        className="h-7 px-2.5 rounded-lg text-[11px] font-semibold bg-[#F8FAFC] border border-slate-200/80 hover:border-[#F97316] hover:text-[#0F172A] text-slate-600 transition-colors duration-150 cursor-pointer disabled:opacity-50"
                      >
                        {chip.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ) : null}

            {/* Removable Multi-File Attachment Queue for PC -> Mobile Private Send */}
            <AttachmentQueueTray
              items={queuedStaffItems}
              destinationLabel={privateDestination.destinationLabel}
              sharedWarning={null}
              sending={composerSending}
              onRemoveItem={handleRemoveStaffItem}
              onClearAll={handleClearStaffQueue}
              onRetryFailed={handleRetryFailedStaff}
              onRetryItem={handleRetrySingleStaffItem}
              onCancelSending={handleCancelStaffSending}
            />

            {/* Compact Input Row */}
            <form onSubmit={(e) => void handleComposerSubmit(e)} className="flex items-end gap-2">
              <input
                ref={fileInputRef}
                type="file"
                multiple
                onChange={handleComposerFilePick}
                className="sr-only"
              />
              <input
                ref={galleryInputRef}
                type="file"
                multiple
                accept={IMAGE_INPUT_ACCEPT}
                onChange={handleComposerFilePick}
                className="sr-only"
              />
              <input
                ref={cameraInputRef}
                type="file"
                accept="image/*"
                capture="environment"
                onChange={handleComposerFilePick}
                className="sr-only"
              />

              {officeRecordingLocked ? (
                <VoiceLockedRecordingRow
                  recordingSec={officeRecordingSec}
                  onCancel={cancelOfficeLockedRecording}
                  onSend={sendOfficeLockedRecording}
                  sendTone="orange"
                />
              ) : (
                <>
                  {officeRecording ? (
                    <VoiceHoldRecordingBar
                      recordingSec={officeRecordingSec}
                      dragLeftPx={officeDragLeftPx}
                    />
                  ) : (
                    <div className="flex-1 min-w-0 flex items-end gap-1 bg-[#F8FAFC] rounded-2xl min-h-[42px] px-1.5 py-0.5 border border-slate-200/90 focus-within:border-[#0F172A] focus-within:bg-white transition-colors">
                      <AttachPopupMenu
                        variant="pill"
                        disabled={composerSending || !privateDestination.canSend}
                        onSelectCamera={() => cameraInputRef.current?.click()}
                        onSelectGallery={() => galleryInputRef.current?.click()}
                        onSelectDocument={() => fileInputRef.current?.click()}
                      />

                      <AutoGrowTextarea
                        ref={composerInputRef}
                        value={composerText}
                        disabled={composerSending || (!privateDestination.canSend && !replyTarget)}
                        onChange={(nextVal) =>
                          updateStaffDraft(staffDraftKey, (prev) => ({
                            ...prev,
                            note: nextVal,
                          }))
                        }
                        onEnterSubmit={() => void handleComposerSubmit()}
                        maxLength={
                          replyTarget && queuedStaffItems.length === 0
                            ? BLUEPRINT_LIMITS.PC_REPLY_MAX_LENGTH
                            : BLUEPRINT_LIMITS.NOTE_MAX_LENGTH
                        }
                        placeholder={replyTarget ? 'Reply...' : 'Message'}
                        ariaLabel="Message"
                      />
                    </div>
                  )}

                  {!officeRecording && (composerText.trim().length > 0 || queuedStaffItems.length > 0) ? (
                    <button
                      type="submit"
                      disabled={composerSending || (!privateDestination.canSend && !replyTarget)}
                      aria-label="Send"
                      title="Send"
                      className="w-10 h-10 rounded-full bg-[#F97316] hover:bg-orange-600 disabled:bg-slate-200 disabled:text-slate-400 text-white flex items-center justify-center shrink-0 transition-transform duration-150 active:scale-[0.97] cursor-pointer disabled:cursor-not-allowed"
                    >
                      {composerSending ? (
                        <Loader2 className="w-[18px] h-[18px] animate-spin" />
                      ) : (
                        <Send className="w-[18px] h-[18px]" />
                      )}
                    </button>
                  ) : (
                    <div className="relative shrink-0">
                      <button
                        key="office-mic-record-btn"
                        type="button"
                        disabled={
                          composerSending || !officeVoiceSupported || !privateDestination.canSend
                        }
                        {...officeMicHandlers}
                        aria-label="Hold to record voice note"
                        title="Hold to record, slide up to lock, slide left to cancel"
                        className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 touch-none select-none transition-transform duration-150 cursor-pointer disabled:opacity-40 ${
                          officeRecording
                            ? 'bg-red-600 text-white scale-105 shadow-md'
                            : 'bg-[#0F172A] hover:bg-slate-800 active:scale-[0.97] text-white'
                        }`}
                      >
                        <Mic className="w-[18px] h-[18px] pointer-events-none" />
                      </button>
                      {officeRecording && <VoiceLockHintBadge dragUpPx={officeDragUpPx} />}
                      {officeVoiceHint && (
                        <div
                          role="status"
                          className="absolute right-0 bottom-full mb-2 px-2.5 py-1 rounded-lg bg-[#0F172A] text-white text-[11px] font-medium whitespace-nowrap shadow-md pointer-events-none animate-pop-up"
                        >
                          {officeVoiceHint}
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
            </form>
          </div>
        )}
      </ChatFileDropZone>
      )}

      {/* Simple Local Delete Confirmation Dialog */}
      <DeleteActionModal
        open={deleteDialog !== null}
        mode={deleteDialog?.mode ?? 'message'}
        title={deleteDialog?.mode === 'chat' ? 'Clear chat?' : 'Delete message?'}
        onConfirm={handleConfirmDelete}
        onCancel={() => setDeleteDialog(null)}
      />

      {/* Dynamic Office PCs Manager (Add / Rename / Remove) */}
      <ManageOfficePcsModal
        open={managePcsModal.open}
        initialFocusAdd={managePcsModal.focusAdd}
        officePcs={officePcs}
        myPc={myPc}
        onAddPc={onAddPc}
        onRenamePc={onRenamePc}
        onDeletePc={onDeletePc}
        onClose={() => setManagePcsModal({ open: false, focusAdd: false })}
      />

      {/* Right-Click / Three-Dot Message Context Menu */}
      <MessageContextMenu
        anchor={messageMenu?.anchor ?? null}
        onClose={() => setMessageMenu(null)}
        onForward={() => {
          if (messageMenu) {
            setForwardModalMessages([chatEntryToForwardable(messageMenu.entry)]);
          }
        }}
        onSelectMultiple={() => {
          if (messageMenu) {
            setSelectionMode(true);
            setSelectedForwardIds(new Set([messageMenu.entry.id]));
          }
        }}
        onDelete={
          messageMenu
            ? () => setDeleteDialog({ mode: 'message', entry: messageMenu.entry })
            : undefined
        }
      />

      {/* Shared WhatsApp-style Forward Recipient Picker (Staff + Office PCs) */}
      <ForwardRecipientModal
        open={forwardModalMessages !== null}
        messages={forwardModalMessages ?? []}
        recipients={forwardRecipients}
        actor={forwardActor}
        onClose={() => setForwardModalMessages(null)}
        onCompleted={({ recipientNames }) => {
          handleCancelForwardSelection();
          const label =
            recipientNames.length === 1
              ? `Forwarded privately to ${recipientNames[0]}`
              : `Forwarded privately to ${recipientNames.length} recipients`;
          setForwardToast(label);
        }}
      />

      {/* Desktop Account Settings Modal (Account Details, Change Password, Logout) */}
      <DesktopAccountSettingsModal
        open={accountSettingsOpen}
        myPc={myPc}
        operatorEmail={operatorEmail}
        operatorUid={operatorUid}
        operatorDisplayName={operatorDisplayName}
        operatorPhotoUrl={operatorPhotoUrl}
        authUser={authUser}
        isVerifiedAdmin={isVerifiedAdmin}
        pendingPcRequestCount={pendingPcRequestCount}
        isFirebaseAuthed={isFirebaseAuthed}
        onOpenUserManagement={
          isVerifiedAdmin ? () => setUserManagementOpen(true) : undefined
        }
        onRequestLogout={() => setLogoutConfirmOpen(true)}
        onClose={() => setAccountSettingsOpen(false)}
        suppressed={logoutConfirmOpen || userManagementOpen}
      />

      {/* Verified Admin Panel: User Management (Office PC Access & Requests) */}
      {isVerifiedAdmin && (
        <UserManagementModal
          open={userManagementOpen}
          isVerifiedAdmin={isVerifiedAdmin}
          currentAdminUser={authUser}
          staffProfiles={staffProfiles}
          onClose={() => setUserManagementOpen(false)}
        />
      )}

      {/* Safe Logout Confirmation Dialog with Active Transfer Warning */}
      <LogoutConfirmModal
        open={logoutConfirmOpen}
        hasActiveTransfers={
          staffSendingKeys.size > 0 || pcSendingPeers.size > 0 || forwardModalMessages !== null
        }
        accountEmail={operatorEmail || authUser?.email || undefined}
        onCancel={() => setLogoutConfirmOpen(false)}
        onConfirm={async () => {
          await onSignOut();
          setLogoutConfirmOpen(false);
        }}
      />
    </div>
  );
}
