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
import { useAnimatedMount, useAnimatedValue } from '../hooks/useAnimatedMount';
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
  updateLocalSentItemThumb,
} from '../lib/localSentStore';
import {
  getDetectedNetworkKind,
  getInitialDisplayWifiStatus,
  isDirectWifiBlockedByNetwork,
  subscribeNetworkChanges,
  type DetectedNetworkKind,
} from '../lib/networkMode';
import {
  downloadOfficeReturnBlob,
  parseVoiceDurationFromFileName,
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
  TransferCanceledError,
  clearCachedLanPc,
  generateLanUploadId,
  isAndroidNativeApp,
  isTransferCanceledError,
  resolveMatchingLanPcs,
  uploadFileToLanPc,
  type DiscoveredLanPc,
} from '../lib/lanTransfer';
import {
  extractSafeExtension,
  formatFileSize,
  formatRelativeTime,
  generateTransferDocId,
  getFileCategory,
  getOrCreateSenderDeviceId,
  inferExtensionFromMimeType,
  inferMimeTypeFromFile,
  isPreviewableInBrowser,
  isTextOnlyTransfer,
  isVoiceOnlyTransfer,
  sanitizeFileName,
  sanitizeSenderName,
  sanitizeSenderRole,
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
  type OfficePc,
  type OfficeReturn,
  type SenderRole,
  type SentReceipt,
  type TargetPc,
  type TaskTag,
  type TransferMode,
  type UserProfile,
  type VoiceNoteAttachment,
} from '../types';
import { getFriendlyErrorMessage } from '../lib/friendlyErrors';
import { AttachPopupMenu } from './AttachPopupMenu';
import { AutoGrowTextarea } from './AutoGrowTextarea';
import { DeleteActionModal } from './DeleteActionModal';
import { ErrorBanner } from './ErrorBanner';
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
const FIRST_JOINED_AT_STORAGE_KEY = 'sitedrop_first_joined_at';

function getOrInitFirstJoinedAt(): number {
  if (typeof window === 'undefined') return Date.now();
  try {
    const existing = localStorage.getItem(FIRST_JOINED_AT_STORAGE_KEY);
    if (existing !== null && existing.trim() !== '') {
      const parsed = Number(existing);
      if (Number.isFinite(parsed) && parsed > 0) {
        return parsed;
      }
    }
    const now = Date.now();
    localStorage.setItem(FIRST_JOINED_AT_STORAGE_KEY, String(now));
    return now;
  } catch {
    return Date.now();
  }
}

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
  connectingWifi?: boolean;
  isFastLan?: boolean;
}

interface PendingOutgoingItem {
  tempId: string;
  createdAtMs: number;
  fileName: string;
  fileExt: string;
  fileSize: number;
  note: string;
  taskTag: TaskTag;
  targetPc: TargetPc;
  transferMode: TransferMode;
  previewUrl: string | null;
  percent: number;
}

interface ScreenWakeLockSentinel {
  release: () => Promise<void>;
}

interface MobileMessengerViewProps {
  officeReturns: OfficeReturn[];
  officePcNames?: readonly string[];
  officePcs?: readonly OfficePc[];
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
      isSending?: boolean;
      sendingPercent?: number;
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

const EMPTY_OFFICE_PCS: readonly OfficePc[] = [];

export function MobileMessengerView({
  officeReturns,
  officePcNames = DEFAULT_OFFICE_PC_NAMES,
  officePcs = EMPTY_OFFICE_PCS,
  onSenderRoleChange,
}: MobileMessengerViewProps) {
  const [firstJoinedAt] = useState<number>(() => getOrInitFirstJoinedAt());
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
  const { mounted: pcMenuMounted, closing: pcMenuClosing } = useAnimatedMount(pcMenuOpen, 155);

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
  const [discoveredLanPcs, setDiscoveredLanPcs] = useState<DiscoveredLanPc[]>([]);

  // Chat history state (local sent items + live Firestore status receipts + local-only hidden IDs)
  const [localSentItems, setLocalSentItems] = useState<LocalSentItem[]>(() =>
    loadLocalSentItems()
  );
  const [pendingOutgoing, setPendingOutgoing] = useState<PendingOutgoingItem[]>([]);
  const [sessionPreviewUrls, setSessionPreviewUrls] = useState<Record<string, string>>({});
  const [sentReceipts, setSentReceipts] = useState<SentReceipt[]>([]);
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(() => loadHiddenMessageIds());
  const [deletingIds, setDeletingIds] = useState<Set<string>>(() => new Set());
  const [deleteDialog, setDeleteDialog] = useState<
    | { mode: 'message'; entry: TimelineEntry }
    | { mode: 'chat' }
    | null
  >(null);
  const [downloadingReturnId, setDownloadingReturnId] = useState<string | null>(null);
  const [copyingImageId, setCopyingImageId] = useState<string | null>(null);
  const [copiedImageId, setCopiedImageId] = useState<string | null>(null);
  const [viewerCopyingImage, setViewerCopyingImage] = useState(false);
  const [viewerCopiedImage, setViewerCopiedImage] = useState(false);
  const [imageViewer, setImageViewer] = useState<{ name: string; url: string; blobUrl?: boolean } | null>(
    null
  );
  const { renderedValue: activeImageViewer, closing: imageViewerClosing } = useAnimatedValue(
    imageViewer,
    185
  );
  const [isDragging, setIsDragging] = useState(false);

  const docInputRef = useRef<HTMLInputElement | null>(null);
  const galleryInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const viewerCopyTimerRef = useRef<number | null>(null);
  const preconnectorRef = useRef<DirectWifiPreconnector | null>(null);
  const selectedItemsRef = useRef<SelectedFileItem[]>(selectedItems);
  const pendingOutgoingRef = useRef<PendingOutgoingItem[]>(pendingOutgoing);
  const sessionPreviewUrlsRef = useRef<Record<string, string>>(sessionPreviewUrls);
  const isMountedRef = useRef(true);
  const feedContainerRef = useRef<HTMLDivElement | null>(null);
  const feedEndRef = useRef<HTMLDivElement | null>(null);
  const pcMenuRef = useRef<HTMLDivElement | null>(null);
  const dragCounterRef = useRef(0);
  const activeTransferAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    selectedItemsRef.current = selectedItems;
  }, [selectedItems]);

  useEffect(() => {
    pendingOutgoingRef.current = pendingOutgoing;
  }, [pendingOutgoing]);

  useEffect(() => {
    sessionPreviewUrlsRef.current = sessionPreviewUrls;
  }, [sessionPreviewUrls]);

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
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      for (const item of selectedItemsRef.current) revokePreview(item);
      for (const pending of pendingOutgoingRef.current) {
        if (pending.previewUrl) URL.revokeObjectURL(pending.previewUrl);
      }
      for (const url of Object.values(sessionPreviewUrlsRef.current)) {
        URL.revokeObjectURL(url);
      }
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

  const officePcsRef = useRef<readonly OfficePc[]>(officePcs);
  useEffect(() => {
    officePcsRef.current = officePcs;
  }, [officePcs]);

  // Background Fast LAN PC resolution on Android APK when on Wi-Fi:
  // Checks Firestore office_pcs LAN IPs first (verified via pingLanPc) with UDP discovery fallback,
  // caching the verified reachable { ip, port } so the top PC pill turns green immediately.
  useEffect(() => {
    if (!isAndroidNativeApp() || isCellularOrOffline) {
      setDiscoveredLanPcs([]);
      return;
    }

    const refreshLanPcs = () => {
      if (document.visibilityState === 'hidden') return;
      setDiscoveredLanPcs(resolveMatchingLanPcs(targetPc, officePcsRef.current));
    };

    refreshLanPcs();
    const intervalId = window.setInterval(refreshLanPcs, 5_000);
    document.addEventListener('visibilitychange', refreshLanPcs);
    window.addEventListener('focus', refreshLanPcs);

    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', refreshLanPcs);
      window.removeEventListener('focus', refreshLanPcs);
    };
  }, [isCellularOrOffline, targetPc, officePcs]);

  const hasMatchingLanPc = useCallback(
    (pc: TargetPc): boolean => {
      if (isCellularOrOffline || discoveredLanPcs.length === 0) return false;
      if (pc === 'All PCs') return true;
      const normalized = pc.trim().toLowerCase();
      return discoveredLanPcs.some((item) => item.pcName.trim().toLowerCase() === normalized);
    },
    [discoveredLanPcs, isCellularOrOffline]
  );

  const isDirectWifiConnected = wifiStatus === 'connected' || hasMatchingLanPc(targetPc);

  // Subscribe to this device's live sent status & PC replies
  useEffect(() => {
    const deviceId = getOrCreateSenderDeviceId();
    return subscribeMySentReceipts(deviceId, setSentReceipts);
  }, []);

  const appendFiles = useCallback(
    (incomingFiles: File[]) => {
      if (incomingFiles.length === 0) return;
      setErrorMsg(null);
      const valid: File[] = [];
      const errs: string[] = [];

      const allowLargeLan =
        isAndroidNativeApp() &&
        (!isDirectWifiBlockedByNetwork() || hasMatchingLanPc(targetPc));
      for (const file of incomingFiles) {
        const err = validateSelectedFile(file, { allowLargeLan });
        if (err) errs.push(getFriendlyErrorMessage(err));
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

      if (errs.length >= 1) setErrorMsg(errs[0]);
    },
    [hasMatchingLanPc, targetPc]
  );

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
        imageThumbDataUrl: local?.imageThumbDataUrl ?? sessionPreviewUrls[id],
        voiceNoteData: local?.voiceNoteData,
        voiceNoteMimeType: local?.voiceNoteMimeType,
        voiceNoteDurationSec: local?.voiceNoteDurationSec,
      });
    }

    for (const pending of pendingOutgoing) {
      entries.push({
        kind: 'outgoing',
        id: pending.tempId,
        createdAtMs: pending.createdAtMs,
        fileName: pending.fileName,
        fileExt: pending.fileExt,
        fileSize: pending.fileSize,
        note: pending.note,
        taskTag: pending.taskTag,
        targetPc: pending.targetPc,
        transferMode: pending.transferMode,
        status: 'pending',
        pcReply: '',
        isTextOnly: false,
        isVoiceOnly: false,
        isSending: true,
        sendingPercent: pending.percent,
        imageThumbDataUrl: pending.previewUrl ?? undefined,
      });
    }

    for (const ret of officeReturns) {
      const retKey = `ret_${ret.id}`;
      if (hiddenIds.has(retKey)) continue;
      // Hide old broadcast ("To All") messages sent before this fresh install first opened
      if ((ret.recipientRole || '').trim().toLowerCase() === 'all') {
        const retCreatedMs = ret.createdAt ? ret.createdAt.toMillis() : null;
        if (retCreatedMs !== null && retCreatedMs < firstJoinedAt) {
          continue;
        }
      }
      entries.push({
        kind: 'incoming',
        id: retKey,
        createdAtMs: ret.createdAt ? ret.createdAt.toMillis() : Date.now(),
        item: ret,
      });
    }

    entries.sort((a, b) => a.createdAtMs - b.createdAtMs);
    return entries;
  }, [
    localSentItems,
    pendingOutgoing,
    sessionPreviewUrls,
    sentReceipts,
    officeReturns,
    hiddenIds,
    firstJoinedAt,
  ]);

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
        setErrorMsg(getFriendlyErrorMessage(err));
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

  const handleCancelTransfer = useCallback(() => {
    const controller = activeTransferAbortRef.current;
    activeTransferAbortRef.current = null;
    if (controller) {
      controller.abort();
    }
    setPendingOutgoing((prev) => {
      for (const pending of prev) {
        if (pending.previewUrl) URL.revokeObjectURL(pending.previewUrl);
      }
      return [];
    });
    setSubmitting(false);
    setBatchProgress(null);
    setErrorMsg(null);
  }, []);

  const handleSend = async (e?: FormEvent) => {
    e?.preventDefault();
    if (submitting || recording || !hasSendablePayload) return;

    const rawNote = note.trim();
    const sentUrgent = urgent;
    const finalNote = buildFinalNote(rawNote, sentUrgent);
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
        setErrorMsg(getFriendlyErrorMessage(err));
      } finally {
        setSubmitting(false);
        setBatchProgress(null);
      }
      return;
    }

    // 3. One or more files (100% original uncompressed bytes):
    //    Priority 1: Native Android Fast LAN (unlimited file sizes, direct disk-to-PC streaming)
    //    Priority 2: Direct Wi-Fi / WebRTC (cap at 250 MB)
    //    Priority 3: Cloud / Supabase (cap at 50 MB)
    const queue = [...selectedItems];
    const total = queue.length;
    const completedIds = new Set<string>();
    const queueIdSet = new Set(queue.map((item) => item.id));
    const baseCreatedAtMs = Date.now();
    const abortController = new AbortController();
    const { signal } = abortController;
    activeTransferAbortRef.current = abortController;

    const matchingLanPcs: DiscoveredLanPc[] =
      isAndroidNativeApp() && !isDirectWifiBlockedByNetwork()
        ? resolveMatchingLanPcs(sentTarget, officePcsRef.current)
        : [];
    const lanPingSucceeded = matchingLanPcs.length > 0;
    const initialOptimisticMode: TransferMode =
      lanPingSucceeded ||
      preconnectorRef.current?.hasOpenChannel() ||
      (!isDirectWifiBlockedByNetwork() && matchingPeers.length > 0)
        ? 'wifi'
        : 'cloud';

    // Show WhatsApp-style optimistic chat bubbles IMMEDIATELY on Send tap (zero wait)
    const optimisticItems: PendingOutgoingItem[] = queue.map((item, idx) => ({
      tempId: item.id,
      createdAtMs: baseCreatedAtMs + idx,
      fileName: item.file.name,
      fileExt: item.file.name.split('.').pop()?.toLowerCase() || 'file',
      fileSize: item.file.size,
      note: idx === 0 ? finalNote : '',
      taskTag: sentTag,
      targetPc: sentTarget,
      transferMode: initialOptimisticMode,
      previewUrl: item.previewUrl,
      percent: 0,
    }));
    setPendingOutgoing((prev) => [...prev, ...optimisticItems]);
    setSelectedItems([]);
    setNote('');
    setUrgent(false);

    // Keep mobile screen awake during active file transfer and release in finally
    let wakeLock: ScreenWakeLockSentinel | null = null;
    try {
      const navWithWakeLock = navigator as Navigator & {
        wakeLock?: { request: (type: 'screen') => Promise<ScreenWakeLockSentinel> };
      };
      if (navWithWakeLock.wakeLock?.request) {
        wakeLock = await navWithWakeLock.wakeLock.request('screen');
      }
    } catch {
      // Wake Lock unavailable or blocked — continue transfer normally
    }

    // Helper: immediately finalize bubble & queue thumbnail creation asynchronously in background
    const finalizeSentItem = (
      item: SelectedFileItem,
      idx: number,
      result: { transferId: string; mode: TransferMode; fileUrl?: string }
    ) => {
      if (signal.aborted) return;
      const ext = item.file.name.split('.').pop()?.toLowerCase() || 'file';
      const previewUrl = item.previewUrl;

      if (previewUrl) {
        setSessionPreviewUrls((prev) => ({ ...prev, [result.transferId]: previewUrl }));
      }

      const nextLocal = saveLocalSentItem({
        id: result.transferId,
        fileName: item.file.name,
        fileExt: ext,
        fileSize: item.file.size,
        note: idx === 0 ? finalNote : '',
        taskTag: sentTag,
        targetPc: sentTarget,
        transferMode: result.mode,
        fileUrl: result.fileUrl,
        createdAtMs: baseCreatedAtMs + idx,
      });
      setLocalSentItems(nextLocal);
      setPendingOutgoing((prev) => prev.filter((p) => p.tempId !== item.id));
      completedIds.add(item.id);

      // Generate and save lightweight local chat thumbnail in the background so it NEVER
      // blocks the next file over Fast LAN, Direct Wi-Fi, or Cloud.
      if (previewUrl) {
        const transferId = result.transferId;
        void createChatThumbDataUrl(item.file).then((thumb) => {
          if (thumb) {
            const updated = updateLocalSentItemThumb(transferId, thumb);
            if (isMountedRef.current) {
              setLocalSentItems(updated);
              setSessionPreviewUrls((prev) => {
                if (!(transferId in prev)) return prev;
                const copy = { ...prev };
                delete copy[transferId];
                return copy;
              });
            }
            URL.revokeObjectURL(previewUrl);
          }
        });
      }
    };

    try {
      if (signal.aborted) throw new TransferCanceledError();

      // -----------------------------------------------------------------------
      // Priority 1: Native Android Fast LAN (unlimited file sizes, direct to PC disk)
      // -----------------------------------------------------------------------
      if (matchingLanPcs.length > 0) {
        let lanTransferredAny = false;
        let lanFellBack = false;

        for (let i = 0; i < queue.length; i++) {
          if (signal.aborted) throw new TransferCanceledError();
          const item = queue[i];
          const transferId = generateTransferDocId();
          const baseFileName = sanitizeFileName(item.file.name);
          const extFromName = extractSafeExtension(baseFileName);
          const inferredMimeType = inferMimeTypeFromFile(baseFileName, item.file.type);
          const extFromMime = !extFromName ? inferExtensionFromMimeType(inferredMimeType) : '';
          const realFileName =
            !extFromName && extFromMime ? `${baseFileName}.${extFromMime}` : baseFileName;
          const meta = {
            senderName: sanitizeSenderName(profile.name),
            senderRole: sanitizeSenderRole(profile.role),
            fileName: realFileName,
            mimeType: inferredMimeType,
            fileSize: item.file.size,
            taskTag: sentTag,
            urgent: sentUrgent,
            note: i === 0 ? finalNote : '',
            targetPc: sentTarget,
            transferId,
          };

          setBatchProgress({
            currentIndex: i + 1,
            total,
            completedCount: i,
            isFastLan: true,
            fileProgress: {
              mode: 'wifi',
              stage: 'transferring',
              completedChunks: 0,
              totalChunks: 1,
              percent: 0,
            },
          });

          const perPcPercent = new Array<number>(matchingLanPcs.length).fill(0);
          const lanResults = await Promise.allSettled(
            matchingLanPcs.map((pc, pcIdx) =>
              uploadFileToLanPc(pc, item.file, meta, {
                uploadId: generateLanUploadId(),
                signal,
                onProgress: (pct) => {
                  if (signal.aborted) return;
                  perPcPercent[pcIdx] = pct;
                  const avgPct = Math.round(
                    perPcPercent.reduce((acc, val) => acc + val, 0) / matchingLanPcs.length
                  );
                  setBatchProgress({
                    currentIndex: i + 1,
                    total,
                    completedCount: i,
                    isFastLan: true,
                    fileProgress: {
                      mode: 'wifi',
                      stage: 'transferring',
                      completedChunks: 0,
                      totalChunks: 1,
                      percent: avgPct,
                    },
                  });
                },
              })
            )
          );

          if (signal.aborted) throw new TransferCanceledError();

          const anyCanceled = lanResults.some(
            (res) => res.status === 'rejected' && isTransferCanceledError(res.reason)
          );
          if (anyCanceled) throw new TransferCanceledError();

          const anySucceeded = lanResults.some((res) => res.status === 'fulfilled');
          if (!anySucceeded) {
            clearCachedLanPc(sentTarget === 'All PCs' ? undefined : sentTarget);
            const firstRejected = lanResults.find(
              (res): res is PromiseRejectedResult => res.status === 'rejected'
            );
            const hasOver50MbFile = queue.some(
              (q) => q.file.size > BLUEPRINT_LIMITS.CLOUD_FILE_SIZE_MAX_BYTES
            );
            // Never fall back to Cloud and show "Files over 50 MB require Office Wi-Fi..."
            // when pingLanPc already succeeded for the selected PC's LAN IP.
            if (!lanTransferredAny && !(lanPingSucceeded && hasOver50MbFile)) {
              lanFellBack = true;
              break;
            }
            throw firstRejected?.reason instanceof Error
              ? firstRejected.reason
              : new Error('Local Wi-Fi transfer was interrupted.');
          }

          lanTransferredAny = true;
          finalizeSentItem(item, i, { transferId, mode: 'wifi' });
          if (!signal.aborted) {
            setBatchProgress({
              currentIndex: Math.min(total, i + 1),
              total,
              completedCount: i + 1,
              isFastLan: true,
              fileProgress: {
                mode: 'wifi',
                stage: 'transferring',
                completedChunks: 1,
                totalChunks: 1,
                percent: 100,
              },
            });
          }
        }

        if (!lanFellBack) {
          return;
        }
      }

      if (signal.aborted) throw new TransferCanceledError();

      // -----------------------------------------------------------------------
      // Priority 2 (WebRTC Direct Wi-Fi <= 250 MB) & Priority 3 (Cloud <= 50 MB)
      // -----------------------------------------------------------------------
      const oversizedForWebRtc = queue.find(
        (item) => item.file.size > BLUEPRINT_LIMITS.WIFI_FILE_SIZE_MAX_BYTES
      );
      if (oversizedForWebRtc) {
        throw new Error(
          'Files over 250 MB require the SiteDrop Windows app open on the same Office Wi-Fi.'
        );
      }

      // On Wi-Fi with online Office PCs, wait briefly for Direct Wi-Fi channel to open/reconnect
      // (e.g. right after returning from the mobile Gallery picker). Skips in 0ms on Cellular SIM or if already open.
      if (
        !isDirectWifiBlockedByNetwork() &&
        matchingPeers.length > 0 &&
        !preconnectorRef.current?.hasOpenChannel()
      ) {
        setBatchProgress({
          currentIndex: 1,
          total,
          completedCount: 0,
          fileProgress: null,
          connectingWifi: true,
        });
        await preconnectorRef.current?.waitForOpenChannel(2_500);
        if (signal.aborted) throw new TransferCanceledError();
      }

      const wifiChannelOpen = Boolean(preconnectorRef.current?.hasOpenChannel());
      const resolvedBatchMode: TransferMode = wifiChannelOpen ? 'wifi' : 'cloud';
      if (resolvedBatchMode !== initialOptimisticMode) {
        setPendingOutgoing((prev) =>
          prev.map((p) => (queueIdSet.has(p.tempId) ? { ...p, transferMode: resolvedBatchMode } : p))
        );
      }

      // Enforce 50 MB limit ONLY when actually falling back to Cloud (Supabase Storage)
      if (!wifiChannelOpen) {
        const oversizedForCloud = queue.find(
          (item) => item.file.size > BLUEPRINT_LIMITS.CLOUD_FILE_SIZE_MAX_BYTES
        );
        if (oversizedForCloud) {
          throw new Error('Files over 50 MB require Office Wi-Fi with the PC app open.');
        }
      }

      const useParallelCloud = total > 1 && !wifiChannelOpen;

      if (useParallelCloud) {
        const CLOUD_CONCURRENCY = 4;
        const perFilePercent = new Array<number>(total).fill(0);
        let completedCount = 0;
        let activeMode: TransferMode | null = 'cloud';

        const updateParallelProgress = (mode?: TransferMode) => {
          if (signal.aborted) return;
          if (mode) {
            activeMode = mode;
          }
          const sum = perFilePercent.reduce((acc, p) => acc + p, 0);
          const avg = Math.min(100, Math.round(sum / total));
          setBatchProgress({
            currentIndex: Math.min(total, completedCount + 1),
            total,
            parallel: true,
            completedCount,
            aggregatePercent: avg,
            fileProgress: activeMode
              ? {
                  mode: activeMode,
                  stage: 'transferring',
                  completedChunks: completedCount,
                  totalChunks: total,
                  percent: avg,
                }
              : null,
          });
        };

        updateParallelProgress('cloud');

        let nextIndex = 0;
        let firstError: unknown = null;

        const runWorker = async () => {
          while (nextIndex < total && !signal.aborted) {
            const i = nextIndex++;
            const item = queue[i];
            try {
              const result = await sendFileTransfer(
                {
                  file: item.file,
                  senderRole: profile.role,
                  senderName: profile.name,
                  senderAvatar: profile.avatar,
                  targetPc: sentTarget,
                  taskTag: sentTag,
                  note: i === 0 ? finalNote : '',
                  voiceNote: null,
                  knownPeers: matchingPeers,
                  preconnector: preconnectorRef.current,
                  signal,
                },
                (progress) => {
                  perFilePercent[i] = progress.percent;
                  updateParallelProgress(progress.mode);
                }
              );

              if (signal.aborted) return;
              perFilePercent[i] = 100;
              completedCount += 1;
              finalizeSentItem(item, i, result);
              updateParallelProgress(result.mode);
            } catch (err) {
              if (isTransferCanceledError(err) || signal.aborted) {
                return;
              }
              if (firstError === null) {
                firstError = err;
              }
            }
          }
        };

        const workerCount = Math.min(CLOUD_CONCURRENCY, total);
        await Promise.all(Array.from({ length: workerCount }, () => runWorker()));

        if (signal.aborted) throw new TransferCanceledError();

        if (firstError !== null) {
          throw firstError instanceof Error
            ? firstError
            : new Error(String(firstError || 'Could not send file.'));
        }
      } else {
        let lastObservedMode: TransferMode | null = wifiChannelOpen ? 'wifi' : null;
        for (let i = 0; i < queue.length; i++) {
          if (signal.aborted) throw new TransferCanceledError();
          const item = queue[i];
          const currentMode: TransferMode | null = preconnectorRef.current?.hasOpenChannel()
            ? 'wifi'
            : lastObservedMode;
          setBatchProgress({
            currentIndex: i + 1,
            total,
            completedCount: i,
            fileProgress: currentMode
              ? {
                  mode: currentMode,
                  stage: 'transferring',
                  completedChunks: 0,
                  totalChunks: 1,
                  percent: 0,
                }
              : null,
          });

          const result = await sendFileTransfer(
            {
              file: item.file,
              senderRole: profile.role,
              senderName: profile.name,
              senderAvatar: profile.avatar,
              targetPc: sentTarget,
              taskTag: sentTag,
              note: i === 0 ? finalNote : '',
              voiceNote: null,
              knownPeers: matchingPeers,
              preconnector: preconnectorRef.current,
              signal,
            },
            (progress) => {
              if (signal.aborted) return;
              lastObservedMode = progress.mode;
              setBatchProgress({
                currentIndex: i + 1,
                total,
                completedCount: i,
                fileProgress: progress,
              });
            }
          );

          if (signal.aborted) throw new TransferCanceledError();

          lastObservedMode = result.mode;
          finalizeSentItem(item, i, result);
          setBatchProgress({
            currentIndex: Math.min(total, i + 1),
            total,
            completedCount: i + 1,
            fileProgress: {
              mode: result.mode,
              stage: 'transferring',
              completedChunks: 1,
              totalChunks: 1,
              percent: 100,
            },
          });
        }
      }
    } catch (err) {
      if (isTransferCanceledError(err) || signal.aborted) {
        // Clean user cancellation: remove unfinished bubbles silently so user can send again immediately
        setPendingOutgoing((prev) => {
          for (const pending of prev) {
            if (queueIdSet.has(pending.tempId) && pending.previewUrl) {
              URL.revokeObjectURL(pending.previewUrl);
            }
          }
          return prev.filter((p) => !queueIdSet.has(p.tempId));
        });
        return;
      }

      const msg = getFriendlyErrorMessage(err);
      const remainingFailed = queue.filter((item) => !completedIds.has(item.id));
      setPendingOutgoing((prev) => prev.filter((p) => !queueIdSet.has(p.tempId)));
      if (remainingFailed.length > 0) {
        setSelectedItems((prev) => [...remainingFailed, ...prev]);
      }
      if (completedIds.size === 0 && rawNote) {
        setNote(rawNote);
      }
      if (completedIds.size > 0) {
        setErrorMsg(`Sent ${completedIds.size} of ${total} files. ${msg}`);
      } else {
        setErrorMsg(msg);
      }
    } finally {
      if (wakeLock) {
        void wakeLock.release().catch(() => {});
      }
      if (activeTransferAbortRef.current === abortController) {
        activeTransferAbortRef.current = null;
        setSubmitting(false);
        setBatchProgress(null);
      }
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
      setErrorMsg(getFriendlyErrorMessage(err));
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
      setErrorMsg(getFriendlyErrorMessage(err));
    } finally {
      setDownloadingReturnId(null);
    }
  };

  const closeViewer = () => {
    const toRevoke = imageViewer?.blobUrl ? imageViewer.url : null;
    setImageViewer(null);
    setViewerCopyingImage(false);
    setViewerCopiedImage(false);
    if (toRevoke) {
      window.setTimeout(() => URL.revokeObjectURL(toRevoke), 240);
    }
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
      setErrorMsg(getFriendlyErrorMessage(err));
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
      setErrorMsg(getFriendlyErrorMessage(err));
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
      setErrorMsg(getFriendlyErrorMessage(err));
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
      setErrorMsg(getFriendlyErrorMessage(err));
    } finally {
      setViewerCopyingImage(false);
    }
  };

  const handleConfirmDelete = () => {
    if (!deleteDialog) return;
    setErrorMsg(null);

    if (deleteDialog.mode === 'message') {
      const entry = deleteDialog.entry;
      setDeleteDialog(null);
      setDeletingIds((prev) => {
        const next = new Set(prev);
        next.add(entry.id);
        return next;
      });
      window.setTimeout(() => {
        if (!isMountedRef.current) return;
        setHiddenIds(hideMessageIdsLocally([entry.id]));
        if (entry.kind === 'outgoing') {
          setLocalSentItems(removeLocalSentItems([entry.id]));
        }
        setDeletingIds((prev) => {
          const next = new Set(prev);
          next.delete(entry.id);
          return next;
        });
      }, 200);
      return;
    }

    // Clear entire chat locally on this device only
    const allIds = timeline.map((e) => e.id);
    const outgoingIds = timeline
      .filter((e) => e.kind === 'outgoing')
      .map((e) => e.id);
    setDeleteDialog(null);
    if (allIds.length === 0) return;

    setDeletingIds((prev) => {
      const next = new Set(prev);
      for (const id of allIds) next.add(id);
      return next;
    });
    window.setTimeout(() => {
      if (!isMountedRef.current) return;
      setHiddenIds(hideMessageIdsLocally(allIds));
      if (outgoingIds.length > 0) {
        setLocalSentItems(removeLocalSentItems(outgoingIds));
      }
      setDeletingIds((prev) => {
        const next = new Set(prev);
        for (const id of allIds) next.delete(id);
        return next;
      });
    }, 200);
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
              className="h-8 px-2.5 rounded-lg bg-white hover:bg-slate-100 border border-slate-200 text-xs font-semibold text-slate-700 inline-flex items-center gap-1 shrink-0 transition-all duration-150 active:scale-95 cursor-pointer"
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
                ? isDirectWifiConnected
                : !isCellularOrOffline &&
                  (filterMatchingPeers(onlinePeers, pc).length > 0 || hasMatchingLanPc(pc));
              return (
                <button
                  key={pc}
                  type="button"
                  onClick={() => setTargetPc(pc)}
                  className={`w-full px-4 py-2.5 flex items-center gap-3 text-left transition-all duration-150 active:scale-[0.98] cursor-pointer ${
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
                Photos, videos, PDF, Office docs, CAD, and archives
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
                  isDirectWifiConnected ? 'bg-emerald-500' : 'bg-sky-500'
                }`}
              />
            </div>
            <div className="min-w-0">
              <h1 className="font-display text-sm font-bold text-slate-900 truncate leading-tight">
                {targetPc}
              </h1>
              <p className="text-xs text-slate-500 truncate mt-0.5">
                {isDirectWifiConnected ? 'Direct Wi-Fi' : 'Cloud'}
              </p>
            </div>
          </div>

          {timeline.length > 0 && (
            <button
              type="button"
              onClick={() => setDeleteDialog({ mode: 'chat' })}
              aria-label="Clear or delete chat"
              title="Clear or delete chat"
              className="w-8 h-8 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 flex items-center justify-center transition-all duration-150 active:scale-95 cursor-pointer shrink-0"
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
          className="min-w-0 flex-1 h-[48px] -ml-1 pl-1 pr-2 rounded-xl hover:bg-slate-50 active:bg-slate-100 transition-all duration-150 active:scale-[0.98] flex items-center gap-3 cursor-pointer text-left"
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
                isDirectWifiConnected ? 'Direct Wi-Fi' : 'Cloud'
              })`}
              title={isDirectWifiConnected ? 'Direct Wi-Fi Connected' : 'Cloud Mode'}
              className="relative z-40 h-9 px-3 rounded-full bg-slate-100 hover:bg-slate-200/80 active:bg-slate-200 border border-slate-200/90 transition-all duration-150 active:scale-95 inline-flex items-center gap-1.5 cursor-pointer"
            >
              <span
                aria-hidden="true"
                className={`w-2 h-2 rounded-full shrink-0 ${
                  isDirectWifiConnected ? 'bg-emerald-500' : 'bg-sky-500'
                }`}
              />
              <span className="text-[13px] font-semibold text-slate-800 leading-none whitespace-nowrap">
                {targetPc}
              </span>
              <ChevronDown
                className={`w-3.5 h-3.5 text-slate-500 shrink-0 transition-transform duration-200 ${
                  pcMenuOpen ? 'rotate-180' : ''
                }`}
              />
            </button>

            {pcMenuMounted && (
              <>
                <div
                  aria-hidden="true"
                  onClick={() => setPcMenuOpen(false)}
                  className={`fixed inset-0 z-30 bg-slate-950/10 ${
                    pcMenuClosing ? 'animate-backdrop-out' : 'animate-backdrop-in'
                  }`}
                />
                <div
                  role="menu"
                  className={`absolute right-0 top-full mt-1.5 w-52 bg-white border border-slate-200 rounded-xl shadow-xl py-1 z-40 origin-top-right ${
                    pcMenuClosing ? 'animate-dropdown-out' : 'animate-dropdown-in'
                  }`}
                >
                  <div className="px-3 py-1.5 border-b border-slate-100 flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-slate-400">Send To PC</span>
                    <span
                      className={`inline-flex items-center gap-1 text-[11px] font-semibold ${
                        isDirectWifiConnected ? 'text-emerald-600' : 'text-sky-600'
                      }`}
                    >
                      <span
                        aria-hidden="true"
                        className={`w-1.5 h-1.5 rounded-full ${
                          isDirectWifiConnected ? 'bg-emerald-500' : 'bg-sky-500'
                        }`}
                      />
                      {isDirectWifiConnected ? 'Direct Wi-Fi' : 'Cloud'}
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
                        className={`w-full px-3 py-2.5 text-left text-sm flex items-center justify-between cursor-pointer transition-all duration-150 active:scale-95 ${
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
              </>
            )}
          </div>

          {timeline.length > 0 && (
            <button
              type="button"
              onClick={() => setDeleteDialog({ mode: 'chat' })}
              aria-label="Clear or delete chat"
              title="Clear or delete chat"
              className="w-9 h-9 rounded-full text-slate-500 hover:text-red-600 hover:bg-red-50 active:bg-red-100 flex items-center justify-center transition-all duration-150 active:scale-95 cursor-pointer shrink-0"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          )}
        </div>
      </header>

      {/* Error Banner */}
      <ErrorBanner
        message={errorMsg}
        onDismiss={() => setErrorMsg(null)}
        variant="red"
        className="mx-3 mt-2"
      />

      {/* 2. Chat Feed (Middle — locked with zero scroll when empty; scrolls only with messages) */}
      <div
        ref={feedContainerRef}
        className={
          timeline.length === 0
            ? 'flex-1 min-h-0 overflow-hidden overscroll-y-contain flex flex-col items-center justify-center px-6'
            : 'flex-1 min-h-0 overflow-y-auto overscroll-y-contain px-3 md:px-6 py-3 md:py-4 space-y-2.5'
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
            const isDeletingEntry = deletingIds.has(entry.id);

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
                  className={`group flex items-end gap-2 max-w-[88%] md:max-w-[460px] ${
                    isDeletingEntry ? 'animate-msg-out' : 'animate-msg-in'
                  }`}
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
                          className="w-6 h-6 -mr-1 rounded-md text-slate-400 hover:text-red-600 hover:bg-red-50 flex items-center justify-center opacity-70 md:opacity-0 md:group-hover:opacity-100 focus-visible:opacity-100 transition-all duration-150 active:scale-95 cursor-pointer"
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
                            className="min-h-[36px] flex-1 px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg inline-flex items-center justify-center gap-1.5 transition-all duration-150 active:scale-95 cursor-pointer disabled:opacity-50"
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
                              className="min-h-[36px] px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-semibold rounded-lg transition-all duration-150 active:scale-95 cursor-pointer disabled:opacity-50"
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
              <div
                key={entry.id}
                className={`space-y-1.5 ${isDeletingEntry ? 'animate-msg-out' : 'animate-msg-in'}`}
              >
                <div className="group flex justify-end">
                  <div
                    className={`max-w-[85%] md:max-w-[460px] rounded-2xl rounded-br-sm px-3 py-2.5 shadow-2xs space-y-2 ${
                      isUrgentMsg
                        ? 'bg-slate-900 text-white ring-1 ring-red-500/80'
                        : 'bg-slate-900 text-white'
                    }`}
                  >
                    {/* Image thumbnail preview with quick Copy Image button or subtle sending spinner */}
                    {entry.imageThumbDataUrl && (
                      <div className="relative">
                        <button
                          type="button"
                          disabled={entry.isSending}
                          onClick={() => {
                            if (entry.isSending) return;
                            setImageViewer({
                              name: entry.fileName,
                              url: entry.imageThumbDataUrl!,
                            });
                          }}
                          className={`block w-full overflow-hidden rounded-xl bg-slate-800 ${
                            entry.isSending ? 'cursor-default' : 'cursor-pointer'
                          }`}
                        >
                          <img
                            src={entry.imageThumbDataUrl}
                            alt={entry.fileName}
                            referrerPolicy="no-referrer"
                            className={`w-full max-h-[210px] object-cover transition-opacity duration-150 ${
                              entry.isSending ? 'opacity-80' : 'opacity-100'
                            }`}
                          />
                        </button>
                        {entry.isSending ? (
                          <div
                            aria-label="Sending photo"
                            className="absolute inset-0 rounded-xl bg-slate-950/30 flex items-center justify-center pointer-events-none"
                          >
                            <div className="w-10 h-10 rounded-full bg-slate-950/70 backdrop-blur-xs flex items-center justify-center shadow-sm">
                              <Loader2 className="w-5 h-5 animate-spin text-white" />
                            </div>
                          </div>
                        ) : (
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
                        )}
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
                        {entry.isSending ? (
                          <div
                            aria-label="Sending file"
                            className="w-7 h-7 rounded-lg bg-white/10 flex items-center justify-center shrink-0"
                          >
                            <Loader2 className="w-3.5 h-3.5 animate-spin text-orange-300" />
                          </div>
                        ) : (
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
                        )}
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
                        {entry.isSending ? (
                          <span className="inline-flex items-center gap-1 text-orange-300 font-sans font-medium">
                            <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                            <span>Sending</span>
                          </span>
                        ) : (
                          <>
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
                              className="w-6 h-6 -mr-1 rounded-md text-slate-400 hover:text-red-400 hover:bg-white/10 flex items-center justify-center opacity-75 md:opacity-0 md:group-hover:opacity-100 focus-visible:opacity-100 transition-all duration-150 active:scale-95 cursor-pointer"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </>
                        )}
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
      <div className="shrink-0 bg-white border-t border-slate-200 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        {/* Prominent Batch / Upload Progress Bar with Fast LAN badge & Cancel button */}
        {submitting && batchProgress && (
          <div
            className="px-3 md:px-5 pt-2.5 pb-1.5 bg-orange-50/75 border-b border-orange-100 space-y-1.5"
            aria-live="polite"
          >
            <div className="flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 min-w-0">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-orange-600 shrink-0" />
                <span className="font-semibold text-slate-900 truncate">
                  {batchProgress.connectingWifi
                    ? 'Connecting Direct Wi-Fi...'
                    : batchProgress.total > 1
                      ? `Sending ${Math.min(
                          batchProgress.total,
                          (batchProgress.completedCount ?? 0) +
                            ((batchProgress.completedCount ?? 0) < batchProgress.total ? 1 : 0)
                        )} of ${batchProgress.total} · Keep app open`
                      : batchProgress.isFastLan
                        ? 'Sending via Fast LAN...'
                        : batchProgress.fileProgress?.mode === 'wifi'
                          ? 'Sending via Direct Wi-Fi...'
                          : batchProgress.fileProgress?.mode === 'cloud'
                            ? 'Sending via Cloud...'
                            : 'Sending...'}
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0 font-mono tabular-nums text-[11px]">
                {batchProgress.isFastLan ? (
                  <span className="inline-flex items-center gap-1 font-sans font-semibold text-emerald-700">
                    <Wifi className="w-3 h-3 text-emerald-600 shrink-0" />
                    <span>Fast LAN</span>
                  </span>
                ) : batchProgress.fileProgress?.mode === 'wifi' ? (
                  <span className="inline-flex items-center gap-1 font-sans font-semibold text-emerald-700">
                    <Wifi className="w-3 h-3 shrink-0" />
                    <span>Direct Wi-Fi</span>
                  </span>
                ) : batchProgress.fileProgress?.mode === 'cloud' ? (
                  <span className="inline-flex items-center gap-1 font-sans font-semibold text-sky-700">
                    <Cloud className="w-3 h-3 shrink-0" />
                    <span>Cloud</span>
                  </span>
                ) : null}
                <span className="font-bold text-slate-800">{overallPercent}%</span>
                <button
                  type="button"
                  onClick={handleCancelTransfer}
                  aria-label="Cancel upload"
                  className="px-2 py-0.5 rounded-md bg-white hover:bg-red-50 active:bg-red-100 border border-slate-200 hover:border-red-200 font-sans text-[11px] font-semibold text-slate-700 hover:text-red-600 transition-all duration-150 active:scale-95 cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            </div>
            <progress
              value={overallPercent}
              max={100}
              className="w-full h-2 rounded-full overflow-hidden accent-orange-500 [&::-webkit-progress-bar]:bg-orange-100 [&::-webkit-progress-value]:bg-orange-500 [&::-moz-progress-bar]:bg-orange-500"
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
                  className="relative shrink-0 rounded-xl border border-slate-200 bg-slate-50 p-1.5 flex items-center gap-2 max-w-[190px] animate-msg-in"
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
                    className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-slate-900 text-white flex items-center justify-center shadow-xs transition-transform duration-150 active:scale-90 cursor-pointer disabled:opacity-40"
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
        <form onSubmit={(e) => void handleSend(e)} className="px-2 md:px-5 pt-1 flex items-end gap-2">
          <input
            ref={docInputRef}
            type="file"
            multiple
            accept="*/*"
            onChange={handleFilePick}
            className="sr-only"
          />
          <input
            ref={galleryInputRef}
            type="file"
            multiple
            accept="image/*,video/*"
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
                <div className="flex-1 min-w-0 flex items-end gap-1 bg-slate-100 rounded-[24px] min-h-[46px] px-2 py-1 border border-transparent focus-within:border-slate-300 focus-within:bg-white transition-colors">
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
      </main>

      {/* Profile Modal */}
      <ProfileModal
        open={profileOpen}
        profile={profile}
        onSave={handleSaveProfile}
        onClose={() => setProfileOpen(false)}
      />

      {/* Simple Local Delete Confirmation Dialog */}
      <DeleteActionModal
        open={deleteDialog !== null}
        mode={deleteDialog?.mode ?? 'message'}
        title={deleteDialog?.mode === 'chat' ? 'Clear chat?' : 'Delete message?'}
        onConfirm={handleConfirmDelete}
        onCancel={() => setDeleteDialog(null)}
      />

      {/* Fullscreen Media Viewer for tapped incoming/sent images & PDFs */}
      {activeImageViewer && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={activeImageViewer.name}
          className={`fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-sm flex flex-col ${
            imageViewerClosing ? 'animate-backdrop-out' : 'animate-backdrop-in'
          }`}
          onClick={(e) => {
            if (e.target === e.currentTarget && !imageViewerClosing) closeViewer();
          }}
        >
          <div className="h-14 px-4 flex items-center justify-between gap-2 text-white border-b border-white/10 shrink-0">
            <p className="text-sm font-semibold truncate">{activeImageViewer.name}</p>
            <div className="flex items-center gap-2 shrink-0">
              {!activeImageViewer.name.toLowerCase().endsWith('.pdf') && (
                <button
                  type="button"
                  disabled={viewerCopyingImage || imageViewerClosing}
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
          <div
            className="flex-1 overflow-auto flex items-center justify-center p-3"
            onClick={(e) => {
              if (e.target === e.currentTarget && !imageViewerClosing) closeViewer();
            }}
          >
            {activeImageViewer.name.toLowerCase().endsWith('.pdf') ? (
              <iframe
                src={activeImageViewer.url}
                title={activeImageViewer.name}
                className={`w-full h-full bg-white rounded-xl border-0 ${
                  imageViewerClosing ? 'animate-lightbox-out' : 'animate-lightbox-in'
                }`}
              />
            ) : (
              <img
                src={activeImageViewer.url}
                alt={activeImageViewer.name}
                className={`max-w-full max-h-full object-contain rounded-xl ${
                  imageViewerClosing ? 'animate-lightbox-out' : 'animate-lightbox-in'
                }`}
              />
            )}
          </div>
        </div>
      )}
    </div>
  );
}
