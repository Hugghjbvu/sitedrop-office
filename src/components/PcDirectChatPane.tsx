import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type MutableRefObject,
} from 'react';
import {
  Check,
  Cloud,
  Copy,
  Download,
  FolderCheck,
  FolderOpen,
  Forward,
  Loader2,
  Mic,
  Monitor,
  MoreVertical,
  Printer,
  Send,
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
import { downloadTransferBlob } from '../lib/officeStore';
import { buildPcSenderFolderName, openDesktopSavedFileOrFolder } from '../lib/pcAutoSave';
import {
  isDesktopPcLanAvailable,
  isPcTextOnlyMessage,
  isPcVoiceOnlyMessage,
  pcMessageToTransferAdapter,
  resolveDesktopPeerLanEndpoint,
  sendPcDirectFileMessage,
  sendPcDirectTextMessage,
  sendPcDirectVoiceMessage,
  type DesktopLanPcEndpoint,
} from '../lib/pcChatStore';
import {
  IMAGE_INPUT_ACCEPT,
  formatFileSize,
  formatRelativeTime,
  getFileCategory,
  isDirectlyPrintable,
} from '../lib/validation';
import { useHoldToRecordVoice } from '../hooks/useHoldToRecordVoice';
import {
  VoiceHoldRecordingBar,
  VoiceLockHintBadge,
  VoiceLockedRecordingRow,
} from './VoiceRecordingControls';
import type { OnlineOfficePeer } from '../lib/webrtcP2P';
import {
  BLUEPRINT_LIMITS,
  type FileTransfer,
  type OfficePc,
  type OfficePcName,
  type PcDirectMessage,
  type VoiceNoteAttachment,
} from '../types';
import {
  pcMessageToForwardable,
  type ForwardableMessage,
} from '../lib/forwardEngine';
import { getFriendlyErrorMessage } from '../lib/friendlyErrors';
import { AttachmentQueueTray } from './AttachmentQueueTray';
import { AttachPopupMenu } from './AttachPopupMenu';
import { AutoGrowTextarea } from './AutoGrowTextarea';
import { ChatFileDropZone } from './ChatFileDropZone';
import { DeleteActionModal } from './DeleteActionModal';
import { ErrorBanner } from './ErrorBanner';
import { FileTypeIcon } from './FileTypeIcon';
import { ForwardedBadge } from './ForwardedBadge';
import {
  MessageContextMenu,
  type MessageContextMenuAnchor,
} from './MessageContextMenu';
import { TransferImageThumb } from './TransferImageThumb';
import { VoiceNotePlayer } from './VoiceNotePlayer';

interface PcDirectChatPaneProps {
  myPc: OfficePcName;
  peerPc: OfficePcName;
  isPeerOnline: boolean;
  isPeerFastLan: boolean;
  officePcs: OfficePc[];
  discoveredLanPcs: DesktopLanPcEndpoint[];
  onlinePeers: OnlineOfficePeer[];
  mySessionId: string;
  messages: PcDirectMessage[];
  savedIds: ReadonlySet<string>;
  autoSaveError: string | null;
  hasOpenModal?: boolean;
  draftsByPeer?: Readonly<Record<string, ScopedComposerDraft>>;
  onUpdatePeerDraft?: (
    peerPc: OfficePcName,
    updater: (prev: ScopedComposerDraft) => ScopedComposerDraft
  ) => void;
  sendingPeers?: ReadonlySet<string>;
  onSetPeerSending?: (peerPc: OfficePcName, sending: boolean) => void;
  abortControllersRef?: MutableRefObject<Map<string, AbortController>>;
  onDismissAutoSaveError: () => void;
  onOpenPreview: (transfer: FileTransfer) => void;
  onLocalWifiMessageSent: (message: PcDirectMessage) => void;
  onOpenForward?: (messages: ForwardableMessage[]) => void;
  onDeleteMessages: (params: {
    messages: readonly PcDirectMessage[];
    peerPc: OfficePcName;
    isClearChat: boolean;
  }) => Promise<void>;
}

export function PcDirectChatPane({
  myPc,
  peerPc,
  isPeerOnline,
  isPeerFastLan,
  officePcs,
  discoveredLanPcs,
  onlinePeers,
  mySessionId,
  messages,
  savedIds,
  autoSaveError,
  hasOpenModal = false,
  draftsByPeer,
  onUpdatePeerDraft,
  sendingPeers,
  onSetPeerSending,
  abortControllersRef: externalAbortControllersRef,
  onDismissAutoSaveError,
  onOpenPreview,
  onLocalWifiMessageSent,
  onOpenForward,
  onDeleteMessages,
}: PcDirectChatPaneProps) {
  const [localDraftsByPeer, setLocalDraftsByPeer] = useState<Record<string, ScopedComposerDraft>>(
    () => ({})
  );
  const [localSendingPeers, setLocalSendingPeers] = useState<Set<string>>(() => new Set());
  const localAbortControllersRef = useRef<Map<string, AbortController>>(new Map());
  const abortControllersRef = externalAbortControllersRef ?? localAbortControllersRef;

  const effectiveDraftsByPeer = draftsByPeer ?? localDraftsByPeer;
  const effectiveSendingPeers = sendingPeers ?? localSendingPeers;
  const activeDraft = effectiveDraftsByPeer[peerPc] ?? createEmptyScopedDraft();
  const composerText = activeDraft.note;
  const queuedItems = activeDraft.items;
  const sending = effectiveSendingPeers.has(peerPc);

  const [actionError, setActionError] = useState<string | null>(null);
  const [verifiedFastLan, setVerifiedFastLan] = useState(false);

  const updatePeerDraft = useCallback(
    (targetPeer: OfficePcName, updater: (prev: ScopedComposerDraft) => ScopedComposerDraft) => {
      if (onUpdatePeerDraft) {
        onUpdatePeerDraft(targetPeer, updater);
        return;
      }
      setLocalDraftsByPeer((prev) => {
        const current = prev[targetPeer] ?? createEmptyScopedDraft();
        const next = updater(current);
        return { ...prev, [targetPeer]: next };
      });
    },
    [onUpdatePeerDraft]
  );

  const setPeerSending = useCallback(
    (targetPeer: OfficePcName, isSending: boolean) => {
      if (onSetPeerSending) {
        onSetPeerSending(targetPeer, isSending);
        return;
      }
      setLocalSendingPeers((prev) => {
        const next = new Set(prev);
        if (isSending) {
          next.add(targetPeer);
        } else {
          next.delete(targetPeer);
        }
        return next;
      });
    },
    [onSetPeerSending]
  );

  const draftsRef = useRef(effectiveDraftsByPeer);
  draftsRef.current = effectiveDraftsByPeer;

  // Message actions state
  const [printingId, setPrintingId] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [copyingImageId, setCopyingImageId] = useState<string | null>(null);
  const [deletingIds, setDeletingIds] = useState<Set<string>>(() => new Set());
  const [deleteDialog, setDeleteDialog] = useState<
    | { mode: 'message'; msg: PcDirectMessage }
    | { mode: 'chat' }
    | null
  >(null);

  // Forward & Multi-Select state
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedForwardIds, setSelectedForwardIds] = useState<Set<string>>(() => new Set());
  const [messageMenu, setMessageMenu] = useState<{
    msg: PcDirectMessage;
    anchor: MessageContextMenuAnchor;
  } | null>(null);

  useEffect(() => {
    setSelectionMode(false);
    setSelectedForwardIds(new Set());
    setMessageMenu(null);
  }, [peerPc]);

  const handleToggleSelectMsg = useCallback((msgId: string) => {
    setSelectedForwardIds((prev) => {
      const next = new Set(prev);
      if (next.has(msgId)) {
        next.delete(msgId);
      } else {
        next.add(msgId);
      }
      if (next.size === 0) {
        setSelectionMode(false);
      }
      return next;
    });
  }, []);

  const handleCancelSelection = useCallback(() => {
    setSelectionMode(false);
    setSelectedForwardIds(new Set());
  }, []);

  const handleForwardSelected = useCallback(() => {
    if (!onOpenForward || selectedForwardIds.size === 0) return;
    const ordered = messages
      .filter((m) => selectedForwardIds.has(m.id))
      .map((m) => pcMessageToForwardable(m));
    if (ordered.length === 0) return;
    handleCancelSelection();
    onOpenForward(ordered);
  }, [handleCancelSelection, messages, onOpenForward, selectedForwardIds]);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const galleryInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [peerPc, messages.length]);

  useEffect(() => {
    // Reset transient errors and confirmations when switching peer PC
    setActionError(null);
    setDeleteDialog(null);
    setVerifiedFastLan(false);
  }, [peerPc]);

  // Asynchronously verify active peer PC's LAN endpoint (UDP discovery + Firestore lanIp fallback with 30s cache)
  useEffect(() => {
    if (!isDesktopPcLanAvailable()) {
      setVerifiedFastLan(false);
      return;
    }

    let cancelled = false;
    const verifyPeerLan = async () => {
      if (cancelled) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      try {
        const endpoint = await resolveDesktopPeerLanEndpoint(peerPc, officePcs, {
          discoveredOverride: discoveredLanPcs,
        });
        if (!cancelled) {
          setVerifiedFastLan(Boolean(endpoint));
        }
      } catch {
        if (!cancelled) {
          setVerifiedFastLan(false);
        }
      }
    };

    void verifyPeerLan();
    const intervalId = window.setInterval(() => {
      void verifyPeerLan();
    }, 10_000);
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void verifyPeerLan();
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [peerPc, officePcs, discoveredLanPcs]);

  const isFastLanReachable = isPeerFastLan || verifiedFastLan;

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const handleEnqueueFiles = useCallback(
    async (incomingFiles: File[], preRejected: RejectedFileEntry[] = []) => {
      if (sending) return;
      const targetPeer = peerPc;
      const allowLargeLan = isFastLanReachable;
      const maxBytes = isFastLanReachable
        ? undefined
        : isPeerOnline
          ? BLUEPRINT_LIMITS.WIFI_FILE_SIZE_MAX_BYTES
          : BLUEPRINT_LIMITS.CLOUD_FILE_SIZE_MAX_BYTES;

      setActionError(null);
      const currentItems = draftsRef.current[targetPeer]?.items ?? [];
      const result = await enqueueDesktopFiles(currentItems, incomingFiles, {
        allowAnyDesktopFile: true,
        allowLargeLan,
        maxBytes,
        preRejected,
      });

      if (result.added.length > 0) {
        updatePeerDraft(targetPeer, (prev) => ({
          ...prev,
          items: [...prev.items, ...result.added],
        }));
      }
      if (result.errorMessage) {
        setActionError(result.errorMessage);
      }
    },
    [sending, peerPc, isFastLanReachable, isPeerOnline, updatePeerDraft]
  );

  const handleFilePick = (e: ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(e.target.files || []);
    e.target.value = '';
    if (picked.length === 0) return;
    void handleEnqueueFiles(picked);
  };

  const handleAutoSendVoice = useCallback(
    async (voiceNote: VoiceNoteAttachment) => {
      if (sending) return;
      const targetPeer = peerPc;
      setPeerSending(targetPeer, true);
      setActionError(null);
      try {
        const res = await sendPcDirectVoiceMessage({
          fromPc: myPc,
          toPc: targetPeer,
          voiceNote,
          note: '',
          officePcs,
          discoveredLanPcs,
        });
        if (res.localWifiMessage) {
          onLocalWifiMessageSent(res.localWifiMessage);
        }
      } catch (err) {
        setActionError(getFriendlyErrorMessage(err));
      } finally {
        setPeerSending(targetPeer, false);
      }
    },
    [myPc, peerPc, sending, officePcs, discoveredLanPcs, onLocalWifiMessageSent, setPeerSending]
  );

  const {
    voiceSupported,
    isRecording: recording,
    isLocked: recordingLocked,
    recordingSec: recordSeconds,
    dragLeftPx,
    dragUpPx,
    hintText: voiceHintText,
    cancelLockedRecording,
    sendLockedRecording,
    micButtonHandlers,
  } = useHoldToRecordVoice({
    disabled: sending,
    onSendVoiceNote: handleAutoSendVoice,
    onError: setActionError,
  });

  const runBatchSend = useCallback(
    async (onlyItemIds?: ReadonlySet<string>) => {
      if (sending || recording || recordingLocked) return;
      const targetPeer = peerPc;
      const snapshotDraft = draftsRef.current[targetPeer] ?? createEmptyScopedDraft();
      const snapshotItems = snapshotDraft.items.slice();
      if (snapshotItems.length === 0) return;

      const snapshotNote = snapshotDraft.note;
      const snapshotNoteDelivered = snapshotDraft.noteDelivered;
      const snapshotOnlinePeers = onlinePeers;
      const snapshotOfficePcs = officePcs;
      const snapshotDiscoveredLan = discoveredLanPcs;

      const controller = new AbortController();
      abortControllersRef.current.set(targetPeer, controller);
      setPeerSending(targetPeer, true);
      setActionError(null);

      try {
        const summary = await runDesktopSendBatch({
          destination: targetPeer,
          items: snapshotItems,
          note: snapshotNote,
          noteAlreadyDelivered: snapshotNoteDelivered,
          onlyItemIds,
          signal: controller.signal,
          sendOne: ({ item, destination, note, signal, onProgress }) =>
            sendPcDirectFileMessage({
              fromPc: myPc,
              toPc: destination,
              file: item.file,
              note,
              onlinePeers: snapshotOnlinePeers,
              mySessionId,
              officePcs: snapshotOfficePcs,
              discoveredLanPcs: snapshotDiscoveredLan,
              signal,
              onProgress,
            }),
          onItemStatus: (itemId, patch) => {
            updatePeerDraft(targetPeer, (prev) => ({
              ...prev,
              items: prev.items.map((entry) =>
                entry.id === itemId ? { ...entry, ...patch } : entry
              ),
            }));
          },
          onItemConfirmed: (_item, res) => {
            if (res.localWifiMessage) {
              onLocalWifiMessageSent(res.localWifiMessage);
            }
          },
        });

        const confirmedSet = new Set(summary.confirmedIds);
        updatePeerDraft(targetPeer, (prev) => {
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
        if (abortControllersRef.current.get(targetPeer) === controller) {
          abortControllersRef.current.delete(targetPeer);
        }
        setPeerSending(targetPeer, false);
      }
    },
    [
      sending,
      recording,
      recordingLocked,
      peerPc,
      myPc,
      onlinePeers,
      mySessionId,
      officePcs,
      discoveredLanPcs,
      abortControllersRef,
      setPeerSending,
      updatePeerDraft,
      onLocalWifiMessageSent,
    ]
  );

  const handleCancelSending = useCallback(() => {
    abortControllersRef.current.get(peerPc)?.abort();
  }, [abortControllersRef, peerPc]);

  const handleRemoveQueuedItem = useCallback(
    (itemId: string) => {
      if (sending) return;
      updatePeerDraft(peerPc, (prev) => {
        const nextItems = prev.items.filter((entry) => entry.id !== itemId);
        return {
          ...prev,
          items: nextItems,
          noteDelivered: nextItems.length === 0 ? false : prev.noteDelivered,
        };
      });
    },
    [sending, peerPc, updatePeerDraft]
  );

  const handleClearQueue = useCallback(() => {
    if (sending) return;
    updatePeerDraft(peerPc, (prev) => ({
      ...prev,
      items: [],
      noteDelivered: false,
    }));
  }, [sending, peerPc, updatePeerDraft]);

  const handleRetryFailed = useCallback(() => {
    const failedIds = new Set(
      queuedItems.filter((item) => item.status === 'failed').map((item) => item.id)
    );
    if (failedIds.size === 0) return;
    void runBatchSend(failedIds);
  }, [queuedItems, runBatchSend]);

  const handleRetrySingleItem = useCallback(
    (itemId: string) => {
      void runBatchSend(new Set([itemId]));
    },
    [runBatchSend]
  );

  const handleSubmit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (sending || recording || recordingLocked) return;

    const trimmed = composerText.trim();
    if (!trimmed && queuedItems.length === 0) return;

    if (queuedItems.length > 0) {
      await runBatchSend();
      return;
    }

    const targetPeer = peerPc;
    setPeerSending(targetPeer, true);
    setActionError(null);

    try {
      const textRes = await sendPcDirectTextMessage({
        fromPc: myPc,
        toPc: targetPeer,
        note: trimmed,
        officePcs,
        discoveredLanPcs,
      });
      if (textRes.localWifiMessage) {
        onLocalWifiMessageSent(textRes.localWifiMessage);
      }
      updatePeerDraft(targetPeer, (prev) => ({
        ...prev,
        note: '',
      }));
    } catch (err) {
      setActionError(getFriendlyErrorMessage(err));
    } finally {
      setPeerSending(targetPeer, false);
    }
  };

  const handlePrint = async (msg: PcDirectMessage) => {
    setPrintingId(msg.id);
    setActionError(null);
    try {
      await printTransferDirectly(pcMessageToTransferAdapter(msg));
    } catch (err) {
      setActionError(getFriendlyErrorMessage(err));
    } finally {
      setPrintingId(null);
    }
  };

  const handleDownload = async (msg: PcDirectMessage) => {
    setDownloadingId(msg.id);
    setActionError(null);
    try {
      await downloadTransferDirectly(pcMessageToTransferAdapter(msg));
    } catch (err) {
      setActionError(getFriendlyErrorMessage(err));
    } finally {
      setDownloadingId(null);
    }
  };

  const handleCopyText = async (msg: PcDirectMessage) => {
    const textToCopy = msg.note.trim() || msg.fileName;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(textToCopy);
      }
      setCopiedId(msg.id);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedId((cur) => (cur === msg.id ? null : cur));
      }, 2_000);
    } catch {
      // Ignore clipboard failures
    }
  };

  const handleCopyImage = async (msg: PcDirectMessage) => {
    if (copyingImageId === msg.id) return;
    setActionError(null);
    setCopyingImageId(msg.id);
    try {
      await copyLoadedImageToClipboard(() =>
        downloadTransferBlob(pcMessageToTransferAdapter(msg))
      );
      setCopiedId(msg.id);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedId((cur) => (cur === msg.id ? null : cur));
      }, 1_500);
    } catch (err) {
      setActionError(getFriendlyErrorMessage(err));
    } finally {
      setCopyingImageId((cur) => (cur === msg.id ? null : cur));
    }
  };

  const handleCopyFileLink = async (msg: PcDirectMessage) => {
    setActionError(null);
    const payload = msg.fileUrl?.trim() || msg.note.trim() || msg.fileName.trim();
    if (!payload) return;
    try {
      await copyTextToClipboard(payload);
      setCopiedId(msg.id);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedId((cur) => (cur === msg.id ? null : cur));
      }, 1_500);
    } catch (err) {
      setActionError(getFriendlyErrorMessage(err));
    }
  };

  const handleConfirmDelete = () => {
    if (!deleteDialog) return;
    setActionError(null);
    if (deleteDialog.mode === 'message') {
      const targetMsg = deleteDialog.msg;
      setDeleteDialog(null);
      setDeletingIds((prev) => {
        const next = new Set(prev);
        next.add(targetMsg.id);
        return next;
      });
      window.setTimeout(() => {
        setDeletingIds((prev) => {
          const next = new Set(prev);
          next.delete(targetMsg.id);
          return next;
        });
        void onDeleteMessages({
          messages: [targetMsg],
          peerPc,
          isClearChat: false,
        }).catch((err) => {
          setActionError(getFriendlyErrorMessage(err));
        });
      }, 190);
      return;
    }

    const msgsToDelete = messages.slice();
    const msgIds = msgsToDelete.map((m) => m.id);
    setDeleteDialog(null);
    if (msgIds.length === 0) return;

    setDeletingIds((prev) => {
      const next = new Set(prev);
      for (const id of msgIds) next.add(id);
      return next;
    });
    window.setTimeout(() => {
      setDeletingIds((prev) => {
        const next = new Set(prev);
        for (const id of msgIds) next.delete(id);
        return next;
      });
      void onDeleteMessages({
        messages: msgsToDelete,
        peerPc,
        isClearChat: true,
      }).catch((err) => {
        setActionError(getFriendlyErrorMessage(err));
      });
    }, 190);
  };



  const pcDestinationLabel = `PC: ${peerPc}`;
  const pcTransportHint = isFastLanReachable
    ? 'Fast LAN · Direct PC transfer'
    : isPeerOnline
      ? 'Direct Wi-Fi up to 250 MB · Cloud up to 50 MB'
      : 'Cloud relay · up to 50 MB per file';

  return (
    <>
      <ChatFileDropZone
        destinationLabel={pcDestinationLabel}
        transportHint={pcTransportHint}
        disabled={sending || recording || recordingLocked || deleteDialog !== null || hasOpenModal}
        onDropFiles={(files, rejected) => void handleEnqueueFiles(files, rejected)}
        className="flex-1 flex flex-col min-w-0 bg-[#F1F5F9]"
      >
      {/* Chat Header */}
      <header className="pwa-titlebar-drag pwa-wco-right-safe h-14 shrink-0 bg-white border-b border-slate-200/80 px-5 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <div className="relative w-9 h-9 rounded-full bg-slate-900 text-white flex items-center justify-center shrink-0">
            <Monitor className="w-4 h-4" />
            <span
              aria-hidden="true"
              className={`absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full ring-2 ring-white ${
                isFastLanReachable || isPeerOnline ? 'bg-emerald-500' : 'bg-slate-300'
              }`}
            />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 min-w-0">
              <h1 className="font-display text-sm font-bold text-slate-900 truncate leading-tight">
                {peerPc}
              </h1>
              {isFastLanReachable ? (
                <span
                  title="Same Office LAN — unlimited zero-compression transfer"
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-emerald-50 border border-emerald-200/80 text-[10.5px] font-semibold text-emerald-700 shrink-0"
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
                  <span>Fast LAN</span>
                </span>
              ) : (
                <span
                  title="Sending via Cloud Relay (up to 50 MB)"
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-sky-50 border border-sky-200/80 text-[10.5px] font-semibold text-sky-700 shrink-0"
                >
                  <Cloud className="w-2.5 h-2.5 shrink-0" />
                  <span>Cloud</span>
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 truncate mt-0.5">
              {isFastLanReachable
                ? 'Fast LAN ready · Direct PC transfer'
                : isPeerOnline
                  ? 'Online · Cloud relay'
                  : 'Offline · Cloud relay'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {messages.length > 0 && (
            <button
              type="button"
              onClick={() => setDeleteDialog({ mode: 'chat' })}
              aria-label="Clear or delete chat"
              title={`Clear or delete chat (${messages.length} ${messages.length === 1 ? 'item' : 'items'})`}
              className="w-8 h-8 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 flex items-center justify-center transition-all duration-150 active:scale-95 cursor-pointer"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          )}
        </div>
      </header>

      {/* Multi-Select Forward Toolbar */}
      {selectionMode && (
        <div className="shrink-0 px-5 py-2 bg-slate-900 text-white border-b border-slate-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={handleCancelSelection}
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
              onClick={handleCancelSelection}
              className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-semibold cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={selectedForwardIds.size === 0}
              onClick={handleForwardSelected}
              className="px-3.5 py-1.5 rounded-lg bg-orange-600 hover:bg-orange-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Forward className="w-3.5 h-3.5" />
              <span>Forward ({selectedForwardIds.size})</span>
            </button>
          </div>
        </div>
      )}

      {/* Error Banner */}
      <ErrorBanner
        message={actionError || autoSaveError}
        onDismiss={() => {
          if (actionError) setActionError(null);
          if (autoSaveError) onDismissAutoSaveError();
        }}
        variant="amber"
        className="mx-5 mt-3"
      />

      {/* Messages Canvas */}
      <div
        key={peerPc}
        className={
          messages.length === 0
            ? 'flex-1 min-h-0 overflow-hidden overscroll-y-contain flex flex-col items-center justify-center px-6 animate-tab-fade'
            : 'flex-1 min-h-0 overflow-y-auto overscroll-y-contain px-5 py-4 space-y-3 animate-tab-fade'
        }
      >
        {messages.length === 0 ? (
          <div className="text-center space-y-2">
            <div className="w-10 h-10 rounded-2xl bg-white border border-slate-200/80 text-slate-400 flex items-center justify-center mx-auto">
              <Monitor className="w-4 h-4" />
            </div>
            <p className="text-xs font-medium text-slate-400">No messages yet</p>
          </div>
        ) : (
          messages.map((msg) => {
            const isMine = msg.fromPc === myPc;
            const isText = isPcTextOnlyMessage(msg);
            const isVoice = isPcVoiceOnlyMessage(msg);
            const category = getFileCategory(msg.fileExt, msg.mimeType);
            const isImage = !isText && !isVoice && category === 'Image';
            const canPrint = !isText && !isVoice && isDirectlyPrintable(msg.fileExt, msg.mimeType);
            const clock = formatRelativeTime(msg.createdAt ? msg.createdAt.toDate() : null).clock;
            const adapted = pcMessageToTransferAdapter(msg);
            const isAutoSaved = Boolean(msg.savedPath || savedIds.has(msg.id));
            const isPrinting = printingId === msg.id;
            const isDownloading = downloadingId === msg.id;
            const isDeletingMsg = deletingIds.has(msg.id);
            const isSelected = selectedForwardIds.has(msg.id);

            return (
              <div
                key={msg.id}
                onContextMenu={(e) => {
                  if (!onOpenForward) return;
                  e.preventDefault();
                  setMessageMenu({ msg, anchor: { x: e.clientX, y: e.clientY } });
                }}
                onClick={(e) => {
                  if (!selectionMode) return;
                  e.preventDefault();
                  e.stopPropagation();
                  handleToggleSelectMsg(msg.id);
                }}
                className={`group flex items-end gap-2 rounded-2xl transition-colors ${
                  selectionMode ? 'cursor-pointer px-2 py-1 -mx-2' : ''
                } ${isSelected ? 'bg-orange-100/75 ring-1 ring-orange-300' : ''} ${
                  isDeletingMsg ? 'animate-msg-out' : 'animate-msg-in'
                } ${isMine ? 'justify-end' : 'justify-start'}`}
              >
                {selectionMode && (
                  <div
                    aria-hidden="true"
                    className={`w-5 h-5 mb-2 rounded-md border flex items-center justify-center shrink-0 transition-colors ${
                      isMine ? 'mr-auto' : ''
                    } ${
                      isSelected
                        ? 'bg-orange-600 border-orange-600 text-white'
                        : 'bg-white border-slate-300'
                    }`}
                  >
                    {isSelected && <Check className="w-3.5 h-3.5 stroke-[2.75]" />}
                  </div>
                )}
                <div
                  className={`max-w-[420px] rounded-2xl shadow-2xs overflow-hidden ${
                    isMine
                      ? 'bg-[#EFF6FF] border border-sky-200/80 rounded-br-sm'
                      : 'bg-white border border-slate-200/80 rounded-bl-sm'
                  }`}
                >
                  {/* Body Content */}
                  <div className="p-3 space-y-2">
                    {msg.forwarded && <ForwardedBadge variant="light" />}

                    {/* Image Direct Preview */}
                    {isImage && (
                      <TransferImageThumb
                        transfer={adapted}
                        onClick={() => {
                          if (!selectionMode) onOpenPreview(adapted);
                        }}
                      />
                    )}

                    {/* Voice Note */}
                    {isVoice && msg.voiceNoteData && (
                      <VoiceNotePlayer
                        base64Data={msg.voiceNoteData}
                        mimeType={msg.voiceNoteMimeType || 'audio/webm'}
                        durationSec={msg.voiceNoteDurationSec ?? 0}
                      />
                    )}

                    {/* Document / Non-Image File Card */}
                    {!isText && !isVoice && !isImage && (
                      <button
                        type="button"
                        onClick={() => onOpenPreview(adapted)}
                        className="w-full flex items-center gap-2.5 p-2.5 rounded-xl bg-white/80 hover:bg-white border border-slate-200/80 text-left transition-colors cursor-pointer"
                      >
                        <FileTypeIcon ext={msg.fileExt} mimeType={msg.mimeType} size="sm" />
                        <div className="min-w-0 flex-1">
                          <p className="text-[13px] font-semibold text-slate-900 truncate">
                            {msg.fileName}
                          </p>
                          <p className="text-[11px] text-slate-500 font-mono tabular-nums mt-0.5">
                            {category} · {formatFileSize(msg.fileSize)}
                          </p>
                        </div>
                      </button>
                    )}

                    {/* Text Message or File Caption */}
                    {msg.note.trim() && (
                      <p className="text-[13.5px] text-slate-900 leading-relaxed whitespace-pre-wrap break-words">
                        {msg.note}
                      </p>
                    )}

                    {/* Footer: Meta + Compact Action Strip */}
                    <div className="flex items-center justify-between gap-2 pt-0.5">
                      <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
                        <span className="font-mono tabular-nums">{clock}</span>
                        {msg.transferMode === 'wifi' && (
                          <span
                            title="Delivered over Fast LAN / Direct Wi-Fi"
                            className="inline-flex items-center gap-0.5 text-emerald-600 font-medium"
                          >
                            <Wifi className="w-3 h-3" />
                          </span>
                        )}
                        {!isMine && isAutoSaved && (
                          <span
                            title={`Auto-saved to SiteDrop/${buildPcSenderFolderName(msg.fromPc)}/`}
                            className="inline-flex items-center gap-0.5 text-emerald-600 font-medium"
                          >
                            <FolderCheck className="w-3 h-3" />
                            <span>Saved</span>
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-1">
                        {isText && (
                          <button
                            type="button"
                            onClick={() => void handleCopyText(msg)}
                            title="Copy text"
                            aria-label="Copy text"
                            className="w-7 h-7 rounded-lg text-slate-400 hover:text-slate-800 hover:bg-slate-200/60 opacity-0 group-hover:opacity-100 focus:opacity-100 flex items-center justify-center transition-all duration-150 active:scale-95 cursor-pointer"
                          >
                            {copiedId === msg.id ? (
                              <Check className="w-3.5 h-3.5 text-emerald-600" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                          </button>
                        )}

                        {canPrint && (
                          <button
                            type="button"
                            disabled={isPrinting}
                            onClick={() => void handlePrint(msg)}
                            className="h-7 px-2.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-semibold inline-flex items-center gap-1 transition-all duration-150 active:scale-95 cursor-pointer disabled:opacity-50"
                          >
                            {isPrinting ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <Printer className="w-3 h-3" />
                            )}
                            <span>Print</span>
                          </button>
                        )}

                        {!isText &&
                          !isVoice &&
                          (!isMine &&
                          isAutoSaved &&
                          typeof window !== 'undefined' &&
                          Boolean(window.siteDropDesktop) ? (
                            <button
                              type="button"
                              onClick={() => void openDesktopSavedFileOrFolder(msg.savedPath)}
                              title="Open saved folder"
                              aria-label="Open saved folder"
                              className="h-7 px-2 rounded-lg bg-slate-200/70 hover:bg-slate-200 text-slate-700 hover:text-slate-900 text-[11px] font-semibold inline-flex items-center gap-1 transition-all duration-150 active:scale-95 cursor-pointer"
                            >
                              <FolderOpen className="w-3.5 h-3.5 shrink-0" />
                              <span>Open Folder</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={isDownloading}
                              onClick={() => void handleDownload(msg)}
                              title="Download original file"
                              aria-label="Download file"
                              className="w-7 h-7 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-200/70 flex items-center justify-center transition-all duration-150 active:scale-95 cursor-pointer disabled:opacity-50"
                            >
                              {isDownloading ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Download className="w-3.5 h-3.5" />
                              )}
                            </button>
                          ))}

                        {!isText && !isVoice && (
                          <button
                            type="button"
                            disabled={isImage && copyingImageId === msg.id}
                            onClick={() =>
                              isImage ? void handleCopyImage(msg) : void handleCopyFileLink(msg)
                            }
                            title={isImage ? 'Copy image' : 'Copy file link'}
                            aria-label={isImage ? 'Copy image' : 'Copy file link'}
                            className={`h-7 px-2 rounded-lg text-[11px] font-semibold inline-flex items-center justify-center gap-1 transition-all duration-150 active:scale-95 cursor-pointer disabled:opacity-50 ${
                              copiedId === msg.id
                                ? 'bg-emerald-600 text-white'
                                : 'bg-slate-200/70 hover:bg-slate-200 text-slate-700 hover:text-slate-900'
                            }`}
                          >
                            {isImage && copyingImageId === msg.id ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : copiedId === msg.id ? (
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
                        )}

                        {onOpenForward && !selectionMode && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              const rect = e.currentTarget.getBoundingClientRect();
                              setMessageMenu({
                                msg,
                                anchor: { x: rect.left, y: rect.bottom + 4 },
                              });
                            }}
                            title="Message options"
                            aria-label="Message options"
                            className="w-7 h-7 rounded-lg text-slate-400 hover:text-slate-800 hover:bg-slate-200/70 opacity-0 group-hover:opacity-100 focus:opacity-100 flex items-center justify-center transition-all duration-150 active:scale-95 cursor-pointer"
                          >
                            <MoreVertical className="w-3.5 h-3.5" />
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => setDeleteDialog({ mode: 'message', msg })}
                          title="Delete message"
                          aria-label="Delete message"
                          className="w-7 h-7 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 opacity-0 group-hover:opacity-100 focus:opacity-100 flex items-center justify-center transition-all duration-150 active:scale-95 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            );
          })
        )}
        {messages.length > 0 && <div ref={chatEndRef} />}
      </div>

      {/* Bottom Direct PC Composer */}
      <div className="shrink-0 bg-white border-t border-slate-200 px-4 pt-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] space-y-2">
        {/* Attached Files Queue */}
        <AttachmentQueueTray
          items={queuedItems}
          destinationLabel={pcDestinationLabel}
          sending={sending}
          onRemoveItem={handleRemoveQueuedItem}
          onClearAll={handleClearQueue}
          onRetryFailed={handleRetryFailed}
          onRetryItem={handleRetrySingleItem}
          onCancelSending={handleCancelSending}
        />

        {/* Input Form with WhatsApp Hold-to-Record & Slide-Up-to-Lock Voice Note */}
        <form onSubmit={(e) => void handleSubmit(e)} className="flex items-end gap-2">
          <input
            ref={fileInputRef}
            type="file"
            multiple
            onChange={handleFilePick}
            className="sr-only"
          />
          <input
            ref={galleryInputRef}
            type="file"
            multiple
            accept={IMAGE_INPUT_ACCEPT}
            onChange={handleFilePick}
            className="sr-only"
          />
          <input
            ref={cameraInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            onChange={handleFilePick}
            className="sr-only"
          />

          {recordingLocked ? (
            <VoiceLockedRecordingRow
              recordingSec={recordSeconds}
              onCancel={cancelLockedRecording}
              onSend={sendLockedRecording}
              sendTone="orange"
            />
          ) : (
            <>
              {recording ? (
                <VoiceHoldRecordingBar recordingSec={recordSeconds} dragLeftPx={dragLeftPx} />
              ) : (
                <div className="flex-1 min-w-0 flex items-end gap-1 bg-slate-100 rounded-[24px] min-h-[46px] px-2 py-1 border border-transparent focus-within:border-slate-300 focus-within:bg-white transition-colors">
                  <AttachPopupMenu
                    variant="pill"
                    disabled={sending}
                    onSelectCamera={() => cameraInputRef.current?.click()}
                    onSelectGallery={() => galleryInputRef.current?.click()}
                    onSelectDocument={() => fileInputRef.current?.click()}
                  />

                  <AutoGrowTextarea
                    value={composerText}
                    disabled={sending}
                    onChange={(nextVal) =>
                      updatePeerDraft(peerPc, (prev) => ({
                        ...prev,
                        note: nextVal,
                      }))
                    }
                    onEnterSubmit={() => void handleSubmit()}
                    maxLength={BLUEPRINT_LIMITS.NOTE_MAX_LENGTH}
                    placeholder="Type a message..."
                    ariaLabel={`Message to ${peerPc}`}
                  />
                </div>
              )}

              {!recording && (composerText.trim().length > 0 || queuedItems.length > 0) ? (
                <button
                  type="submit"
                  disabled={sending}
                  aria-label="Send"
                  title="Send"
                  className="w-12 h-12 rounded-full bg-slate-900 hover:bg-slate-800 disabled:bg-slate-200 disabled:text-slate-400 text-white flex items-center justify-center shrink-0 transition-all duration-150 active:scale-95 cursor-pointer disabled:cursor-not-allowed shadow-xs"
                >
                  {sending ? (
                    <Loader2 className="w-[22px] h-[22px] animate-spin" />
                  ) : (
                    <Send className="w-[22px] h-[22px]" />
                  )}
                </button>
              ) : (
                <div className="relative shrink-0">
                  <button
                    key="pc-mic-record-btn"
                    type="button"
                    disabled={sending || !voiceSupported}
                    {...micButtonHandlers}
                    aria-label="Hold to record voice note"
                    title="Hold to record, slide up to lock, slide left to cancel"
                    className={`w-12 h-12 rounded-full flex items-center justify-center shrink-0 touch-none select-none transition-all duration-150 cursor-pointer disabled:opacity-40 shadow-xs ${
                      recording
                        ? 'bg-red-600 text-white scale-105 shadow-md'
                        : 'bg-slate-900 hover:bg-slate-800 active:scale-95 text-white'
                    }`}
                  >
                    <Mic className="w-[22px] h-[22px] pointer-events-none" />
                  </button>
                  {recording && <VoiceLockHintBadge dragUpPx={dragUpPx} />}
                  {voiceHintText && (
                    <div
                      role="status"
                      className="absolute right-0 bottom-full mb-2 px-2.5 py-1 rounded-lg bg-slate-900 text-white text-[11px] font-medium whitespace-nowrap shadow-md pointer-events-none animate-pop-up"
                    >
                      {voiceHintText}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </form>
      </div>
      </ChatFileDropZone>

      {/* Simple Local Delete Confirmation Dialog (rendered outside drop zone) */}
      <DeleteActionModal
        open={deleteDialog !== null}
        mode={deleteDialog?.mode ?? 'message'}
        title={deleteDialog?.mode === 'chat' ? 'Clear chat?' : 'Delete message?'}
        onConfirm={handleConfirmDelete}
        onCancel={() => setDeleteDialog(null)}
      />

      <MessageContextMenu
        anchor={messageMenu?.anchor ?? null}
        onClose={() => setMessageMenu(null)}
        onForward={() => {
          if (messageMenu && onOpenForward) {
            onOpenForward([pcMessageToForwardable(messageMenu.msg)]);
          }
        }}
        onSelectMultiple={() => {
          if (messageMenu) {
            setSelectionMode(true);
            setSelectedForwardIds(new Set([messageMenu.msg.id]));
          }
        }}
        onDelete={
          messageMenu
            ? () => setDeleteDialog({ mode: 'message', msg: messageMenu.msg })
            : undefined
        }
      />
    </>
  );
}
