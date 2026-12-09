import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Clock,
  Cloud,
  Copy,
  Download,
  FolderDown,
  Loader2,
  Mail,
  MessageSquare,
  Pencil,
  Play,
  Printer,
  Search,
  Send,
  Square,
  Trash2,
  Wifi,
  X,
} from 'lucide-react';
import { downloadTransferDirectly, printTransferDirectly } from '../lib/directPrint';
import { isUrgentTransfer } from '../lib/pcAlerts';
import {
  formatFileSize,
  formatRelativeTime,
  getFileCategory,
  isDirectlyPrintable,
  isTextOnlyTransfer,
  isVoiceOnlyTransfer,
} from '../lib/validation';
import { base64AudioToBlob, formatVoiceDuration } from '../lib/voiceNote';
import {
  BLUEPRINT_LIMITS,
  SENDER_ROLES,
  TASK_TAGS,
  type FileTransfer,
  type SenderRole,
  type TargetPc,
  type TaskTag,
  type TransferStatus,
} from '../types';
import { FileTypeIcon } from './FileTypeIcon';

const QUICK_REPLY_CHIPS = [
  { label: 'Done', markDone: true },
  { label: 'Emailed', markDone: true },
  { label: 'Resend clear photo', markDone: false },
] as const;

interface OfficeInboxViewProps {
  officeName: string;
  receivingPc: TargetPc;
  transfers: FileTransfer[];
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

type StatusFilter = 'all' | TransferStatus;
type TaskFilter = 'all' | TaskTag;
type SenderFilter = 'all' | SenderRole;

function TaskTextLabel({ tag }: { tag: TaskTag }) {
  if (tag === 'Print') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-800 whitespace-nowrap">
        <Printer className="w-3.5 h-3.5 text-amber-600 shrink-0" />
        <span>Print</span>
      </span>
    );
  }
  if (tag === 'Email') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-800 whitespace-nowrap">
        <Mail className="w-3.5 h-3.5 text-blue-600 shrink-0" />
        <span>Email</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 whitespace-nowrap">
      <FolderDown className="w-3.5 h-3.5 text-slate-500 shrink-0" />
      <span>Save</span>
    </span>
  );
}

export function OfficeInboxView({
  officeName,
  receivingPc,
  transfers,
  savedTransferIds,
  autoSaveError,
  onDismissAutoSaveError,
  loading,
  onRenameOffice,
  onOpenPreview,
  onToggleStatus,
  onSendReply,
  onDeleteTransfer,
}: OfficeInboxViewProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [taskFilter, setTaskFilter] = useState<TaskFilter>('all');
  const [senderFilter, setSenderFilter] = useState<SenderFilter>('all');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [printingId, setPrintingId] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState(false);
  const [draftOfficeName, setDraftOfficeName] = useState(officeName);

  // Inline voice playback state
  const [playingVoiceId, setPlayingVoiceId] = useState<string | null>(null);
  const voiceAudioRef = useRef<HTMLAudioElement | null>(null);
  const voiceUrlRef = useRef<string | null>(null);

  // Inline quick-reply state
  const [replyOpenId, setReplyOpenId] = useState<string | null>(null);
  const [replyDraft, setReplyDraft] = useState('');
  const [replySendingId, setReplySendingId] = useState<string | null>(null);

  const copyTimerRef = useRef<number | null>(null);

  const stopVoicePlayback = useCallback(() => {
    if (voiceAudioRef.current) {
      voiceAudioRef.current.pause();
      voiceAudioRef.current = null;
    }
    if (voiceUrlRef.current) {
      URL.revokeObjectURL(voiceUrlRef.current);
      voiceUrlRef.current = null;
    }
    setPlayingVoiceId(null);
  }, []);

  useEffect(() => {
    return () => {
      stopVoicePlayback();
    };
  }, [stopVoicePlayback]);

  const pcTransfers = useMemo(() => {
    if (receivingPc === 'All PCs') return transfers;
    return transfers.filter(
      (item) => item.targetPc === receivingPc || item.targetPc === 'All PCs'
    );
  }, [transfers, receivingPc]);

  const metrics = useMemo(() => {
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);

    let pending = 0;
    let printPending = 0;
    let doneToday = 0;

    for (const item of pcTransfers) {
      if (item.status === 'pending') {
        pending += 1;
        if (item.taskTag === 'Print') printPending += 1;
      } else {
        const updatedDate = item.updatedAt ? item.updatedAt.toDate() : null;
        if (!updatedDate || updatedDate >= startOfToday) {
          doneToday += 1;
        }
      }
    }

    return {
      pending,
      printPending,
      doneToday,
      total: pcTransfers.length,
    };
  }, [pcTransfers]);

  const filteredTransfers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = pcTransfers.filter((item) => {
      if (statusFilter !== 'all' && item.status !== statusFilter) return false;
      if (taskFilter !== 'all' && item.taskTag !== taskFilter) return false;
      if (senderFilter !== 'all' && item.senderRole !== senderFilter) return false;
      if (q) {
        const haystack =
          `${item.fileName} ${item.note} ${item.senderRole} ${item.senderName} ${item.taskTag} ${item.targetPc}`.toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });

    // Pin pending Urgent items to the very top while keeping chronological order within groups
    return filtered.sort((a, b) => {
      const aUrgentPending = a.status === 'pending' && isUrgentTransfer(a) ? 1 : 0;
      const bUrgentPending = b.status === 'pending' && isUrgentTransfer(b) ? 1 : 0;
      return bUrgentPending - aUrgentPending;
    });
  }, [pcTransfers, searchQuery, statusFilter, taskFilter, senderFilter]);

  const hasActiveFilters =
    searchQuery.trim().length > 0 ||
    statusFilter !== 'all' ||
    taskFilter !== 'all' ||
    senderFilter !== 'all';

  const clearFilters = () => {
    setSearchQuery('');
    setStatusFilter('all');
    setTaskFilter('all');
    setSenderFilter('all');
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
    try {
      await onDeleteTransfer(item);
    } finally {
      setBusyId(null);
    }
  };

  const handleCopyText = async (item: FileTransfer) => {
    const textToCopy = item.note.trim() || item.fileName;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(textToCopy);
      } else {
        const textarea = document.createElement('textarea');
        textarea.value = textToCopy;
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        document.body.removeChild(textarea);
      }
      setCopiedId(item.id);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedId((current) => (current === item.id ? null : current));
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
      setPrintingId((current) => (current === item.id ? null : current));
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
      setDownloadingId((current) => (current === item.id ? null : current));
    }
  };

  const handleToggleVoicePlay = (item: FileTransfer) => {
    if (!item.voiceNoteData) return;
    if (playingVoiceId === item.id) {
      stopVoicePlayback();
      return;
    }
    stopVoicePlayback();
    try {
      const blob = base64AudioToBlob(item.voiceNoteData, item.voiceNoteMimeType || 'audio/webm');
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      voiceAudioRef.current = audio;
      voiceUrlRef.current = url;
      audio.onended = () => stopVoicePlayback();
      audio.onerror = () => {
        stopVoicePlayback();
        setActionError('Could not play this voice note.');
      };
      setPlayingVoiceId(item.id);
      void audio.play().catch(() => {
        stopVoicePlayback();
        setActionError('Could not play this voice note.');
      });
    } catch {
      stopVoicePlayback();
      setActionError('Could not play this voice note.');
    }
  };

  const handleOpenReply = (item: FileTransfer) => {
    if (replyOpenId === item.id) {
      setReplyOpenId(null);
      setReplyDraft('');
      return;
    }
    setReplyOpenId(item.id);
    setReplyDraft(item.pcReply || '');
  };

  const handleSubmitReply = async (item: FileTransfer, text: string, markDone = false) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    setActionError(null);
    setReplySendingId(item.id);
    try {
      await onSendReply(item, trimmed, markDone);
      setReplyOpenId(null);
      setReplyDraft('');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not send reply.');
    } finally {
      setReplySendingId(null);
    }
  };

  const handleSaveOfficeName = async () => {
    const trimmed = draftOfficeName.trim();
    setEditingName(false);
    if (!trimmed || trimmed === officeName) {
      setDraftOfficeName(officeName);
      return;
    }
    await onRenameOffice(trimmed);
  };

  return (
    <div className="max-w-7xl mx-auto px-6 py-4 space-y-3.5">
      {(autoSaveError || actionError) && (
        <div
          role="alert"
          className="px-3.5 py-2 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-center justify-between gap-3"
        >
          <span>{actionError || autoSaveError}</span>
          <button
            type="button"
            onClick={() => {
              if (actionError) setActionError(null);
              if (autoSaveError) onDismissAutoSaveError();
            }}
            aria-label="Dismiss notice"
            className="text-amber-700 hover:text-amber-950 p-0.5 rounded cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Compact Top Title + Inline Summary Counters */}
      <div className="flex items-center justify-between gap-6">
        <div className="min-w-0">
          {editingName ? (
            <div className="flex items-center gap-2">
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
                className="min-h-[36px] px-2.5 py-1 bg-white border border-amber-600 rounded-lg font-display text-lg font-bold text-slate-900 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => void handleSaveOfficeName()}
                aria-label="Save office name"
                className="min-h-[36px] min-w-[36px] flex items-center justify-center bg-slate-900 text-white rounded-lg hover:bg-slate-800 cursor-pointer"
              >
                <Check className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setEditingName(false);
                  setDraftOfficeName(officeName);
                }}
                aria-label="Cancel rename"
                className="min-h-[36px] min-w-[36px] flex items-center justify-center bg-white border border-slate-200 text-slate-600 rounded-lg hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <h1 className="font-display text-xl font-bold tracking-tight text-slate-900 truncate">
                {officeName}
              </h1>
              <button
                type="button"
                onClick={() => {
                  setDraftOfficeName(officeName);
                  setEditingName(true);
                }}
                aria-label="Rename office"
                className="min-h-[32px] min-w-[32px] flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 rounded-lg transition-colors cursor-pointer shrink-0"
              >
                <Pencil className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>

        {/* Compact Hairline-Divided KPI Strip */}
        <div className="bg-white border border-slate-200 rounded-lg inline-flex items-center divide-x divide-slate-200 shrink-0">
          <div className="px-4 py-1.5 flex items-baseline gap-2">
            <span className="text-xs text-slate-500">Pending</span>
            <span className="font-mono text-sm font-semibold tabular-nums text-amber-700">
              {metrics.pending}
            </span>
          </div>
          <div className="px-4 py-1.5 flex items-baseline gap-2">
            <span className="text-xs text-slate-500">Print</span>
            <span className="font-mono text-sm font-semibold tabular-nums text-slate-900">
              {metrics.printPending}
            </span>
          </div>
          <div className="px-4 py-1.5 flex items-baseline gap-2">
            <span className="text-xs text-slate-500">Done</span>
            <span className="font-mono text-sm font-semibold tabular-nums text-emerald-700">
              {metrics.doneToday}
            </span>
          </div>
          <div className="px-4 py-1.5 flex items-baseline gap-2">
            <span className="text-xs text-slate-500">Total</span>
            <span className="font-mono text-sm font-semibold tabular-nums text-slate-900">
              {metrics.total}
            </span>
          </div>
        </div>
      </div>

      {/* Compact Single-Row Filter & Search Bar */}
      <div className="flex items-center justify-between gap-3">
        <div className="relative flex-1 max-w-sm">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search files, notes, sender..."
            aria-label="Search received files"
            className="w-full min-h-[38px] pl-9 pr-3 py-1.5 bg-white border border-slate-200 rounded-lg text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-amber-600 focus:ring-2 focus:ring-amber-600/15"
          />
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <div
            role="group"
            aria-label="Filter by status"
            className="inline-flex items-center p-0.5 bg-slate-200/70 rounded-lg"
          >
            {(['all', 'pending', 'done'] as const).map((status) => (
              <button
                key={status}
                type="button"
                onClick={() => setStatusFilter(status)}
                className={`px-3 py-1 min-h-[32px] text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  statusFilter === status
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {status === 'all' ? 'All' : status === 'pending' ? 'Pending' : 'Done'}
              </button>
            ))}
          </div>

          <div
            role="group"
            aria-label="Filter by task"
            className="inline-flex items-center p-0.5 bg-slate-200/70 rounded-lg"
          >
            <button
              type="button"
              onClick={() => setTaskFilter('all')}
              className={`px-2.5 py-1 min-h-[32px] text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                taskFilter === 'all'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              All Tasks
            </button>
            {TASK_TAGS.map((tag) => (
              <button
                key={tag}
                type="button"
                onClick={() => setTaskFilter(tag)}
                className={`px-2.5 py-1 min-h-[32px] text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  taskFilter === tag
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tag}
              </button>
            ))}
          </div>

          <select
            value={senderFilter}
            onChange={(e) => setSenderFilter(e.target.value as SenderFilter)}
            aria-label="Filter by sender"
            className="min-h-[36px] px-2.5 py-1 bg-white border border-slate-200 rounded-lg text-xs font-semibold text-slate-700 focus:outline-none focus:border-amber-600 cursor-pointer"
          >
            <option value="all">All Senders</option>
            {SENDER_ROLES.map((role) => (
              <option key={role} value={role}>
                {role}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Main High-Density Desktop Inbox Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading ? (
          <div className="divide-y divide-slate-100">
            {[1, 2, 3, 4].map((row) => (
              <div key={row} className="px-4 py-3 flex items-center gap-4">
                <div className="w-8 h-8 rounded-md bg-slate-100 shrink-0" />
                <div className="flex-1 space-y-1.5">
                  <div className="h-3.5 w-52 bg-slate-100 rounded" />
                  <div className="h-3 w-32 bg-slate-100 rounded" />
                </div>
                <div className="h-7 w-20 bg-slate-100 rounded-lg" />
                <div className="h-7 w-24 bg-slate-100 rounded-lg" />
              </div>
            ))}
          </div>
        ) : pcTransfers.length === 0 ? (
          <div className="px-6 py-16 text-center">
            <p className="font-display text-base font-semibold text-slate-900">
              {receivingPc === 'All PCs'
                ? 'No files received yet'
                : `No files for ${receivingPc} yet`}
            </p>
            <p className="text-xs text-slate-500 mt-1">
              Files sent from staff phones appear here automatically.
            </p>
          </div>
        ) : filteredTransfers.length === 0 ? (
          <div className="px-6 py-12 text-center">
            <p className="text-sm font-semibold text-slate-900">No matching files</p>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={clearFilters}
                className="mt-3 min-h-[36px] px-3.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-semibold rounded-lg transition-colors cursor-pointer"
              >
                Clear filters
              </button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-semibold text-slate-500">
                  <th className="py-2.5 pl-4 pr-3">File</th>
                  <th className="py-2.5 px-3">Sender</th>
                  <th className="py-2.5 px-3">Task</th>
                  <th className="py-2.5 px-3">Note</th>
                  <th className="py-2.5 px-3">Time</th>
                  <th className="py-2.5 px-3">Status</th>
                  <th className="py-2.5 pl-3 pr-4 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredTransfers.map((item) => {
                  const time = formatRelativeTime(
                    item.createdAt ? item.createdAt.toDate() : null
                  );
                  const isDone = item.status === 'done';
                  const isBusy = busyId === item.id;
                  const isText = isTextOnlyTransfer(item);
                  const isVoiceOnly = isVoiceOnlyTransfer(item);
                  const hasVoice = Boolean(item.voiceNoteData);
                  const isPlayingVoice = playingVoiceId === item.id;
                  const canDirectPrint = !isText && !isVoiceOnly && isDirectlyPrintable(item.fileExt);
                  const isUrgent = isUrgentTransfer(item);
                  const isUrgentPending = !isDone && isUrgent;
                  const isCopied = copiedId === item.id;
                  const isPrinting = printingId === item.id;
                  const isDownloading = downloadingId === item.id;
                  const isReplyOpen = replyOpenId === item.id;
                  const isReplySending = replySendingId === item.id;

                  return (
                    <Fragment key={item.id}>
                      <tr
                        className={`transition-colors ${
                          isUrgentPending
                            ? 'bg-red-50/45 hover:bg-red-50/75'
                            : isDone
                              ? 'bg-slate-50/50 hover:bg-slate-50'
                              : 'hover:bg-amber-50/30'
                        }`}
                      >
                        <td
                          className={`py-2.5 pr-3 max-w-[300px] ${
                            isUrgentPending
                              ? 'border-l-4 border-l-red-500 pl-3'
                              : 'pl-4'
                          }`}
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <FileTypeIcon
                              ext={isText ? 'txt' : isVoiceOnly ? 'webm' : item.fileExt}
                              size="sm"
                            />
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 min-w-0">
                                {isVoiceOnly ? (
                                  <button
                                    type="button"
                                    onClick={() => handleToggleVoicePlay(item)}
                                    className={`text-sm font-semibold text-left truncate block min-w-0 hover:underline cursor-pointer ${
                                      isDone ? 'text-slate-500 line-through' : 'text-slate-900'
                                    }`}
                                    title="Play voice note"
                                  >
                                    Voice Note (
                                    {formatVoiceDuration(item.voiceNoteDurationSec ?? 0)})
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => onOpenPreview(item)}
                                    className={`text-sm font-semibold text-left truncate block min-w-0 hover:underline cursor-pointer ${
                                      isDone ? 'text-slate-500 line-through' : 'text-slate-900'
                                    }`}
                                    title={isText ? item.note : item.fileName}
                                  >
                                    {isText ? item.note || 'Quick Message' : item.fileName}
                                  </button>
                                )}
                                {isUrgent && (
                                  <span
                                    className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold tracking-wide leading-none border whitespace-nowrap shrink-0 ${
                                      isDone
                                        ? 'bg-slate-100 border-slate-200 text-slate-500'
                                        : 'bg-red-100 border-red-300 text-red-700'
                                    }`}
                                  >
                                    URGENT
                                  </span>
                                )}
                              </div>
                              <div className="mt-0.5 flex items-center gap-1.5 flex-wrap">
                                {isVoiceOnly ? (
                                  <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold leading-none border bg-rose-50 border-rose-200/80 text-rose-700 whitespace-nowrap">
                                    Voice
                                  </span>
                                ) : isText ? (
                                  <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold leading-none border bg-violet-50 border-violet-200/80 text-violet-700 whitespace-nowrap">
                                    Text
                                  </span>
                                ) : (
                                  <span className="text-[11px] text-slate-500 font-mono tabular-nums">
                                    {getFileCategory(item.fileExt)} · {formatFileSize(item.fileSize)}
                                  </span>
                                )}
                                <span
                                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold leading-none border whitespace-nowrap ${
                                    item.transferMode === 'wifi'
                                      ? 'bg-emerald-50 border-emerald-200/80 text-emerald-700'
                                      : 'bg-sky-50 border-sky-200/80 text-sky-700'
                                  }`}
                                >
                                  {item.transferMode === 'wifi' ? (
                                    <>
                                      <Wifi className="w-2.5 h-2.5 shrink-0" />
                                      <span>Direct Wi-Fi</span>
                                    </>
                                  ) : (
                                    <>
                                      <Cloud className="w-2.5 h-2.5 shrink-0" />
                                      <span>Cloud</span>
                                    </>
                                  )}
                                </span>
                                {savedTransferIds.has(item.id) && (
                                  <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-semibold leading-none border bg-emerald-50 border-emerald-200/80 text-emerald-700 whitespace-nowrap">
                                    <Check className="w-2.5 h-2.5 shrink-0" />
                                    <span>Saved</span>
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>
                        </td>

                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            <span className="text-sm font-semibold text-slate-900">
                              {item.senderRole}
                            </span>
                            <span
                              className={`inline-flex items-center px-1.5 py-0.5 rounded text-[11px] leading-tight border whitespace-nowrap ${
                                item.targetPc === 'All PCs'
                                  ? 'bg-slate-100 border-slate-200/80 text-slate-600 font-medium'
                                  : 'bg-amber-50 border-amber-200/80 text-amber-800 font-semibold'
                              }`}
                            >
                              To: {item.targetPc}
                            </span>
                          </div>
                          {item.senderName && (
                            <span className="text-xs text-slate-500 block truncate max-w-[160px] mt-0.5">
                              {item.senderName}
                            </span>
                          )}
                        </td>

                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <TaskTextLabel tag={item.taskTag} />
                        </td>

                        <td className="py-2.5 px-3 max-w-[250px]">
                          <div className="space-y-1">
                            {hasVoice && (
                              <button
                                type="button"
                                onClick={() => handleToggleVoicePlay(item)}
                                className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-semibold border transition-colors cursor-pointer whitespace-nowrap ${
                                  isPlayingVoice
                                    ? 'bg-rose-600 border-rose-600 text-white'
                                    : 'bg-rose-50 border-rose-200 text-rose-800 hover:bg-rose-100'
                                }`}
                              >
                                {isPlayingVoice ? (
                                  <Square className="w-2.5 h-2.5 fill-current shrink-0" />
                                ) : (
                                  <Play className="w-2.5 h-2.5 fill-current shrink-0" />
                                )}
                                <span className="font-mono tabular-nums">
                                  {isPlayingVoice
                                    ? 'Stop'
                                    : formatVoiceDuration(item.voiceNoteDurationSec ?? 0)}
                                </span>
                              </button>
                            )}
                            {item.note ? (
                              <p className="text-sm text-slate-700 line-clamp-2">{item.note}</p>
                            ) : !hasVoice && !item.pcReply ? (
                              <span className="text-xs text-slate-400">—</span>
                            ) : null}
                            {item.pcReply && (
                              <p className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-sky-50 border border-sky-200/80 text-[11px] font-medium text-sky-900 max-w-full truncate">
                                <MessageSquare className="w-2.5 h-2.5 text-sky-600 shrink-0" />
                                <span className="truncate">{item.pcReply}</span>
                              </p>
                            )}
                          </div>
                        </td>

                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <p className="text-xs font-medium text-slate-700 font-mono tabular-nums">
                            {time.clock}
                          </p>
                          <p className="text-[11px] text-slate-400 font-mono tabular-nums">
                            {time.relative}
                          </p>
                        </td>

                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleToggle(item)}
                            title={isDone ? 'Mark as Pending' : 'Mark as Done'}
                            className={`min-h-[34px] px-2.5 py-1 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 ${
                              isDone
                                ? 'bg-emerald-50 border-emerald-200 text-emerald-800 hover:bg-emerald-100/70'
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
                                <span>Pending</span>
                              </>
                            )}
                          </button>
                        </td>

                        <td className="py-2.5 pl-3 pr-4 whitespace-nowrap text-right">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            {isVoiceOnly ? (
                              <button
                                type="button"
                                onClick={() => handleToggleVoicePlay(item)}
                                className={`min-h-[34px] px-3 py-1 text-xs font-semibold rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer ${
                                  isPlayingVoice
                                    ? 'bg-rose-600 text-white'
                                    : 'bg-slate-900 hover:bg-slate-800 text-white'
                                }`}
                              >
                                {isPlayingVoice ? (
                                  <>
                                    <Square className="w-3 h-3 fill-current shrink-0" />
                                    <span>Stop</span>
                                  </>
                                ) : (
                                  <>
                                    <Play className="w-3 h-3 fill-current shrink-0" />
                                    <span>Play</span>
                                  </>
                                )}
                              </button>
                            ) : isText ? (
                              <button
                                type="button"
                                onClick={() => void handleCopyText(item)}
                                className={`min-h-[34px] px-3 py-1 text-xs font-semibold rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer ${
                                  isCopied
                                    ? 'bg-emerald-600 text-white'
                                    : 'bg-slate-900 hover:bg-slate-800 text-white'
                                }`}
                              >
                                {isCopied ? (
                                  <>
                                    <Check className="w-3.5 h-3.5 shrink-0" />
                                    <span>Copied!</span>
                                  </>
                                ) : (
                                  <>
                                    <Copy className="w-3.5 h-3.5 shrink-0" />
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
                                  className="min-h-[34px] px-3 py-1 bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white text-xs font-semibold rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                                >
                                  {isPrinting ? (
                                    <>
                                      <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                                      <span>Printing...</span>
                                    </>
                                  ) : (
                                    <>
                                      <Printer className="w-3.5 h-3.5 shrink-0" />
                                      <span>Print</span>
                                    </>
                                  )}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => onOpenPreview(item)}
                                  className="min-h-[34px] px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                                >
                                  Open
                                </button>
                              </>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  disabled={isDownloading}
                                  onClick={() => void handleDirectDownload(item)}
                                  className="min-h-[34px] px-3 py-1 bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white text-xs font-semibold rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                                >
                                  {isDownloading ? (
                                    <>
                                      <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                                      <span>Saving...</span>
                                    </>
                                  ) : (
                                    <>
                                      <Download className="w-3.5 h-3.5 shrink-0" />
                                      <span>Download</span>
                                    </>
                                  )}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => onOpenPreview(item)}
                                  className="min-h-[34px] px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                                >
                                  Open
                                </button>
                              </>
                            )}

                            <button
                              type="button"
                              onClick={() => handleOpenReply(item)}
                              aria-expanded={isReplyOpen}
                              title="Send 1-line quick reply to sender's phone"
                              className={`min-h-[34px] px-2.5 py-1 text-xs font-semibold rounded-lg border transition-colors inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer ${
                                isReplyOpen || item.pcReply
                                  ? 'bg-sky-50 border-sky-200 text-sky-800 hover:bg-sky-100'
                                  : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100'
                              }`}
                            >
                              <MessageSquare className="w-3.5 h-3.5 shrink-0" />
                              <span>Reply</span>
                            </button>

                            {confirmDeleteId === item.id ? (
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleDelete(item)}
                                  className="min-h-[34px] px-2.5 py-1 bg-red-600 hover:bg-red-700 text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer"
                                >
                                  Delete
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteId(null)}
                                  aria-label="Cancel delete"
                                  className="min-h-[34px] min-w-[30px] flex items-center justify-center text-slate-500 hover:text-slate-900 rounded-lg cursor-pointer"
                                >
                                  <X className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(item.id)}
                                aria-label={`Delete ${item.fileName}`}
                                className="min-h-[34px] min-w-[34px] flex items-center justify-center text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors cursor-pointer"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>

                      {isReplyOpen && (
                        <tr className="bg-sky-50/40">
                          <td colSpan={7} className="px-4 py-2.5">
                            <div className="flex items-center justify-between gap-2 flex-wrap">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="text-xs font-semibold text-slate-600 mr-1">
                                  Quick reply:
                                </span>
                                {QUICK_REPLY_CHIPS.map((chip) => (
                                  <button
                                    key={chip.label}
                                    type="button"
                                    disabled={isReplySending}
                                    onClick={() =>
                                      void handleSubmitReply(item, chip.label, chip.markDone)
                                    }
                                    className="px-2.5 py-1 min-h-[30px] rounded-md text-xs font-semibold bg-white border border-slate-200 hover:border-sky-300 hover:bg-sky-50 text-slate-800 transition-colors cursor-pointer disabled:opacity-50"
                                  >
                                    {chip.label}
                                  </button>
                                ))}
                              </div>

                              <form
                                onSubmit={(e) => {
                                  e.preventDefault();
                                  void handleSubmitReply(item, replyDraft, false);
                                }}
                                className="flex items-center gap-1.5 flex-1 min-w-[240px] max-w-md"
                              >
                                <input
                                  type="text"
                                  value={replyDraft}
                                  disabled={isReplySending}
                                  onChange={(e) => setReplyDraft(e.target.value)}
                                  maxLength={BLUEPRINT_LIMITS.PC_REPLY_MAX_LENGTH}
                                  placeholder="Type custom 1-line reply..."
                                  autoFocus
                                  className="flex-1 min-h-[32px] px-2.5 py-1 bg-white border border-slate-200 rounded-md text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-sky-500"
                                />
                                <button
                                  type="submit"
                                  disabled={isReplySending || !replyDraft.trim()}
                                  className="min-h-[32px] px-3 py-1 bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 text-white text-xs font-semibold rounded-md inline-flex items-center gap-1 cursor-pointer disabled:cursor-not-allowed"
                                >
                                  {isReplySending ? (
                                    <Loader2 className="w-3 h-3 animate-spin" />
                                  ) : (
                                    <Send className="w-3 h-3" />
                                  )}
                                  <span>Send</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setReplyOpenId(null);
                                    setReplyDraft('');
                                  }}
                                  aria-label="Close reply"
                                  className="min-h-[32px] min-w-[30px] flex items-center justify-center text-slate-400 hover:text-slate-800 rounded-md cursor-pointer"
                                >
                                  <X className="w-3.5 h-3.5" />
                                </button>
                              </form>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
