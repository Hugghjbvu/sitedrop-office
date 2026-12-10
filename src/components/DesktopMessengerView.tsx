import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  AlertTriangle,
  Bell,
  BellOff,
  Check,
  CheckCircle2,
  Clock,
  Cloud,
  Copy,
  Download,
  FolderCheck,
  FolderDown,
  Inbox,
  Loader2,
  Mail,
  Monitor,
  Paperclip,
  Pencil,
  Printer,
  Reply,
  Search,
  Send,
  Trash2,
  Wifi,
  X,
} from 'lucide-react';
import { downloadTransferDirectly, printTransferDirectly } from '../lib/directPrint';
import {
  deleteOfficeReturn,
  sendOfficeReturnFile,
  sendOfficeReturnTextMessage,
} from '../lib/officeStore';
import { isUrgentTransfer } from '../lib/pcAlerts';
import {
  FILE_INPUT_ACCEPT,
  formatFileSize,
  formatRelativeTime,
  getFileCategory,
  isDirectlyPrintable,
  isTextOnlyTransfer,
  isVoiceOnlyTransfer,
  validateCloudFileSize,
  validateSelectedFile,
} from '../lib/validation';
import { formatVoiceDuration } from '../lib/voiceNote';
import {
  BLUEPRINT_LIMITS,
  OFFICE_RETURN_RECIPIENTS,
  TARGET_PCS,
  type FileTransfer,
  type OfficeReturn,
  type OfficeReturnRecipient,
  type SenderRole,
  type TargetPc,
  type TaskTag,
} from '../types';
import { FileTypeIcon } from './FileTypeIcon';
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
  officeName: string;
  receivingPc: TargetPc;
  onSelectReceivingPc: (pc: TargetPc) => void;
  autoSaveActive: boolean;
  autoSaveFolderName: string | null;
  onToggleAutoSave: () => void;
  alertsEnabled: boolean;
  onToggleAlerts: () => void;
  transfers: FileTransfer[];
  officeReturns: OfficeReturn[];
  savedTransferIds: ReadonlySet<string>;
  autoSaveError: string | null;
  onDismissAutoSaveError: () => void;
  loading: boolean;
  onRenameOffice: (name: string) => Promise<void>;
  onOpenPreview: (transfer: FileTransfer) => void;
  onToggleStatus: (transfer: FileTransfer) => Promise<void>;
  onSendReply: (transfer: FileTransfer, replyText: string, markDone?: boolean) => Promise<void>;
  onDeleteTransfer: (transfer: FileTransfer) => Promise<void>;
}

function getSenderThreadKey(item: FileTransfer): string {
  const cleanName = (item.senderName || '').trim().toLowerCase();
  if (cleanName) return `${item.senderRole}:${cleanName}`;
  if (item.senderDeviceId) return `${item.senderRole}:${item.senderDeviceId}`;
  return `${item.senderRole}:unnamed`;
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
  officeName,
  receivingPc,
  onSelectReceivingPc,
  autoSaveActive,
  autoSaveFolderName,
  onToggleAutoSave,
  alertsEnabled,
  onToggleAlerts,
  transfers,
  officeReturns,
  savedTransferIds,
  autoSaveError,
  onDismissAutoSaveError,
  loading,
  onRenameOffice,
  onOpenPreview,
  onToggleStatus,
  onSendReply,
  onDeleteTransfer,
}: DesktopMessengerViewProps) {
  const [selectedThreadKey, setSelectedThreadKey] = useState<string>('ALL');
  const [quickFilter, setQuickFilter] = useState<QuickFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');

  // Office rename inline state
  const [editingName, setEditingName] = useState(false);
  const [draftOfficeName, setDraftOfficeName] = useState(officeName);

  // Per-bubble actions state
  const [busyId, setBusyId] = useState<string | null>(null);
  const [printingId, setPrintingId] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Bottom WhatsApp-style Reply & Return File composer state
  const [replyTarget, setReplyTarget] = useState<FileTransfer | null>(null);
  const [composerRecipient, setComposerRecipient] = useState<OfficeReturnRecipient>('Staff');
  const [composerText, setComposerText] = useState('');
  const [composerFile, setComposerFile] = useState<File | null>(null);
  const [composerSending, setComposerSending] = useState(false);
  const [composerProgress, setComposerProgress] = useState(0);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const composerInputRef = useRef<HTMLInputElement | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  // Filter transfers matching this Receiving PC
  const pcTransfers = useMemo(() => {
    if (receivingPc === 'All PCs') return transfers;
    return transfers.filter(
      (item) => item.targetPc === receivingPc || item.targetPc === 'All PCs'
    );
  }, [transfers, receivingPc]);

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
      if (!existing) {
        map.set(key, {
          key,
          senderRole: item.senderRole,
          senderName: item.senderName,
          displayName: item.senderName.trim() || item.senderRole,
          senderAvatar: item.senderAvatar || '',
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
        if (!existing.senderAvatar && item.senderAvatar) {
          existing.senderAvatar = item.senderAvatar;
        }
        if (itemMs > existing.latestMs) {
          existing.latestMs = itemMs;
          existing.lastPreview = getPreviewSummary(item);
          if (item.senderAvatar) existing.senderAvatar = item.senderAvatar;
        }
      }
    }

    return Array.from(map.values()).sort((a, b) => {
      if (b.urgentPendingCount !== a.urgentPendingCount) {
        return b.urgentPendingCount - a.urgentPendingCount;
      }
      return b.latestMs - a.latestMs;
    });
  }, [pcTransfers]);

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

  const activeThread = useMemo(
    () =>
      selectedThreadKey === 'ALL'
        ? null
        : senderThreads.find((t) => t.key === selectedThreadKey) ?? null,
    [selectedThreadKey, senderThreads]
  );

  // Sync default composer recipient role when switching sender threads
  useEffect(() => {
    if (activeThread) {
      setComposerRecipient(activeThread.senderRole);
    } else {
      setComposerRecipient('All');
    }
    setReplyTarget(null);
  }, [activeThread?.key]); // eslint-disable-line react-hooks/exhaustive-deps

  // Build filtered chronological chat feed for the right main pane
  const chatFeed = useMemo<ChatFeedItem[]>(() => {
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
      const matchingReturns = officeReturns.filter((ret) => {
        if (activeThread && ret.recipientRole !== 'All' && ret.recipientRole !== activeThread.senderRole) {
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
  }, [activeThread, pcTransfers, officeReturns, quickFilter, searchQuery]);

  // Keep latest pending transfer handy for 1-click quick reply chips even when replyTarget isn't explicitly clicked
  const latestPendingInView = useMemo<FileTransfer | null>(() => {
    const source = activeThread ? activeThread.transfers : pcTransfers;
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
  }, [activeThread, pcTransfers]);

  // Auto-scroll to bottom when switching thread or receiving new messages
  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [selectedThreadKey, chatFeed.length]);

  const handleSaveOfficeName = async () => {
    const trimmed = draftOfficeName.trim();
    setEditingName(false);
    if (!trimmed || trimmed === officeName) {
      setDraftOfficeName(officeName);
      return;
    }
    await onRenameOffice(trimmed);
  };

  const handleToggle = async (item: FileTransfer) => {
    setBusyId(item.id);
    try {
      await onToggleStatus(item);
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (item: FileTransfer) => {
    setBusyId(item.id);
    setConfirmDeleteId(null);
    if (replyTarget?.id === item.id) setReplyTarget(null);
    try {
      await onDeleteTransfer(item);
    } finally {
      setBusyId(null);
    }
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
    } catch {
      setActionError('Could not copy text to clipboard.');
    }
  };

  const handleDirectPrint = async (item: FileTransfer) => {
    setActionError(null);
    setPrintingId(item.id);
    try {
      await printTransferDirectly(item);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not open print dialog.');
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
      setActionError(err instanceof Error ? err.message : 'Could not download file.');
    } finally {
      setDownloadingId((cur) => (cur === item.id ? null : cur));
    }
  };

  const handleQuickChipClick = async (label: string, markDone: boolean) => {
    const target = replyTarget ?? latestPendingInView;
    if (!target) return;
    setActionError(null);
    setComposerSending(true);
    try {
      await onSendReply(target, label, markDone);
      setReplyTarget(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not send quick reply.');
    } finally {
      setComposerSending(false);
    }
  };

  const handleComposerFilePick = (e: ChangeEvent<HTMLInputElement>) => {
    setActionError(null);
    const chosen = e.target.files?.[0] ?? null;
    e.target.value = '';
    if (!chosen) return;
    const valErr = validateSelectedFile(chosen);
    if (valErr) {
      setActionError(valErr);
      return;
    }
    const sizeErr = validateCloudFileSize(chosen);
    if (sizeErr) {
      setActionError('Maximum file size to send back to mobile is 50 MB.');
      return;
    }
    setReplyTarget(null);
    setComposerFile(chosen);
  };

  const handleComposerSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = composerText.trim();
    if (composerSending || (!trimmed && !composerFile)) return;

    setActionError(null);
    setComposerSending(true);
    setComposerProgress(0);

    try {
      if (composerFile) {
        await sendOfficeReturnFile(
          {
            file: composerFile,
            fromPc: receivingPc,
            recipientRole: composerRecipient,
            note: trimmed,
          },
          (pct) => setComposerProgress(pct)
        );
        setComposerFile(null);
        setComposerText('');
      } else if (replyTarget) {
        await onSendReply(replyTarget, trimmed, false);
        setReplyTarget(null);
        setComposerText('');
      } else {
        await sendOfficeReturnTextMessage({
          fromPc: receivingPc,
          recipientRole: composerRecipient,
          note: trimmed,
        });
        setComposerText('');
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not send to mobile.');
    } finally {
      setComposerSending(false);
      setComposerProgress(0);
    }
  };

  const handleDeleteReturn = async (ret: OfficeReturn) => {
    setActionError(null);
    setBusyId(ret.id);
    try {
      await deleteOfficeReturn(ret);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not delete sent message.');
    } finally {
      setBusyId(null);
    }
  };

  const allLatestPreview = pcTransfers[0] ? getPreviewSummary(pcTransfers[0]) : 'No files received yet';
  const allLatestTime = pcTransfers[0]?.createdAt
    ? formatRelativeTime(pcTransfers[0].createdAt.toDate()).clock
    : '';

  const effectiveReplyTarget = replyTarget ?? latestPendingInView;

  return (
    <div className="h-screen w-full flex overflow-hidden bg-slate-100">
      {/* ================================================================= */}
      {/* LEFT SIDEBAR (WhatsApp Web / Telegram Desktop Style)              */}
      {/* ================================================================= */}
      <aside className="w-[340px] xl:w-[370px] shrink-0 bg-white border-r border-slate-200 flex flex-col">
        {/* Sidebar Row 1: Brand + Editable Office Name + Bell + Auto-Save Folder */}
        <div className="px-3.5 py-2.5 border-b border-slate-200 space-y-2.5 shrink-0">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <img
                src="./icon.svg"
                alt=""
                aria-hidden="true"
                className="w-7 h-7 shrink-0"
              />
              {editingName ? (
                <div className="flex items-center gap-1 min-w-0">
                  <input
                    type="text"
                    value={draftOfficeName}
                    onChange={(e) => setDraftOfficeName(e.target.value)}
                    maxLength={BLUEPRINT_LIMITS.OFFICE_NAME_MAX_LENGTH}
                    autoFocus
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void handleSaveOfficeName();
                      if (e.key === 'Escape') {
                        setEditingName(false);
                        setDraftOfficeName(officeName);
                      }
                    }}
                    aria-label="Office desk name"
                    className="w-36 px-2 py-1 text-xs font-semibold bg-slate-50 border border-orange-500 rounded-md text-slate-900 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => void handleSaveOfficeName()}
                    aria-label="Save office name"
                    className="p-1 bg-slate-900 text-white rounded-md cursor-pointer"
                  >
                    <Check className="w-3.5 h-3.5" />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setDraftOfficeName(officeName);
                    setEditingName(true);
                  }}
                  title="Rename office workspace"
                  className="group inline-flex items-center gap-1.5 min-w-0 text-left cursor-pointer"
                >
                  <span className="font-display text-sm font-bold tracking-tight text-slate-900 truncate">
                    {officeName}
                  </span>
                  <Pencil className="w-3 h-3 text-slate-400 opacity-0 group-hover:opacity-100 transition-opacity shrink-0" />
                </button>
              )}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={onToggleAutoSave}
                title={
                  autoSaveActive
                    ? `Auto-saving to ${autoSaveFolderName ? `${autoSaveFolderName}/SiteDrop/<Name - Dept>` : 'SiteDrop/<Name - Dept>'} (click to turn off)`
                    : 'Auto-Save Folder: Pick Downloads to auto-save into SiteDrop/<Name - Department>/'
                }
                className={`h-8 px-2.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer ${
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
                aria-label={alertsEnabled ? 'Mute sound alerts' : 'Enable sound alerts'}
                title={
                  alertsEnabled
                    ? 'Sound & Desktop Alerts: ON (click to mute)'
                    : 'Sound & Desktop Alerts: OFF (click to enable)'
                }
                className={`w-8 h-8 rounded-lg border flex items-center justify-center transition-colors shrink-0 cursor-pointer ${
                  alertsEnabled
                    ? 'bg-orange-50 border-orange-300 text-orange-700 hover:bg-orange-100'
                    : 'bg-white border-slate-200 text-slate-400 hover:text-slate-700 hover:bg-slate-50'
                }`}
              >
                {alertsEnabled ? <Bell className="w-4 h-4" /> : <BellOff className="w-4 h-4" />}
              </button>

              <PWAInstallButton />
            </div>
          </div>

          {/* Sidebar Row 2: Receiving PC selector + Search */}
          <div className="flex items-center gap-2">
            <label className="inline-flex items-center gap-1.5 h-9 pl-2.5 pr-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-500 shrink-0 focus-within:border-orange-600">
              <Monitor className="w-3.5 h-3.5 text-slate-500 shrink-0" />
              <select
                value={receivingPc}
                onChange={(e) => onSelectReceivingPc(e.target.value as TargetPc)}
                aria-label="Receiving PC"
                className="bg-transparent text-xs font-semibold text-slate-900 focus:outline-none cursor-pointer pr-1"
              >
                {TARGET_PCS.map((pc) => (
                  <option key={pc} value={pc}>
                    {pc}
                  </option>
                ))}
              </select>
            </label>

            <div className="relative flex-1 min-w-0">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search chats or files..."
                aria-label="Search chats or files"
                className="w-full h-9 pl-8 pr-2.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-900 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:border-orange-600"
              />
            </div>
          </div>

          {/* Quick Filter Segmented Controls (All / Pending / Print / Urgent) */}
          <div
            role="group"
            aria-label="Quick filter"
            className="grid grid-cols-4 gap-1 p-0.5 bg-slate-100 rounded-lg"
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
                  className={`py-1.5 px-1.5 rounded-md text-[11px] font-semibold transition-colors inline-flex items-center justify-center gap-1 whitespace-nowrap cursor-pointer ${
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
        </div>

        {/* Sidebar Chat List */}
        <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
          {/* Pinned "All Inbox" Conversation */}
          <button
            type="button"
            onClick={() => setSelectedThreadKey('ALL')}
            className={`w-full px-3.5 py-3 flex items-center gap-3 text-left transition-colors cursor-pointer ${
              selectedThreadKey === 'ALL' ? 'bg-slate-100/90' : 'hover:bg-slate-50'
            }`}
          >
            <div className="w-10 h-10 rounded-full bg-slate-900 text-white flex items-center justify-center shrink-0">
              <Inbox className="w-5 h-5" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <span className="font-display text-sm font-bold text-slate-900 truncate">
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
                    className={`min-w-[20px] h-5 px-1.5 rounded-full text-[11px] font-bold font-mono tabular-nums inline-flex items-center justify-center shrink-0 ${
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

          {/* Grouped Sender Conversations */}
          {loading ? (
            <div className="p-3.5 space-y-3">
              {[1, 2, 3].map((n) => (
                <div key={n} className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-full bg-slate-100 shrink-0" />
                  <div className="flex-1 space-y-1.5">
                    <div className="h-3.5 w-28 bg-slate-100 rounded" />
                    <div className="h-3 w-44 bg-slate-100 rounded" />
                  </div>
                </div>
              ))}
            </div>
          ) : visibleSidebarThreads.length === 0 ? (
            <div className="px-5 py-10 text-center">
              <p className="text-xs font-semibold text-slate-700">No matching senders</p>
              <p className="text-[11px] text-slate-500 mt-1">
                Incoming files from staff phones appear here grouped by sender.
              </p>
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
                  className={`w-full px-3.5 py-3 flex items-center gap-3 text-left transition-colors cursor-pointer ${
                    active ? 'bg-slate-100/90' : 'hover:bg-slate-50'
                  }`}
                >
                  <UserAvatar
                    name={thread.senderName}
                    role={thread.senderRole}
                    avatarUrl={thread.senderAvatar}
                    size="md"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="text-sm font-semibold text-slate-900 truncate">
                          {thread.displayName}
                        </span>
                        {thread.senderName.trim() && (
                          <span className="text-[11px] text-slate-500 shrink-0">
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
                          className={`min-w-[20px] h-5 px-1.5 rounded-full text-[11px] font-bold font-mono tabular-nums inline-flex items-center justify-center shrink-0 ${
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
      </aside>

      {/* ================================================================= */}
      {/* RIGHT MAIN CHAT AREA                                              */}
      {/* ================================================================= */}
      <section className="flex-1 flex flex-col min-w-0 bg-[#edf1f5]">
        {/* Chat Thread Header */}
        <header className="h-14 shrink-0 bg-white border-b border-slate-200 px-5 flex items-center justify-between gap-4">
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
              <h1 className="font-display text-sm font-bold text-slate-900 truncate">
                {activeThread ? activeThread.displayName : 'All Inbox'}
              </h1>
              <div className="flex items-center gap-1.5 text-xs text-slate-500 truncate">
                {activeThread && (
                  <>
                    <span>{activeThread.senderRole}</span>
                    <span aria-hidden="true">·</span>
                  </>
                )}
                <span className="font-mono tabular-nums">
                  {activeThread ? activeThread.pendingCount : globalCounts.pending} pending
                </span>
                <span aria-hidden="true">·</span>
                <span>Receiving: {receivingPc}</span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {globalCounts.urgent > 0 && quickFilter !== 'urgent' && (
              <button
                type="button"
                onClick={() => setQuickFilter('urgent')}
                className="h-8 px-3 rounded-lg bg-red-50 hover:bg-red-100 border border-red-200 text-red-700 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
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
                className="h-8 px-2.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold whitespace-nowrap cursor-pointer"
              >
                Show all
              </button>
            )}
          </div>
        </header>

        {/* Auto-Save / Action Error Notice */}
        {(autoSaveError || actionError) && (
          <div
            role="alert"
            className="mx-5 mt-3 px-3.5 py-2 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-center justify-between gap-3 shrink-0"
          >
            <span>{actionError || autoSaveError}</span>
            <button
              type="button"
              onClick={() => {
                if (actionError) setActionError(null);
                if (autoSaveError) onDismissAutoSaveError();
              }}
              aria-label="Dismiss error"
              className="text-amber-700 hover:text-amber-950 p-1 cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Live Chat Bubbles Stream */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3.5">
          {chatFeed.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center px-6 py-12">
              <div className="w-12 h-12 rounded-2xl bg-white border border-slate-200 flex items-center justify-center mb-3">
                <Inbox className="w-5 h-5 text-slate-400" />
              </div>
              <p className="font-display text-sm font-bold text-slate-900">
                {activeThread
                  ? `No matching messages from ${activeThread.displayName}`
                  : receivingPc === 'All PCs'
                    ? 'No messages received yet'
                    : `No messages for ${receivingPc} yet`}
              </p>
              <p className="text-xs text-slate-500 mt-1 max-w-sm">
                Files, photos, voice instructions, and notes sent from staff phones arrive here live.
              </p>
            </div>
          ) : (
            chatFeed.map((entry) => {
              const time = formatRelativeTime(new Date(entry.createdAtMs));

              // PC -> Mobile Outgoing Bubble (Right side)
              if (entry.kind === 'return') {
                const ret = entry.item;
                const isText = isTextOnlyTransfer(ret);
                const isDeleting = busyId === ret.id;

                return (
                  <div key={entry.id} className="flex justify-end">
                    <div className="max-w-md bg-slate-900 text-white rounded-2xl rounded-br-sm px-3.5 py-2.5 shadow-2xs space-y-2">
                      <div className="flex items-center justify-between gap-4 text-[11px] text-slate-300">
                        <span className="font-semibold text-orange-400">
                          Sent to {ret.recipientRole}
                        </span>
                        <div className="inline-flex items-center gap-2 font-mono tabular-nums">
                          <span>{time.clock}</span>
                          <button
                            type="button"
                            disabled={isDeleting}
                            onClick={() => void handleDeleteReturn(ret)}
                            aria-label="Delete sent item"
                            className="text-slate-400 hover:text-red-400 cursor-pointer disabled:opacity-40"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      </div>

                      {isText ? (
                        <p className="text-sm text-white whitespace-pre-wrap break-words leading-snug">
                          {ret.note || ret.fileName}
                        </p>
                      ) : (
                        <>
                          <div className="flex items-center gap-2.5 bg-white/10 rounded-xl p-2">
                            <FileTypeIcon ext={ret.fileExt} size="sm" />
                            <div className="min-w-0 flex-1">
                              <p className="text-xs font-semibold text-white truncate">
                                {ret.fileName}
                              </p>
                              <p className="text-[11px] text-slate-300 font-mono tabular-nums">
                                {getFileCategory(ret.fileExt)} · {formatFileSize(ret.fileSize)}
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
              const isImage =
                !isText &&
                !isVoiceOnly &&
                getFileCategory(item.fileExt) === 'Image' &&
                item.fileExt.toLowerCase() !== 'heic';
              const canDirectPrint = !isText && !isVoiceOnly && isDirectlyPrintable(item.fileExt);
              const isBusy = busyId === item.id;
              const isPrinting = printingId === item.id;
              const isDownloading = downloadingId === item.id;
              const isCopied = copiedId === item.id;

              return (
                <div key={entry.id} className="space-y-1.5">
                  <div className="flex items-start gap-2.5 max-w-2xl">
                    <UserAvatar
                      name={item.senderName}
                      role={item.senderRole}
                      avatarUrl={item.senderAvatar}
                      size="sm"
                      className="mt-0.5"
                    />

                    <div
                      className={`flex-1 min-w-0 rounded-2xl rounded-tl-sm border px-3.5 py-2.5 shadow-2xs space-y-2.5 transition-colors ${
                        isUrgentPending
                          ? 'bg-red-50/90 border-red-300'
                          : isDone
                            ? 'bg-white/75 border-slate-200/80'
                            : 'bg-white border-slate-200'
                      }`}
                    >
                      {/* Clean Unboxed Header Metadata Line */}
                      <div className="flex items-center justify-between gap-3 flex-wrap text-xs">
                        <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                          <span className="font-display font-bold text-slate-900">
                            {item.senderName.trim() || item.senderRole}
                          </span>
                          {item.senderName.trim() && (
                            <>
                              <span className="text-slate-300" aria-hidden="true">·</span>
                              <span className="text-slate-500 font-medium">{item.senderRole}</span>
                            </>
                          )}
                          <span className="text-slate-300" aria-hidden="true">·</span>
                          <TaskMiniLabel tag={item.taskTag} />
                          {isUrgent && (
                            <>
                              <span className="text-slate-300" aria-hidden="true">·</span>
                              <span className="font-bold text-red-600 inline-flex items-center gap-0.5">
                                <AlertTriangle className="w-3 h-3 shrink-0" />
                                <span>URGENT</span>
                              </span>
                            </>
                          )}
                          <span className="text-slate-300" aria-hidden="true">·</span>
                          <span className="text-[11px] text-slate-500 inline-flex items-center gap-1">
                            {item.transferMode === 'wifi' ? (
                              <>
                                <Wifi className="w-3 h-3 text-emerald-600 shrink-0" />
                                <span className="text-emerald-700 font-medium">Direct Wi-Fi</span>
                              </>
                            ) : (
                              <>
                                <Cloud className="w-3 h-3 text-sky-600 shrink-0" />
                                <span>Cloud</span>
                              </>
                            )}
                          </span>
                          {savedTransferIds.has(item.id) && (
                            <>
                              <span className="text-slate-300" aria-hidden="true">·</span>
                              <span className="text-[11px] font-semibold text-emerald-700 inline-flex items-center gap-0.5">
                                <Check className="w-3 h-3 shrink-0" />
                                <span>Saved</span>
                              </span>
                            </>
                          )}
                        </div>

                        <span className="text-[11px] text-slate-400 font-mono tabular-nums shrink-0">
                          {time.clock} · {time.relative}
                        </span>
                      </div>

                      {/* Image Preview Thumbnail */}
                      {isImage && (
                        <TransferImageThumb
                          transfer={item}
                          onClick={() => onOpenPreview(item)}
                        />
                      )}

                      {/* Document Card (for non-text, non-voice files) */}
                      {!isText && !isVoiceOnly && (
                        <div className="flex items-center gap-2.5 bg-slate-50 border border-slate-200/80 rounded-xl p-2.5">
                          <FileTypeIcon ext={item.fileExt} size="sm" />
                          <div className="min-w-0 flex-1">
                            <button
                              type="button"
                              onClick={() => onOpenPreview(item)}
                              className={`text-sm font-semibold text-left truncate block w-full hover:underline cursor-pointer ${
                                isDone ? 'text-slate-500 line-through' : 'text-slate-900'
                              }`}
                              title={item.fileName}
                            >
                              {item.fileName}
                            </button>
                            <p className="text-[11px] text-slate-500 font-mono tabular-nums">
                              {getFileCategory(item.fileExt)} · {formatFileSize(item.fileSize)} · To:{' '}
                              {item.targetPc}
                            </p>
                          </div>
                        </div>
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
                          className={`text-sm whitespace-pre-wrap break-words leading-relaxed ${
                            isDone ? 'text-slate-500 line-through' : 'text-slate-900'
                          }`}
                        >
                          {item.note || item.fileName}
                        </p>
                      ) : item.note ? (
                        <p className="text-sm text-slate-700 whitespace-pre-wrap break-words leading-snug">
                          {item.note}
                        </p>
                      ) : null}

                      {/* 1-Click Action Row */}
                      <div className="pt-1 border-t border-slate-100 flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {isText ? (
                            <button
                              type="button"
                              onClick={() => void handleCopyText(item)}
                              className={`h-8 px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                                isCopied
                                  ? 'bg-emerald-600 text-white'
                                  : 'bg-slate-900 hover:bg-slate-800 text-white'
                              }`}
                            >
                              {isCopied ? (
                                <>
                                  <Check className="w-3.5 h-3.5" />
                                  <span>Copied!</span>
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
                                className="h-8 px-3 rounded-lg bg-orange-600 hover:bg-orange-700 disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                              >
                                {isPrinting ? (
                                  <>
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                    <span>Printing...</span>
                                  </>
                                ) : (
                                  <>
                                    <Printer className="w-3.5 h-3.5" />
                                    <span>Print</span>
                                  </>
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={() => onOpenPreview(item)}
                                className="h-8 px-2.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-semibold transition-colors cursor-pointer"
                              >
                                Open
                              </button>
                              <button
                                type="button"
                                disabled={isDownloading}
                                onClick={() => void handleDirectDownload(item)}
                                className="h-8 px-2.5 rounded-lg bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-50"
                              >
                                {isDownloading ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <Download className="w-3.5 h-3.5" />
                                )}
                                <span>Download</span>
                              </button>
                            </>
                          ) : !isVoiceOnly ? (
                            <>
                              <button
                                type="button"
                                disabled={isDownloading}
                                onClick={() => void handleDirectDownload(item)}
                                className="h-8 px-3 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                              >
                                {isDownloading ? (
                                  <>
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                    <span>Saving...</span>
                                  </>
                                ) : (
                                  <>
                                    <Download className="w-3.5 h-3.5" />
                                    <span>Download</span>
                                  </>
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={() => onOpenPreview(item)}
                                className="h-8 px-2.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-semibold transition-colors cursor-pointer"
                              >
                                Open
                              </button>
                            </>
                          ) : null}

                          <button
                            type="button"
                            onClick={() => {
                              setReplyTarget(item);
                              setComposerFile(null);
                              composerInputRef.current?.focus();
                            }}
                            className="h-8 px-2.5 rounded-lg bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer"
                          >
                            <Reply className="w-3.5 h-3.5" />
                            <span>Reply</span>
                          </button>
                        </div>

                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleToggle(item)}
                            className={`h-8 px-2.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-50 ${
                              isDone
                                ? 'bg-emerald-50 border-emerald-200 text-emerald-800 hover:bg-emerald-100'
                                : 'bg-white border-amber-300 text-amber-800 hover:bg-amber-50'
                            }`}
                          >
                            {isDone ? (
                              <>
                                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                                <span>Done</span>
                              </>
                            ) : (
                              <>
                                <Clock className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                                <span>Mark Done</span>
                              </>
                            )}
                          </button>

                          {confirmDeleteId === item.id ? (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleDelete(item)}
                                className="h-8 px-2.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold cursor-pointer"
                              >
                                Delete
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(null)}
                                aria-label="Cancel delete"
                                className="h-8 w-7 flex items-center justify-center text-slate-500 hover:text-slate-900 rounded-lg cursor-pointer"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(item.id)}
                              aria-label={`Delete ${item.fileName}`}
                              className="h-8 w-8 flex items-center justify-center text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Right-aligned PC Quick Reply Bubble for this item */}
                  {item.pcReply && (
                    <div className="flex justify-end">
                      <div className="max-w-md bg-slate-900 text-white rounded-2xl rounded-br-sm px-3.5 py-2 shadow-2xs space-y-1">
                        <p className="text-[11px] text-slate-400 truncate">
                          Re: {isText ? item.note : item.fileName}
                        </p>
                        <p className="text-sm font-medium text-white break-words">
                          {item.pcReply}
                        </p>
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )}
          <div ref={chatEndRef} />
        </div>

        {/* Bottom WhatsApp-style PC Reply & Reverse File Attachment Bar */}
        <div className="shrink-0 bg-white border-t border-slate-200 px-4 py-2.5 space-y-2">
          {/* Quoted Reply Context OR Recipient Role + Quick Chips Strip */}
          <div className="flex items-center justify-between gap-2 flex-wrap">
            {replyTarget ? (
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
                  To mobile:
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
                      {role === 'All' ? 'All Staff' : role}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* 1-Tap Quick Reply Chips */}
            {effectiveReplyTarget && !composerFile && (
              <div className="flex items-center gap-1.5 flex-wrap">
                {QUICK_REPLY_CHIPS.map((chip) => (
                  <button
                    key={chip.label}
                    type="button"
                    disabled={composerSending}
                    onClick={() => void handleQuickChipClick(chip.label, chip.markDone)}
                    className="px-2.5 py-1 rounded-md text-[11px] font-semibold bg-slate-50 border border-slate-200 hover:border-orange-300 hover:bg-orange-50 text-slate-700 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {chip.label}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Attached File Chip for PC -> Mobile Send */}
          {composerFile && (
            <div className="flex items-center justify-between gap-2 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <FileTypeIcon
                  ext={composerFile.name.split('.').pop()?.toLowerCase() || 'file'}
                  size="sm"
                />
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-slate-900 truncate">
                    {composerFile.name}
                  </p>
                  <p className="text-[11px] text-slate-500 font-mono tabular-nums">
                    {formatFileSize(composerFile.size)} · Sending to {composerRecipient}
                  </p>
                </div>
              </div>
              {composerSending ? (
                <span className="text-xs font-mono tabular-nums text-orange-700 font-semibold">
                  {composerProgress}%
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => setComposerFile(null)}
                  aria-label="Remove attached file"
                  className="p-1 text-slate-400 hover:text-slate-900 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          )}

          {/* Input Row */}
          <form onSubmit={(e) => void handleComposerSubmit(e)} className="flex items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept={FILE_INPUT_ACCEPT}
              onChange={handleComposerFilePick}
              className="sr-only"
            />
            <button
              type="button"
              disabled={composerSending}
              onClick={() => fileInputRef.current?.click()}
              aria-label="Attach file to send to mobile"
              title="Send file (PDF, Image, Excel, Word, PPTX) back to mobile"
              className="w-10 h-10 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-700 flex items-center justify-center shrink-0 transition-colors cursor-pointer disabled:opacity-50"
            >
              <Paperclip className="w-4 h-4" />
            </button>

            <input
              ref={composerInputRef}
              type="text"
              value={composerText}
              disabled={composerSending}
              onChange={(e) => setComposerText(e.target.value)}
              maxLength={
                replyTarget ? BLUEPRINT_LIMITS.PC_REPLY_MAX_LENGTH : BLUEPRINT_LIMITS.NOTE_MAX_LENGTH
              }
              placeholder={
                replyTarget
                  ? `Reply to ${replyTarget.senderName.trim() || replyTarget.senderRole}...`
                  : composerFile
                    ? `Add note for ${composerRecipient} (optional)...`
                    : `Send reply or message to ${composerRecipient} mobile...`
              }
              className="flex-1 min-w-0 h-10 px-4 rounded-full bg-slate-100 border border-transparent focus:bg-white focus:border-slate-300 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none transition-colors disabled:opacity-50"
            />

            <button
              type="submit"
              disabled={composerSending || (!composerText.trim() && !composerFile)}
              className="h-10 px-4 rounded-full bg-slate-900 hover:bg-slate-800 disabled:bg-slate-200 disabled:text-slate-400 text-white text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 transition-colors cursor-pointer disabled:cursor-not-allowed"
            >
              {composerSending ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Send className="w-3.5 h-3.5" />
              )}
              <span>Send</span>
            </button>
          </form>
        </div>
      </section>
    </div>
  );
}
