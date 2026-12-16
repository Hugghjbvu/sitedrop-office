import { openAndroidDocument, saveAndroidDocument } from '../lib/saveOfficeAttachment';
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
  ChevronDown,
  Cloud,
  Copy,
  Forward,
  Loader2,
  Mic,
  Monitor,
  Pencil,
  Send,
  Trash2,
  Upload,
  Wifi,
  X,
} from 'lucide-react';
import { useAnimatedMount, useAnimatedValue } from '../hooks/useAnimatedMount';
import { copyImageUrlToClipboard } from '../lib/copyImage';
import { hideMessageIdsLocally, loadHiddenMessageIds } from '../lib/localHiddenStore';
import {
  enqueueChatThumbDataUrl,
  flushLocalSentStore,
  loadLocalSentItems,
  removeLocalSentItems,
  saveLocalSentItem,
  setLocalSentStoreUid,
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
  flushPendingSentReceipts,
  sendFileTransfer,
  sendTextMessageTransfer,
  sendVoiceNoteTransfer,
  subscribeMySentReceipts,
  writeSentReceiptBestEffort,
  type UploadProgress,
} from '../lib/officeStore';
import {
  buildMobileConversationTimeline,
  resolveStableTargetPc,
} from '../lib/mobileConversation';
import { resolveStableDestinationPcId } from '../lib/sitedropIdentity';
import {
  loadCachedSentReceipts,
  saveCachedSentReceipts,
} from '../lib/mobileHistoryCache';
import { dequeuePendingSentReceipt } from '../lib/sentReceiptOutbox';
import {
  hasCompletedProfileSetup,
  loadUserProfile,
  saveUserProfile,
} from '../lib/profileStore';
import {
  loadBoundStaffProfileFromFirestore,
  syncStaffProfileToFirestore,
} from '../lib/staffProfilesStore';
import {
  clearSharedQueryParam,
  consumeNativeAndroidShare,
  consumeSharedFilesWithDetails,
  getSharedErrorParam,
  hasSharedQueryParam,
  hydrateNativeSharedFile,
  releaseNativeSharedFile,
  type NativeLazySharedFile,
} from '../lib/shareTarget';
import { loadCachedOfficePcs } from '../lib/officePcsStore';
import {
  TransferCanceledError,
  clearCachedLanPc,
  discoverLanPcs,
  extractNonLoopbackIpv4s,
  findPassiveMatchingLanPcs,
  generateLanUploadId,
  isAndroidNativeApp,
  isTransferCanceledError,
  normalizeLanPort,
  resolveMatchingLanPcsAsync,
  sendWithLanRecovery,
  uploadFileToLanPc,
  type DiscoveredLanPc,
} from '../lib/lanTransfer';
import {
  DEFAULT_PROGRESS_THROTTLE_MS,
  MAX_CONCURRENT_UPLOADS,
  deduplicateLanDestinations,
  isUnknownSizeFile,
  runTransferBatch,
  type ProgressSnapshot,
  type TransferQueueItem,
} from '../lib/transferQueueEngine';
import {
  extractSafeExtension,
  formatFileSize,
  generateTransferDocId,
  taskTransferId,
  getFileCategory,
  getOrCreateSenderDeviceId,
  inferExtensionFromMimeType,
  inferMimeTypeFromFile,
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
  SHARED_OFFICE_ID,
  TASK_TAGS,
  type LocalSentItem,
  type OfficePc,
  type OfficeReturn,
  type SenderRole,
  type SentReceipt,
  type StorageAccessMode,
  type TargetPc,
  type TaskTag,
  type TransferMode,
  type UserProfile,
  type VoiceNoteAttachment,
} from '../types';
import {
  buildForwardRecipients,
  mobileOutgoingToForwardable,
  officeReturnToForwardable,
  type ForwardActorContext,
  type ForwardableMessage,
} from '../lib/forwardEngine';
import { getFriendlyErrorMessage } from '../lib/friendlyErrors';
import { AttachPopupMenu } from './AttachPopupMenu';
import { AutoGrowTextarea } from './AutoGrowTextarea';
import { DeleteActionModal } from './DeleteActionModal';
import { ErrorBanner } from './ErrorBanner';
import { FileTypeIcon } from './FileTypeIcon';
import { ForwardRecipientModal } from './ForwardRecipientModal';
import {
  MessageContextMenu,
  type MessageContextMenuAnchor,
} from './MessageContextMenu';
import {
  MobileChatTimeline,
  TaskMiniIcon,
  type TimelineEntry,
} from './MobileChatTimeline';
import {
  VoiceHoldRecordingBar,
  VoiceLockHintBadge,
  VoiceLockedRecordingRow,
} from './VoiceRecordingControls';
import type { AuthUserLike } from '../lib/officeAuth';
import { MobileProfileSetupScreen } from './MobileProfileSetupScreen';
import { ProfileModal } from './ProfileModal';
import { PWAInstallButton } from './PWAInstallButton';
import { UserAvatar } from './UserAvatar';

const FIRST_JOINED_AT_STORAGE_KEY = 'sitedrop_first_joined_at';
const OFFLINE_NO_LAN_ERROR =
  'Connect to Office Wi-Fi with the PC app open, or turn on internet.';

function mapMobileSendError(err: unknown): string {
  const friendly = getFriendlyErrorMessage(err);
  if (
    friendly === 'No internet connection. Check Wi-Fi or mobile data and try again.' ||
    friendly === OFFLINE_NO_LAN_ERROR
  ) {
    return OFFLINE_NO_LAN_ERROR;
  }
  return friendly;
}

const FIRST_JOINED_CLOCK_SKEW_BUFFER_MS = 60_000;

function getOrInitFirstJoinedAt(): number {
  if (typeof window === 'undefined') return Date.now() - FIRST_JOINED_CLOCK_SKEW_BUFFER_MS;
  try {
    const existing = localStorage.getItem(FIRST_JOINED_AT_STORAGE_KEY);
    if (existing !== null && existing.trim() !== '') {
      const parsed = Number(existing);
      if (Number.isFinite(parsed) && parsed > 0) {
        return parsed;
      }
    }
    const initialCutoff = Date.now() - FIRST_JOINED_CLOCK_SKEW_BUFFER_MS;
    localStorage.setItem(FIRST_JOINED_AT_STORAGE_KEY, String(initialCutoff));
    return initialCutoff;
  } catch {
    return Date.now() - FIRST_JOINED_CLOCK_SKEW_BUFFER_MS;
  }
}

interface SelectedFileItem {
  id: string;
  transferId: string;
  file: File;
  previewUrl: string | null;
  confirmedDestinations?: Set<string>;
  uncertainDestinations?: Set<string>;
  lastError?: string;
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
  targetPcId?: string;
  transferId?: string;
  transferMode: TransferMode;
  previewUrl: string | null;
  percent: number;
}

interface ScreenWakeLockSentinel {
  release: () => Promise<void>;
}

interface MobileMessengerViewProps {
  currentUserUid: string;
  currentUserEmail?: string;
  authUser?: AuthUserLike | null;
  isFirebaseAuthed?: boolean;
  onSignOut?: () => void | Promise<void>;
  officeReturns: OfficeReturn[];
  officePcNames?: readonly string[];
  officePcs?: readonly OfficePc[];
  onSenderRoleChange?: (role: SenderRole) => void;
}

const MAX_PREVIEW_THUMBNAILS = 8;
const SMART_SUMMARY_THRESHOLD = 12;
const BULK_UPLOAD_CONCURRENCY = MAX_CONCURRENT_UPLOADS;

function createSelectedFileItem(file: File, allowPreview = true): SelectedFileItem {
  const ext = file.name.split('.').pop()?.toLowerCase() || '';
  const isNativeLazyPlaceholder = Boolean((file as NativeLazySharedFile).__nativeShareId);
  const previewUrl =
    allowPreview &&
    !isNativeLazyPlaceholder &&
    getFileCategory(ext) === 'Image' &&
    ext !== 'heic'
      ? URL.createObjectURL(file)
      : null;
  return {
    id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    transferId: generateTransferDocId(),
    file,
    previewUrl,
  };
}

function revokePreview(item: SelectedFileItem) {
  if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
}

function getFileDedupKey(file: File): string {
  const nativeId = (file as NativeLazySharedFile).__nativeShareId || '';
  return `${file.name}|${file.size}|${file.lastModified}|${nativeId}`;
}

const EMPTY_OFFICE_PCS: readonly OfficePc[] = [];

export function MobileMessengerView({
  currentUserUid,
  currentUserEmail,
  authUser,
  isFirebaseAuthed = true,
  onSignOut,
  officeReturns,
  officePcNames = DEFAULT_OFFICE_PC_NAMES,
  officePcs = EMPTY_OFFICE_PCS,
  onSenderRoleChange,
}: MobileMessengerViewProps) {
  setLocalSentStoreUid(currentUserUid);

  const [firstJoinedAt] = useState<number>(() => getOrInitFirstJoinedAt());
  const [profile, setProfile] = useState<UserProfile>(() => loadUserProfile(currentUserUid));
  const [needsSetup, setNeedsSetup] = useState<boolean>(
    () => !hasCompletedProfileSetup(currentUserUid)
  );
  const [profileHydrating, setProfileHydrating] = useState<boolean>(
    () => isFirebaseAuthed && !hasCompletedProfileSetup(currentUserUid)
  );
  const [profileOpen, setProfileOpen] = useState(false);

  const [lanBroadcastPcs, setLanBroadcastPcs] = useState<DiscoveredLanPc[]>(() =>
    isAndroidNativeApp() && getDetectedNetworkKind() !== 'cellular' ? discoverLanPcs() : []
  );

  // Merge live/cached office_pcs (from Firestore or "sitedrop_cached_office_pcs")
  // with any PCs discovered directly on Office Wi-Fi via window.siteDropAndroid.discoverLanPcs().
  const mergedOfficePcs = useMemo<OfficePc[]>(() => {
    const basePcs: readonly OfficePc[] =
      officePcs.length > 0 ? officePcs : loadCachedOfficePcs();

    const byKey = new Map<string, OfficePc>();
    const orderedKeys: string[] = [];

    for (const pc of basePcs) {
      const cleanName = sanitizeTargetPc(pc.name);
      if (!cleanName) continue;
      const key = cleanName.toLowerCase();
      if (byKey.has(key)) continue;
      byKey.set(key, { ...pc, name: cleanName });
      orderedKeys.push(key);
    }

    for (let i = 0; i < lanBroadcastPcs.length; i++) {
      const lan = lanBroadcastPcs[i];
      const cleanName = sanitizeTargetPc(lan.pcName);
      if (!cleanName) continue;
      const key = cleanName.toLowerCase();
      const existing = byKey.get(key);
      if (existing) {
        const mergedIps = extractNonLoopbackIpv4s([lan.ip, existing.lanIp, existing.lanIps]);
        byKey.set(key, {
          ...existing,
          lanIp: mergedIps[0] || existing.lanIp,
          lanIps: mergedIps.length > 0 ? mergedIps : existing.lanIps,
          lanPort: normalizeLanPort(lan.port || existing.lanPort),
        });
      } else {
        const mergedIps = extractNonLoopbackIpv4s([lan.ip]);
        byKey.set(key, {
          id: `lan_pc_${i}_${key.replace(/[^a-z0-9]+/g, '_')}`,
          officeId: SHARED_OFFICE_ID,
          name: cleanName,
          order: 1000 + i,
          lanIp: mergedIps[0] || undefined,
          lanIps: mergedIps.length > 0 ? mergedIps : undefined,
          lanPort: normalizeLanPort(lan.port),
          lanUpdatedAt: null,
          createdAt: null,
          updatedAt: null,
        });
        orderedKeys.push(key);
      }
    }

    return orderedKeys.map((key) => byKey.get(key)!);
  }, [officePcs, lanBroadcastPcs]);

  const targetPcOptions = useMemo<TargetPc[]>(() => {
    if (mergedOfficePcs.length > 0) {
      return mergedOfficePcs.map((pc) => pc.name);
    }
    return officePcNames.length > 0 ? [...officePcNames] : [...DEFAULT_OFFICE_PC_NAMES];
  }, [mergedOfficePcs, officePcNames]);

  // Start each sender session on Waqar Ali. Keep manual choices across
  // network changes without changing the receiving PC's saved identity.
  const [destination, setDestination] = useState<{ uid: string; pc: TargetPc } | null>(null);
  const setTargetPc = useCallback((pc: TargetPc) => {
    setDestination({ uid: currentUserUid, pc });
  }, [currentUserUid]);
  const targetPc = resolveStableTargetPc({
    currentTargetPc: destination?.uid === currentUserUid ? destination.pc : 'Waqar Ali',
    officePcs: mergedOfficePcs,
    targetPcOptions,
  });
  const [pcMenuOpen, setPcMenuOpen] = useState(false);
  const { mounted: pcMenuMounted, closing: pcMenuClosing } = useAnimatedMount(pcMenuOpen, 140);

  const activeTargetPcId = useMemo(
    () => resolveStableDestinationPcId(targetPc, mergedOfficePcs),
    [targetPc, mergedOfficePcs]
  );

  const [taskTag, setTaskTag] = useState<TaskTag | undefined>(undefined);
  const [urgent, setUrgent] = useState(false);
  const [note, setNote] = useState('');
  const [selectedItems, setSelectedItems] = useState<SelectedFileItem[]>([]);
  const [shareLoadingState, setShareLoadingState] = useState<{ active: boolean; count: number }>(
    () => ({
      active:
        typeof window !== 'undefined' &&
        Boolean(window.siteDropAndroid?.isShareBatchLoading?.()),
      count: 0,
    })
  );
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

  // Chat history state (UID-scoped local sent items + live Firestore status receipts + UID-scoped hidden IDs)
  const [localSentItems, setLocalSentItems] = useState<LocalSentItem[]>(() =>
    loadLocalSentItems(currentUserUid)
  );
  const [pendingOutgoing, setPendingOutgoing] = useState<PendingOutgoingItem[]>([]);
  const [sessionPreviewUrls, setSessionPreviewUrls] = useState<Record<string, string>>({});
  const [sentReceipts, setSentReceipts] = useState<SentReceipt[]>(() =>
    loadCachedSentReceipts(currentUserUid)
  );
  const [receiptSyncEpoch, setReceiptSyncEpoch] = useState(0);
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(() =>
    loadHiddenMessageIds(currentUserUid)
  );
  const [deletingIds, setDeletingIds] = useState<Set<string>>(() => new Set());
  const [deleteDialog, setDeleteDialog] = useState<
    | { mode: 'message'; entry: TimelineEntry }
    | { mode: 'chat' }
    | null
  >(null);
  const [downloadingReturnId, setDownloadingReturnId] = useState<string | null>(null);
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

  // WhatsApp-style Forward & Multi-Select state
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedForwardIds, setSelectedForwardIds] = useState<Set<string>>(() => new Set());
  const [messageMenu, setMessageMenu] = useState<{
    entry: TimelineEntry;
    anchor: MessageContextMenuAnchor;
  } | null>(null);
  const [forwardModalMessages, setForwardModalMessages] = useState<ForwardableMessage[] | null>(
    null
  );
  const [forwardToast, setForwardToast] = useState<string | null>(null);

  const docInputRef = useRef<HTMLInputElement | null>(null);
  const galleryInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const viewerCopyTimerRef = useRef<number | null>(null);
  const preconnectorRef = useRef<DirectWifiPreconnector | null>(null);
  const selectedItemsRef = useRef<SelectedFileItem[]>(selectedItems);
  const pendingOutgoingRef = useRef<PendingOutgoingItem[]>(pendingOutgoing);
  const sessionPreviewUrlsRef = useRef<Record<string, string>>(sessionPreviewUrls);
  /** Lightweight in-session File handle cache (no extra RAM copy) for forwarding recently LAN-sent files */
  const sessionSentFilesRef = useRef<Map<string, File>>(new Map());
  const isMountedRef = useRef(true);
  const feedContainerRef = useRef<HTMLDivElement | null>(null);
  const feedEndRef = useRef<HTMLDivElement | null>(null);
  const pcMenuRef = useRef<HTMLDivElement | null>(null);
  const dragCounterRef = useRef(0);
  const activeTransferAbortRef = useRef<AbortController | null>(null);
  const prevNetworkKindRef = useRef<DetectedNetworkKind>(networkKind);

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

  // Hydrate UID-bound profile & UID-scoped local history when switching accounts or restoring after reinstall/update
  useEffect(() => {
    setLocalSentStoreUid(currentUserUid);
    setLocalSentItems(loadLocalSentItems(currentUserUid));
    setSentReceipts(loadCachedSentReceipts(currentUserUid));
    setHiddenIds(loadHiddenMessageIds(currentUserUid));
    const localProfile = loadUserProfile(currentUserUid);
    const localComplete = hasCompletedProfileSetup(currentUserUid);
    setProfile(localProfile);
    setNeedsSetup(!localComplete);
    setProfileHydrating(isFirebaseAuthed && !localComplete);

    let cancelled = false;
    void loadBoundStaffProfileFromFirestore(currentUserUid)
      .then((remote) => {
        if (cancelled || !remote || !remote.name.trim()) return;
        const saved = saveUserProfile(
          {
            name: remote.name,
            role: remote.role,
            avatar: remote.avatar,
          },
          currentUserUid
        );
        setProfile(saved);
        setNeedsSetup(false);
      })
      .finally(() => {
        if (!cancelled) {
          setProfileHydrating(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [currentUserUid, isFirebaseAuthed]);

  // Sync authenticated staff profile to Firestore `staff_profiles/{uid}` once (and on reconnect)
  // so Office PC Dashboard always resolves the user's identity and photo by verified Firebase UID.
  useEffect(() => {
    if (needsSetup || !profile.name.trim()) return;
    void syncStaffProfileToFirestore(profile, { uid: currentUserUid });
    const handleOnline = () => {
      void syncStaffProfileToFirestore(profile, { uid: currentUserUid });
    };
    window.addEventListener('online', handleOnline);
    return () => {
      window.removeEventListener('online', handleOnline);
    };
  }, [currentUserUid, needsSetup, profile]);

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

  // Listen to live Network Information API ("change"), online, offline, and visibilitychange events.
  // Flush local sent items immediately and smoothly re-sync Firestore receipts on Wi-Fi <-> Cellular transitions
  // without ever clearing cached conversation history.
  const receiptRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const runReceiptOutboxFlushRef = useRef<(options?: { forceAll?: boolean }) => void>(() => {});

  const scheduleReceiptOutboxRetry = useCallback((delayMs: number) => {
    if (!isMountedRef.current) return;
    if (receiptRetryTimerRef.current !== null) {
      clearTimeout(receiptRetryTimerRef.current);
      receiptRetryTimerRef.current = null;
    }
    const clampedDelay = Math.max(500, Math.min(120_000, Math.round(delayMs)));
    receiptRetryTimerRef.current = setTimeout(() => {
      receiptRetryTimerRef.current = null;
      if (!isMountedRef.current) return;
      runReceiptOutboxFlushRef.current({ forceAll: false });
    }, clampedDelay);
  }, []);

  const runReceiptOutboxFlush = useCallback(
    (options?: { forceAll?: boolean }) => {
      if (!isFirebaseAuthed || !currentUserUid) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      if (receiptRetryTimerRef.current !== null) {
        clearTimeout(receiptRetryTimerRef.current);
        receiptRetryTimerRef.current = null;
      }
      void flushPendingSentReceipts(currentUserUid, options).then((res) => {
        if (!isMountedRef.current) return;
        if (res.remainingCount > 0 && res.nextRetryInMs !== null) {
          scheduleReceiptOutboxRetry(res.nextRetryInMs);
        }
      });
    },
    [currentUserUid, isFirebaseAuthed, scheduleReceiptOutboxRetry]
  );

  useEffect(() => {
    runReceiptOutboxFlushRef.current = runReceiptOutboxFlush;
  }, [runReceiptOutboxFlush]);

  useEffect(() => {
    return () => {
      if (receiptRetryTimerRef.current !== null) {
        clearTimeout(receiptRetryTimerRef.current);
        receiptRetryTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    return subscribeNetworkChanges((nextKind) => {
      const prevKind = prevNetworkKindRef.current;
      prevNetworkKindRef.current = nextKind;
      flushLocalSentStore();
      setNetworkKind(nextKind);

      if (nextKind !== 'offline' && prevKind !== nextKind) {
        setReceiptSyncEpoch((epoch) => epoch + 1);
        if (isFirebaseAuthed) {
          runReceiptOutboxFlush({ forceAll: true });
        }
      }
    });
  }, [currentUserUid, isFirebaseAuthed, runReceiptOutboxFlush]);

  // Direct Wi-Fi background preconnector (silently pre-connects on Wi-Fi, completely skipped on cellular SIM)
  useEffect(() => {
    const pool = new DirectWifiPreconnector(setWifiStatus, { receiveOfficeReturns: true });
    preconnectorRef.current = pool;
    setWifiStatus(pool.getStatus());
    return () => {
      preconnectorRef.current = null;
      pool.destroy();
    };
  }, []);

  const isCellular = networkKind === 'cellular';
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

  const mergedOfficePcsRef = useRef<readonly OfficePc[]>(mergedOfficePcs);
  useEffect(() => {
    mergedOfficePcsRef.current = mergedOfficePcs;
  }, [mergedOfficePcs]);

  // Keep the selected endpoint ready while the app is visible.
  useEffect(() => {
    if (!isAndroidNativeApp() || isCellular) {
      setLanBroadcastPcs([]);
      setDiscoveredLanPcs([]);
      return;
    }

    const syncPassiveLanStatus = () => {
      if (document.visibilityState === 'hidden') return;
      const broadcast = discoverLanPcs();
      if (broadcast.some(pc => pc.pcName.trim().toLowerCase() === targetPc.trim().toLowerCase())) {
        void resolveMatchingLanPcsAsync(targetPc, mergedOfficePcsRef.current, { discoveredOverride: broadcast });
      }
      setLanBroadcastPcs((prev) => {
        const same =
          prev.length === broadcast.length &&
          prev.every(
            (p, idx) =>
              p.pcName === broadcast[idx].pcName &&
              p.ip === broadcast[idx].ip &&
              p.port === broadcast[idx].port
          );
        return same ? prev : broadcast;
      });
      const passiveMatched = findPassiveMatchingLanPcs(targetPc, broadcast);
      setDiscoveredLanPcs((prev) => {
        const same =
          prev.length === passiveMatched.length &&
          prev.every(
            (p, idx) =>
              p.pcName === passiveMatched[idx].pcName &&
              p.ip === passiveMatched[idx].ip &&
              p.port === passiveMatched[idx].port
          );
        return same ? prev : passiveMatched;
      });
    };

    syncPassiveLanStatus();
    const intervalId = window.setInterval(syncPassiveLanStatus, 5_000);
    window.addEventListener('sitedrop-lan-change', syncPassiveLanStatus);
    document.addEventListener('visibilitychange', syncPassiveLanStatus);

    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener('sitedrop-lan-change', syncPassiveLanStatus);
      document.removeEventListener('visibilitychange', syncPassiveLanStatus);
    };
  }, [isCellular, networkKind, targetPc]);

  // Deferred async LAN verification ONLY on PC switch / initial PC list load when UDP broadcast didn't match
  useEffect(() => {
    if (!isAndroidNativeApp() || isCellular) return;
    if (document.visibilityState === 'hidden') return;
    const passiveMatched = findPassiveMatchingLanPcs(targetPc);
    if (passiveMatched.length > 0) return;

    let cancelled = false;
    void resolveMatchingLanPcsAsync(targetPc, mergedOfficePcsRef.current).then((verified) => {
      if (cancelled || !isMountedRef.current || verified.length === 0) return;
      setDiscoveredLanPcs((prev) => {
        const same =
          prev.length === verified.length &&
          prev.every(
            (p, idx) =>
              p.pcName === verified[idx].pcName &&
              p.ip === verified[idx].ip &&
              p.port === verified[idx].port
          );
        return same ? prev : verified;
      });
    });

    return () => {
      cancelled = true;
    };
  }, [isCellular, targetPc, officePcs]);

  const hasMatchingLanPc = useCallback(
    (pc: TargetPc): boolean => {
      if (isCellular || discoveredLanPcs.length === 0) return false;
      const normalized = pc.trim().toLowerCase();
      if (!normalized || normalized === 'all pcs') return false;
      return discoveredLanPcs.some((item) => item.pcName.trim().toLowerCase() === normalized);
    },
    [discoveredLanPcs, isCellular]
  );

  const isDirectWifiConnected = wifiStatus === 'connected' || hasMatchingLanPc(targetPc);

  // Subscribe strictly to this authenticated user's live sent status & PC replies,
  // persisting updates to UID-scoped local cache so history never disappears on Wi-Fi <-> Cellular switches.
  useEffect(() => {
    if (!isFirebaseAuthed) return;
    return subscribeMySentReceipts(currentUserUid, (items) => {
      setSentReceipts(items);
      saveCachedSentReceipts(currentUserUid, items);
    });
  }, [currentUserUid, isFirebaseAuthed, receiptSyncEpoch]);

  // Flush any queued sentReceipts (e.g. created while offline on LAN, during network handoff,
  // or after transient write failures) on mount, reconnect, app resume, and window focus,
  // with automatic periodic exponential-backoff retries while online.
  useEffect(() => {
    if (!isFirebaseAuthed) return;

    runReceiptOutboxFlush({ forceAll: true });

    const handleOnline = () => {
      setReceiptSyncEpoch((epoch) => epoch + 1);
      runReceiptOutboxFlush({ forceAll: true });
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        runReceiptOutboxFlush({ forceAll: true });
      }
    };
    const handleFocus = () => {
      runReceiptOutboxFlush({ forceAll: true });
    };

    window.addEventListener('online', handleOnline);
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', handleFocus);
    return () => {
      window.removeEventListener('online', handleOnline);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', handleFocus);
    };
  }, [currentUserUid, isFirebaseAuthed, runReceiptOutboxFlush]);

  const appendFiles = useCallback(
    (incomingFiles: File[], options?: { fromShare?: boolean }) => {
      if (incomingFiles.length === 0) return;
      setErrorMsg(null);
      const valid: File[] = [];
      const errs: string[] = [];

      const allowLargeLan = isAndroidNativeApp() && !isCellular;
      for (const file of incomingFiles) {
        const isNativeLazy = Boolean((file as NativeLazySharedFile).__nativeShareId);
        const err = validateSelectedFile(file, {
          allowLargeLan: allowLargeLan || isNativeLazy,
        });
        if (err) errs.push(`${file.name}: ${getFriendlyErrorMessage(err)}`);
        else valid.push(file);
      }

      if (valid.length > 0) {
        setSelectedItems((prev) => {
          const prevSeen = new Set<string>(prev.map((item) => getFileDedupKey(item.file)));
          const uniqueIncoming: File[] = [];
          for (const f of valid) {
            const nativeId = (f as NativeLazySharedFile).__nativeShareId;
            if (options?.fromShare && !nativeId) {
              // Preserve duplicate filenames with identical sizes and distinct bytes inside PWA share batches
              uniqueIncoming.push(f);
              continue;
            }
            const key = getFileDedupKey(f);
            if (!prevSeen.has(key)) {
              prevSeen.add(key);
              uniqueIncoming.push(f);
            }
          }
          if (uniqueIncoming.length === 0) return prev;

          const projectedTotal = prev.length + uniqueIncoming.length;
          const allowPreviewsForBatch = projectedTotal <= SMART_SUMMARY_THRESHOLD;

          // Revoke unused object URLs immediately when crossing into >12 bulk summary mode
          const baseItems = allowPreviewsForBatch
            ? prev
            : prev.map((item) => {
                if (item.previewUrl) {
                  URL.revokeObjectURL(item.previewUrl);
                  return { ...item, previewUrl: null };
                }
                return item;
              });

          let existingPreviewCount = baseItems.reduce(
            (count, item) => count + (item.previewUrl ? 1 : 0),
            0
          );

          const next = [...baseItems];
          for (const f of uniqueIncoming) {
            const allowPreview =
              allowPreviewsForBatch && existingPreviewCount < MAX_PREVIEW_THUMBNAILS;
            const created = createSelectedFileItem(f, allowPreview);
            if (created.previewUrl) {
              existingPreviewCount += 1;
            }
            next.push(created);
          }
          return next;
        });
      }

      if (errs.length >= 1) setErrorMsg(errs[0]);
    },
    [isCellular]
  );

  // Consume PWA Web Share Target batches (?shared=1 / ?shareBatch=...) into composer tray
  useEffect(() => {
    if (!hasSharedQueryParam()) return;
    let cancelled = false;
    const shareError = getSharedErrorParam();
    clearSharedQueryParam();

    if (shareError === 'quota') {
      setErrorMsg(
        'Device storage is full — could not import all shared files. Free up space and share again.'
      );
    } else if (shareError === 'failed') {
      setErrorMsg('Some shared files could not be imported. Please share them again.');
    }

    void consumeSharedFilesWithDetails({
      onAccepted: (shared, info) => {
        if (cancelled) return;
        if (shared.length > 0) {
          appendFiles(shared, { fromShare: true });
        }
        if (info.text) {
          setNote((prev) => {
            const existing = prev.trim();
            if (!existing) return info.text;
            if (existing.includes(info.text)) return prev;
            return `${existing}\n${info.text}`;
          });
        }
      },
    });
    return () => {
      cancelled = true;
    };
  }, [appendFiles]);

  // Consume Android APK Native Share intent files & text (cold start + warm shares + batch loading pill)
  useEffect(() => {
    const handleNativeShareLoading = (loading: boolean, count: number) => {
      setShareLoadingState({
        active: Boolean(loading),
        count: typeof count === 'number' && Number.isFinite(count) && count > 0 ? count : 0,
      });
    };

    const handleNativeShare = () => {
      const { files, text } = consumeNativeAndroidShare();
      if (files.length > 0) {
        appendFiles(files, { fromShare: true });
      }
      if (text) {
        setNote((prev) => {
          const existing = prev.trim();
          if (!existing) return text;
          if (existing.includes(text)) return prev;
          return `${existing}\n${text}`;
        });
      }
      if (files.length > 0 || text || !window.siteDropAndroid?.isShareBatchLoading?.()) {
        setShareLoadingState({ active: false, count: 0 });
      }
    };

    window.__siteDropNativeShareLoading = handleNativeShareLoading;
    window.__siteDropNativeShare = handleNativeShare;
    handleNativeShare();

    return () => {
      if (window.__siteDropNativeShare === handleNativeShare) {
        delete window.__siteDropNativeShare;
      }
      if (window.__siteDropNativeShareLoading === handleNativeShareLoading) {
        delete window.__siteDropNativeShareLoading;
      }
    };
  }, [appendFiles]);

  // Build ONE persistent chronological conversation per verified UID + destination PC,
  // independent of network mode (Wi-Fi vs Mobile Data / Cloud).
  const timeline = useMemo<TimelineEntry[]>(
    () =>
      buildMobileConversationTimeline({
        targetPc,
        targetPcId: activeTargetPcId,
        officePcs: mergedOfficePcs,
        currentUserUid,
        localSentItems,
        sentReceipts,
        pendingOutgoing,
        sessionPreviewUrls,
        officeReturns,
        hiddenIds,
        firstJoinedAt,
      }),
    [
      targetPc,
      activeTargetPcId,
      mergedOfficePcs,
      currentUserUid,
      localSentItems,
      pendingOutgoing,
      sessionPreviewUrls,
      sentReceipts,
      officeReturns,
      hiddenIds,
      firstJoinedAt,
    ]
  );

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
    const saved = saveUserProfile(next, currentUserUid);
    setProfile(saved);
    void syncStaffProfileToFirestore(saved, { force: true, uid: currentUserUid });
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
      if (target) {
        revokePreview(target);
        releaseNativeSharedFile(target.file as NativeLazySharedFile);
      }
      return prev.filter((item) => item.id !== id);
    });
  };

  const clearAllSelectedFiles = () => {
    setSelectedItems((prev) => {
      for (const item of prev) {
        revokePreview(item);
        releaseNativeSharedFile(item.file as NativeLazySharedFile);
      }
      return [];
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
      const sentTag: TaskTag = taskTag ?? 'Save';
      const sentTarget = targetPc;

      if (
        !preconnectorRef.current?.hasOpenChannel() &&
        typeof navigator !== 'undefined' &&
        navigator.onLine === false
      ) {
        setErrorMsg(OFFLINE_NO_LAN_ERROR);
        return;
      }

      setSubmitting(true);
      setErrorMsg(null);
      setBatchProgress({ currentIndex: 1, total: 1, fileProgress: null });

      try {
        const result = await sendVoiceNoteTransfer(
          {
            transferId: taskTransferId(generateTransferDocId(), taskTag),
            voiceNote: recordedVoice,
            note: finalNote,
            senderUid: currentUserUid,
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

        const nextLocal = saveLocalSentItem(
          {
            id: result.transferId,
            senderUid: currentUserUid,
            fileName: `Voice Note (${formatVoiceDuration(recordedVoice.durationSec)})`,
            fileExt: 'webm',
            fileSize: 0,
            note: finalNote,
            taskTag: sentTag,
            targetPc: sentTarget,
            targetPcId: resolveStableDestinationPcId(sentTarget, mergedOfficePcsRef.current) || undefined,
            transferMode: result.mode,
            isVoiceOnly: true,
            voiceNoteData: recordedVoice.data,
            voiceNoteMimeType: recordedVoice.mimeType,
            voiceNoteDurationSec: recordedVoice.durationSec,
            createdAtMs: Date.now(),
          },
          { immediate: true }
        );
        setLocalSentItems(nextLocal);
        setUrgent(false);
        setTaskTag(undefined);
        runReceiptOutboxFlush({ forceAll: false });
      } catch (err) {
        setErrorMsg(mapMobileSendError(err));
      } finally {
        setSubmitting(false);
        setBatchProgress(null);
      }
    },
    [
      currentUserUid,
      matchingPeers,
      profile.avatar,
      profile.name,
      profile.role,
      runReceiptOutboxFlush,
      submitting,
      targetPc,
      taskTag,
      urgent,
    ]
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
      // Abort once; runTransferBatch awaits all in-flight workers before releasing native handles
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

  const handleSend = async (
    e?: FormEvent,
    options?: { forceRefreshLan?: boolean }
  ) => {
    e?.preventDefault();
    if (submitting || recording || !hasSendablePayload) return;

    const rawNote = note.trim();
    const sentUrgent = urgent;
    const finalNote = buildFinalNote(rawNote, sentUrgent);
    const sentTag: TaskTag = taskTag ?? 'Save';
    const sentTarget = targetPc;

    setSubmitting(true);
    setErrorMsg(null);

    // 1. Quick Text Message
    if (selectedItems.length === 0 && rawNote) {
      if (
        !preconnectorRef.current?.hasOpenChannel() &&
        typeof navigator !== 'undefined' &&
        navigator.onLine === false
      ) {
        setErrorMsg(OFFLINE_NO_LAN_ERROR);
        setSubmitting(false);
        return;
      }
      setBatchProgress({ currentIndex: 1, total: 1, fileProgress: null });
      try {
        const result = await sendTextMessageTransfer(
          {
            transferId: taskTransferId(generateTransferDocId(), taskTag),
            note: finalNote,
            senderUid: currentUserUid,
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

        const nextLocal = saveLocalSentItem(
          {
            id: result.transferId,
            senderUid: currentUserUid,
            fileName: finalNote,
            fileExt: 'txt',
            fileSize: 0,
            note: finalNote,
            taskTag: sentTag,
            targetPc: sentTarget,
            targetPcId: resolveStableDestinationPcId(sentTarget, mergedOfficePcsRef.current) || undefined,
            transferMode: result.mode,
            isTextOnly: true,
            createdAtMs: Date.now(),
          },
          { immediate: true }
        );
        setLocalSentItems(nextLocal);
        runReceiptOutboxFlush({ forceAll: false });
        setNote('');
        setUrgent(false);
        setTaskTag(undefined);
      } catch (err) {
        setErrorMsg(mapMobileSendError(err));
      } finally {
        setSubmitting(false);
        setBatchProgress(null);
      }
      return;
    }

    // 2. One or more files (100% original uncompressed bytes):
    //    Priority 1: Native Android Fast LAN (unlimited file sizes, direct disk-to-PC streaming, works offline on Office Wi-Fi)
    //    Priority 2: Direct Wi-Fi / WebRTC (cap at 250 MB)
    //    Priority 3: Cloud / Supabase (cap at 50 MB)
    const queue = selectedItems.map(item => ({
      ...item,
      // Preserve the same document ID on a retry, including partial deliveries.
      transferId: item.lastError ? item.transferId : taskTransferId(item.transferId, taskTag),
    }));
    const total = queue.length;
    const queueIdSet = new Set(queue.map((item) => item.id));
    const baseCreatedAtMs = Date.now();
    const abortController = new AbortController();
    const { signal } = abortController;
    activeTransferAbortRef.current = abortController;

    const passiveLanMatch =
      isAndroidNativeApp() && !isCellular ? findPassiveMatchingLanPcs(sentTarget) : [];
    const initialOptimisticMode: TransferMode =
      passiveLanMatch.length > 0 ||
      preconnectorRef.current?.hasOpenChannel() ||
      (!isDirectWifiBlockedByNetwork() && matchingPeers.length > 0)
        ? 'wifi'
        : 'cloud';

    // Show WhatsApp-style optimistic chat bubbles IMMEDIATELY for normal batches (<= 20 files).
    // For huge 100-400+ bulk batches, keep DOM feather-light (progress bar shows live "Sending X / Y...")
    // and finalize each sent file smoothly as it completes.
    const sentTargetPcId =
      resolveStableDestinationPcId(sentTarget, mergedOfficePcsRef.current) || undefined;

    if (total <= 20) {
      const optimisticItems: PendingOutgoingItem[] = queue.map((item, idx) => ({
        tempId: item.id,
        transferId: item.transferId,
        createdAtMs: baseCreatedAtMs + idx,
        fileName: item.file.name,
        fileExt: item.file.name.split('.').pop()?.toLowerCase() || 'file',
        fileSize: item.file.size,
        note: idx === 0 ? finalNote : '',
        taskTag: sentTag,
        targetPc: sentTarget,
        targetPcId: sentTargetPcId,
        transferMode: initialOptimisticMode,
        previewUrl: item.previewUrl,
        percent: 0,
      }));
      setPendingOutgoing((prev) => [...prev, ...optimisticItems]);
    }
    setSelectedItems([]);
    setNote('');
    setUrgent(false);

    // Keep mobile screen awake during active file transfer and release in finally
    let wakeLock: Promise<ScreenWakeLockSentinel | null> | undefined;
    try {
      const navWithWakeLock = navigator as Navigator & {
        wakeLock?: { request: (type: 'screen') => Promise<ScreenWakeLockSentinel> };
      };
      if (navWithWakeLock.wakeLock?.request) {
        wakeLock = navWithWakeLock.wakeLock.request('screen').catch(() => null);
      }
    } catch {
      // Wake Lock unavailable or blocked — continue transfer normally
    }

    // Helper: immediately finalize bubble & queue bounded serial thumbnail creation in background
    const finalizeSentItem = (
      item: SelectedFileItem,
      idx: number,
      result: {
        transferId: string;
        mode: TransferMode;
        fileUrl?: string;
        storagePath?: string;
        storageAccess?: StorageAccessMode;
        acknowledgedBytes?: number;
      }
    ) => {
      if (signal.aborted) return;
      const ext = item.file.name.split('.').pop()?.toLowerCase() || 'file';
      const previewUrl = item.previewUrl;
      const realSize =
        typeof result.acknowledgedBytes === 'number' && result.acknowledgedBytes > 0
          ? result.acknowledgedBytes
          : item.file.size;

      // Retain lightweight File handle reference (bounded to 40) so user can forward recently sent LAN files
      if (item.file && !('__siteDropNativeShareId' in item.file)) {
        const map = sessionSentFilesRef.current;
        map.set(result.transferId, item.file);
        if (map.size > 40) {
          const oldestKey = map.keys().next().value;
          if (oldestKey) map.delete(oldestKey);
        }
      }

      if (previewUrl) {
        setSessionPreviewUrls((prev) => ({ ...prev, [result.transferId]: previewUrl }));
      }

      const nextLocal = saveLocalSentItem(
        {
          id: result.transferId,
          senderUid: currentUserUid,
          fileName: item.file.name,
          fileExt: ext,
          mimeType: item.file.type || undefined,
          fileSize: realSize,
          note: idx === 0 ? finalNote : '',
          taskTag: sentTag,
          targetPc: sentTarget,
          targetPcId: sentTargetPcId,
          transferMode: result.mode,
          fileUrl: result.fileUrl,
          storagePath: result.storagePath,
          storageAccess: result.storageAccess,
          createdAtMs: baseCreatedAtMs + idx,
        },
        { immediate: total <= 20 }
      );
      setLocalSentItems(nextLocal);
      setPendingOutgoing((prev) => prev.filter((p) => p.tempId !== item.id));

      // Generate lightweight local chat thumbnail serially in the background ONLY for small batches (<= 12)
      if (previewUrl) {
        if (total <= SMART_SUMMARY_THRESHOLD) {
          const transferId = result.transferId;
          void enqueueChatThumbDataUrl(item.file).then((thumb) => {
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
        } else {
          URL.revokeObjectURL(previewUrl);
        }
      }
    };

    const emitBatchSnapshot = (snap: ProgressSnapshot) => {
      if (signal.aborted || !isMountedRef.current) return;
      setBatchProgress({
        currentIndex: snap.activeIndex,
        total: snap.total,
        parallel: snap.total > 1,
        completedCount: snap.completedCount,
        aggregatePercent: snap.percent,
        isFastLan: snap.isFastLan,
        connectingWifi: snap.connectingWifi,
        fileProgress: snap.mode
          ? {
              mode: snap.mode,
              stage: snap.connectingWifi ? 'connecting' : 'transferring',
              completedChunks: snap.completedCount,
              totalChunks: snap.total,
              percent: snap.percent,
              uploadedBytes: snap.uploadedBytes,
            }
          : null,
      });
    };

    try {
      if (signal.aborted) throw new TransferCanceledError();

      // Refresh stale LAN endpoints before retrying failed files so changed PC IPs or dropped sockets recover cleanly
      const shouldRefreshLanEndpoints =
        Boolean(options?.forceRefreshLan) || queue.some((item) => Boolean(item.lastError));

      let matchingLanPcs: DiscoveredLanPc[] = [];
      if (isAndroidNativeApp() && !isCellular) {
        if (shouldRefreshLanEndpoints) {
          clearCachedLanPc(sentTarget);
          const freshBroadcast = discoverLanPcs();
          if (isMountedRef.current) {
            setLanBroadcastPcs(freshBroadcast);
          }
          matchingLanPcs = await resolveMatchingLanPcsAsync(
            sentTarget,
            mergedOfficePcsRef.current,
            {
              skipCache: true,
              discoveredOverride: freshBroadcast,
            }
          );
          if (isMountedRef.current) {
            setDiscoveredLanPcs(matchingLanPcs);
          }
        } else {
          // Deferred non-blocking LAN verification (0ms on 60s cache hit, setTimeout(..., 0) if probe needed)
          matchingLanPcs = await resolveMatchingLanPcsAsync(sentTarget, mergedOfficePcsRef.current);
        }
        // On a cold start, let the first native broadcast arrive before
        // rejecting files that cannot be sent through cloud storage.
        if (!matchingLanPcs.length && queue.some(q => q.file.size > BLUEPRINT_LIMITS.CLOUD_FILE_SIZE_MAX_BYTES || isUnknownSizeFile(q.file))) {
          const until = Date.now() + 2500;
          const probed = new Set<string>();
          while (!signal.aborted && Date.now() < until && !preconnectorRef.current?.hasOpenChannel()) {
            await new Promise(resolve => window.setTimeout(resolve, 125));
            if (signal.aborted) break;
            const peers = discoverLanPcs();
            const endpoints = peers.filter(p => p.pcName.trim().toLowerCase() === sentTarget.trim().toLowerCase())
              .map(p => JSON.stringify([p.ip, p.port]));
            if (!endpoints.some(key => !probed.has(key))) continue;
            endpoints.forEach(key => probed.add(key));
            matchingLanPcs = await resolveMatchingLanPcsAsync(sentTarget, mergedOfficePcsRef.current, {discoveredOverride: peers});
            if (matchingLanPcs.length) break;
          }
        }
      }
      if (signal.aborted) throw new TransferCanceledError();

      const deduplicatedLanDestinations = deduplicateLanDestinations(matchingLanPcs);
      const lanPingSucceeded = deduplicatedLanDestinations.length > 0;
      if (lanPingSucceeded && initialOptimisticMode !== 'wifi') {
        setPendingOutgoing((prev) =>
          prev.map((p) => (queueIdSet.has(p.tempId) ? { ...p, transferMode: 'wifi' } : p))
        );
      }

      const queueItems: TransferQueueItem<SelectedFileItem>[] = queue.map((item, idx) => ({
        id: item.id,
        transferId: item.transferId,
        file: item.file,
        originalIndex: idx,
        confirmedDestinations: item.confirmedDestinations,
        uncertainDestinations: item.uncertainDestinations,
        meta: item,
      }));

      const result = await runTransferBatch<SelectedFileItem>({
        items: queueItems,
        lanDestinations: deduplicatedLanDestinations,
        lanPingSucceeded,
        signal,
        maxConcurrency: BULK_UPLOAD_CONCURRENCY,
        progressThrottleMs: DEFAULT_PROGRESS_THROTTLE_MS,
        canUseDirectWifi: () => !isDirectWifiBlockedByNetwork() && (matchingPeers.length > 0 || Boolean(preconnectorRef.current?.isConnecting()) || Boolean(preconnectorRef.current?.hasOpenChannel())),
        hasOpenWifiChannel: () => Boolean(preconnectorRef.current?.hasOpenChannel()),
        waitForOpenWifiChannelOnce: async () => {
          const requiresLocal = queue.some(q => q.file.size > BLUEPRINT_LIMITS.CLOUD_FILE_SIZE_MAX_BYTES || isUnknownSizeFile(q.file));
          const opened = await preconnectorRef.current?.waitForOpenChannel(requiresLocal ? 10_000 : 750);
          return Boolean(opened);
        },
        isOnline: () => typeof navigator === 'undefined' || navigator.onLine !== false,
        onClearLanCache: () => clearCachedLanPc(sentTarget),
        onResolvedFallbackMode: (resolvedMode) => {
          if (resolvedMode !== initialOptimisticMode) {
            setPendingOutgoing((prev) =>
              prev.map((p) => (queueIdSet.has(p.tempId) ? { ...p, transferMode: resolvedMode } : p))
            );
          }
        },
        uploadToLan: ({ endpoint, item, includeNote, signal: itemSignal, onProgress }) => {
          const baseFileName = sanitizeFileName(item.file.name);
          const extFromName = extractSafeExtension(baseFileName);
          const inferredMimeType = inferMimeTypeFromFile(baseFileName, item.file.type);
          const extFromMime = !extFromName ? inferExtensionFromMimeType(inferredMimeType) : '';
          const realFileName =
            !extFromName && extFromMime ? `${baseFileName}.${extFromMime}` : baseFileName;

          if (currentUserUid) {
            void writeSentReceiptBestEffort({
              transferId: item.transferId,
              senderUid: currentUserUid,
              senderDeviceId: getOrCreateSenderDeviceId(),
              senderRole: sanitizeSenderRole(profile.role),
              displayLabel: realFileName,
              taskTag: sentTag,
              targetPc: sentTarget,
              targetPcId: sentTargetPcId,
              mode: 'wifi',
            }).then((writeState) => {
              if (writeState === 'queued') {
                scheduleReceiptOutboxRetry(1_500);
              }
            });
          }

          return sendWithLanRecovery(endpoint, (pc, report) => uploadFileToLanPc(
            pc,
            item.file,
            {
              senderUid: currentUserUid,
              senderName: sanitizeSenderName(profile.name),
              senderRole: sanitizeSenderRole(profile.role),
              fileName: realFileName,
              mimeType: inferredMimeType,
              fileSize: item.file.size,
              taskTag: sentTag,
              urgent: sentUrgent,
              note: includeNote ? finalNote : '',
              targetPc: sentTarget,
              transferId: item.transferId,
            },
            {
              uploadId: generateLanUploadId(),
              signal: itemSignal,
              onProgress: report,
            }
          ), () => resolveMatchingLanPcsAsync(sentTarget, mergedOfficePcsRef.current, {skipCache: true}), itemSignal, onProgress);
        },
        uploadToCloudOrWebRtc: ({ file, item, includeNote, signal: itemSignal, onProgress }) =>
          sendFileTransfer(
            {
              transferId: item.transferId,
              file,
              senderUid: currentUserUid,
              senderRole: profile.role,
              senderName: profile.name,
              senderAvatar: profile.avatar,
              targetPc: sentTarget,
              taskTag: sentTag,
              note: includeNote ? finalNote : '',
              voiceNote: null,
              knownPeers: matchingPeers,
              preconnector: preconnectorRef.current,
              signal: itemSignal,
            },
            onProgress
          ),
        hydrateNativeFile: hydrateNativeSharedFile,
        releaseNativeFile: releaseNativeSharedFile,
        onProgress: emitBatchSnapshot,
        onItemConfirmed: (qItem, info) => {
          if (qItem.meta) {
            finalizeSentItem(qItem.meta, qItem.originalIndex, info);
          }
          if (info.mode === 'wifi' && currentUserUid) {
            void writeSentReceiptBestEffort({
              transferId: info.transferId,
              senderUid: currentUserUid,
              senderDeviceId: getOrCreateSenderDeviceId(),
              senderRole: sanitizeSenderRole(profile.role),
              displayLabel: sanitizeFileName(qItem.file.name),
              taskTag: sentTag,
              targetPc: sentTarget,
              targetPcId: sentTargetPcId,
              mode: 'wifi',
            }).then((writeState) => {
              if (writeState === 'queued') {
                scheduleReceiptOutboxRetry(1_500);
              }
            });
          }
        },
      });

      // Flush batched localStorage sent history immediately after batch finishes
      flushLocalSentStore();

      // Remove queued outbox receipts ONLY for items that definitely did not deliver
      for (const qItem of [...result.skippedLargeNativeItems, ...result.failedRetryItems]) {
        const hasConfirmed = Boolean(qItem.confirmedDestinations && qItem.confirmedDestinations.size > 0);
        const hasUncertain = Boolean(qItem.uncertainDestinations && qItem.uncertainDestinations.size > 0);
        if (!hasConfirmed && !hasUncertain) {
          dequeuePendingSentReceipt(currentUserUid, qItem.transferId);
        }
      }
      // Ensure any remaining queued receipts from this batch have an active retry scheduled
      runReceiptOutboxFlush({ forceAll: false });

      if (result.canceled) {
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

      setPendingOutgoing((prev) => prev.filter((p) => !queueIdSet.has(p.tempId)));

      // Return ONLY unconfirmed retryable items (and oversized native LAN-only files) back to tray
      // with their stable transferId, confirmedDestinations, failure reason, note, and urgency preserved.
      const retryTrayItems: SelectedFileItem[] = [];
      for (const qItem of [...result.skippedLargeNativeItems, ...result.failedRetryItems]) {
        if (!qItem.meta) continue;
        const rawItemErr = result.itemErrors[qItem.id] ?? result.firstError;
        const itemReason = rawItemErr
          ? mapMobileSendError(rawItemErr)
          : 'Could not send file. Please check connection and try again.';
        retryTrayItems.push({
          ...qItem.meta,
          confirmedDestinations: qItem.confirmedDestinations,
          uncertainDestinations: qItem.uncertainDestinations,
          lastError: itemReason,
        });
      }

      if (retryTrayItems.length > 0) {
        setSelectedItems((prev) => [...retryTrayItems, ...prev]);
        if (!result.noteDelivered) {
          if (rawNote) setNote(rawNote);
          if (sentUrgent) setUrgent(true);
        }
      }

      // Revoke previews for unavailable/uncertain items that are not returning to the tray
      for (const dropped of [...result.unavailableShareItems, ...result.uncertainItems]) {
        if (dropped.meta?.previewUrl) {
          URL.revokeObjectURL(dropped.meta.previewUrl);
        }
      }

      // Build clear, honest user notice including failed filename(s) and actual reason
      const notices: string[] = [];
      const confirmedCount = result.confirmedItems.length;
      if (confirmedCount > 0 && retryTrayItems.length === 0) setTaskTag(undefined);

      if (result.uncertainItems.length > 0) {
        const firstName = result.uncertainItems[0].file.name;
        const uncertainLabel =
          result.uncertainItems.length === 1
            ? firstName
            : `${firstName} (+${result.uncertainItems.length - 1} more)`;
        notices.push(
          `${uncertainLabel} finished uploading, but PC confirmation was lost — check ${sentTarget} before resending.`
        );
      }
      if (result.unavailableShareItems.length > 0) {
        const firstName = result.unavailableShareItems[0].file.name;
        const unavailLabel =
          result.unavailableShareItems.length === 1
            ? firstName
            : `${firstName} (+${result.unavailableShareItems.length - 1} more)`;
        notices.push(
          `${unavailLabel} is no longer available on this device — please share it again.`
        );
      }
      if (retryTrayItems.length > 0) {
        const firstFailed = retryTrayItems[0];
        const failedLabel =
          retryTrayItems.length === 1
            ? firstFailed.file.name
            : `${firstFailed.file.name} (+${retryTrayItems.length - 1} more)`;
        notices.push(`Failed: ${failedLabel} — ${firstFailed.lastError}`);
      } else if (notices.length === 0 && result.firstError && confirmedCount < total) {
        notices.push(mapMobileSendError(result.firstError));
      }

      if (notices.length > 0) {
        const prefix =
          confirmedCount > 0 && confirmedCount < total
            ? `Sent ${confirmedCount} of ${total} ${total === 1 ? 'file' : 'files'}. `
            : '';
        const fallbackHint =
          result.fellBackFromLan && result.fallbackReason && result.failedRetryItems.length > 0
            ? `${result.fallbackReason} `
            : '';
        setErrorMsg(`${prefix}${fallbackHint}${notices.join(' ')}`.trim());
      }
    } catch (err) {
      flushLocalSentStore();
      if (isTransferCanceledError(err) || signal.aborted) {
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

      const msg = mapMobileSendError(err);
      const firstFailedName = queue[0]?.file.name;
      const failedPrefix = firstFailedName
        ? queue.length === 1
          ? `Failed: ${firstFailedName} — `
          : `Failed: ${firstFailedName} (+${queue.length - 1} more) — `
        : '';
      setPendingOutgoing((prev) => prev.filter((p) => !queueIdSet.has(p.tempId)));
      setSelectedItems((prev) => [
        ...queue.map((item) => ({ ...item, lastError: msg })),
        ...prev,
      ]);
      if (rawNote) setNote(rawNote);
      if (sentUrgent) setUrgent(true);
      setErrorMsg(`${failedPrefix}${msg}`);
    } finally {
      if (wakeLock) {
        void wakeLock.then(lock => lock?.release()).catch(() => {});
      }
      if (activeTransferAbortRef.current === abortController) {
        activeTransferAbortRef.current = null;
        setSubmitting(false);
        setBatchProgress(null);
      }
    }
  };

  const hasFailedTrayItems = selectedItems.some((item) => Boolean(item.lastError));

  const handleRetryFailed = () => {
    if (submitting || recording || selectedItems.length === 0) return;
    void handleSend(undefined, { forceRefreshLan: true });
  };

  // Convert a Mobile timeline entry into a sender-anonymized ForwardableMessage
  const timelineEntryToForwardable = useCallback(
    (entry: TimelineEntry): ForwardableMessage | null => {
      if (entry.kind === 'incoming') {
        return officeReturnToForwardable(entry.item);
      }
      if (entry.isSending) return null;
      return mobileOutgoingToForwardable(entry, sessionSentFilesRef.current.get(entry.id));
    },
    []
  );

  const handleOpenMessageMenu = useCallback(
    (entry: TimelineEntry, anchor: MessageContextMenuAnchor) => {
      setMessageMenu({ entry, anchor });
    },
    []
  );

  const handleToggleSelectEntry = useCallback((entry: TimelineEntry) => {
    if (entry.kind === 'outgoing' && entry.isSending) return;
    setSelectedForwardIds((prev) => {
      const next = new Set(prev);
      if (next.has(entry.id)) {
        next.delete(entry.id);
      } else {
        next.add(entry.id);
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

  const handleForwardSingleEntry = useCallback(
    (entry: TimelineEntry) => {
      const fwd = timelineEntryToForwardable(entry);
      if (!fwd) return;
      setForwardModalMessages([fwd]);
    },
    [timelineEntryToForwardable]
  );

  const handleForwardSelected = useCallback(() => {
    if (selectedForwardIds.size === 0) return;
    const ordered: ForwardableMessage[] = [];
    for (const entry of timeline) {
      if (!selectedForwardIds.has(entry.id)) continue;
      const fwd = timelineEntryToForwardable(entry);
      if (fwd) ordered.push(fwd);
    }
    if (ordered.length === 0) return;
    setForwardModalMessages(ordered);
  }, [selectedForwardIds, timeline, timelineEntryToForwardable]);

  const forwardRecipients = useMemo(() => {
    const fastLanPcNames = new Set(
      discoveredLanPcs.map((pc) => pc.pcName.trim().toLowerCase())
    );
    const effectivePcs: OfficePc[] =
      mergedOfficePcs.length > 0
        ? mergedOfficePcs
        : targetPcOptions.map((name, idx) => ({
            id: `pc_${idx}`,
            officeId: SHARED_OFFICE_ID,
            name,
            order: idx,
            createdAt: null,
            updatedAt: null,
          }));
    return buildForwardRecipients({
      allowStaffRecipients: false,
      officePcs: effectivePcs,
      onlinePeers,
      fastLanPcNames,
    });
  }, [discoveredLanPcs, mergedOfficePcs, targetPcOptions, onlinePeers]);

  const forwardActor = useMemo<ForwardActorContext>(
    () => ({
      mode: 'mobile',
      senderUid: currentUserUid,
      isOperator: false,
      senderName: profile.name,
      senderRole: profile.role,
      senderAvatar: profile.avatar,
      taskTag,
      officePcs: mergedOfficePcs,
      discoveredMobileLanPcs: discoveredLanPcs,
      onlinePeers,
      mobilePreconnector: preconnectorRef.current,
      onLocalMobileForwarded: (fwdEntry) => {
        const nextLocal = saveLocalSentItem(
          {
            id: fwdEntry.transferId,
            senderUid: currentUserUid,
            fileName: fwdEntry.fileName,
            fileExt: fwdEntry.fileExt,
            mimeType: fwdEntry.mimeType,
            fileSize: fwdEntry.fileSize,
            note: fwdEntry.note,
            taskTag: fwdEntry.taskTag,
            targetPc: fwdEntry.targetPc,
            targetPcId:
              resolveStableDestinationPcId(fwdEntry.targetPc, mergedOfficePcsRef.current) ||
              undefined,
            transferMode: fwdEntry.transferMode,
            isTextOnly: fwdEntry.isTextOnly,
            isVoiceOnly: fwdEntry.isVoiceOnly,
            forwarded: fwdEntry.forwarded,
            storagePath: fwdEntry.storagePath,
            storageAccess: fwdEntry.storageAccess,
            voiceNoteData: fwdEntry.voiceNoteData,
            voiceNoteMimeType: fwdEntry.voiceNoteMimeType,
            voiceNoteDurationSec: fwdEntry.voiceNoteDurationSec,
            createdAtMs: Date.now(),
          },
          { immediate: true }
        );
        setLocalSentItems(nextLocal);
      },
    }),
    [
      currentUserUid,
      profile.name,
      profile.role,
      profile.avatar,
      taskTag,
      mergedOfficePcs,
      discoveredLanPcs,
      onlinePeers,
    ]
  );

  useEffect(() => {
    if (!forwardToast) return;
    const t = window.setTimeout(() => setForwardToast(null), 3_500);
    return () => window.clearTimeout(t);
  }, [forwardToast]);

  const savedKey = 'sitedrop:saved:' + currentUserUid;
  const [saved, setSaved] = useState<{key:string; files:Record<string,string>}>(() => {
    try { return { key: savedKey, files: JSON.parse(localStorage.getItem(savedKey) || '{}') || {} }; }
    catch { return { key: savedKey, files: {} }; }
  });
  const savedFiles = saved.key === savedKey ? saved.files : {};
  useEffect(() => {
    if (saved.key === savedKey) return;
    let files = {};
    try { files = JSON.parse(localStorage.getItem(savedKey) || '{}') || {}; } catch {}
    setSaved({key: savedKey, files});
  }, [savedKey, saved.key]);

  const handleDownloadReturn = useCallback(async (ret: OfficeReturn) => {
    setErrorMsg(null);
    setDownloadingReturnId(ret.id);
    try {
      const remember = (handle?: string) => {
        const files = {...savedFiles};
        if (handle) files[ret.id] = handle;
        else delete files[ret.id];
        try { localStorage.setItem(savedKey, JSON.stringify(files)); } catch {}
        setSaved(prev => prev.key === savedKey ? {key: savedKey, files} : prev);
      };
      const handle = savedFiles[ret.id];
      if (typeof handle === 'string') {
        if (!window.siteDropSavePort) {
          setErrorMsg('Please retry when Android is ready.');
          return;
        }
        const result = await openAndroidDocument(window.siteDropSavePort, handle);
        if (result === 'missing') {
          remember();
          setErrorMsg('Saved file unavailable. Tap Download to save it again.');
        } else if (result === 'unsupported') {
          setErrorMsg('No Android app can open this file type. The file is saved.');
        }
        return;
      }
      const blob = await downloadOfficeReturnBlob(ret);
      if (window.siteDropSavePort) {
        if (await saveAndroidDocument(window.siteDropSavePort, blob, ret.fileName, remember)) {
          setForwardToast('Saved ' + ret.fileName);
        }
        return;
      }
      if (window.siteDropAndroid) {
        setErrorMsg('Update SiteDrop Android to save files, then reopen the app.');
        return;
      }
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
  }, [savedFiles, savedKey]);

  const handlePreviewReturn = useCallback(async (ret: OfficeReturn) => {
    setErrorMsg(null);
    const isDirectImg =
      ret.storageAccess !== 'private' &&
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
  }, []);

  const handleOpenImageViewer = useCallback((name: string, url: string) => {
    setImageViewer((prev) => {
      if (prev?.blobUrl) URL.revokeObjectURL(prev.url);
      return { name, url, blobUrl: false };
    });
  }, []);

  const handleDeleteEntry = useCallback((entry: TimelineEntry) => {
    setDeleteDialog({ mode: 'message', entry });
  }, []);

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
      if (viewerCopyTimerRef.current !== null) window.clearTimeout(viewerCopyTimerRef.current);
    };
  }, []);

  // Consume a single layer. Native Back falls through to Escape for existing
  // modal handlers (including nested profile, crop and logout dialogs).
  useEffect(() => {
    const handleBack = (event: Event) => {
      if (activeImageViewer) {
        event.preventDefault();
        if (imageViewer) closeViewer();
        return;
      }
      if (pcMenuOpen) {
        event.preventDefault();
        setPcMenuOpen(false);
        return;
      }
      if (document.querySelector('[role="dialog"],[role="menu"],[aria-modal="true"]')) return;
      if (selectionMode) {
        event.preventDefault();
        handleCancelSelection();
      } else if (recording) {
        event.preventDefault();
        if (recordingLocked) cancelLockedRecording();
      } else if (errorMsg) {
        event.preventDefault();
        setErrorMsg(null);
      }
    };
    window.addEventListener('sitedrop-back', handleBack);
    return () => window.removeEventListener('sitedrop-back', handleBack);
  }, [activeImageViewer, imageViewer, pcMenuOpen, selectionMode, handleCancelSelection,
      recording, recordingLocked, cancelLockedRecording, errorMsg]);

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
        // Optimistic instant React state update before persisting to localStorage asynchronously
        setHiddenIds((prev) => {
          const next = new Set(prev);
          next.add(entry.id);
          return next;
        });
        if (entry.kind === 'outgoing') {
          setLocalSentItems((prev) => prev.filter((item) => item.id !== entry.id));
        }
        setDeletingIds((prev) => {
          const next = new Set(prev);
          next.delete(entry.id);
          return next;
        });
        window.setTimeout(() => {
          hideMessageIdsLocally([entry.id], currentUserUid);
          if (entry.kind === 'outgoing') {
            removeLocalSentItems([entry.id]);
          }
        }, 0);
      }, 160);
      return;
    }

    // Clear entire chat locally on this device only (instant React update + async storage cleanup)
    const allIds = timeline.map((e) => e.id);
    const outgoingIds = timeline.filter((e) => e.kind === 'outgoing').map((e) => e.id);
    setDeleteDialog(null);
    if (allIds.length === 0) return;

    const outgoingIdSet = new Set(outgoingIds);
    setDeletingIds((prev) => {
      const next = new Set(prev);
      for (const id of allIds) next.add(id);
      return next;
    });
    window.setTimeout(() => {
      if (!isMountedRef.current) return;
      setHiddenIds((prev) => {
        const next = new Set(prev);
        for (const id of allIds) next.add(id);
        return next;
      });
      if (outgoingIds.length > 0) {
        setLocalSentItems((prev) => prev.filter((item) => !outgoingIdSet.has(item.id)));
      }
      setDeletingIds((prev) => {
        const next = new Set(prev);
        for (const id of allIds) next.delete(id);
        return next;
      });
      window.setTimeout(() => {
        hideMessageIdsLocally(allIds, currentUserUid);
        if (outgoingIds.length > 0) {
          removeLocalSentItems(outgoingIds);
        }
      }, 0);
    }, 160);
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

  if (profileHydrating) {
    return (
      <div className="h-[100dvh] w-full bg-[#F1F5F9] flex items-center justify-center p-6">
        <div className="flex flex-col items-center gap-3 text-slate-500">
          <Loader2 className="w-6 h-6 animate-spin text-orange-600" />
          <p className="text-xs font-medium">Loading your account...</p>
        </div>
      </div>
    );
  }

  if (needsSetup) {
    return (
      <MobileProfileSetupScreen
        initialProfile={profile}
        onComplete={(nextProfile) => {
          const saved = saveUserProfile(nextProfile, currentUserUid);
          setProfile(saved);
          setNeedsSetup(false);
          void syncStaffProfileToFirestore(saved, { force: true, uid: currentUserUid });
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
    <div className="h-[100dvh] w-full flex flex-col md:flex-row bg-[#F8FAFC] overflow-hidden overscroll-none">
      {/* Desktop Left Sidebar (>= 768px): User Profile + Target PC Selector */}
      <aside className="hidden md:flex md:w-[272px] lg:w-[292px] shrink-0 bg-white border-r border-slate-200/80 flex-col">
        {/* Brand Row */}
        <div className="pwa-titlebar-drag h-14 shrink-0 px-4 border-b border-slate-200/80 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src="./icon.svg"
              alt="SiteDrop"
              width={28}
              height={28}
              draggable={false}
              className="w-7 h-7 rounded-lg shrink-0 select-none"
            />
            <span className="font-display text-[15px] font-bold tracking-[-0.02em] text-[#0F172A] whitespace-nowrap">
              SiteDrop
            </span>
          </div>
          <PWAInstallButton />
        </div>

        {/* User Profile Card */}
        <div className="p-3 border-b border-slate-200/80">
          <div className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200/70">
            <button
              type="button"
              onClick={() => setProfileOpen(true)}
              aria-label="Account Settings"
              className="flex items-center gap-2.5 min-w-0 flex-1 text-left rounded-lg cursor-pointer group"
            >
              <UserAvatar
                name={profile.name}
                role={profile.role}
                avatarUrl={profile.avatar}
                size="md"
              />
              <span className="font-display text-[14.5px] font-semibold text-[#0F172A] truncate leading-tight group-hover:text-slate-700 transition-colors">
                {displayName}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setProfileOpen(true)}
              aria-label="Edit profile"
              className="w-8 h-8 rounded-lg bg-white hover:bg-slate-100 border border-slate-200 text-slate-600 hover:text-[#0F172A] inline-flex items-center justify-center shrink-0 transition-transform duration-150 active:scale-95 cursor-pointer"
              title="Account Settings"
            >
              <Pencil className="w-3.5 h-3.5 shrink-0" />
            </button>
          </div>
        </div>

        {/* Target PC List */}
        <div className="flex-1 overflow-y-auto p-2 space-y-1">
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
                aria-label={`${pc} (${isDirectWifi ? 'Direct Wi-Fi' : 'Cloud'})`}
                className={`w-full px-3 py-2.5 rounded-xl flex items-center gap-2.5 text-left transition-colors duration-150 cursor-pointer ${
                  active
                    ? 'bg-slate-100 text-[#0F172A]'
                    : 'text-slate-700 hover:bg-slate-50'
                }`}
              >
                <Monitor
                  className={`w-4 h-4 shrink-0 ${
                    active ? 'text-[#0F172A]' : 'text-slate-400'
                  }`}
                />
                <span
                  className={`text-[13.5px] truncate flex-1 leading-tight ${
                    active ? 'font-semibold text-[#0F172A]' : 'font-medium text-slate-700'
                  }`}
                >
                  {pc}
                </span>
                <span
                  title={isDirectWifi ? 'Direct Wi-Fi' : 'Cloud'}
                  aria-hidden="true"
                  className="shrink-0"
                >
                  {isDirectWifi ? (
                    <Wifi className="w-3.5 h-3.5 text-emerald-600" />
                  ) : (
                    <Cloud className="w-3.5 h-3.5 text-slate-400" />
                  )}
                </span>
                {active && <Check className="w-4 h-4 text-[#F97316] shrink-0" />}
              </button>
            );
          })}
        </div>
      </aside>

      {/* Main Chat Pane (Full screen on Mobile, Right Main Area on Desktop with Drag-and-Drop) */}
      <main
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className="flex-1 min-w-0 h-full flex flex-col bg-[#F8FAFC] overflow-hidden relative"
      >
        {/* Drag-and-Drop File Overlay */}
        {isDragging && (
          <div className="absolute inset-0 z-40 bg-slate-950/35 flex items-center justify-center p-6 pointer-events-none animate-backdrop-in">
            <div className="bg-white border-2 border-dashed border-[#F97316] rounded-2xl px-8 py-6 text-center shadow-lg space-y-2 animate-dialog-in">
              <div className="w-11 h-11 rounded-2xl bg-orange-50 text-[#F97316] flex items-center justify-center mx-auto">
                <Upload className="w-5 h-5" />
              </div>
              <p className="font-display text-sm font-bold text-[#0F172A]">
                Drop files for {targetPc}
              </p>
            </div>
          </div>
        )}

        {/* Desktop Top Chat Header (>= 768px) */}
        <header className="pwa-titlebar-drag pwa-wco-right-safe hidden md:flex h-14 shrink-0 bg-white border-b border-slate-200/80 px-5 items-center justify-between gap-4 z-20">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-slate-100 text-[#0F172A] flex items-center justify-center shrink-0">
              <Monitor className="w-4 h-4" />
            </div>
            <div className="min-w-0 flex items-center gap-2">
              <h1 className="font-display text-[15px] font-semibold text-[#0F172A] truncate leading-tight">
                {targetPc}
              </h1>
              <span
                title={isDirectWifiConnected ? 'Direct Wi-Fi Connected' : 'Cloud Mode'}
                aria-label={isDirectWifiConnected ? 'Direct Wi-Fi Connected' : 'Cloud Mode'}
                className="inline-flex items-center shrink-0"
              >
                {isDirectWifiConnected ? (
                  <Wifi className="w-3.5 h-3.5 text-emerald-600" />
                ) : (
                  <Cloud className="w-3.5 h-3.5 text-slate-400" />
                )}
              </span>
            </div>
          </div>

          {timeline.length > 0 && (
            <button
              type="button"
              onClick={() => setDeleteDialog({ mode: 'chat' })}
              aria-label="Clear or delete chat"
              title="Clear or delete chat"
              className="w-9 h-9 rounded-xl text-slate-400 hover:text-red-600 hover:bg-red-50 flex items-center justify-center transition-colors duration-150 active:scale-95 cursor-pointer shrink-0"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          )}
        </header>

        {/* 1. Clean Minimal Mobile Top Header (< 768px ONLY) */}
        <header className="md:hidden h-14 shrink-0 bg-white border-b border-slate-200/80 px-3 flex items-center justify-between gap-2 z-30">
        {/* Left: 40px Circular Profile Avatar + Medium-Bold User Name */}
        <button
          type="button"
          onClick={() => setProfileOpen(true)}
          aria-label="Account Settings"
          className="min-w-0 flex-1 h-11 -ml-1 px-1 rounded-xl hover:bg-slate-50 active:bg-slate-100 transition-colors duration-150 flex items-center gap-2.5 cursor-pointer text-left"
        >
          <UserAvatar
            name={profile.name}
            role={profile.role}
            avatarUrl={profile.avatar}
            size="md"
          />
          <span className="font-display text-[15px] font-semibold text-[#0F172A] leading-tight truncate">
            {displayName}
          </span>
        </button>

        {/* Right: PWA Install (when available) + Compact PC Selection Dropdown */}
        <div className="flex items-center gap-1 shrink-0">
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
              className="relative z-40 h-9 px-2.5 rounded-xl bg-slate-50 hover:bg-slate-100 active:bg-slate-100 border border-slate-200/80 transition-colors duration-150 inline-flex items-center gap-1.5 cursor-pointer"
            >
              {isDirectWifiConnected ? (
                <Wifi className="w-3.5 h-3.5 text-emerald-600 shrink-0" aria-hidden="true" />
              ) : (
                <Cloud className="w-3.5 h-3.5 text-slate-500 shrink-0" aria-hidden="true" />
              )}
              <span className="text-[13px] font-semibold text-[#0F172A] leading-none truncate max-w-[112px] min-[390px]:max-w-[148px]">
                {targetPc}
              </span>
              <ChevronDown
                className={`w-3.5 h-3.5 text-slate-400 shrink-0 transition-transform duration-150 ${
                  pcMenuOpen ? 'rotate-180' : ''
                }`}
              />
            </button>

            {pcMenuMounted && (
              <>
                <div
                  aria-hidden="true"
                  onClick={() => setPcMenuOpen(false)}
                  className={`fixed inset-0 z-30 bg-transparent ${
                    pcMenuClosing ? 'animate-backdrop-out' : 'animate-backdrop-in'
                  }`}
                />
                <div
                  role="menu"
                  aria-label="Select Office PC"
                  className={`absolute right-0 top-full mt-1.5 w-56 bg-white border border-slate-200/90 rounded-2xl shadow-lg p-1.5 z-40 origin-top-right space-y-0.5 ${
                    pcMenuClosing ? 'animate-dropdown-out' : 'animate-dropdown-in'
                  }`}
                >
                  {targetPcOptions.map((pc) => {
                    const active = targetPc === pc;
                    const pcDirectWifi = active
                      ? isDirectWifiConnected
                      : !isCellularOrOffline &&
                        (filterMatchingPeers(onlinePeers, pc).length > 0 || hasMatchingLanPc(pc));
                    return (
                      <button
                        key={pc}
                        type="button"
                        role="menuitemradio"
                        aria-checked={active}
                        aria-label={`${pc} (${pcDirectWifi ? 'Direct Wi-Fi' : 'Cloud'})`}
                        onClick={() => {
                          setTargetPc(pc);
                          setPcMenuOpen(false);
                        }}
                        className={`w-full min-h-[40px] px-2.5 py-2 text-left text-[13.5px] rounded-xl flex items-center gap-2.5 cursor-pointer transition-colors duration-150 ${
                          active
                            ? 'bg-slate-100 text-[#0F172A] font-semibold'
                            : 'text-slate-700 hover:bg-slate-50 font-medium'
                        }`}
                      >
                        <Monitor
                          className={`w-4 h-4 shrink-0 ${
                            active ? 'text-[#0F172A]' : 'text-slate-400'
                          }`}
                          aria-hidden="true"
                        />
                        <span className="truncate flex-1">{pc}</span>
                        <span
                          title={pcDirectWifi ? 'Direct Wi-Fi' : 'Cloud'}
                          aria-hidden="true"
                          className="shrink-0"
                        >
                          {pcDirectWifi ? (
                            <Wifi className="w-3.5 h-3.5 text-emerald-600" />
                          ) : (
                            <Cloud className="w-3.5 h-3.5 text-slate-400" />
                          )}
                        </span>
                        {active && <Check className="w-4 h-4 text-[#F97316] shrink-0" />}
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
              className="w-9 h-9 rounded-xl text-slate-400 hover:text-red-600 hover:bg-red-50 active:bg-red-100 flex items-center justify-center transition-colors duration-150 cursor-pointer shrink-0"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          )}
        </div>
      </header>

      {/* Multi-Select Forward Toolbar */}
      {selectionMode && (
        <div className="shrink-0 px-3 md:px-5 py-2 bg-slate-900 text-white border-b border-slate-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={handleCancelSelection}
              aria-label="Cancel selection"
              className="w-8 h-8 rounded-lg hover:bg-white/10 flex items-center justify-center cursor-pointer"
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

      {/* Forward Confirmation Toast */}
      {forwardToast && (
        <div
          role="status"
          aria-live="polite"
          className="mx-3 mt-2 px-3 py-2 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-semibold flex items-center justify-between gap-2"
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

      {/* Error Banner */}
      <ErrorBanner
        message={errorMsg}
        onDismiss={() => setErrorMsg(null)}
        actionLabel={hasFailedTrayItems && !submitting ? 'Retry' : undefined}
        onAction={hasFailedTrayItems && !submitting ? handleRetryFailed : undefined}
        autoHideMs={hasFailedTrayItems ? 0 : 5_000}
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
        <MobileChatTimeline
          timeline={timeline}
          targetPc={targetPc}
          deletingIds={deletingIds}
          downloadingReturnId={downloadingReturnId}
          selectionMode={selectionMode}
          selectedIds={selectedForwardIds}
          onToggleSelect={handleToggleSelectEntry}
          onOpenMessageMenu={handleOpenMessageMenu}
          onDeleteEntry={handleDeleteEntry}
          savedFiles={savedFiles}
          onDownloadReturn={handleDownloadReturn}
          onPreviewReturn={handlePreviewReturn}
          onOpenImageViewer={handleOpenImageViewer}
        />
        {timeline.length > 0 && <div ref={feedEndRef} />}
      </div>

      {/* 3. Bottom Composer (pinned above phone nav bar with safe-area padding) */}
      <div className="shrink-0 bg-white border-t border-slate-200/80 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        {/* Native Android Share Batch Preparing Indicator */}
        {shareLoadingState.active && (
          <div className="px-3 md:px-5 pt-2 flex justify-center">
            <div
              role="status"
              aria-live="polite"
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-slate-100 border border-slate-200/80 text-[11.5px] font-medium text-slate-700"
            >
              <Loader2 className="w-3 h-3 animate-spin text-[#F97316] shrink-0" />
              <span>
                {shareLoadingState.count > 0
                  ? `Preparing ${shareLoadingState.count} shared files...`
                  : 'Preparing shared files...'}
              </span>
            </div>
          </div>
        )}

        {/* Prominent Batch / Upload Progress Bar with Fast LAN badge & Cancel button */}
        {submitting && batchProgress && (
          <div
            className="px-3 md:px-5 pt-2.5 pb-2 bg-orange-50/60 border-b border-orange-100 space-y-1.5"
            aria-live="polite"
          >
            <div className="flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 min-w-0">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#F97316] shrink-0" />
                <span className="font-semibold text-[#0F172A] truncate">
                  {batchProgress.connectingWifi
                    ? 'Connecting Direct Wi-Fi...'
                    : batchProgress.total > 1
                      ? `Sending ${Math.min(
                          batchProgress.total,
                          (batchProgress.completedCount ?? 0) +
                            ((batchProgress.completedCount ?? 0) < batchProgress.total ? 1 : 0)
                        )} / ${batchProgress.total}...`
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
                  <span className="inline-flex items-center gap-1 font-sans font-semibold text-slate-600">
                    <Cloud className="w-3 h-3 shrink-0" />
                    <span>Cloud</span>
                  </span>
                ) : null}
                <span className="font-bold text-[#0F172A]">{overallPercent}%</span>
                <button
                  type="button"
                  onClick={handleCancelTransfer}
                  aria-label="Cancel upload"
                  className="px-2 py-0.5 rounded-lg bg-white hover:bg-red-50 active:bg-red-100 border border-slate-200 hover:border-red-200 font-sans text-[11px] font-semibold text-slate-700 hover:text-red-600 transition-colors duration-150 cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            </div>
            <progress
              value={overallPercent}
              max={100}
              className="w-full h-1.5 rounded-full overflow-hidden accent-[#F97316] [&::-webkit-progress-bar]:bg-orange-100 [&::-webkit-progress-value]:bg-[#F97316] [&::-moz-progress-bar]:bg-[#F97316]"
            />
          </div>
        )}

        {/* Queued Files / Photos Preview Strip (<= 12) OR Smart Summary Bar (> 12) */}
        {selectedItems.length > 0 &&
          (selectedItems.length > SMART_SUMMARY_THRESHOLD ? (
            <div className="px-3 md:px-5 pt-2">
              <div className="rounded-xl border border-slate-200 bg-[#F8FAFC] px-3 py-2 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[#0F172A] truncate">
                    {selectedItems.length} files ready •{' '}
                    <span className="font-mono tabular-nums text-slate-600">
                      {(() => {
                        let knownSum = 0;
                        let unknownCount = 0;
                        for (const item of selectedItems) {
                          if (isUnknownSizeFile(item.file)) unknownCount += 1;
                          else knownSum += item.file.size;
                        }
                        if (unknownCount === selectedItems.length) return 'Size unknown';
                        return unknownCount > 0
                          ? `${formatFileSize(knownSum)} + ${unknownCount} unknown`
                          : formatFileSize(knownSum);
                      })()}
                    </span>
                  </span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {hasFailedTrayItems && (
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={handleRetryFailed}
                        className="text-[11px] font-semibold text-white bg-red-600 hover:bg-red-700 px-2 py-0.5 rounded-md transition-colors cursor-pointer disabled:opacity-40 shrink-0"
                      >
                        Retry
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={clearAllSelectedFiles}
                      className="text-[11px] font-semibold text-slate-500 hover:text-red-600 px-2 py-0.5 rounded-md hover:bg-red-50 transition-colors cursor-pointer disabled:opacity-40 shrink-0"
                    >
                      Clear all
                    </button>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {selectedItems.slice(0, 6).map((item) => (
                    <span
                      key={item.id}
                      title={item.lastError || item.file.name}
                      className={`inline-flex items-center px-2 py-0.5 rounded-md border text-[10.5px] font-medium max-w-[130px] truncate ${
                        item.lastError
                          ? 'bg-red-50 border-red-200 text-red-700'
                          : 'bg-white border-slate-200/90 text-slate-700'
                      }`}
                    >
                      {item.file.name}
                    </span>
                  ))}
                  {selectedItems.length > 6 && (
                    <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-[#0F172A] text-white text-[10.5px] font-semibold font-mono tabular-nums">
                      +{selectedItems.length - 6} more
                    </span>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div className="px-3 pt-2 flex items-center gap-2 overflow-x-auto">
              {selectedItems.map((item) => {
                const ext = item.file.name.split('.').pop()?.toLowerCase() || 'file';
                return (
                  <div
                    key={item.id}
                    title={item.lastError || item.file.name}
                    className={`relative shrink-0 rounded-xl border p-1.5 flex items-center gap-2 max-w-[210px] animate-msg-in ${
                      item.lastError
                        ? 'border-red-300 bg-red-50/70'
                        : 'border-slate-200 bg-[#F8FAFC]'
                    }`}
                  >
                    {item.previewUrl ? (
                      <img
                        src={item.previewUrl}
                        alt={item.file.name}
                        className="w-10 h-10 rounded-lg object-cover shrink-0"
                      />
                    ) : (
                      <FileTypeIcon ext={ext} mimeType={item.file.type} size="sm" />
                    )}
                    <div className="min-w-0 pr-4">
                      <p className="text-[11px] font-semibold text-[#0F172A] truncate">
                        {item.file.name}
                      </p>
                      {item.lastError ? (
                        <p className="text-[10px] text-red-600 font-medium truncate">
                          {item.lastError}
                        </p>
                      ) : (
                        <p className="text-[10px] text-slate-500 font-mono tabular-nums">
                          {isUnknownSizeFile(item.file)
                            ? 'Size unknown'
                            : formatFileSize(item.file.size)}
                        </p>
                      )}
                    </div>
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => removeFileById(item.id)}
                      aria-label={`Remove ${item.file.name}`}
                      className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-[#0F172A] text-white flex items-center justify-center shadow-xs transition-transform duration-150 active:scale-90 cursor-pointer disabled:opacity-40"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                );
              })}
            </div>
          ))}

        {/* Compact Task + Urgent Strip */}
        <div className="px-3 md:px-5 pt-2 pb-1.5 flex items-center justify-between gap-2">
          <div
            role="group"
            aria-label="Select task"
            className="inline-flex items-center gap-0.5 bg-slate-100 p-0.5 rounded-xl"
          >
            {TASK_TAGS.map((tag) => {
              const active = taskTag === tag;
              return (
                <button
                  key={tag}
                  type="button"
                  disabled={submitting || recording}
                  aria-pressed={active}
                  onClick={() => {
                    setTaskTag(active ? undefined : tag);
                  }}
                  className={`px-2.5 h-7 rounded-[10px] text-xs font-semibold inline-flex items-center gap-1 transition-colors duration-150 whitespace-nowrap cursor-pointer ${
                    active
                      ? 'bg-white text-[#0F172A] shadow-2xs'
                      : 'text-slate-500 hover:text-[#0F172A]'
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
            className={`px-2.5 h-8 rounded-xl text-xs font-semibold border inline-flex items-center gap-1 transition-colors duration-150 whitespace-nowrap cursor-pointer ${
              urgent
                ? 'bg-red-600 border-red-600 text-white'
                : 'bg-white border-slate-200/90 text-slate-600 hover:bg-slate-50 hover:text-[#0F172A]'
            }`}
          >
            <AlertTriangle className="w-3 h-3 shrink-0" />
            <span>Urgent</span>
          </button>
        </div>

        {/* Clean Message Input Bar */}
        <form onSubmit={(e) => void handleSend(e)} className="px-3 md:px-5 pt-0.5 flex items-end gap-2">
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
                <div className="flex-1 min-w-0 flex items-end gap-1 bg-[#F8FAFC] rounded-2xl min-h-[46px] px-1.5 py-1 border border-slate-200/90 focus-within:border-[#0F172A] focus-within:bg-white transition-colors">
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
                  key="staff-send-btn"
                  type="submit"
                  disabled={submitting}
                  aria-label="Send"
                  className="w-[46px] h-[46px] rounded-full bg-[#F97316] hover:bg-orange-600 disabled:bg-slate-300 text-white flex items-center justify-center shrink-0 transition-transform duration-150 active:scale-[0.97] cursor-pointer disabled:cursor-not-allowed"
                >
                  {submitting ? (
                    <Loader2 className="w-5 h-5 animate-spin" />
                  ) : (
                    <Send className="w-5 h-5 animate-icon-morph" />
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
                    className={`w-[46px] h-[46px] rounded-full flex items-center justify-center shrink-0 touch-none select-none transition-transform duration-150 cursor-pointer disabled:opacity-40 ${
                      recording
                        ? 'bg-red-600 text-white scale-105 shadow-md'
                        : 'bg-[#0F172A] hover:bg-slate-800 active:scale-[0.97] text-white'
                    }`}
                  >
                    <Mic className="w-5 h-5 pointer-events-none animate-icon-morph" />
                  </button>
                  {recording && <VoiceLockHintBadge dragUpPx={dragUpPx} />}
                  {voiceHintText && (
                    <div
                      role="status"
                      className="absolute right-0 bottom-full mb-2 px-2.5 py-1 rounded-lg bg-[#0F172A] text-white text-[11px] font-medium whitespace-nowrap shadow-md pointer-events-none animate-pop-up"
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

      {/* Account Settings Modal (Profile, Change Password, Safe Logout) */}
      <ProfileModal
        open={profileOpen}
        profile={profile}
        userUid={currentUserUid}
        userEmail={currentUserEmail}
        authUser={authUser}
        isFirebaseAuthed={isFirebaseAuthed}
        hasActiveTransfers={submitting || pendingOutgoing.length > 0}
        onSignOut={onSignOut}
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

      <MessageContextMenu
        anchor={messageMenu?.anchor ?? null}
        onClose={() => setMessageMenu(null)}
        onForward={() => {
          if (messageMenu) handleForwardSingleEntry(messageMenu.entry);
        }}
        onSelectMultiple={() => {
          if (messageMenu) {
            setSelectionMode(true);
            setSelectedForwardIds(new Set([messageMenu.entry.id]));
          }
        }}
        onDelete={
          messageMenu
            ? () => handleDeleteEntry(messageMenu.entry)
            : undefined
        }
      />

      <ForwardRecipientModal
        open={forwardModalMessages !== null}
        messages={forwardModalMessages ?? []}
        recipients={forwardRecipients}
        actor={forwardActor}
        onClose={() => setForwardModalMessages(null)}
        onCompleted={({ recipientNames }) => {
          handleCancelSelection();
          setTaskTag(undefined);
          const label =
            recipientNames.length === 1
              ? `Forwarded to ${recipientNames[0]}`
              : `Forwarded to ${recipientNames.length} Office PCs`;
          setForwardToast(label);
        }}
      />

      {/* Fullscreen Media Viewer for tapped incoming/sent images & PDFs */}
      {activeImageViewer && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={activeImageViewer.name}
          className={`fixed inset-0 z-50 bg-slate-950/92 flex flex-col ${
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
