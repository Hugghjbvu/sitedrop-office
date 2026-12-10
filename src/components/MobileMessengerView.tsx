import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type FormEvent,
} from 'react';
import {
  AlertTriangle,
  Check,
  CheckCheck,
  ChevronDown,
  Cloud,
  Copy,
  Download,
  FolderDown,
  Loader2,
  Mail,
  Mic,
  Monitor,
  Pencil,
  Printer,
  Send,
  Trash2,
  Upload,
  Wifi,
  X,
} from 'lucide-react';
import {
  copyImageUrlToClipboard,
  copyLoadedImageToClipboard,
  copyTextToClipboard,
} from '../lib/copyImage';
import { hideMessageIdsLocally, loadHiddenMessageIds } from '../lib/localHiddenStore';
import {
  createChatThumbDataUrl,
  loadLocalSentItems,
  removeLocalSentItems,
  saveLocalSentItem,
} from '../lib/localSentStore';
import {
  getDetectedNetworkKind,
  getInitialDisplayWifiStatus,
  subscribeNetworkChanges,
  type DetectedNetworkKind,
} from '../lib/networkMode';
import {
  deleteOfficeReturn,
  downloadOfficeReturnBlob,
  parseVoiceDurationFromFileName,
  removeTransferById,
  sendFileTransfer,
  sendTextMessageTransfer,
  sendVoiceNoteTransfer,
  subscribeMySentReceipts,
  type UploadProgress,
} from '../lib/officeStore';
import {
  hasCompletedProfileSetup,
  loadUserProfile,
  saveUserProfile,
} from '../lib/profileStore';
import {
  clearSharedQueryParam,
  consumeSharedFiles,
  hasSharedQueryParam,
} from '../lib/shareTarget';
import {
  FILE_INPUT_ACCEPT,
  IMAGE_INPUT_ACCEPT,
  formatFileSize,
  formatRelativeTime,
  getFileCategory,
  getOrCreateSenderDeviceId,
  isPreviewableInBrowser,
  isTextOnlyTransfer,
  isVoiceOnlyTransfer,
  sanitizeTargetPc,
  validateSelectedFile,
} from '../lib/validation';
import { formatVoiceDuration } from '../lib/voiceNote';
import { useHoldToRecordVoice } from '../hooks/useHoldToRecordVoice';
import {
  DirectWifiPreconnector,
  filterMatchingPeers,
  subscribeOnlineOfficePeers,
  type OnlineOfficePeer,
  type WifiLinkStatus,
} from '../lib/webrtcP2P';
import {
  BLUEPRINT_LIMITS,
  DEFAULT_OFFICE_PC_NAMES,
  TASK_TAGS,
  type LocalSentItem,
  type OfficeReturn,
  type SenderRole,
  type SentReceipt,
  type TargetPc,
  type TaskTag,
  type TransferMode,
  type UserProfile,
  type VoiceNoteAttachment,
} from '../types';
import { AttachPopupMenu } from './AttachPopupMenu';
import { AutoGrowTextarea } from './AutoGrowTextarea';
import { DeleteActionModal } from './DeleteActionModal';
import { FileTypeIcon } from './FileTypeIcon';
import {
  VoiceHoldRecordingBar,
  VoiceLockHintBadge,
  VoiceLockedRecordingRow,
} from './VoiceRecordingControls';
import { MobileProfileSetupScreen } from './MobileProfileSetupScreen';
import { ProfileModal } from './ProfileModal';
import { PWAInstallButton } from './PWAInstallButton';
import { TransferImageThumb } from './TransferImageThumb';
import { UserAvatar } from './UserAvatar';
import { VoiceNotePlayer } from './VoiceNotePlayer';

const TARGET_PC_STORAGE_KEY = 'sitedrop_target_pc';

interface SelectedFileItem {
  id: string;
  file: File;
  previewUrl: string | null;
}

interface BatchProgress {
  currentIndex: number;
  total: number;
  fileProgress: UploadProgress | null;
  parallel?: boolean;
  aggregatePercent?: number;
  completedCount?: number;
}

interface MobileMessengerViewProps {
  officeReturns: OfficeReturn[];
  officePcNames?: readonly string[];
  onSenderRoleChange?: (role: SenderRole) => void;
}

type TimelineEntry =
  | {
      kind: 'outgoing';
      id: string;
      createdAtMs: number;
      fileName: string;
      fileExt: string;
      fileSize: number;
      note: string;
      taskTag: TaskTag;
      targetPc: TargetPc;
      transferMode: TransferMode;
      status: 'pending' | 'done';
      pcReply: string;
      isTextOnly: boolean;
      isVoiceOnly: boolean;
      fileUrl?: string;
      imageThumbDataUrl?: string;
      voiceNoteData?: string;
      voiceNoteMimeType?: string;
      voiceNoteDurationSec?: number;
    }
  | {
      kind: 'incoming';
      id: string;
      createdAtMs: number;
      item: OfficeReturn;
    };

function createSelectedFileItem(file: File): SelectedFileItem {
  const ext = file.name.split('.').pop()?.toLowerCase() || '';
  const previewUrl =
    getFileCategory(ext) === 'Image' && ext !== 'heic' ? URL.createObjectURL(file) : null;
  return {
    id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    file,
    previewUrl,
  };
}

function revokePreview(item: SelectedFileItem) {
  if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
}

function isSameFile(a: File, b: File): boolean {
  return a.name === b.name && a.size === b.size && a.lastModified === b.lastModified;
}

function TaskMiniIcon({ tag }: { tag: TaskTag }) {
  if (tag === 'Print') return <Printer className="w-3 h-3 shrink-0" />;
  if (tag === 'Email') return <Mail className="w-3 h-3 shrink-0" />;
  return <FolderDown className="w-3 h-3 shrink-0" />;
}

export function MobileMessengerView({
  officeReturns,
  officePcNames = DEFAULT_OFFICE_PC_NAMES,
  onSenderRoleChange,
}: MobileMessengerViewProps) {
  const [profile, setProfile] = useState<UserProfile>(() => loadUserProfile());
  const [needsSetup, setNeedsSetup] = useState<boolean>(() => !hasCompletedProfileSetup());
  const [profileOpen, setProfileOpen] = useState(false);

  const targetPcOptions = useMemo<TargetPc[]>(
    () => ['All PCs', ...officePcNames],
    [officePcNames]
  );

  const [targetPc, setTargetPc] = useState<TargetPc>(() => {
    try {
      return sanitizeTargetPc(localStorage.getItem(TARGET_PC_STORAGE_KEY));
    } catch {
      return 'All PCs';
    }
  });
  const [pcMenuOpen, setPcMenuOpen] = useState(false);

  useEffect(() => {
    if (
      targetPc !== 'All PCs' &&
      officePcNames.length > 0 &&
      !officePcNames.includes(targetPc)
    ) {
      setTargetPc('All PCs');
    }
  }, [targetPc, officePcNames]);

  const [taskTag, setTaskTag] = useState<TaskTag>('Print');
  const [urgent, setUrgent] = useState(false);
  const [note, setNote] = useState('');
  const [selectedItems, setSelectedItems] = useState<SelectedFileItem[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [batchProgress, setBatchProgress] = useState<BatchProgress | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Live Direct Wi-Fi status (0ms instant cellular -> Cloud, or last-known status with silent background WebRTC)
  const [networkKind, setNetworkKind] = useState<DetectedNetworkKind>(() =>
    getDetectedNetworkKind()
  );
  const [onlinePeers, setOnlinePeers] = useState<OnlineOfficePeer[]>([]);
  const [presenceLoaded, setPresenceLoaded] = useState(false);
  const [wifiStatus, setWifiStatus] = useState<WifiLinkStatus>(() =>
    getInitialDisplayWifiStatus()
  );

  // Chat history state (local sent items + live Firestore status receipts + local-only hidden IDs)
  const [localSentItems, setLocalSentItems] = useState<LocalSentItem[]>(() =>
    loadLocalSentItems()
  );
  const [sentReceipts, setSentReceipts] = useState<SentReceipt[]>([]);
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(() => loadHiddenMessageIds());
  const [deleteDialog, setDeleteDialog] = useState<
    | { mode: 'message'; entry: TimelineEntry }
    | { mode: 'chat' }
    | null
  >(null);
  const [deletingAction, setDeletingAction] = useState(false);
  const [downloadingReturnId, setDownloadingReturnId] = useState<string | null>(null);
  const [copyingImageId, setCopyingImageId] = useState<string | null>(null);
  const [copiedImageId, setCopiedImageId] = useState<string | null>(null);
  const [viewerCopyingImage, setViewerCopyingImage] = useState(false);
  const [viewerCopiedImage, setViewerCopiedImage] = useState(false);
  const [imageViewer, setImageViewer] = useState<{ name: string; url: string; blobUrl?: boolean } | null>(
    null
  );
  const [isDragging, setIsDragging] = useState(false);

  const docInputRef = useRef<HTMLInputElement | null>(null);
  const galleryInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const viewerCopyTimerRef = useRef<number | null>(null);
  const preconnectorRef = useRef<DirectWifiPreconnector | null>(null);
  const selectedItemsRef = useRef<SelectedFileItem[]>(selectedItems);
  const feedContainerRef = useRef<HTMLDivElement | null>(null);
  const feedEndRef = useRef<HTMLDivElement | null>(null);
  const pcMenuRef = useRef<HTMLDivElement | null>(null);
  const dragCounterRef = useRef(0);
  const seenReceiptIdsRef = useRef<Set<string>>(new Set());
  const hasLoadedReceiptsRef = useRef(false);

  useEffect(() => {
    selectedItemsRef.current = selectedItems;
  }, [selectedItems]);

  useEffect(() => {
    onSenderRoleChange?.(profile.role);
  }, [profile.role, onSenderRoleChange]);

  useEffect(() => {
    try {
      localStorage.setItem(TARGET_PC_STORAGE_KEY, targetPc);
    } catch {
      // Ignore storage error
    }
  }, [targetPc]);

  // Close Target PC dropdown on outside tap
  useEffect(() => {
    if (!pcMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (pcMenuRef.current && !pcMenuRef.current.contains(e.target as Node)) {
        setPcMenuOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    return () => window.removeEventListener('pointerdown', onPointerDown);
  }, [pcMenuOpen]);

  useEffect(() => {
    return () => {
      for (const item of selectedItemsRef.current) revokePreview(item);
    };
  }, []);

  // Listen to live Network Information API ("change"), online, offline, and visibilitychange events
  useEffect(() => {
    return subscribeNetworkChanges((nextKind) => {
      setNetworkKind(nextKind);
    });
  }, []);

  // Direct Wi-Fi background preconnector (silently pre-connects on Wi-Fi, completely skipped on cellular SIM)
  useEffect(() => {
    const pool = new DirectWifiPreconnector(setWifiStatus);
    preconnectorRef.current = pool;
    setWifiStatus(pool.getStatus());
    return () => {
      preconnectorRef.current = null;
      pool.destroy();
    };
  }, []);

  const isCellularOrOffline = networkKind === 'cellular' || networkKind === 'offline';

  useEffect(() => {
    if (isCellularOrOffline) {
      setOnlinePeers([]);
      setPresenceLoaded(false);
      return;
    }
    return subscribeOnlineOfficePeers((peers, loaded) => {
      setOnlinePeers(peers);
      setPresenceLoaded(loaded);
    });
  }, [isCellularOrOffline]);

  const matchingPeers = useMemo(
    () => (isCellularOrOffline ? [] : filterMatchingPeers(onlinePeers, targetPc)),
    [isCellularOrOffline, onlinePeers, targetPc]
  );

  useEffect(() => {
    preconnectorRef.current?.syncTargetPeers(matchingPeers, presenceLoaded);
  }, [matchingPeers, presenceLoaded]);

  // Subscribe to this device's live sent status & PC replies (and sync remote "Delete for Everyone")
  useEffect(() => {
    const deviceId = getOrCreateSenderDeviceId();
    return subscribeMySentReceipts(deviceId, (nextReceipts) => {
      const currentIds = new Set(nextReceipts.map((r) => r.transferId || r.id));

      if (hasLoadedReceiptsRef.current) {
        const deletedIds: string[] = [];
        for (const prevId of seenReceiptIdsRef.current) {
          if (!currentIds.has(prevId)) {
            deletedIds.push(prevId);
          }
        }
        if (deletedIds.length > 0) {
          setLocalSentItems(removeLocalSentItems(deletedIds));
        }
      } else {
        hasLoadedReceiptsRef.current = true;
        // On initial online load, prune older cloud items whose Firestore receipt was already deleted for everyone
        if (navigator.onLine && nextReceipts.length < 40) {
          const staleCutoff = Date.now() - 15_000;
          const staleDeletedIds = loadLocalSentItems()
            .filter(
              (item) =>
                item.transferMode === 'cloud' &&
                item.createdAtMs < staleCutoff &&
                !currentIds.has(item.id)
            )
            .map((item) => item.id);
          if (staleDeletedIds.length > 0) {
            setLocalSentItems(removeLocalSentItems(staleDeletedIds));
          }
        }
      }

      seenReceiptIdsRef.current = currentIds;
      setSentReceipts(nextReceipts);
    });
  }, []);

  const appendFiles = useCallback((incomingFiles: File[]) => {
    if (incomingFiles.length === 0) return;
    setErrorMsg(null);
    const valid: File[] = [];
    const errs: string[] = [];

    for (const file of incomingFiles) {
      const err = validateSelectedFile(file);
      if (err) errs.push(`${file.name}: ${err}`);
      else valid.push(file);
    }

    if (valid.length > 0) {
      setSelectedItems((prev) => {
        const next = [...prev];
        for (const f of valid) {
          if (!next.some((item) => isSameFile(item.file, f))) {
            next.push(createSelectedFileItem(f));
          }
        }
        return next;
      });
    }

    if (errs.length === 1) setErrorMsg(errs[0]);
    else if (errs.length > 1) setErrorMsg(`${errs.length} files skipped. ${errs[0]}`);
  }, []);

  // Consume Android Share Target files (?shared=1) into composer tray
  useEffect(() => {
    if (!hasSharedQueryParam()) return;
    let cancelled = false;
    clearSharedQueryParam();
    void consumeSharedFiles().then((shared) => {
      if (!cancelled && shared.length > 0) {
        appendFiles(shared);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [appendFiles]);

  // Build unified chronological WhatsApp timeline
  const timeline = useMemo<TimelineEntry[]>(() => {
    const localById = new Map(localSentItems.map((item) => [item.id, item]));
    const receiptById = new Map(sentReceipts.map((r) => [r.transferId || r.id, r]));
    const allSentIds = new Set<string>([...localById.keys(), ...receiptById.keys()]);

    const entries: TimelineEntry[] = [];

    for (const id of allSentIds) {
      if (hiddenIds.has(id)) continue;
      const local = localById.get(id);
      const receipt = receiptById.get(id);
      const createdAtMs =
        local?.createdAtMs ?? (receipt?.createdAt ? receipt.createdAt.toMillis() : Date.now());
      const fileName = local?.fileName || receipt?.fileName || 'Item';
      const fileExt =
        local?.fileExt ||
        (fileName.includes('.') ? fileName.split('.').pop()?.toLowerCase() || 'txt' : 'txt');

      entries.push({
        kind: 'outgoing',
        id,
        createdAtMs,
        fileName,
        fileExt,
        fileSize: local?.fileSize ?? 0,
        note: local?.note ?? '',
        taskTag: local?.taskTag ?? receipt?.taskTag ?? 'Print',
        targetPc: local?.targetPc ?? receipt?.targetPc ?? 'All PCs',
        transferMode: local?.transferMode ?? receipt?.transferMode ?? 'cloud',
        status: receipt?.status ?? 'pending',
        pcReply: receipt?.pcReply ?? '',
        isTextOnly: local?.isTextOnly ?? (!local && !fileName.includes('.')),
        isVoiceOnly: local?.isVoiceOnly ?? false,
        fileUrl: local?.fileUrl,
        imageThumbDataUrl: local?.imageThumbDataUrl,
        voiceNoteData: local?.voiceNoteData,
        voiceNoteMimeType: local?.voiceNoteMimeType,
        voiceNoteDurationSec: local?.voiceNoteDurationSec,
      });
    }

    for (const ret of officeReturns) {
      const retKey = `ret_${ret.id}`;
      if (hiddenIds.has(retKey)) continue;
      entries.push({
        kind: 'incoming',
        id: retKey,
        createdAtMs: ret.createdAt ? ret.createdAt.toMillis() : Date.now(),
        item: ret,
      });
    }

    entries.sort((a, b) => a.createdAtMs - b.createdAtMs);
    return entries;
  }, [localSentItems, sentReceipts, officeReturns, hiddenIds]);

  // Auto-scroll ONLY the inner chat container to the bottom when new messages or PC replies arrive
  const latestReplySignature = useMemo(
    () =>
      timeline
        .map((e) => (e.kind === 'outgoing' ? `${e.id}:${e.pcReply.length}` : e.id))
        .join('|'),
    [timeline]
  );

  useEffect(() => {
    const el = feedContainerRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  }, [timeline.length, latestReplySignature]);

  const handleSaveProfile = (next: UserProfile) => {
    const saved = saveUserProfile(next);
    setProfile(saved);
  };

  const handleFilePick = (e: ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    appendFiles(files);
    e.target.value = '';
  };

  const handleCameraCapture = (e: ChangeEvent<HTMLInputElement>) => {
    const captured = e.target.files ? Array.from(e.target.files) : [];
    if (captured.length > 0) {
      const normalized = captured.map((rawFile) => {
        const hasExt = rawFile.name.includes('.');
        const alreadyInQueue = selectedItemsRef.current.some(
          (item) => item.file.name === rawFile.name
        );
        if (!hasExt || alreadyInQueue || /^image\.(jpg|jpeg|png)$/i.test(rawFile.name)) {
          const ext = rawFile.type === 'image/png' ? 'png' : 'jpg';
          const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, '');
          return new File([rawFile], `Photo_${stamp}.${ext}`, {
            type: rawFile.type || 'image/jpeg',
            lastModified: Date.now(),
          });
        }
        return rawFile;
      });
      appendFiles(normalized);
    }
    e.target.value = '';
  };

  const removeFileById = (id: string) => {
    setSelectedItems((prev) => {
      const target = prev.find((item) => item.id === id);
      if (target) revokePreview(target);
      return prev.filter((item) => item.id !== id);
    });
  };

  const buildFinalNote = (rawNote: string, isUrgentFlag: boolean): string => {
    const trimmed = rawNote.trim();
    if (!isUrgentFlag) return trimmed;
    if (trimmed.toLowerCase().includes('urgent')) return trimmed;
    return trimmed
      ? `Urgent · ${trimmed}`.slice(0, BLUEPRINT_LIMITS.NOTE_MAX_LENGTH)
      : 'Urgent';
  };

  const handleAutoSendVoiceNote = useCallback(
    async (recordedVoice: VoiceNoteAttachment) => {
      if (submitting) return;
      const finalNote = buildFinalNote('', urgent);
      const sentTag = taskTag;
      const sentTarget = targetPc;

      setSubmitting(true);
      setErrorMsg(null);
      setBatchProgress({ currentIndex: 1, total: 1, fileProgress: null });

      try {
        const result = await sendVoiceNoteTransfer(
          {
            voiceNote: recordedVoice,
            note: finalNote,
            senderRole: profile.role,
            senderName: profile.name,
            senderAvatar: profile.avatar,
            targetPc: sentTarget,
            taskTag: sentTag,
            knownPeers: matchingPeers,
            preconnector: preconnectorRef.current,
          },
          (progress) => setBatchProgress({ currentIndex: 1, total: 1, fileProgress: progress })
        );

        const nextLocal = saveLocalSentItem({
          id: result.transferId,
          fileName: `Voice Note (${formatVoiceDuration(recordedVoice.durationSec)})`,
          fileExt: 'webm',
          fileSize: 0,
          note: finalNote,
          taskTag: sentTag,
          targetPc: sentTarget,
          transferMode: result.mode,
          isVoiceOnly: true,
          voiceNoteData: recordedVoice.data,
          voiceNoteMimeType: recordedVoice.mimeType,
          voiceNoteDurationSec: recordedVoice.durationSec,
          createdAtMs: Date.now(),
        });
        setLocalSentItems(nextLocal);
        setUrgent(false);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Could not send voice note.');
      } finally {
        setSubmitting(false);
        setBatchProgress(null);
      }
    },
    [matchingPeers, profile.avatar, profile.name, profile.role, submitting, targetPc, taskTag, urgent]
  );

  const {
    voiceSupported,
    isRecording: recording,
    isLocked: recordingLocked,
    recordingSec,
    dragLeftPx,
    dragUpPx,
    hintText: voiceHintText,
    cancelLockedRecording,
    sendLockedRecording,
    micButtonHandlers,
  } = useHoldToRecordVoice({
    disabled: submitting,
    onSendVoiceNote: handleAutoSendVoiceNote,
    onError: setErrorMsg,
  });

  const hasSendablePayload = selectedItems.length > 0 || note.trim().length > 0;

  const handleSend = async (e?: FormEvent) => {
    e?.preventDefault();
    if (submitting || recording || !hasSendablePayload) return;

    const rawNote = note.trim();
    const finalNote = buildFinalNote(rawNote, urgent);
    const sentTag = taskTag;
    const sentTarget = targetPc;

    setSubmitting(true);
    setErrorMsg(null);

    // 1. Quick Text Message
    if (selectedItems.length === 0 && rawNote) {
      setBatchProgress({ currentIndex: 1, total: 1, fileProgress: null });
      try {
        const result = await sendTextMessageTransfer(
          {
            note: finalNote,
            senderRole: profile.role,
            senderName: profile.name,
            senderAvatar: profile.avatar,
            targetPc: sentTarget,
            taskTag: sentTag,
            voiceNote: null,
            knownPeers: matchingPeers,
            preconnector: preconnectorRef.current,
          },
          (progress) => setBatchProgress({ currentIndex: 1, total: 1, fileProgress: progress })
        );

        const nextLocal = saveLocalSentItem({
          id: result.transferId,
          fileName: finalNote,
          fileExt: 'txt',
          fileSize: 0,
          note: finalNote,
          taskTag: sentTag,
          targetPc: sentTarget,
          transferMode: result.mode,
          isTextOnly: true,
          createdAtMs: Date.now(),
        });
        setLocalSentItems(nextLocal);
        setNote('');
        setUrgent(false);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Could not send message.');
      } finally {
        setSubmitting(false);
        setBatchProgress(null);
      }
      return;
    }

    // 3. One or more files (uncompressed original bytes: sequential on Direct Wi-Fi, parallel in Cloud Mode)
    const queue = [...selectedItems];
    const total = queue.length;
    const completedIds = new Set<string>();
    const useParallelCloud = total > 1 && !preconnectorRef.current?.hasOpenChannel();

    try {
      if (useParallelCloud) {
        const perFilePercent = new Array<number>(total).fill(0);
        let completedCount = 0;

        const updateParallelProgress = (mode: TransferMode = 'cloud') => {
          const sum = perFilePercent.reduce((acc, p) => acc + p, 0);
          const avg = Math.min(100, Math.round(sum / total));
          setBatchProgress({
            currentIndex: Math.min(total, completedCount + 1),
            total,
            parallel: true,
            completedCount,
            aggregatePercent: avg,
            fileProgress: {
              mode,
              stage: 'transferring',
              completedChunks: completedCount,
              totalChunks: total,
              percent: avg,
            },
          });
        };

        updateParallelProgress('cloud');

        const results = await Promise.allSettled(
          queue.map(async (item, i) => {
            const result = await sendFileTransfer(
              {
                file: item.file,
                senderRole: profile.role,
                senderName: profile.name,
                senderAvatar: profile.avatar,
                targetPc: sentTarget,
                taskTag: sentTag,
                note: finalNote,
                voiceNote: null,
                knownPeers: matchingPeers,
                preconnector: preconnectorRef.current,
              },
              (progress) => {
                perFilePercent[i] = progress.percent;
                updateParallelProgress(progress.mode);
              }
            );

            perFilePercent[i] = 100;
            completedCount += 1;
            updateParallelProgress(result.mode);

            const thumb = await createChatThumbDataUrl(item.file);
            const ext = item.file.name.split('.').pop()?.toLowerCase() || 'file';
            const nextLocal = saveLocalSentItem({
              id: result.transferId,
              fileName: item.file.name,
              fileExt: ext,
              fileSize: item.file.size,
              note: i === 0 ? finalNote : '',
              taskTag: sentTag,
              targetPc: sentTarget,
              transferMode: result.mode,
              fileUrl: result.fileUrl,
              imageThumbDataUrl: thumb,
              createdAtMs: Date.now() + i,
            });
            setLocalSentItems(nextLocal);
            completedIds.add(item.id);
          })
        );

        const firstFailure = results.find(
          (r): r is PromiseRejectedResult => r.status === 'rejected'
        );
        if (firstFailure) {
          throw firstFailure.reason instanceof Error
            ? firstFailure.reason
            : new Error(String(firstFailure.reason || 'Could not send file.'));
        }
      } else {
        for (let i = 0; i < queue.length; i++) {
          const item = queue[i];
          setBatchProgress({ currentIndex: i + 1, total, fileProgress: null });

          const result = await sendFileTransfer(
            {
              file: item.file,
              senderRole: profile.role,
              senderName: profile.name,
              senderAvatar: profile.avatar,
              targetPc: sentTarget,
              taskTag: sentTag,
              note: finalNote,
              voiceNote: null,
              knownPeers: matchingPeers,
              preconnector: preconnectorRef.current,
            },
            (progress) => setBatchProgress({ currentIndex: i + 1, total, fileProgress: progress })
          );

          const thumb = await createChatThumbDataUrl(item.file);
          const ext = item.file.name.split('.').pop()?.toLowerCase() || 'file';
          const nextLocal = saveLocalSentItem({
            id: result.transferId,
            fileName: item.file.name,
            fileExt: ext,
            fileSize: item.file.size,
            note: i === 0 ? finalNote : '',
            taskTag: sentTag,
            targetPc: sentTarget,
            transferMode: result.mode,
            fileUrl: result.fileUrl,
            imageThumbDataUrl: thumb,
            createdAtMs: Date.now() + i,
          });
          setLocalSentItems(nextLocal);
          completedIds.add(item.id);
        }
      }

      for (const item of queue) revokePreview(item);
      setSelectedItems([]);
      setNote('');
      setUrgent(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not send file.';
      if (completedIds.size > 0) {
        setSelectedItems((prev) => {
          for (const item of prev) {
            if (completedIds.has(item.id)) revokePreview(item);
          }
          return prev.filter((item) => !completedIds.has(item.id));
        });
        setErrorMsg(`Sent ${completedIds.size} of ${total} files. ${msg}`);
      } else {
        setErrorMsg(msg);
      }
    } finally {
      setSubmitting(false);
      setBatchProgress(null);
    }
  };

  const handleDownloadReturn = async (ret: OfficeReturn) => {
    setErrorMsg(null);
    setDownloadingReturnId(ret.id);
    try {
      const blob = await downloadOfficeReturnBlob(ret);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = ret.fileName;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not download file from office.');
    } finally {
      setDownloadingReturnId(null);
    }
  };

  const handlePreviewReturn = async (ret: OfficeReturn) => {
    setErrorMsg(null);
    const isDirectImg =
      Boolean(ret.fileUrl) &&
      getFileCategory(ret.fileExt) === 'Image' &&
      ret.fileExt.toLowerCase() !== 'heic';

    if (isDirectImg && ret.fileUrl) {
      setImageViewer((prev) => {
        if (prev?.blobUrl) URL.revokeObjectURL(prev.url);
        return { name: ret.fileName, url: ret.fileUrl!, blobUrl: false };
      });
      return;
    }

    setDownloadingReturnId(ret.id);
    try {
      const blob = await downloadOfficeReturnBlob(ret);
      const url = URL.createObjectURL(blob);
      setImageViewer((prev) => {
        if (prev?.blobUrl) URL.revokeObjectURL(prev.url);
        return { name: ret.fileName, url, blobUrl: true };
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not open preview.');
    } finally {
      setDownloadingReturnId(null);
    }
  };

  const closeViewer = () => {
    if (imageViewer?.blobUrl) URL.revokeObjectURL(imageViewer.url);
    setImageViewer(null);
    setViewerCopyingImage(false);
    setViewerCopiedImage(false);
  };

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      if (viewerCopyTimerRef.current !== null) window.clearTimeout(viewerCopyTimerRef.current);
    };
  }, []);

  const markImageCopied = (id: string) => {
    setCopiedImageId(id);
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedImageId((cur) => (cur === id ? null : cur));
    }, 1_500);
  };

  const handleCopyReturnImage = async (ret: OfficeReturn) => {
    if (copyingImageId === ret.id) return;
    setErrorMsg(null);
    setCopyingImageId(ret.id);
    try {
      await copyLoadedImageToClipboard(() => downloadOfficeReturnBlob(ret));
      markImageCopied(ret.id);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not copy image to clipboard.');
    } finally {
      setCopyingImageId((cur) => (cur === ret.id ? null : cur));
    }
  };

  const handleCopyDataImage = async (id: string, thumbUrl: string, fileUrl?: string) => {
    if (copyingImageId === id) return;
    setErrorMsg(null);
    setCopyingImageId(id);
    try {
      if (fileUrl) {
        try {
          await copyImageUrlToClipboard(fileUrl);
        } catch {
          await copyImageUrlToClipboard(thumbUrl);
        }
      } else {
        await copyImageUrlToClipboard(thumbUrl);
      }
      markImageCopied(id);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not copy image to clipboard.');
    } finally {
      setCopyingImageId((cur) => (cur === id ? null : cur));
    }
  };

  const handleCopyFileLink = async (
    id: string,
    fileUrl?: string,
    note?: string,
    fileName?: string
  ) => {
    setErrorMsg(null);
    const payload = fileUrl?.trim() || note?.trim() || fileName?.trim() || '';
    if (!payload) return;
    try {
      await copyTextToClipboard(payload);
      markImageCopied(id);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not copy to clipboard.');
    }
  };

  const handleCopyViewerImage = async () => {
    if (!imageViewer || viewerCopyingImage) return;
    setViewerCopyingImage(true);
    try {
      await copyImageUrlToClipboard(imageViewer.url);
      setViewerCopiedImage(true);
      if (viewerCopyTimerRef.current !== null) window.clearTimeout(viewerCopyTimerRef.current);
      viewerCopyTimerRef.current = window.setTimeout(() => setViewerCopiedImage(false), 1_500);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not copy image to clipboard.');
    } finally {
      setViewerCopyingImage(false);
    }
  };

  const handleDeleteForMe = () => {
    if (!deleteDialog || deletingAction) return;
    setErrorMsg(null);

    if (deleteDialog.mode === 'message') {
      const entry = deleteDialog.entry;
      setHiddenIds(hideMessageIdsLocally([entry.id]));
      if (entry.kind === 'outgoing') {
        setLocalSentItems(removeLocalSentItems([entry.id]));
      }
      setDeleteDialog(null);
      return;
    }

    // Clear entire chat for me only
    const allIds = timeline.map((e) => e.id);
    const outgoingIds = timeline
      .filter((e) => e.kind === 'outgoing')
      .map((e) => e.id);
    if (allIds.length > 0) {
      setHiddenIds(hideMessageIdsLocally(allIds));
    }
    if (outgoingIds.length > 0) {
      setLocalSentItems(removeLocalSentItems(outgoingIds));
    }
    setDeleteDialog(null);
  };

  const handleDeleteForEveryone = async () => {
    if (!deleteDialog || deletingAction) return;
    setErrorMsg(null);
    setDeletingAction(true);

    try {
      if (deleteDialog.mode === 'message') {
        const entry = deleteDialog.entry;
        if (entry.kind === 'incoming') {
          await deleteOfficeReturn(entry.item);
        } else {
          await removeTransferById(entry.id);
          setLocalSentItems(removeLocalSentItems([entry.id]));
        }
        setHiddenIds(hideMessageIdsLocally([entry.id]));
        setDeleteDialog(null);
        return;
      }

      // Delete entire chat for everyone (Firestore + Supabase Storage)
      const outgoingIds: string[] = [];
      const tasks: Promise<unknown>[] = [];

      for (const entry of timeline) {
        if (entry.kind === 'incoming') {
          tasks.push(deleteOfficeReturn(entry.item));
        } else {
          outgoingIds.push(entry.id);
          tasks.push(removeTransferById(entry.id));
        }
      }

      const results = await Promise.allSettled(tasks);
      if (outgoingIds.length > 0) {
        setLocalSentItems(removeLocalSentItems(outgoingIds));
      }
      setHiddenIds(hideMessageIdsLocally(timeline.map((e) => e.id)));

      const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
      if (failed) {
        setErrorMsg(
          failed.reason instanceof Error
            ? failed.reason.message
            : 'Some messages could not be deleted for everyone.'
        );
      }
      setDeleteDialog(null);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Could not delete message for everyone.'
      );
    } finally {
      setDeletingAction(false);
    }
  };

  const overallPercent = useMemo(() => {
    if (!batchProgress) return 0;
    if (typeof batchProgress.aggregatePercent === 'number') {
      return batchProgress.aggregatePercent;
    }
    const pct = batchProgress.fileProgress?.percent ?? 0;
    if (batchProgress.total <= 1) return pct;
    return Math.min(100, Math.round((((batchProgress.currentIndex - 1) + pct / 100) / batchProgress.total) * 100));
  }, [batchProgress]);

  const displayName = profile.name.trim() || profile.role;

  if (needsSetup) {
    return (
      <MobileProfileSetupScreen
        initialProfile={profile}
        onComplete={(nextProfile) => {
          const saved = saveUserProfile(nextProfile);
          setProfile(saved);
          setNeedsSetup(false);
        }}
      />
    );
  }

  const handleDragEnter = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current += 1;
    if (e.dataTransfer.items && e.dataTransfer.items.length > 0) {
      setIsDragging(true);
    }
  };

  const handleDragOver = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    e.stopPropagation();
  };

  const handleDragLeave = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
    if (dragCounterRef.current === 0) {
      setIsDragging(false);
    }
  };

  const handleDrop = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current = 0;
    setIsDragging(false);
    const dropped = Array.from(e.dataTransfer.files || []);
    if (dropped.length > 0) {
      appendFiles(dropped);
    }
  };

  return (
    <div className="h-[100dvh] w-full flex flex-col md:flex-row bg-[#edf1f5] md:bg-[#F1F5F9] overflow-hidden overscroll-none">
      {/* Desktop Left Sidebar (>= 768px): User Profile + Target PC Selector */}
      <aside className="hidden md:flex md:w-[280px] lg:w-[300px] shrink-0 bg-white border-r border-slate-200/90 flex-col">
        {/* Brand Row */}
        <div className="pwa-titlebar-drag h-14 shrink-0 px-4 border-b border-slate-200/80 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src="./icon.svg"
              alt="Site Drop"
              width={28}
              height={28}
              draggable={false}
              className="w-7 h-7 rounded-[7px] shrink-0 select-none shadow-2xs"
            />
            <span className="font-display text-[15px] font-bold tracking-[-0.02em] text-slate-900 whitespace-nowrap">
              Site Drop
            </span>
          </div>
          <PWAInstallButton />
        </div>

        {/* User Profile Card */}
        <div className="p-3 border-b border-slate-200/80">
          <div className="flex items-center justify-between gap-2.5 px-2.5 py-2 rounded-xl bg-slate-50 border border-slate-200/70">
            <button
              type="button"
              onClick={() => setProfileOpen(true)}
              aria-label="Edit profile"
              className="flex items-center gap-3 min-w-0 flex-1 text-left rounded-lg cursor-pointer group"
            >
              <UserAvatar
                name={profile.name}
                role={profile.role}
                avatarUrl={profile.avatar}
                size="nav"
              />
              <span className="font-display text-base font-semibold text-slate-900 truncate leading-tight group-hover:text-slate-700 transition-colors">
                {displayName}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setProfileOpen(true)}
              aria-label="Edit profile"
              className="h-8 px-2.5 rounded-lg bg-white hover:bg-slate-100 border border-slate-200 text-xs font-semibold text-slate-700 inline-flex items-center gap-1 shrink-0 transition-colors cursor-pointer"
            >
              <Pencil className="w-3 h-3 shrink-0" />
              <span>Edit</span>
            </button>
          </div>
        </div>

        {/* Target PC List */}
        <div className="flex-1 overflow-y-auto py-2.5">
          <div className="px-4 pb-1.5 flex items-center justify-between">
            <span className="text-[11px] font-semibold text-slate-400">Send To</span>
          </div>
          <div className="divide-y divide-slate-100/80">
            {targetPcOptions.map((pc) => {
              const active = targetPc === pc;
              const isDirectWifi = active
                ? wifiStatus === 'connected'
                : !isCellularOrOffline && filterMatchingPeers(onlinePeers, pc).length > 0;
              return (
                <button
                  key={pc}
                  type="button"
                  onClick={() => setTargetPc(pc)}
                  className={`w-full px-4 py-2.5 flex items-center gap-3 text-left transition-colors cursor-pointer ${
                    active ? 'bg-slate-100/90' : 'hover:bg-slate-50'
                  }`}
                >
                  <div
                    className={`relative w-9 h-9 rounded-full flex items-center justify-center shrink-0 transition-colors ${
                      active ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    <Monitor className="w-4 h-4" />
                    <span
                      aria-hidden="true"
                      className={`absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full ring-2 ring-white ${
                        isDirectWifi ? 'bg-emerald-500' : 'bg-sky-500'
                      }`}
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-[13.5px] font-semibold text-slate-900 truncate leading-tight">
                      {pc}
                    </p>
                    <p className="text-xs text-slate-500 truncate mt-0.5">
                      {isDirectWifi ? 'Direct Wi-Fi' : 'Cloud'}
                    </p>
                  </div>
                  {active && <Check className="w-4 h-4 text-slate-900 shrink-0" />}
                </button>
              );
            })}
          </div>
        </div>
      </aside>

      {/* Main Chat Pane (Full screen on Mobile, Right Main Area on Desktop with Drag-and-Drop) */}
      <main
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className="flex-1 min-w-0 h-full flex flex-col bg-[#edf1f5] md:bg-[#F1F5F9] overflow-hidden relative"
      >
        {/* Drag-and-Drop File Overlay */}
        {isDragging && (
          <div className="absolute inset-0 z-40 bg-slate-900/20 backdrop-blur-[2px] flex items-center justify-center p-6 pointer-events-none">
            <div className="bg-white border-2 border-dashed border-orange-500 rounded-2xl px-8 py-6 text-center shadow-lg space-y-2">
              <div className="w-11 h-11 rounded-2xl bg-orange-50 text-orange-600 flex items-center justify-center mx-auto">
                <Upload className="w-5 h-5" />
              </div>
              <p className="font-display text-sm font-bold text-slate-900">
                Drop files to send to {targetPc}
              </p>
              <p className="text-xs text-slate-500">
                Photos, PDF, Excel, Word, PowerPoint (up to 50 MB)
              </p>
            </div>
          </div>
        )}

        {/* Desktop Top Chat Header (>= 768px) */}
        <header className="pwa-titlebar-drag pwa-wco-right-safe hidden md:flex h-14 shrink-0 bg-white border-b border-slate-200/80 px-5 items-center justify-between gap-4 z-20">
          <div className="flex items-center gap-3 min-w-0">
            <div className="relative w-9 h-9 rounded-full bg-slate-900 text-white flex items-center justify-center shrink-0">
              <Monitor className="w-4 h-4" />
              <span
                aria-hidden="true"
                className={`absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full ring-2 ring-white ${
                  wifiStatus === 'connected' ? 'bg-emerald-500' : 'bg-sky-500'
                }`}
              />
            </div>
            <div className="min-w-0">
              <h1 className="font-display text-sm font-bold text-slate-900 truncate leading-tight">
                {targetPc}
              </h1>
              <p className="text-xs text-slate-500 truncate mt-0.5">
                {wifiStatus === 'connected' ? 'Direct Wi-Fi' : 'Cloud'}
              </p>
            </div>
          </div>

          {timeline.length > 0 && (
            <button
              type="button"
              onClick={() => setDeleteDialog({ mode: 'chat' })}
              aria-label="Clear or delete chat"
              title="Clear or delete chat"
              className="w-8 h-8 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 flex items-center justify-center transition-colors cursor-pointer shrink-0"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          )}
        </header>

        {/* 1. WhatsApp-style Mobile Top Header (< 768px ONLY) */}
        <header className="md:hidden h-[60px] shrink-0 bg-white border-b border-slate-200 px-[12px] flex items-center justify-between gap-2.5 z-30">
        {/* Left: Sender 44px Profile Avatar + Vertically Centered Full Name */}
        <button
          type="button"
          onClick={() => setProfileOpen(true)}
          aria-label="Edit profile"
          className="min-w-0 flex-1 h-[48px] -ml-1 pl-1 pr-2 rounded-xl hover:bg-slate-50 active:bg-slate-100 transition-colors flex items-center gap-3 cursor-pointer text-left"
        >
          <UserAvatar
            name={profile.name}
            role={profile.role}
            avatarUrl={profile.avatar}
            size="nav"
          />
          <span className="font-display text-base font-semibold text-slate-900 leading-tight truncate">
            {displayName}
          </span>
        </button>

        {/* Right: PWA Install (when available) + Compact Target PC Pill with inline status dot */}
        <div className="flex items-center gap-1.5 shrink-0">
          <PWAInstallButton />

          <div ref={pcMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setPcMenuOpen((v) => !v)}
              aria-expanded={pcMenuOpen}
              aria-label={`Target PC: ${targetPc} (${
                wifiStatus === 'connected' ? 'Direct Wi-Fi' : 'Cloud'
              })`}
              title={wifiStatus === 'connected' ? 'Direct Wi-Fi Connected' : 'Cloud Mode'}
              className="h-9 px-3 rounded-full bg-slate-100 hover:bg-slate-200/80 active:bg-slate-200 border border-slate-200/90 transition-all duration-150 active:scale-95 inline-flex items-center gap-1.5 cursor-pointer"
            >
              <span
                aria-hidden="true"
                className={`w-2 h-2 rounded-full shrink-0 ${
                  wifiStatus === 'connected' ? 'bg-emerald-500' : 'bg-sky-500'
                }`}
              />
              <span className="text-[13px] font-semibold text-slate-800 leading-none whitespace-nowrap">
                {targetPc}
              </span>
              <ChevronDown
                className={`w-3.5 h-3.5 text-slate-500 shrink-0 transition-transform duration-150 ${
                  pcMenuOpen ? 'rotate-180' : ''
                }`}
              />
            </button>

            {pcMenuOpen && (
              <div
                role="menu"
                className="absolute right-0 top-full mt-1.5 w-52 bg-white border border-slate-200 rounded-xl shadow-lg py-1 z-40 animate-dropdown-in"
              >
                <div className="px-3 py-1.5 border-b border-slate-100 flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-slate-400">Send To PC</span>
                  <span
                    className={`inline-flex items-center gap-1 text-[11px] font-semibold ${
                      wifiStatus === 'connected' ? 'text-emerald-600' : 'text-sky-600'
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className={`w-1.5 h-1.5 rounded-full ${
                        wifiStatus === 'connected' ? 'bg-emerald-500' : 'bg-sky-500'
                      }`}
                    />
                    {wifiStatus === 'connected' ? 'Direct Wi-Fi' : 'Cloud'}
                  </span>
                </div>
                {targetPcOptions.map((pc) => {
                  const active = targetPc === pc;
                  return (
                    <button
                      key={pc}
                      type="button"
                      role="menuitemradio"
                      aria-checked={active}
                      onClick={() => {
                        setTargetPc(pc);
                        setPcMenuOpen(false);
                      }}
                      className={`w-full px-3 py-2.5 text-left text-sm flex items-center justify-between cursor-pointer transition-colors ${
                        active
                          ? 'bg-slate-900 text-white font-semibold'
                          : 'text-slate-800 hover:bg-slate-50 font-medium'
                      }`}
                    >
                      <span>{pc}</span>
                      {active && <Check className="w-4 h-4 shrink-0" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {timeline.length > 0 && (
            <button
              type="button"
              onClick={() => setDeleteDialog({ mode: 'chat' })}
              aria-label="Clear or delete chat"
              title="Clear or delete chat"
              className="w-9 h-9 rounded-full text-slate-500 hover:text-red-600 hover:bg-red-50 active:bg-red-100 flex items-center justify-center transition-colors cursor-pointer shrink-0"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          )}
        </div>
      </header>

      {/* Error Banner */}
      {errorMsg && (
        <div
          role="alert"
          className="shrink-0 mx-3 mt-2 px-3 py-2 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 flex items-center justify-between gap-2"
        >
          <span className="min-w-0 break-words">{errorMsg}</span>
          <button
            type="button"
            onClick={() => setErrorMsg(null)}
            aria-label="Dismiss error"
            className="p-1 text-red-500 hover:text-red-800 cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* 2. Chat Feed (Middle — locked with zero scroll when empty; scrolls only with messages) */}
      <div
        ref={feedContainerRef}
        className={
          timeline.length === 0
            ? 'flex-1 min-h-0 overflow-hidden flex flex-col items-center justify-center px-6'
            : 'flex-1 min-h-0 overflow-y-auto overscroll-contain px-3 md:px-6 py-3 md:py-4 space-y-2.5'
        }
      >
        {timeline.length === 0 ? (
          <div className="flex flex-col items-center justify-center text-center">
            <div className="w-12 h-12 rounded-2xl bg-white border border-slate-200 flex items-center justify-center mb-3 shadow-xs">
              <img src="./icon.svg" alt="" className="w-7 h-7" />
            </div>
            <p className="font-display text-sm font-bold text-slate-900">
              Send to {targetPc}
            </p>
            <p className="text-xs text-slate-500 mt-1">
              Photos, files, or voice notes
            </p>
          </div>
        ) : (
          timeline.map((entry) => {
            const time = formatRelativeTime(new Date(entry.createdAtMs));

            if (entry.kind === 'incoming') {
              const ret = entry.item;
              const isText = isTextOnlyTransfer(ret);
              const isVoice = isVoiceOnlyTransfer(ret) && Boolean(ret.fileUrl);
              const isImg =
                !isVoice &&
                getFileCategory(ret.fileExt) === 'Image' &&
                ret.fileExt.toLowerCase() !== 'heic';
              const isPdf = ret.fileExt.toLowerCase() === 'pdf';
              const isBusy = downloadingReturnId === ret.id;

              return (
                <div
                  key={entry.id}
                  className="group flex items-end gap-2 max-w-[88%] md:max-w-[460px] animate-msg-in"
                >
                  <UserAvatar name={ret.fromPc} role="Office" size="xs" />
                  <div className="bg-white border border-slate-200/90 text-slate-900 rounded-2xl rounded-bl-sm px-3 py-2.5 shadow-2xs space-y-2 min-w-0">
                    <div className="flex items-center justify-between gap-3 text-[11px]">
                      <span className="font-semibold text-orange-700">
                        {ret.fromPc === 'All PCs' ? 'Office PC' : `${ret.fromPc} · Office`}
                      </span>
                      <div className="inline-flex items-center gap-1.5 shrink-0">
                        <span className="text-slate-400 font-mono tabular-nums">{time.clock}</span>
                        <button
                          type="button"
                          onClick={() => setDeleteDialog({ mode: 'message', entry })}
                          aria-label="Delete message"
                          title="Delete message"
                          className="w-6 h-6 -mr-1 rounded-md text-slate-400 hover:text-red-600 hover:bg-red-50 flex items-center justify-center opacity-70 md:opacity-0 md:group-hover:opacity-100 focus-visible:opacity-100 transition-opacity cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {isVoice && ret.fileUrl ? (
                      <VoiceNotePlayer
                        audioUrl={ret.fileUrl}
                        mimeType={ret.mimeType}
                        durationSec={parseVoiceDurationFromFileName(ret.fileName)}
                        variant="incoming"
                      />
                    ) : isText ? (
                      <p className="text-sm text-slate-900 whitespace-pre-wrap break-words leading-snug">
                        {ret.note || ret.fileName}
                      </p>
                    ) : (
                      <>
                        {isImg ? (
                          <TransferImageThumb
                            officeReturn={ret}
                            onClick={() => void handlePreviewReturn(ret)}
                          />
                        ) : null}

                        <div className="flex items-center gap-2.5 bg-slate-50 border border-slate-200/80 rounded-xl p-2">
                          <FileTypeIcon ext={ret.fileExt} size="sm" />
                          <div className="min-w-0 flex-1">
                            <p className="text-xs font-semibold text-slate-900 truncate">
                              {ret.fileName}
                            </p>
                            <p className="text-[11px] text-slate-500 font-mono tabular-nums">
                              {getFileCategory(ret.fileExt)} · {formatFileSize(ret.fileSize)}
                            </p>
                          </div>
                        </div>

                        {ret.note && (
                          <p className="text-sm text-slate-800 whitespace-pre-wrap break-words leading-snug">
                            {ret.note}
                          </p>
                        )}

                        <div className="flex items-center gap-1.5 pt-0.5">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleDownloadReturn(ret)}
                            className="min-h-[36px] flex-1 px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                          >
                            {isBusy ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Download className="w-3.5 h-3.5" />
                            )}
                            <span>Download</span>
                          </button>
                          <button
                            type="button"
                            disabled={isImg && copyingImageId === ret.id}
                            onClick={() =>
                              isImg
                                ? void handleCopyReturnImage(ret)
                                : void handleCopyFileLink(ret.id, ret.fileUrl, ret.note, ret.fileName)
                            }
                            title={isImg ? 'Copy image to clipboard' : 'Copy file link'}
                            aria-label={isImg ? 'Copy image' : 'Copy file link'}
                            className={`min-h-[36px] px-2.5 py-1.5 text-xs font-semibold rounded-lg inline-flex items-center justify-center gap-1 transition-all duration-150 active:scale-95 cursor-pointer disabled:opacity-50 ${
                              copiedImageId === ret.id
                                ? 'bg-emerald-600 text-white'
                                : 'bg-slate-100 hover:bg-slate-200 text-slate-800'
                            }`}
                          >
                            {isImg && copyingImageId === ret.id ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : copiedImageId === ret.id ? (
                              <Check className="w-3.5 h-3.5" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                            <span>{copiedImageId === ret.id ? 'Copied' : 'Copy'}</span>
                          </button>
                          {(isPdf || isImg) && isPreviewableInBrowser(ret.fileExt) && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handlePreviewReturn(ret)}
                              className="min-h-[36px] px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-semibold rounded-lg cursor-pointer disabled:opacity-50"
                            >
                              View
                            </button>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                </div>
              );
            }

            // Outgoing message (Right side)
            const isUrgentMsg = entry.note.toLowerCase().includes('urgent');
            const isDone = entry.status === 'done';

            return (
              <div key={entry.id} className="space-y-1.5 animate-msg-in">
                <div className="group flex justify-end">
                  <div
                    className={`max-w-[85%] md:max-w-[460px] rounded-2xl rounded-br-sm px-3 py-2.5 shadow-2xs space-y-2 ${
                      isUrgentMsg
                        ? 'bg-slate-900 text-white ring-1 ring-red-500/80'
                        : 'bg-slate-900 text-white'
                    }`}
                  >
                    {/* Image thumbnail preview with quick Copy Image button */}
                    {entry.imageThumbDataUrl && (
                      <div className="relative">
                        <button
                          type="button"
                          onClick={() =>
                            setImageViewer({
                              name: entry.fileName,
                              url: entry.imageThumbDataUrl!,
                            })
                          }
                          className="block w-full overflow-hidden rounded-xl bg-slate-800 cursor-pointer"
                        >
                          <img
                            src={entry.imageThumbDataUrl}
                            alt={entry.fileName}
                            referrerPolicy="no-referrer"
                            className="w-full max-h-[210px] object-cover"
                          />
                        </button>
                        <button
                          type="button"
                          disabled={copyingImageId === entry.id}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleCopyDataImage(
                              entry.id,
                              entry.imageThumbDataUrl!,
                              entry.fileUrl
                            );
                          }}
                          aria-label="Copy image"
                          title="Copy image"
                          className={`absolute top-2 right-2 h-8 px-2.5 rounded-full backdrop-blur-xs text-[11px] font-semibold inline-flex items-center gap-1 shadow-sm transition-all duration-150 active:scale-95 cursor-pointer disabled:opacity-60 ${
                            copiedImageId === entry.id
                              ? 'bg-emerald-600 text-white'
                              : 'bg-slate-950/65 hover:bg-slate-950/85 text-white'
                          }`}
                        >
                          {copyingImageId === entry.id ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : copiedImageId === entry.id ? (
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
                      </div>
                    )}

                    {/* Document card for non-text, non-voice, non-image-preview files */}
                    {!entry.isTextOnly && !entry.isVoiceOnly && !entry.imageThumbDataUrl && (
                      <div className="flex items-center gap-2.5 bg-white/10 rounded-xl p-2">
                        <FileTypeIcon ext={entry.fileExt} size="sm" />
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-semibold text-white truncate">
                            {entry.fileName}
                          </p>
                          {entry.fileSize > 0 && (
                            <p className="text-[11px] text-slate-300 font-mono tabular-nums">
                              {getFileCategory(entry.fileExt)} · {formatFileSize(entry.fileSize)}
                            </p>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            void handleCopyFileLink(
                              entry.id,
                              entry.fileUrl,
                              entry.note,
                              entry.fileName
                            )
                          }
                          aria-label="Copy file link"
                          title={entry.fileUrl ? 'Copy file link' : 'Copy filename'}
                          className={`h-7 px-2 rounded-lg text-[11px] font-semibold inline-flex items-center gap-1 shrink-0 transition-all duration-150 active:scale-95 cursor-pointer ${
                            copiedImageId === entry.id
                              ? 'bg-emerald-600 text-white'
                              : 'bg-white/15 hover:bg-white/25 text-white'
                          }`}
                        >
                          {copiedImageId === entry.id ? (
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
                      </div>
                    )}

                    {/* Inline voice note player */}
                    {entry.voiceNoteData && (
                      <VoiceNotePlayer
                        base64Data={entry.voiceNoteData}
                        mimeType={entry.voiceNoteMimeType}
                        durationSec={entry.voiceNoteDurationSec}
                        variant="outgoing"
                      />
                    )}

                    {/* Text / Note body */}
                    {entry.isTextOnly ? (
                      <p className="text-sm text-white whitespace-pre-wrap break-words leading-snug">
                        {entry.note || entry.fileName}
                      </p>
                    ) : entry.note ? (
                      <p className="text-xs text-slate-200 whitespace-pre-wrap break-words leading-snug">
                        {entry.note}
                      </p>
                    ) : null}

                    {/* Compact WhatsApp-style footer: Task · Urgent · Transport · Time · Checkmarks */}
                    <div className="flex items-center justify-between gap-3 pt-0.5 text-[10px] text-slate-300">
                      <div className="flex items-center gap-1.5 min-w-0 truncate">
                        <span className="inline-flex items-center gap-1 font-medium text-amber-300">
                          <TaskMiniIcon tag={entry.taskTag} />
                          <span>{entry.taskTag}</span>
                        </span>
                        {isUrgentMsg && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-bold text-red-400">Urgent</span>
                          </>
                        )}
                        <span aria-hidden="true">·</span>
                        <span className="inline-flex items-center gap-0.5 text-slate-400">
                          {entry.transferMode === 'wifi' ? (
                            <Wifi className="w-2.5 h-2.5 text-emerald-400" />
                          ) : (
                            <Cloud className="w-2.5 h-2.5 text-sky-400" />
                          )}
                          <span className="truncate">{entry.targetPc}</span>
                        </span>
                      </div>

                      <div className="inline-flex items-center gap-1.5 shrink-0 font-mono tabular-nums">
                        <span>{time.clock}</span>
                        {isDone ? (
                          <CheckCheck
                            aria-label="Done"
                            className="w-3.5 h-3.5 text-emerald-400 shrink-0"
                          />
                        ) : (
                          <Check
                            aria-label="Pending"
                            className="w-3.5 h-3.5 text-slate-400 shrink-0"
                          />
                        )}
                        <button
                          type="button"
                          onClick={() => setDeleteDialog({ mode: 'message', entry })}
                          aria-label="Delete message"
                          title="Delete message"
                          className="w-6 h-6 -mr-1 rounded-md text-slate-400 hover:text-red-400 hover:bg-white/10 flex items-center justify-center opacity-75 md:opacity-0 md:group-hover:opacity-100 focus-visible:opacity-100 transition-opacity cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Left-aligned Office PC Quick Reply bubble referencing this item */}
                {entry.pcReply && (
                  <div className="flex items-end gap-2 max-w-[85%] md:max-w-[460px]">
                    <UserAvatar name={entry.targetPc} role="Office" size="xs" />
                    <div className="bg-white border border-slate-200/90 text-slate-900 rounded-2xl rounded-bl-sm px-3 py-2 shadow-2xs space-y-1 min-w-0">
                      <p className="text-[11px] text-slate-500 truncate bg-slate-50 rounded-md px-2 py-0.5">
                        Re: {entry.fileName}
                      </p>
                      <p className="text-sm text-slate-900 font-medium break-words">
                        {entry.pcReply}
                      </p>
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
        {timeline.length > 0 && <div ref={feedEndRef} />}
      </div>

      {/* 3. Bottom WhatsApp-style Composer (pinned above phone nav bar with safe-area padding) */}
      <div className="shrink-0 bg-white border-t border-slate-200 pb-[env(safe-area-inset-bottom)]">
        {/* Upload Progress Bar */}
        {submitting && batchProgress && (
          <div className="px-3 pt-2 pb-1 space-y-1" aria-live="polite">
            <div className="flex items-center justify-between text-[11px] text-slate-600 font-mono tabular-nums">
              <span className="font-sans font-medium truncate">
                {batchProgress.fileProgress?.mode === 'wifi'
                  ? batchProgress.total > 1
                    ? `Sending ${batchProgress.currentIndex} of ${batchProgress.total} · Direct Wi-Fi`
                    : 'Direct Wi-Fi'
                  : batchProgress.parallel && batchProgress.total > 1
                    ? `Uploading ${batchProgress.total} files (${batchProgress.completedCount ?? 0}/${batchProgress.total}) · Cloud`
                    : batchProgress.total > 1
                      ? `Sending ${batchProgress.currentIndex} of ${batchProgress.total} · Cloud`
                      : 'Uploading via Cloud...'}
              </span>
              <span>{overallPercent}%</span>
            </div>
            <progress
              value={overallPercent}
              max={100}
              className="w-full h-1 rounded-full overflow-hidden accent-orange-600"
            />
          </div>
        )}

        {/* Queued Files / Photos Preview Strip */}
        {selectedItems.length > 0 && (
          <div className="px-3 pt-2 flex items-center gap-2 overflow-x-auto">
            {selectedItems.map((item) => {
              const ext = item.file.name.split('.').pop()?.toLowerCase() || 'file';
              return (
                <div
                  key={item.id}
                  className="relative shrink-0 rounded-xl border border-slate-200 bg-slate-50 p-1.5 flex items-center gap-2 max-w-[190px]"
                >
                  {item.previewUrl ? (
                    <img
                      src={item.previewUrl}
                      alt={item.file.name}
                      className="w-10 h-10 rounded-lg object-cover shrink-0"
                    />
                  ) : (
                    <FileTypeIcon ext={ext} size="sm" />
                  )}
                  <div className="min-w-0 pr-4">
                    <p className="text-[11px] font-semibold text-slate-900 truncate">
                      {item.file.name}
                    </p>
                    <p className="text-[10px] text-slate-500 font-mono tabular-nums">
                      {formatFileSize(item.file.size)}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => removeFileById(item.id)}
                    aria-label={`Remove ${item.file.name}`}
                    className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-slate-900 text-white flex items-center justify-center shadow-xs cursor-pointer disabled:opacity-40"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {/* Thin Compact Task + Urgent Strip */}
        <div className="px-3 md:px-5 pt-2 pb-1 flex items-center justify-between gap-2">
          <div
            role="group"
            aria-label="Select task"
            className="inline-flex items-center gap-1 bg-slate-100 p-0.5 rounded-lg"
          >
            {TASK_TAGS.map((tag) => {
              const active = taskTag === tag;
              return (
                <button
                  key={tag}
                  type="button"
                  disabled={submitting}
                  onClick={() => setTaskTag(tag)}
                  className={`px-2.5 py-1 min-h-[30px] rounded-md text-xs font-semibold inline-flex items-center gap-1 transition-all duration-150 active:scale-95 whitespace-nowrap cursor-pointer ${
                    active
                      ? 'bg-white text-slate-900 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <TaskMiniIcon tag={tag} />
                  <span>{tag}</span>
                </button>
              );
            })}
          </div>

          <button
            type="button"
            disabled={submitting}
            aria-pressed={urgent}
            onClick={() => setUrgent((v) => !v)}
            className={`px-2.5 py-1 min-h-[30px] rounded-lg text-xs font-semibold border inline-flex items-center gap-1 transition-all duration-150 active:scale-95 whitespace-nowrap cursor-pointer ${
              urgent
                ? 'bg-red-600 border-red-600 text-white'
                : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
            }`}
          >
            <AlertTriangle className="w-3 h-3 shrink-0" />
            <span>Urgent</span>
          </button>
        </div>

        {/* Single Clean WhatsApp Input Bar */}
        <form onSubmit={(e) => void handleSend(e)} className="px-2 md:px-5 pb-2.5 md:pb-3 pt-1 flex items-end gap-2">
          <input
            ref={docInputRef}
            type="file"
            multiple
            accept={FILE_INPUT_ACCEPT}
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
            onChange={handleCameraCapture}
            className="sr-only"
          />

          {recordingLocked ? (
            <VoiceLockedRecordingRow
              recordingSec={recordingSec}
              onCancel={cancelLockedRecording}
              onSend={sendLockedRecording}
              sendTone="orange"
            />
          ) : (
            <>
              {recording ? (
                <VoiceHoldRecordingBar recordingSec={recordingSec} dragLeftPx={dragLeftPx} />
              ) : (
                <div className="flex-1 min-w-0 flex items-end gap-1 bg-slate-100 rounded-[24px] px-1.5 py-1 min-h-[48px] border border-transparent focus-within:border-slate-300 focus-within:bg-white transition-colors">
                  <AttachPopupMenu
                    variant="pill"
                    disabled={submitting}
                    onSelectCamera={() => cameraInputRef.current?.click()}
                    onSelectGallery={() => galleryInputRef.current?.click()}
                    onSelectDocument={() => docInputRef.current?.click()}
                  />

                  <AutoGrowTextarea
                    value={note}
                    disabled={submitting}
                    onChange={setNote}
                    onEnterSubmit={() => void handleSend()}
                    maxLength={BLUEPRINT_LIMITS.NOTE_MAX_LENGTH}
                    placeholder="Type a message..."
                    ariaLabel="Message or note"
                    className="px-1.5 py-2"
                  />
                </div>
              )}

              {hasSendablePayload && !recording ? (
                <button
                  type="submit"
                  disabled={submitting}
                  aria-label="Send"
                  className="w-12 h-12 rounded-full bg-orange-600 hover:bg-orange-700 disabled:bg-slate-300 text-white flex items-center justify-center shrink-0 transition-all duration-150 active:scale-95 cursor-pointer disabled:cursor-not-allowed shadow-xs"
                >
                  {submitting ? (
                    <Loader2 className="w-[22px] h-[22px] animate-spin" />
                  ) : (
                    <Send className="w-[22px] h-[22px]" />
                  )}
                </button>
              ) : (
                <div className="relative shrink-0">
                  <button
                    key="staff-mic-record-btn"
                    type="button"
                    disabled={submitting || !voiceSupported}
                    {...micButtonHandlers}
                    aria-label="Hold to record voice note"
                    title="Hold to record, slide up to lock, slide left to cancel"
                    className={`w-12 h-12 rounded-full flex items-center justify-center shrink-0 touch-none select-none transition-all duration-150 cursor-pointer disabled:opacity-40 shadow-xs ${
                      recording
                        ? 'bg-red-600 text-white scale-110 ring-4 ring-red-500/25 shadow-md'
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
      </main>

      {/* Profile Modal */}
      <ProfileModal
        open={profileOpen}
        profile={profile}
        onSave={handleSaveProfile}
        onClose={() => setProfileOpen(false)}
      />

      {/* Delete for Me / Delete for Everyone Dialog */}
      <DeleteActionModal
        open={deleteDialog !== null}
        mode={deleteDialog?.mode ?? 'message'}
        title={deleteDialog?.mode === 'chat' ? 'Clear chat?' : 'Delete message?'}
        canDeleteForEveryone={
          deleteDialog?.mode === 'message' && deleteDialog.entry.kind === 'outgoing'
        }
        subtitle={
          deleteDialog?.mode === 'chat'
            ? `${timeline.length} ${timeline.length === 1 ? 'message' : 'messages'}`
            : deleteDialog?.mode === 'message'
              ? deleteDialog.entry.kind === 'incoming'
                ? deleteDialog.entry.item.note || deleteDialog.entry.item.fileName
                : deleteDialog.entry.isTextOnly
                  ? deleteDialog.entry.note || deleteDialog.entry.fileName
                  : deleteDialog.entry.fileName
              : undefined
        }
        busy={deletingAction}
        onDeleteForMe={handleDeleteForMe}
        onDeleteForEveryone={() => void handleDeleteForEveryone()}
        onCancel={() => {
          if (!deletingAction) setDeleteDialog(null);
        }}
      />

      {/* Fullscreen Media Viewer for tapped incoming/sent images & PDFs */}
      {imageViewer && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={imageViewer.name}
          className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-xs flex flex-col animate-backdrop-in"
          onClick={(e) => {
            if (e.target === e.currentTarget) closeViewer();
          }}
        >
          <div className="h-14 px-4 flex items-center justify-between gap-2 text-white border-b border-white/10 shrink-0">
            <p className="text-sm font-semibold truncate">{imageViewer.name}</p>
            <div className="flex items-center gap-2 shrink-0">
              {!imageViewer.name.toLowerCase().endsWith('.pdf') && (
                <button
                  type="button"
                  disabled={viewerCopyingImage}
                  onClick={() => void handleCopyViewerImage()}
                  className={`h-9 px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-all duration-150 active:scale-95 cursor-pointer disabled:opacity-60 ${
                    viewerCopiedImage
                      ? 'bg-emerald-600 text-white'
                      : 'bg-white/15 hover:bg-white/25 text-white'
                  }`}
                >
                  {viewerCopyingImage ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : viewerCopiedImage ? (
                    <Check className="w-4 h-4" />
                  ) : (
                    <Copy className="w-4 h-4" />
                  )}
                  <span>{viewerCopiedImage ? 'Copied' : 'Copy Image'}</span>
                </button>
              )}
              <button
                type="button"
                onClick={closeViewer}
                aria-label="Close preview"
                className="w-10 h-10 rounded-full hover:bg-white/10 flex items-center justify-center transition-all duration-150 active:scale-95 cursor-pointer shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
          </div>
          <div className="flex-1 overflow-auto flex items-center justify-center p-3">
            {imageViewer.name.toLowerCase().endsWith('.pdf') ? (
              <iframe
                src={imageViewer.url}
                title={imageViewer.name}
                className="w-full h-full bg-white rounded-xl border-0 animate-modal-in"
              />
            ) : (
              <img
                src={imageViewer.url}
                alt={imageViewer.name}
                className="max-w-full max-h-full object-contain rounded-xl animate-modal-in"
              />
            )}
          </div>
        </div>
      )}
    </div>
  );
}
