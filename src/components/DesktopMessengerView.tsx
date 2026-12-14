import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  AlertTriangle,
  Bell,
  BellOff,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  Download,
  FolderCheck,
  FolderDown,
  FolderOpen,
  Inbox,
  Loader2,
  LogOut,
  Mail,
  Mic,
  Monitor,
  Plus,
  Printer,
  Reply,
  Search,
  Send,
  SlidersHorizontal,
  Trash2,
  Wifi,
  X,
} from 'lucide-react';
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
  getStaffSenderThreadKey,
  parseVoiceDurationFromFileName,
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
  IMAGE_INPUT_ACCEPT,
  formatFileSize,
  formatRelativeTime,
  getFileCategory,
  isDirectlyPrintable,
  isTextOnlyTransfer,
  isVoiceOnlyTransfer,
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
  OFFICE_RETURN_RECIPIENTS,
  type FileTransfer,
  type OfficePc,
  type OfficePcName,
  type OfficeReturn,
  type OfficeReturnRecipient,
  type PcDirectMessage,
  type SenderRole,
  type TaskTag,
  type VoiceNoteAttachment,
} from '../types';
import { getFriendlyErrorMessage } from '../lib/friendlyErrors';
import {
  isDesktopAutoSaveAvailable,
  openDesktopSavedFileOrFolder,
} from '../lib/pcAutoSave';
import { resolveStaffAvatar } from '../lib/staffProfilesStore';
import { AttachmentQueueTray } from './AttachmentQueueTray';
import { AttachPopupMenu } from './AttachPopupMenu';
import { AutoGrowTextarea } from './AutoGrowTextarea';
import { ChatFileDropZone } from './ChatFileDropZone';
import { DeleteActionModal } from './DeleteActionModal';
import { ErrorBanner } from './ErrorBanner';
import { FileTypeIcon } from './FileTypeIcon';
import { ManageOfficePcsModal } from './ManageOfficePcsModal';
import { PcDirectChatPane } from './PcDirectChatPane';
import { PWAInstallButton } from './PWAInstallButton';
import { TransferImageThumb } from './TransferImageThumb';
import { UserAvatar } from './UserAvatar';
import { VoiceNotePlayer } from './VoiceNotePlayer';

type QuickFilter = 'all' | 'pending' | 'print' | 'urgent';

const QUICK_REPLY_CHIPS = [
  { label: 'Done', markDone: true },
  { label: 'Emailed', markDone: true },
  { label: 'Resend clear photo', markDone: false },
] as const;

interface SenderThread {
  key: string;
  senderRole: SenderRole;
  senderName: string;
  displayName: string;
  senderAvatar: string;
  transfers: FileTransfer[];
  pendingCount: number;
  urgentPendingCount: number;
  latestMs: number;
  lastPreview: string;
}

interface DesktopMessengerViewProps {
  myPc: OfficePcName;
  officePcs: OfficePc[];
  staffAvatars: Readonly<Record<string, string>>;
  onSelectMyPc: (pc: OfficePcName) => void;
  onAddPc: (name: string) => Promise<OfficePc>;
  onRenamePc: (pc: OfficePc, nextName: string) => Promise<string>;
  onDeletePc: (pc: OfficePc) => Promise<void>;
  onSignOut: () => void;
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

function getSenderThreadKey(item: FileTransfer): string {
  return getStaffSenderThreadKey(item);
}

function getPreviewSummary(item: FileTransfer): string {
  if (isVoiceOnlyTransfer(item)) {
    return `Voice note (${formatVoiceDuration(item.voiceNoteDurationSec ?? 0)})`;
  }
  if (isTextOnlyTransfer(item)) {
    return item.note || 'Text message';
  }
  return item.fileName;
}

function TaskMiniLabel({ tag }: { tag: TaskTag }) {
  if (tag === 'Print') {
    return (
      <span className="inline-flex items-center gap-1 text-orange-700 font-semibold">
        <Printer className="w-3 h-3 shrink-0" />
        <span>Print</span>
      </span>
    );
  }
  if (tag === 'Email') {
    return (
      <span className="inline-flex items-center gap-1 text-blue-700 font-semibold">
        <Mail className="w-3 h-3 shrink-0" />
        <span>Email</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-slate-600 font-semibold">
      <FolderDown className="w-3 h-3 shrink-0" />
      <span>Save</span>
    </span>
  );
}

type ChatFeedItem =
  | { kind: 'transfer'; id: string; createdAtMs: number; item: FileTransfer }
  | { kind: 'return'; id: string; createdAtMs: number; item: OfficeReturn };

export function DesktopMessengerView({
  myPc,
  officePcs,
  staffAvatars,
  onSelectMyPc,
  onAddPc,
  onRenamePc,
  onDeletePc,
  onSignOut,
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
  const [selectedThreadKey, setSelectedThreadKey] = useState<string>('');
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

  // Bottom WhatsApp-style Reply & Return File composer state (scoped per recipient)
  const [replyTarget, setReplyTarget] = useState<FileTransfer | null>(null);
  const [composerRecipient, setComposerRecipient] = useState<OfficeReturnRecipient>('Office Staff');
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
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);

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

  // Filter transfers strictly matching this specific Office PC and not hidden locally
  const pcTransfers = useMemo(() => {
    const mine = receivingPc.trim().toLowerCase();
    return transfers.filter(
      (item) =>
        item.targetPc.trim().toLowerCase() === mine &&
        !hiddenIds.has(`tr_${item.id}`)
    );
  }, [transfers, receivingPc, hiddenIds]);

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

  // Group transfers by sender for the WhatsApp Web left sidebar
  const senderThreads = useMemo<SenderThread[]>(() => {
    const map = new Map<string, SenderThread>();

    for (const item of pcTransfers) {
      const key = getSenderThreadKey(item);
      const itemMs = item.createdAt ? item.createdAt.toMillis() : Date.now();
      const isPending = item.status === 'pending';
      const isUrgentPending = isPending && isUrgentTransfer(item);

      const existing = map.get(key);
      const resolvedAvatar = resolveStaffAvatar(item.senderName, staffAvatars, item.senderAvatar);
      if (!existing) {
        map.set(key, {
          key,
          senderRole: item.senderRole,
          senderName: item.senderName,
          displayName: item.senderName.trim() || item.senderRole,
          senderAvatar: resolvedAvatar,
          transfers: [item],
          pendingCount: isPending ? 1 : 0,
          urgentPendingCount: isUrgentPending ? 1 : 0,
          latestMs: itemMs,
          lastPreview: getPreviewSummary(item),
        });
      } else {
        existing.transfers.push(item);
        if (isPending) existing.pendingCount += 1;
        if (isUrgentPending) existing.urgentPendingCount += 1;
        if (!existing.senderAvatar && resolvedAvatar) {
          existing.senderAvatar = resolvedAvatar;
        }
        if (itemMs > existing.latestMs) {
          existing.latestMs = itemMs;
          existing.lastPreview = getPreviewSummary(item);
          if (resolvedAvatar) existing.senderAvatar = resolvedAvatar;
        }
      }
    }

    return Array.from(map.values()).sort((a, b) => {
      if (b.urgentPendingCount !== a.urgentPendingCount) {
        return b.urgentPendingCount - a.urgentPendingCount;
      }
      return b.latestMs - a.latestMs;
    });
  }, [pcTransfers, staffAvatars]);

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
          `${t.fileName} ${t.note} ${t.taskTag}`.toLowerCase().includes(q)
        );
        if (!matchesHeader && !matchesAnyTransfer) return false;
      }
      return true;
    });
  }, [senderThreads, quickFilter, searchQuery]);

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
    if (nextTab === 'office') {
      if (!activePeerPc && otherOfficePcs.length > 0) {
        const unreadFirst = officePcThreads.find((t) => t.unreadCount > 0);
        setSelectedThreadKey(`PC:${unreadFirst?.peerPc ?? otherOfficePcs[0]}`);
      }
    } else {
      if (selectedThreadKey.startsWith('PC:') || !selectedThreadKey) {
        if (visibleSidebarThreads.length > 0) {
          setSelectedThreadKey(visibleSidebarThreads[0].key);
        } else if (senderThreads.length > 0) {
          setSelectedThreadKey(senderThreads[0].key);
        } else if (showAllInbox) {
          setSelectedThreadKey('ALL');
        } else {
          setSelectedThreadKey('');
        }
      }
    }
  };

  // Auto-select the active thread within the current sidebar tab (never mixes Staff & Office PCs)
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
      const stillExists = senderThreads.some((t) => t.key === selectedThreadKey);
      if (stillExists) return;
    }
    if (visibleSidebarThreads.length > 0) {
      setSelectedThreadKey(visibleSidebarThreads[0].key);
    } else if (senderThreads.length > 0) {
      setSelectedThreadKey(senderThreads[0].key);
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
    senderThreads,
    visibleSidebarThreads,
    otherOfficePcs,
  ]);

  const activeThread = useMemo(
    () =>
      selectedThreadKey === 'ALL' || !selectedThreadKey || selectedThreadKey.startsWith('PC:')
        ? null
        : senderThreads.find((t) => t.key === selectedThreadKey) ?? null,
    [selectedThreadKey, senderThreads]
  );

  // Sync default composer recipient role when switching sender threads
  useEffect(() => {
    if (activeThread) {
      setComposerRecipient(activeThread.senderRole);
    } else {
      setComposerRecipient('Office Staff');
    }
    setReplyTarget(null);
    setDeleteDialog(null);
  }, [activeThread?.key]); // eslint-disable-line react-hooks/exhaustive-deps

  // Items belonging to the currently opened chat (used by Delete Chat)
  const activeChatTransfers = useMemo(() => {
    if (activeThread) return activeThread.transfers;
    if (selectedThreadKey === 'ALL') return pcTransfers;
    return [];
  }, [activeThread, selectedThreadKey, pcTransfers]);

  const activeChatReturns = useMemo(() => {
    if (activeThread) {
      return visibleOfficeReturns.filter((ret) => ret.recipientRole === activeThread.senderRole);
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
          `${item.fileName} ${item.note} ${item.senderName} ${item.senderRole} ${item.taskTag} ${item.targetPc}`.toLowerCase();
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

    // Include PC -> Mobile sent returns when viewing 'all' filter without search narrowing out returns
    if (quickFilter === 'all') {
      const matchingReturns = visibleOfficeReturns.filter((ret) => {
        if (activeThread && ret.recipientRole !== activeThread.senderRole) {
          return false;
        }
        if (q) {
          const hay = `${ret.fileName} ${ret.note} ${ret.recipientRole} ${ret.fromPc}`.toLowerCase();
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

  // Auto-scroll to bottom when switching thread or receiving new messages
  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [selectedThreadKey, chatFeed.length]);

  const handleToggle = async (item: FileTransfer) => {
    setBusyId(item.id);
    setActionError(null);
    try {
      await onToggleStatus(item);
    } catch (err) {
      setActionError(getFriendlyErrorMessage(err));
    } finally {
      setBusyId(null);
    }
  };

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

  const handleCopyText = async (item: FileTransfer) => {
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
  };

  const handleCopyTransferImage = async (item: FileTransfer) => {
    if (copyingImageId === item.id) return;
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
  };

  const handleCopyReturnImage = async (ret: OfficeReturn) => {
    if (copyingImageId === ret.id) return;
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
  };

  const handleCopyFileLink = async (
    id: string,
    fileUrl?: string,
    note?: string,
    fileName?: string
  ) => {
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
  };

  const handleDirectPrint = async (item: FileTransfer) => {
    setActionError(null);
    setPrintingId(item.id);
    try {
      await printTransferDirectly(item);
    } catch (err) {
      setActionError(getFriendlyErrorMessage(err));
    } finally {
      setPrintingId((cur) => (cur === item.id ? null : cur));
    }
  };

  const handleDirectDownload = async (item: FileTransfer) => {
    setActionError(null);
    setDownloadingId(item.id);
    try {
      await downloadTransferDirectly(item);
    } catch (err) {
      setActionError(getFriendlyErrorMessage(err));
    } finally {
      setDownloadingId((cur) => (cur === item.id ? null : cur));
    }
  };

  const handleOpenAutoSaveFolder = async (savedPath?: string) => {
    setActionError(null);
    try {
      await openDesktopSavedFileOrFolder(savedPath);
    } catch (err) {
      setActionError(getFriendlyErrorMessage(err));
    }
  };

  // Draft key scoped to BOTH the active staff thread and the chosen mobile role,
  // so switching threads or changing recipient role never carries attachments across chats.
  const staffDraftKey = `${activeThread ? activeThread.key : selectedThreadKey || 'NONE'}::${composerRecipient}`;
  const activeStaffDraft = staffDrafts[staffDraftKey] ?? createEmptyScopedDraft();
  const composerText = activeStaffDraft.note;
  const queuedStaffItems = activeStaffDraft.items;
  const composerSending = staffSendingKeys.has(staffDraftKey);

  // Mobile returns are matched strictly by recipientRole (not senderName).
  // Clearly display the real role destination and warn whenever a role is shared.
  const { mobileDestinationLabel, mobileSharedWarning } = useMemo(() => {
    if (composerRecipient === 'All') {
      return {
        mobileDestinationLabel: 'All mobile roles (broadcast)',
        mobileSharedWarning:
          'Sending to All: every mobile staff role will receive these attached files.',
      };
    }

    const matchingThreads = senderThreads.filter(
      (t) => t.senderRole.trim().toLowerCase() === composerRecipient.trim().toLowerCase()
    );
    const label = `Mobile role: ${composerRecipient}`;

    if (matchingThreads.length > 1) {
      const sampleNames = matchingThreads
        .slice(0, 3)
        .map((t) => t.displayName)
        .join(', ');
      const extra = matchingThreads.length > 3 ? ` +${matchingThreads.length - 3} more` : '';
      return {
        mobileDestinationLabel: label,
        mobileSharedWarning: `Shared role (${matchingThreads.length} people: ${sampleNames}${extra}) — everyone with the ${composerRecipient} role will receive these files.`,
      };
    }

    if (activeThread?.senderName.trim()) {
      return {
        mobileDestinationLabel: label,
        mobileSharedWarning: `Delivered to the ${composerRecipient} role (not privately to ${activeThread.senderName.trim()} alone).`,
      };
    }

    return {
      mobileDestinationLabel: label,
      mobileSharedWarning: null,
    };
  }, [composerRecipient, senderThreads, activeThread]);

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
      const targetKey = staffDraftKey;
      setActionError(null);

      const currentItems = staffDraftsRef.current[targetKey]?.items ?? [];
      const result = await enqueueDesktopFiles(currentItems, incomingFiles, {
        allowAnyDesktopFile: true,
        maxBytes: BLUEPRINT_LIMITS.CLOUD_FILE_SIZE_MAX_BYTES,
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
    [composerSending, staffDraftKey, updateStaffDraft]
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
      const targetKey = staffDraftKey;
      const targetRecipient = composerRecipient;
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
          destination: targetRecipient,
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
                recipientRole: destination,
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
      staffDraftKey,
      composerRecipient,
      receivingPc,
      setStaffDraftSending,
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
    const targetRecipient = composerRecipient;
    setActionError(null);
    setStaffDraftSending(targetKey, true);

    try {
      if (replyTarget) {
        await onSendReply(replyTarget, trimmed, false);
        setReplyTarget(null);
        updateStaffDraft(targetKey, (prev) => ({ ...prev, note: '' }));
      } else {
        await sendOfficeReturnTextMessage({
          fromPc: receivingPc,
          recipientRole: targetRecipient,
          note: trimmed,
        });
        updateStaffDraft(targetKey, (prev) => ({ ...prev, note: '' }));
      }
    } catch (err) {
      setActionError(getFriendlyErrorMessage(err));
    } finally {
      setStaffDraftSending(targetKey, false);
    }
  };

  const handleAutoSendOfficeVoice = useCallback(
    async (voiceNote: VoiceNoteAttachment) => {
      if (composerSending) return;
      const targetKey = staffDraftKey;
      const targetRecipient = composerRecipient;
      setActionError(null);
      setStaffDraftSending(targetKey, true);
      try {
        await sendOfficeReturnVoiceNote({
          fromPc: receivingPc,
          recipientRole: targetRecipient,
          voiceNote,
        });
      } catch (err) {
        setActionError(getFriendlyErrorMessage(err));
      } finally {
        setStaffDraftSending(targetKey, false);
      }
    },
    [composerRecipient, composerSending, receivingPc, staffDraftKey, setStaffDraftSending]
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
    disabled: composerSending,
    onSendVoiceNote: handleAutoSendOfficeVoice,
    onError: setActionError,
  });

  const allLatestPreview = pcTransfers[0] ? getPreviewSummary(pcTransfers[0]) : 'No files received yet';
  const allLatestTime = pcTransfers[0]?.createdAt
    ? formatRelativeTime(pcTransfers[0].createdAt.toDate()).clock
    : '';

  const effectiveReplyTarget = replyTarget ?? latestPendingInView;

  return (
    <div className="h-screen w-full flex overflow-hidden bg-[#F1F5F9]">
      {/* ================================================================= */}
      {/* LEFT SIDEBAR (WhatsApp Web / Telegram Desktop Style)              */}
      {/* ================================================================= */}
      <aside className="w-[320px] xl:w-[344px] shrink-0 bg-white border-r border-slate-200/90 flex flex-col">
        {/* Sidebar Row 1: Crisp Logo + Site Drop + Auto-Save + Bell */}
        <div className="px-3 py-2.5 border-b border-slate-200/80 space-y-2.5 shrink-0">
          <div className="pwa-titlebar-drag flex items-center justify-between gap-2 min-h-[34px]">
            <div className="flex items-center gap-2 shrink-0">
              <img
                src="./icon.svg"
                alt="Site Drop"
                width={30}
                height={30}
                draggable={false}
                className="w-[30px] h-[30px] rounded-[7px] shrink-0 select-none shadow-2xs"
              />
              <h1 className="font-display text-[15px] font-bold tracking-[-0.02em] text-slate-900 leading-none whitespace-nowrap antialiased">
                Site Drop
              </h1>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={onToggleAutoSave}
                title={
                  isDesktopAutoSaveAvailable()
                    ? autoSaveActive
                      ? `Auto-saving to ${autoSaveFolderName || 'selected folder'} (click to change folder)`
                      : 'Auto-Save Folder: Click to choose permanent auto-save folder'
                    : autoSaveActive
                      ? `Auto-saving to ${autoSaveFolderName ? `${autoSaveFolderName}/SiteDrop/<Name - Dept>` : 'SiteDrop/<Name - Dept>'} (click to turn off)`
                      : 'Auto-Save Folder: Pick Downloads to auto-save into SiteDrop/<Name - Department>/'
                }
                className={`h-8 px-2.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 transition-all duration-150 active:scale-95 whitespace-nowrap cursor-pointer ${
                  autoSaveActive
                    ? 'bg-emerald-50 border-emerald-300 text-emerald-800 hover:bg-emerald-100/80'
                    : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                }`}
              >
                {autoSaveActive ? (
                  <>
                    <FolderCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                    <span>Auto-Save</span>
                  </>
                ) : (
                  <>
                    <FolderDown className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                    <span>Auto-Save</span>
                  </>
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
                      ? 'Sound ON · Click to allow Windows desktop popups'
                      : notificationPermission === 'denied'
                        ? 'Sound ON · Desktop popups blocked in browser settings (click to mute)'
                        : 'Sound & Windows Desktop Alerts: ON (click to mute)'
                    : 'Alerts OFF (click to enable sound & Windows desktop popups)'
                }
                className={`relative w-8 h-8 rounded-lg border flex items-center justify-center transition-all duration-150 active:scale-95 shrink-0 cursor-pointer ${
                  alertsEnabled
                    ? 'bg-orange-50 border-orange-300 text-orange-700 hover:bg-orange-100'
                    : 'bg-white border-slate-200 text-slate-400 hover:text-slate-700 hover:bg-slate-50'
                }`}
              >
                {alertsEnabled ? <Bell className="w-4 h-4" /> : <BellOff className="w-4 h-4" />}
                {alertsEnabled && notificationPermission === 'default' && (
                  <span
                    aria-hidden="true"
                    className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-orange-600 ring-2 ring-white"
                  />
                )}
              </button>

              <PWAInstallButton />

              <button
                type="button"
                onClick={onSignOut}
                aria-label="Sign out of Office Desk"
                title="Sign out of Office Desk"
                className="w-8 h-8 rounded-lg border border-slate-200 bg-white text-slate-400 hover:text-red-600 hover:border-red-200 hover:bg-red-50 flex items-center justify-center shrink-0 transition-all duration-150 active:scale-95 cursor-pointer"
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
                Popups blocked — allow notifications in browser site settings.
              </span>
              <button
                type="button"
                onClick={onDismissNotificationsBlockedHint}
                aria-label="Dismiss notification hint"
                className="text-amber-600 hover:text-amber-950 shrink-0 transition-transform duration-150 active:scale-90 cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          )}

          {/* Sidebar Row 2: This PC identity selector + Search + subtle All Inbox toggle */}
          <div className="flex items-center gap-1.5">
            <div className="relative shrink-0">
              <button
                type="button"
                onClick={() => setPcSelectorOpen((v) => !v)}
                aria-expanded={pcSelectorOpen}
                aria-haspopup="menu"
                aria-label={`This PC identity: ${myPc}`}
                title="This PC identity"
                className="relative z-40 inline-flex items-center gap-1.5 h-8 pl-2 pr-2 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg text-xs font-semibold text-slate-900 transition-all duration-150 active:scale-95 cursor-pointer"
              >
                <Monitor className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                <span className="max-w-[96px] truncate">{myPc}</span>
                <ChevronDown
                  className={`w-3.5 h-3.5 text-slate-400 shrink-0 transition-transform duration-200 ${
                    pcSelectorOpen ? 'rotate-180' : ''
                  }`}
                />
              </button>

              {pcSelectorMounted && (
                <>
                  <div
                    aria-hidden="true"
                    onClick={() => setPcSelectorOpen(false)}
                    className={`fixed inset-0 z-30 bg-slate-950/10 ${
                      pcSelectorClosing ? 'animate-backdrop-out' : 'animate-backdrop-in'
                    }`}
                  />
                  <div
                    role="menu"
                    aria-label="Select this PC identity"
                    className={`absolute left-0 top-full mt-1.5 w-48 bg-white border border-slate-200 rounded-xl shadow-xl py-1 z-40 origin-top-left ${
                      pcSelectorClosing ? 'animate-dropdown-left-out' : 'animate-dropdown-left-in'
                    }`}
                  >
                    <div className="px-3 py-1.5 border-b border-slate-100">
                      <span className="text-[11px] font-semibold text-slate-400">This Office PC</span>
                    </div>
                    {!allPcNames.includes(myPc) && (
                      <button
                        type="button"
                        role="menuitemradio"
                        aria-checked={true}
                        onClick={() => {
                          onSelectMyPc(myPc);
                          setPcSelectorOpen(false);
                        }}
                        className="w-full px-3 py-2 text-left text-xs flex items-center justify-between bg-slate-900 text-white font-semibold transition-all duration-150 active:scale-95 cursor-pointer"
                      >
                        <span className="truncate">{myPc}</span>
                        <Check className="w-3.5 h-3.5 shrink-0" />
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
                          className={`w-full px-3 py-2 text-left text-xs flex items-center justify-between transition-all duration-150 active:scale-95 cursor-pointer ${
                            active
                              ? 'bg-slate-900 text-white font-semibold'
                              : 'text-slate-800 hover:bg-slate-50 font-medium'
                          }`}
                        >
                          <span className="truncate">{pc.name}</span>
                          {active && <Check className="w-3.5 h-3.5 shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
            </div>

            <div className="relative flex-1 min-w-0">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search..."
                aria-label="Search chats or files"
                className="w-full h-8 pl-8 pr-2 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-900 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:border-orange-500"
              />
            </div>

            {sidebarTab === 'staff' && (
              <button
                type="button"
                onClick={() => setShowAllInbox((prev) => !prev)}
                aria-pressed={showAllInbox}
                aria-label={showAllInbox ? 'Hide All Inbox' : 'Show All Inbox'}
                title={showAllInbox ? 'Hide All Inbox view' : 'Show All Inbox view'}
                className={`w-8 h-8 rounded-lg border flex items-center justify-center shrink-0 transition-all duration-150 active:scale-95 cursor-pointer ${
                  showAllInbox
                    ? 'bg-slate-900 border-slate-900 text-white'
                    : 'bg-slate-50 border-slate-200 text-slate-400 hover:text-slate-700 hover:bg-slate-100'
                }`}
              >
                <Inbox className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* 2-Tab Switcher: Staff | Office PCs */}
          <div
            role="tablist"
            aria-label="Chat sections"
            className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-xl"
          >
            <button
              type="button"
              role="tab"
              aria-selected={sidebarTab === 'staff'}
              onClick={() => handleSelectSidebarTab('staff')}
              className={`h-8 px-2.5 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-all duration-150 active:scale-95 cursor-pointer ${
                sidebarTab === 'staff'
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <span>Staff</span>
              {globalCounts.pending > 0 && (
                <span
                  className={`min-w-[18px] h-[18px] px-1.5 rounded-full text-[10px] font-bold font-mono tabular-nums inline-flex items-center justify-center shrink-0 ${
                    globalCounts.urgent > 0
                      ? 'bg-red-600 text-white'
                      : sidebarTab === 'staff'
                        ? 'bg-slate-900 text-white'
                        : 'bg-slate-300 text-slate-800'
                  }`}
                >
                  {globalCounts.pending}
                </span>
              )}
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={sidebarTab === 'office'}
              onClick={() => handleSelectSidebarTab('office')}
              className={`h-8 px-2.5 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-all duration-150 active:scale-95 cursor-pointer ${
                sidebarTab === 'office'
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <span>Office PCs</span>
              {totalPcUnreadCount > 0 && (
                <span className="min-w-[18px] h-[18px] px-1.5 rounded-full bg-orange-600 text-white text-[10px] font-bold font-mono tabular-nums inline-flex items-center justify-center shrink-0">
                  {totalPcUnreadCount}
                </span>
              )}
            </button>
          </div>

          {/* Quick Filter Segmented Controls (Staff tab only: All / Pending / Print / Urgent) */}
          {sidebarTab === 'staff' && (
            <div
              role="group"
              aria-label="Quick filter"
              className="grid grid-cols-4 gap-1 p-0.5 bg-slate-100 rounded-lg animate-tab-fade"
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
                    className={`py-1 px-1.5 rounded-md text-[11px] font-semibold transition-all duration-150 active:scale-95 inline-flex items-center justify-center gap-1 whitespace-nowrap cursor-pointer ${
                      active
                        ? tab.id === 'urgent'
                          ? 'bg-red-600 text-white shadow-2xs'
                          : 'bg-white text-slate-900 shadow-2xs'
                        : tab.id === 'urgent' && tab.count > 0
                          ? 'text-red-700 hover:bg-red-50'
                          : 'text-slate-600 hover:text-slate-900'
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
        <div key={sidebarTab} className="flex-1 overflow-y-auto animate-tab-fade">
          {sidebarTab === 'office' ? (
            <div>
              <div className="px-3 py-2 border-b border-slate-100 flex items-center justify-between gap-2 bg-slate-50/60">
                <button
                  type="button"
                  onClick={() => setManagePcsModal({ open: true, focusAdd: true })}
                  className="h-7 px-2.5 rounded-lg bg-white hover:bg-slate-100 border border-slate-200 text-xs font-semibold text-slate-800 inline-flex items-center gap-1 whitespace-nowrap transition-all duration-150 active:scale-95 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5 shrink-0" />
                  <span>Add PC</span>
                </button>
                <button
                  type="button"
                  onClick={() => setManagePcsModal({ open: true, focusAdd: false })}
                  aria-label="Manage Office PCs"
                  title="Rename or remove Office PCs"
                  className="w-7 h-7 rounded-lg bg-white hover:bg-slate-100 border border-slate-200 text-slate-500 hover:text-slate-900 flex items-center justify-center shrink-0 transition-all duration-150 active:scale-95 cursor-pointer"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                </button>
              </div>

              {officePcThreads.length === 0 ? (
                <div className="px-4 py-6 text-center">
                  <p className="text-xs text-slate-400">No chats</p>
                </div>
              ) : (
                <div className="divide-y divide-slate-100/80">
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
                        className={`w-full px-3 py-2.5 flex items-center gap-2.5 text-left transition-colors cursor-pointer ${
                          active ? 'bg-slate-100/90' : 'hover:bg-slate-50'
                        }`}
                      >
                        <div className="relative w-9 h-9 rounded-full bg-slate-900 text-white flex items-center justify-center shrink-0">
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
                            <span className="text-[13.5px] font-semibold text-slate-900 truncate">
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
                              <span className="min-w-[18px] h-[18px] px-1.5 rounded-full bg-orange-600 text-white text-[10px] font-bold font-mono tabular-nums inline-flex items-center justify-center shrink-0">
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
            <div className="divide-y divide-slate-100/90">
              {/* Optional "All Inbox" Conversation (hidden by default) */}
              {showAllInbox && (
                <button
                  type="button"
                  onClick={() => setSelectedThreadKey('ALL')}
                  className={`w-full px-3 py-2.5 flex items-center gap-2.5 text-left transition-colors cursor-pointer ${
                    selectedThreadKey === 'ALL' ? 'bg-slate-100/90' : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="w-9 h-9 rounded-full bg-slate-900 text-white flex items-center justify-center shrink-0">
                    <Inbox className="w-4 h-4" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-display text-[13.5px] font-bold text-slate-900 truncate">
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
                      {globalCounts.pending > 0 && (
                        <span
                          className={`min-w-[18px] h-[18px] px-1.5 rounded-full text-[10px] font-bold font-mono tabular-nums inline-flex items-center justify-center shrink-0 ${
                            globalCounts.urgent > 0
                              ? 'bg-red-600 text-white'
                              : 'bg-orange-600 text-white'
                          }`}
                        >
                          {globalCounts.pending}
                        </span>
                      )}
                    </div>
                  </div>
                </button>
              )}

              {/* Grouped Sender Conversations */}
              {loading ? (
                <div className="p-3 space-y-3">
                  {[1, 2, 3].map((n) => (
                    <div key={n} className="flex items-center gap-2.5">
                      <div className="w-9 h-9 rounded-full bg-slate-100 shrink-0" />
                      <div className="flex-1 space-y-1.5">
                        <div className="h-3.5 w-28 bg-slate-100 rounded" />
                        <div className="h-3 w-40 bg-slate-100 rounded" />
                      </div>
                    </div>
                  ))}
                </div>
              ) : visibleSidebarThreads.length === 0 ? (
                <div className="px-4 py-6 text-center">
                  <p className="text-xs text-slate-400">No chats</p>
                </div>
              ) : (
                visibleSidebarThreads.map((thread) => {
                  const active = selectedThreadKey === thread.key;
                  const clock = formatRelativeTime(new Date(thread.latestMs)).clock;
                  return (
                    <button
                      key={thread.key}
                      type="button"
                      onClick={() => setSelectedThreadKey(thread.key)}
                      className={`w-full px-3 py-2.5 flex items-center gap-2.5 text-left transition-colors cursor-pointer ${
                        active ? 'bg-slate-100/90' : 'hover:bg-slate-50'
                      }`}
                    >
                      <UserAvatar
                        name={thread.senderName}
                        role={thread.senderRole}
                        avatarUrl={thread.senderAvatar}
                        size="sm"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1 min-w-0">
                            <span className="text-[13.5px] font-semibold text-slate-900 truncate">
                              {thread.displayName}
                            </span>
                            {thread.senderName.trim() && (
                              <span className="text-[11px] text-slate-400 shrink-0">
                                · {thread.senderRole}
                              </span>
                            )}
                          </div>
                          <span className="text-[11px] text-slate-400 font-mono tabular-nums shrink-0">
                            {clock}
                          </span>
                        </div>
                        <div className="mt-0.5 flex items-center justify-between gap-2">
                          <p className="text-xs text-slate-500 truncate">{thread.lastPreview}</p>
                          {thread.pendingCount > 0 && (
                            <span
                              className={`min-w-[18px] h-[18px] px-1.5 rounded-full text-[10px] font-bold font-mono tabular-nums inline-flex items-center justify-center shrink-0 ${
                                thread.urgentPendingCount > 0
                                  ? 'bg-red-600 text-white'
                                  : 'bg-slate-900 text-white'
                              }`}
                            >
                              {thread.pendingCount}
                            </span>
                          )}
                        </div>
                      </div>
                    </button>
                  );
                })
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
          hasOpenModal={hasOpenModal || managePcsModal.open || pcSelectorOpen}
          draftsByPeer={pcDrafts}
          onUpdatePeerDraft={handleUpdatePcDraft}
          sendingPeers={pcSendingPeers}
          onSetPeerSending={handleSetPcSending}
          abortControllersRef={pcAbortControllersRef}
          onDismissAutoSaveError={onDismissAutoSaveError}
          onOpenPreview={onOpenPreview}
          onLocalWifiMessageSent={onLocalPcWifiMessageSent}
          onDeleteMessages={onDeletePcMessages}
        />
      ) : (
      <ChatFileDropZone
        destinationLabel={mobileDestinationLabel}
        transportHint="Cloud relay · up to 50 MB per file"
        sharedWarning={mobileSharedWarning}
        disabled={
          composerSending ||
          officeRecording ||
          officeRecordingLocked ||
          deleteDialog !== null ||
          managePcsModal.open ||
          pcSelectorOpen ||
          hasOpenModal
        }
        onDropFiles={(files, rejected) => void handleEnqueueStaffFiles(files, rejected)}
        className="flex-1 flex flex-col min-w-0 bg-[#F1F5F9]"
      >
        {/* Chat Thread Header */}
        <header className="pwa-titlebar-drag pwa-wco-right-safe h-14 shrink-0 bg-white border-b border-slate-200/80 px-5 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            {activeThread ? (
              <UserAvatar
                name={activeThread.senderName}
                role={activeThread.senderRole}
                avatarUrl={activeThread.senderAvatar}
                size="sm"
              />
            ) : (
              <div className="w-9 h-9 rounded-full bg-slate-900 text-white flex items-center justify-center shrink-0">
                <Inbox className="w-4 h-4" />
              </div>
            )}
            <div className="min-w-0">
              <h1 className="font-display text-sm font-bold text-slate-900 truncate leading-tight">
                {activeThread
                  ? activeThread.displayName
                  : selectedThreadKey === 'ALL'
                    ? 'All Inbox'
                    : 'Messages'}
              </h1>
              <div className="flex items-center gap-1.5 text-xs text-slate-500 truncate mt-0.5">
                {activeThread ? (
                  <>
                    <span>{activeThread.senderRole}</span>
                    {activeThread.pendingCount > 0 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">
                          {activeThread.pendingCount} pending
                        </span>
                      </>
                    )}
                  </>
                ) : selectedThreadKey === 'ALL' ? (
                  <span className="font-mono tabular-nums">{globalCounts.pending} pending</span>
                ) : (
                  <span>Select a staff chat</span>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {globalCounts.urgent > 0 && quickFilter !== 'urgent' && (
              <button
                type="button"
                onClick={() => setQuickFilter('urgent')}
                className="h-8 px-2.5 rounded-lg bg-red-50 hover:bg-red-100 border border-red-200 text-red-700 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-all duration-150 active:scale-95 cursor-pointer"
              >
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span className="font-mono tabular-nums">{globalCounts.urgent} Urgent</span>
              </button>
            )}
            {(quickFilter !== 'all' || searchQuery.trim()) && (
              <button
                type="button"
                onClick={() => {
                  setQuickFilter('all');
                  setSearchQuery('');
                }}
                className="h-8 px-2.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold whitespace-nowrap transition-all duration-150 active:scale-95 cursor-pointer"
              >
                Show all
              </button>
            )}
            {activeChatItemCount > 0 && (
              <button
                type="button"
                onClick={() => setDeleteDialog({ mode: 'chat' })}
                aria-label="Clear or delete chat"
                title={`Clear or delete chat (${activeChatItemCount} ${activeChatItemCount === 1 ? 'item' : 'items'})`}
                className="w-8 h-8 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 flex items-center justify-center transition-all duration-150 active:scale-95 cursor-pointer"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            )}
          </div>
        </header>

        {/* Auto-Save / Action Error Notice */}
        <ErrorBanner
          message={actionError || autoSaveError}
          onDismiss={() => {
            if (actionError) setActionError(null);
            if (autoSaveError) onDismissAutoSaveError();
          }}
          variant="amber"
          className="mx-5 mt-3"
        />

        {/* Live Chat Bubbles Stream */}
        <div
          key={selectedThreadKey}
          className={
            chatFeed.length === 0
              ? 'flex-1 min-h-0 overflow-hidden overscroll-y-contain flex flex-col items-center justify-center px-6 animate-tab-fade'
              : 'flex-1 min-h-0 overflow-y-auto overscroll-y-contain px-6 py-5 space-y-3 animate-tab-fade'
          }
        >
          {chatFeed.length === 0 ? (
            <div className="flex flex-col items-center justify-center text-center">
              <div className="w-10 h-10 rounded-2xl bg-white border border-slate-200/80 flex items-center justify-center mb-2">
                <Inbox className="w-4 h-4 text-slate-400" />
              </div>
              <p className="text-xs font-medium text-slate-400">No messages yet</p>
            </div>
          ) : (
            chatFeed.map((entry) => {
              const time = formatRelativeTime(new Date(entry.createdAtMs));
              const isDeletingEntry = deletingIds.has(entry.id);

              // PC -> Mobile Outgoing Bubble (Right side)
              if (entry.kind === 'return') {
                const ret = entry.item;
                const isText = isTextOnlyTransfer(ret);
                const isVoice = isVoiceOnlyTransfer(ret) && Boolean(ret.fileUrl);
                const retCategory = getFileCategory(ret.fileExt, ret.mimeType);
                const isReturnImage = !isText && !isVoice && retCategory === 'Image';
                const isDeleting = busyId === ret.id;
                const isCopyingRetImg = copyingImageId === ret.id;
                const isCopiedRetImg = copiedId === ret.id;

                return (
                  <div
                    key={entry.id}
                    className={`group/outgoing flex justify-end ${
                      isDeletingEntry ? 'animate-msg-out' : 'animate-msg-in'
                    }`}
                  >
                    <div className="max-w-[380px] bg-slate-900 text-white rounded-2xl rounded-br-sm px-3.5 py-2.5 shadow-xs space-y-2">
                      {isVoice && ret.fileUrl ? (
                        <VoiceNotePlayer
                          audioUrl={ret.fileUrl}
                          mimeType={ret.mimeType}
                          durationSec={parseVoiceDurationFromFileName(ret.fileName)}
                          variant="outgoing"
                        />
                      ) : isText ? (
                        <p className="text-[13.5px] text-white whitespace-pre-wrap break-words leading-snug">
                          {ret.note || ret.fileName}
                        </p>
                      ) : (
                        <>
                          <div className="flex items-center gap-2.5 bg-white/10 rounded-xl p-2">
                            <FileTypeIcon ext={ret.fileExt} mimeType={ret.mimeType} size="sm" />
                            <div className="min-w-0 flex-1">
                              <p className="text-xs font-semibold text-white truncate">
                                {ret.fileName}
                              </p>
                              <p className="text-[11px] text-slate-300 font-mono tabular-nums">
                                {retCategory} · {formatFileSize(ret.fileSize)}
                              </p>
                            </div>
                          </div>
                          {ret.note && (
                            <p className="text-xs text-slate-200 whitespace-pre-wrap break-words">
                              {ret.note}
                            </p>
                          )}
                        </>
                      )}

                      <div className="flex items-center justify-between gap-3 text-[11px] text-slate-400">
                        <span className="truncate">To {ret.recipientRole}</span>
                        <div className="inline-flex items-center gap-1.5 font-mono tabular-nums shrink-0">
                          {!isText && !isVoice && (
                            <button
                              type="button"
                              disabled={isReturnImage && isCopyingRetImg}
                              onClick={() =>
                                isReturnImage
                                  ? void handleCopyReturnImage(ret)
                                  : void handleCopyFileLink(ret.id, ret.fileUrl, ret.note, ret.fileName)
                              }
                              aria-label={isReturnImage ? 'Copy image' : 'Copy file link'}
                              title={isReturnImage ? 'Copy image' : 'Copy file link'}
                              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded font-sans text-[11px] font-semibold transition-all duration-150 active:scale-95 cursor-pointer disabled:opacity-50 ${
                                isCopiedRetImg
                                  ? 'bg-emerald-600 text-white'
                                  : 'bg-white/10 text-slate-200 hover:text-white hover:bg-white/20'
                              }`}
                            >
                              {isReturnImage && isCopyingRetImg ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : isCopiedRetImg ? (
                                <>
                                  <Check className="w-3 h-3" />
                                  <span>Copied</span>
                                </>
                              ) : (
                                <>
                                  <Copy className="w-3 h-3" />
                                  <span>Copy</span>
                                </>
                              )}
                            </button>
                          )}
                          <span>{time.clock}</span>
                          <button
                            type="button"
                            disabled={isDeleting}
                            onClick={() => setDeleteDialog({ mode: 'message', entry })}
                            aria-label="Delete message"
                            title="Delete message"
                            className="text-slate-400 hover:text-red-400 opacity-0 group-hover/outgoing:opacity-100 focus-visible:opacity-100 transition-all duration-150 active:scale-95 cursor-pointer disabled:opacity-40"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                );
              }

              // Staff -> PC Incoming Bubble (Left side)
              const item = entry.item;
              const isDone = item.status === 'done';
              const isUrgent = isUrgentTransfer(item);
              const isUrgentPending = !isDone && isUrgent;
              const isText = isTextOnlyTransfer(item);
              const isVoiceOnly = isVoiceOnlyTransfer(item);
              const fileCategory = getFileCategory(item.fileExt, item.mimeType);
              const isImage = !isText && !isVoiceOnly && fileCategory === 'Image';
              const isVideo = !isText && !isVoiceOnly && fileCategory === 'Video';
              const isBrowserPlayableVideo =
                isVideo &&
                (['mp4', 'webm'].includes(item.fileExt.toLowerCase()) ||
                  ['video/mp4', 'video/webm'].includes(
                    (item.mimeType || '').split(';')[0].trim().toLowerCase()
                  ));
              const hasDesktopBridge =
                typeof window !== 'undefined' && Boolean(window.siteDropDesktop);
              const savedLocally = Boolean(
                item.savedLocally ||
                  item.isLanDirect ||
                  item.savedPath ||
                  savedTransferIds.has(item.id)
              );
              const showOpenFolder = hasDesktopBridge && savedLocally;
              const canDirectPrint =
                !isText && !isVoiceOnly && isDirectlyPrintable(item.fileExt, item.mimeType);
              const isBusy = busyId === item.id;
              const isPrinting = printingId === item.id;
              const isDownloading = downloadingId === item.id;
              const isCopied = copiedId === item.id;

              return (
                <div
                  key={entry.id}
                  className={`space-y-1.5 ${
                    isDeletingEntry ? 'animate-msg-out' : 'animate-msg-in'
                  }`}
                >
                  <div className="group/bubble flex items-start gap-2.5">
                    {!activeThread && (
                      <UserAvatar
                        name={item.senderName}
                        role={item.senderRole}
                        avatarUrl={resolveStaffAvatar(
                          item.senderName,
                          staffAvatars,
                          item.senderAvatar
                        )}
                        size="sm"
                        className="mt-0.5 shrink-0"
                      />
                    )}

                    <div
                      className={`w-full max-w-[420px] rounded-2xl rounded-tl-sm border px-3.5 py-2.5 space-y-2 transition-colors ${
                        isUrgentPending
                          ? 'bg-white border-red-200/90 border-l-[3px] border-l-red-500 shadow-xs'
                          : isDone
                            ? 'bg-white/80 border-slate-200/70 shadow-2xs'
                            : 'bg-white border-slate-200/80 shadow-xs'
                      }`}
                    >
                      {/* Minimal Top Metadata Row */}
                      <div className="flex items-center justify-between gap-2 text-[11.5px]">
                        <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                          {!activeThread && (
                            <>
                              <span className="font-display font-bold text-slate-900 truncate max-w-[140px]">
                                {item.senderName.trim() || item.senderRole}
                              </span>
                              <span className="text-slate-300" aria-hidden="true">·</span>
                            </>
                          )}
                          <TaskMiniLabel tag={item.taskTag} />
                          {isUrgent && (
                            <span className="px-1.5 py-0.5 rounded bg-red-50 text-red-600 text-[10px] font-bold tracking-wide inline-flex items-center gap-0.5">
                              <AlertTriangle className="w-2.5 h-2.5 shrink-0" />
                              <span>URGENT</span>
                            </span>
                          )}
                          {item.transferMode === 'wifi' && (
                            <span
                              title="Received via Direct Wi-Fi"
                              className="text-emerald-600 inline-flex items-center"
                            >
                              <Wifi className="w-3 h-3 shrink-0" />
                            </span>
                          )}
                          {savedTransferIds.has(item.id) && (
                            <span
                              title="Auto-saved to PC folder"
                              className="text-[11px] font-medium text-emerald-700 inline-flex items-center gap-0.5"
                            >
                              <Check className="w-3 h-3 shrink-0" />
                              <span>Saved</span>
                            </span>
                          )}
                        </div>

                        <span className="text-[11px] text-slate-400 font-mono tabular-nums shrink-0">
                          {time.clock}
                        </span>
                      </div>

                      {/* Image Preview (clean rounded image only, no duplicate filename/size box) */}
                      {isImage && (
                        <TransferImageThumb
                          transfer={item}
                          onClick={() => onOpenPreview(item)}
                        />
                      )}

                      {/* Video Card / Preview (zero browser cache preloading; never navigates to raw LAN URL) */}
                      {isVideo && (
                        <div className="overflow-hidden rounded-xl border border-slate-200/80 bg-slate-50/90">
                          {item.fileUrl &&
                            !item.isLanDirect &&
                            !item.savedPath &&
                            !savedLocally &&
                            isBrowserPlayableVideo &&
                            item.fileSize <= 20 * 1024 * 1024 && (
                              <video
                                src={item.fileUrl}
                                controls
                                playsInline
                                preload="none"
                                className="w-full max-h-[240px] bg-slate-950 block"
                              />
                            )}
                          <button
                            type="button"
                            onClick={() => {
                              if (showOpenFolder && !isBrowserPlayableVideo) {
                                void handleOpenAutoSaveFolder(item.savedPath);
                              } else {
                                onOpenPreview(item);
                              }
                            }}
                            title={
                              showOpenFolder && !isBrowserPlayableVideo
                                ? `Open folder for ${item.fileName}`
                                : `Play ${item.fileName}`
                            }
                            className="w-full flex items-center gap-2.5 hover:bg-slate-100/90 p-2.5 text-left transition-colors cursor-pointer"
                          >
                            <FileTypeIcon ext={item.fileExt} size="sm" />
                            <div className="min-w-0 flex-1">
                              <p
                                className={`text-[13px] font-semibold truncate ${
                                  isDone ? 'text-slate-500 line-through' : 'text-slate-900'
                                }`}
                              >
                                {item.fileName}
                              </p>
                              <p className="text-[11px] text-slate-500 font-mono tabular-nums">
                                Video · {formatFileSize(item.fileSize)}
                              </p>
                            </div>
                            {showOpenFolder && !isBrowserPlayableVideo ? (
                              <span className="px-2 py-0.5 rounded-md bg-slate-900 text-white text-[11px] font-semibold inline-flex items-center gap-1 shrink-0">
                                <FolderOpen className="w-3 h-3 shrink-0" />
                                <span>Open Folder</span>
                              </span>
                            ) : (
                              <span className="px-2 py-0.5 rounded-md bg-slate-900 text-white text-[11px] font-semibold shrink-0">
                                Play
                              </span>
                            )}
                          </button>
                        </div>
                      )}

                      {/* Compact Document Card (for PDF, Excel, Word, PPTX, etc. — never duplicated for images/videos) */}
                      {!isText && !isVoiceOnly && !isImage && !isVideo && (
                        <button
                          type="button"
                          onClick={() => onOpenPreview(item)}
                          title={item.fileName}
                          className="w-full flex items-center gap-2.5 bg-slate-50/90 hover:bg-slate-100/90 border border-slate-200/70 rounded-xl p-2.5 text-left transition-colors cursor-pointer"
                        >
                          <FileTypeIcon ext={item.fileExt} mimeType={item.mimeType} size="sm" />
                          <div className="min-w-0 flex-1">
                            <p
                              className={`text-[13px] font-semibold truncate ${
                                isDone ? 'text-slate-500 line-through' : 'text-slate-900'
                              }`}
                            >
                              {item.fileName}
                            </p>
                            <p className="text-[11px] text-slate-500 font-mono tabular-nums">
                              {fileCategory} · {formatFileSize(item.fileSize)}
                            </p>
                          </div>
                        </button>
                      )}

                      {/* Inline Voice Note Player */}
                      {item.voiceNoteData && (
                        <VoiceNotePlayer
                          base64Data={item.voiceNoteData}
                          mimeType={item.voiceNoteMimeType}
                          durationSec={item.voiceNoteDurationSec}
                          variant="incoming"
                        />
                      )}

                      {/* Text Message or Attached Note */}
                      {isText ? (
                        <p
                          className={`text-[13.5px] whitespace-pre-wrap break-words leading-relaxed ${
                            isDone ? 'text-slate-500 line-through' : 'text-slate-900'
                          }`}
                        >
                          {item.note || item.fileName}
                        </p>
                      ) : item.note ? (
                        <p className="text-[13px] text-slate-700 whitespace-pre-wrap break-words leading-snug">
                          {item.note}
                        </p>
                      ) : null}

                      {/* Sleek Compact Action Strip */}
                      <div className="pt-1.5 border-t border-slate-100 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1">
                          {isText ? (
                            <button
                              type="button"
                              onClick={() => void handleCopyText(item)}
                              className={`h-7 px-2.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-all duration-150 active:scale-95 cursor-pointer ${
                                isCopied
                                  ? 'bg-emerald-600 text-white'
                                  : 'bg-slate-900 hover:bg-slate-800 text-white'
                              }`}
                            >
                              {isCopied ? (
                                <>
                                  <Check className="w-3.5 h-3.5" />
                                  <span>Copied</span>
                                </>
                              ) : (
                                <>
                                  <Copy className="w-3.5 h-3.5" />
                                  <span>Copy</span>
                                </>
                              )}
                            </button>
                          ) : canDirectPrint ? (
                            <>
                              <button
                                type="button"
                                disabled={isPrinting}
                                onClick={() => void handleDirectPrint(item)}
                                className="h-7 px-2.5 rounded-lg bg-orange-600 hover:bg-orange-700 disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-all duration-150 active:scale-95 cursor-pointer"
                              >
                                {isPrinting ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <Printer className="w-3.5 h-3.5" />
                                )}
                                <span>{isPrinting ? 'Printing...' : 'Print'}</span>
                              </button>
                              {showOpenFolder ? (
                                <button
                                  type="button"
                                  onClick={() => void handleOpenAutoSaveFolder(item.savedPath)}
                                  aria-label={`Open folder for ${item.fileName}`}
                                  title="Open saved folder"
                                  className="h-7 px-2 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 hover:text-slate-900 text-xs font-semibold inline-flex items-center gap-1 transition-all duration-150 active:scale-95 cursor-pointer"
                                >
                                  <FolderOpen className="w-3.5 h-3.5 shrink-0" />
                                  <span>Open Folder</span>
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  disabled={isDownloading}
                                  onClick={() => void handleDirectDownload(item)}
                                  aria-label={`Download ${item.fileName}`}
                                  title="Download"
                                  className="h-7 w-7 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 flex items-center justify-center transition-all duration-150 active:scale-95 cursor-pointer disabled:opacity-50"
                                >
                                  {isDownloading ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                  ) : (
                                    <Download className="w-3.5 h-3.5" />
                                  )}
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={isImage && copyingImageId === item.id}
                                onClick={() =>
                                  isImage
                                    ? void handleCopyTransferImage(item)
                                    : void handleCopyFileLink(
                                        item.id,
                                        item.fileUrl,
                                        item.note,
                                        item.fileName
                                      )
                                }
                                aria-label={isImage ? 'Copy image' : 'Copy file link'}
                                title={isImage ? 'Copy image' : 'Copy file link'}
                                className={`h-7 px-2 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1 transition-all duration-150 active:scale-95 cursor-pointer disabled:opacity-50 ${
                                  isCopied
                                    ? 'bg-emerald-600 text-white'
                                    : 'bg-slate-100 hover:bg-slate-200 text-slate-700 hover:text-slate-900'
                                }`}
                              >
                                {isImage && copyingImageId === item.id ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : isCopied ? (
                                  <>
                                    <Check className="w-3.5 h-3.5" />
                                    <span>Copied</span>
                                  </>
                                ) : (
                                  <>
                                    <Copy className="w-3.5 h-3.5" />
                                    <span>Copy</span>
                                  </>
                                )}
                              </button>
                            </>
                          ) : !isVoiceOnly ? (
                            <>
                              {showOpenFolder ? (
                                <button
                                  type="button"
                                  onClick={() => void handleOpenAutoSaveFolder(item.savedPath)}
                                  className="h-7 px-2.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-all duration-150 active:scale-95 cursor-pointer"
                                >
                                  <FolderOpen className="w-3.5 h-3.5 shrink-0" />
                                  <span>Open Folder</span>
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  disabled={isDownloading}
                                  onClick={() => void handleDirectDownload(item)}
                                  className="h-7 px-2.5 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-all duration-150 active:scale-95 cursor-pointer"
                                >
                                  {isDownloading ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                  ) : (
                                    <Download className="w-3.5 h-3.5" />
                                  )}
                                  <span>{isDownloading ? 'Saving...' : 'Download'}</span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() =>
                                  void handleCopyFileLink(
                                    item.id,
                                    item.fileUrl,
                                    item.note,
                                    item.fileName
                                  )
                                }
                                aria-label="Copy file link"
                                title={item.fileUrl ? 'Copy file link' : 'Copy filename'}
                                className={`h-7 px-2 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1 transition-all duration-150 active:scale-95 cursor-pointer ${
                                  isCopied
                                    ? 'bg-emerald-600 text-white'
                                    : 'bg-slate-100 hover:bg-slate-200 text-slate-700 hover:text-slate-900'
                                }`}
                              >
                                {isCopied ? (
                                  <>
                                    <Check className="w-3.5 h-3.5" />
                                    <span>Copied</span>
                                  </>
                                ) : (
                                  <>
                                    <Copy className="w-3.5 h-3.5" />
                                    <span>Copy</span>
                                  </>
                                )}
                              </button>
                            </>
                          ) : null}
                        </div>

                        <div className="flex items-center gap-1">
                          {/* Hover-revealed Reply & Delete */}
                          <button
                            type="button"
                            onClick={() => {
                              setReplyTarget(item);
                              composerInputRef.current?.focus();
                            }}
                            aria-label="Reply"
                            title="Reply"
                            className="h-7 w-7 rounded-lg text-slate-400 hover:text-slate-800 hover:bg-slate-100 flex items-center justify-center opacity-0 group-hover/bubble:opacity-100 focus-visible:opacity-100 transition-all duration-150 active:scale-95 cursor-pointer"
                          >
                            <Reply className="w-3.5 h-3.5" />
                          </button>

                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => setDeleteDialog({ mode: 'message', entry })}
                            aria-label={`Delete ${item.fileName}`}
                            title="Delete message"
                            className="h-7 w-7 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 flex items-center justify-center opacity-0 group-hover/bubble:opacity-100 focus-visible:opacity-100 transition-all duration-150 active:scale-95 cursor-pointer disabled:opacity-40"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>

                          {/* Compact Done Toggle */}
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleToggle(item)}
                            aria-label={isDone ? 'Mark as pending' : 'Mark as done'}
                            title={isDone ? 'Done (click to reopen)' : 'Mark done'}
                            className={`h-7 px-2 rounded-lg text-xs font-semibold inline-flex items-center gap-1 transition-all duration-150 active:scale-95 cursor-pointer disabled:opacity-50 ${
                              isDone
                                ? 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                                : 'text-slate-500 hover:text-emerald-700 hover:bg-emerald-50'
                            }`}
                          >
                            <CheckCircle2
                              className={`w-3.5 h-3.5 shrink-0 ${
                                isDone ? 'text-emerald-600' : 'text-slate-400'
                              }`}
                            />
                            {isDone && <span>Done</span>}
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Right-aligned PC Quick Reply Bubble for this item */}
                  {item.pcReply && (
                    <div className="flex justify-end">
                      <div className="max-w-[380px] bg-slate-900 text-white rounded-2xl rounded-br-sm px-3.5 py-2 shadow-xs space-y-0.5">
                        <p className="text-[11px] text-slate-400 truncate">
                          Re: {isText ? item.note : item.fileName}
                        </p>
                        <p className="text-[13.5px] font-medium text-white break-words">
                          {item.pcReply}
                        </p>
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )}
          {chatFeed.length > 0 && <div ref={chatEndRef} />}
        </div>

        {/* Bottom WhatsApp-style PC Reply & Reverse File Attachment Bar */}
        <div className="shrink-0 bg-white border-t border-slate-200 px-4 pt-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] space-y-2">
          {/* Quoted Reply Context OR Recipient Role + Quick Chips Strip */}
          <div className="flex items-center justify-between gap-2 flex-wrap">
            {replyTarget && queuedStaffItems.length === 0 ? (
              <div className="flex items-center gap-2 bg-slate-100 rounded-lg px-2.5 py-1 text-xs text-slate-700 min-w-0 max-w-md">
                <Reply className="w-3.5 h-3.5 text-orange-600 shrink-0" />
                <span className="truncate">
                  Replying to{' '}
                  <strong className="text-slate-900">
                    {replyTarget.senderName.trim() || replyTarget.senderRole}
                  </strong>{' '}
                  · {isTextOnlyTransfer(replyTarget) ? replyTarget.note : replyTarget.fileName}
                </span>
                <button
                  type="button"
                  onClick={() => setReplyTarget(null)}
                  aria-label="Cancel reply"
                  className="text-slate-400 hover:text-slate-800 cursor-pointer shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-1.5 text-xs">
                <label
                  htmlFor="sitedrop-pc-recipient-select"
                  className="text-slate-500 font-medium whitespace-nowrap"
                >
                  To mobile role:
                </label>
                <select
                  id="sitedrop-pc-recipient-select"
                  value={composerRecipient}
                  disabled={composerSending}
                  onChange={(e) => setComposerRecipient(e.target.value)}
                  className="h-7 pl-2 pr-6 rounded-lg bg-slate-100 border border-slate-200 text-xs font-semibold text-slate-800 focus:outline-none focus:border-orange-500 cursor-pointer"
                >
                  {Array.from(
                    new Set([
                      ...OFFICE_RETURN_RECIPIENTS,
                      ...(activeThread?.senderRole ? [activeThread.senderRole] : []),
                    ])
                  ).map((role) => (
                    <option key={role} value={role}>
                      {role}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* 1-Tap Quick Reply Chips */}
            {effectiveReplyTarget && queuedStaffItems.length === 0 && (
              <div className="flex items-center gap-1.5 flex-wrap">
                {QUICK_REPLY_CHIPS.map((chip) => (
                  <button
                    key={chip.label}
                    type="button"
                    disabled={composerSending}
                    onClick={() => void handleQuickChipClick(chip.label, chip.markDone)}
                    className="px-2.5 py-1 rounded-md text-[11px] font-semibold bg-slate-50 border border-slate-200 hover:border-orange-300 hover:bg-orange-50 text-slate-700 transition-all duration-150 active:scale-95 cursor-pointer disabled:opacity-50"
                  >
                    {chip.label}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Removable Multi-File Attachment Queue for PC -> Mobile Send */}
          <AttachmentQueueTray
            items={queuedStaffItems}
            destinationLabel={mobileDestinationLabel}
            sharedWarning={mobileSharedWarning}
            sending={composerSending}
            onRemoveItem={handleRemoveStaffItem}
            onClearAll={handleClearStaffQueue}
            onRetryFailed={handleRetryFailedStaff}
            onRetryItem={handleRetrySingleStaffItem}
            onCancelSending={handleCancelStaffSending}
          />

          {/* Input Row */}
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
                  <div className="flex-1 min-w-0 flex items-end gap-1 bg-slate-100 rounded-[24px] min-h-[46px] px-2 py-1 border border-transparent focus-within:border-slate-300 focus-within:bg-white transition-colors">
                    <AttachPopupMenu
                      variant="pill"
                      disabled={composerSending}
                      onSelectCamera={() => cameraInputRef.current?.click()}
                      onSelectGallery={() => galleryInputRef.current?.click()}
                      onSelectDocument={() => fileInputRef.current?.click()}
                    />

                    <AutoGrowTextarea
                      ref={composerInputRef}
                      value={composerText}
                      disabled={composerSending}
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
                      placeholder="Type a message..."
                      ariaLabel="Type a message"
                    />
                  </div>
                )}

                {!officeRecording && (composerText.trim().length > 0 || queuedStaffItems.length > 0) ? (
                  <button
                    type="submit"
                    disabled={composerSending}
                    aria-label="Send"
                    title="Send"
                    className="w-12 h-12 rounded-full bg-slate-900 hover:bg-slate-800 disabled:bg-slate-200 disabled:text-slate-400 text-white flex items-center justify-center shrink-0 transition-all duration-150 active:scale-95 cursor-pointer disabled:cursor-not-allowed shadow-xs"
                  >
                    {composerSending ? (
                      <Loader2 className="w-[22px] h-[22px] animate-spin" />
                    ) : (
                      <Send className="w-[22px] h-[22px]" />
                    )}
                  </button>
                ) : (
                  <div className="relative shrink-0">
                    <button
                      key="office-mic-record-btn"
                      type="button"
                      disabled={composerSending || !officeVoiceSupported}
                      {...officeMicHandlers}
                      aria-label="Hold to record voice note"
                      title="Hold to record, slide up to lock, slide left to cancel"
                      className={`w-12 h-12 rounded-full flex items-center justify-center shrink-0 touch-none select-none transition-all duration-150 cursor-pointer disabled:opacity-40 shadow-xs ${
                        officeRecording
                          ? 'bg-red-600 text-white scale-105 shadow-md'
                          : 'bg-slate-900 hover:bg-slate-800 active:scale-95 text-white'
                      }`}
                    >
                      <Mic className="w-[22px] h-[22px] pointer-events-none" />
                    </button>
                    {officeRecording && <VoiceLockHintBadge dragUpPx={officeDragUpPx} />}
                    {officeVoiceHint && (
                      <div
                        role="status"
                        className="absolute right-0 bottom-full mb-2 px-2.5 py-1 rounded-lg bg-slate-900 text-white text-[11px] font-medium whitespace-nowrap shadow-md pointer-events-none animate-pop-up"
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
    </div>
  );
}
