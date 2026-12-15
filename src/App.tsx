import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Timestamp, collection, limit, onSnapshot, orderBy, query } from 'firebase/firestore';
import { DesktopMessengerView } from './components/DesktopMessengerView';
import { ErrorBoundary } from './components/ErrorBoundary';
import { FilePreviewModal } from './components/FilePreviewModal';
import { MobileMessengerView } from './components/MobileMessengerView';
import {
  OfficeAccessGateView,
  OfficeLoginView,
  OfficePcIdentityPicker,
} from './components/OfficeLoginView';
import { StaffAuthScreen } from './components/StaffAuthScreen';
import { installOutsideFileDropGuard } from './lib/desktopDrop';
import {
  extractSavedFileUrlFromResult,
  extractSavedPathFromResult,
  isDesktopAutoSaveAvailable,
  isDirectoryPickerSupported,
  loadDesktopAutoSaveTarget,
  loadPersistedSavedIds,
  loadPersistedSavedPaths,
  persistSavedIds,
  persistSavedPaths,
  pickAutoSaveDirectory,
  pickDesktopAutoSaveTarget,
  saveTransferBlobToFolder,
  saveTransferToDesktopDisk,
  type AutoSaveTarget,
} from './lib/pcAutoSave';
import {
  flushPcLocalHistoryStore,
  loadPcDirectHistoryMessages,
  loadPcHistoryTransfers,
  removePcDirectHistoryMessages,
  removePcHistoryTransfers,
  setPcLocalHistoryStoreUid,
  updatePcHistoryTransferFields,
  upsertPcDirectHistoryMessage,
  upsertPcDirectHistoryMessagesBatch,
  upsertPcHistoryTransfer,
  upsertPcHistoryTransfersBatch,
} from './lib/pcLocalHistoryStore';
import { subscribeStaffDirectory } from './lib/staffProfilesStore';
import { loadUserProfile } from './lib/profileStore';
import { db, handleFirestoreError, OperationType } from './lib/firebase';
import { getFriendlyErrorMessage } from './lib/friendlyErrors';
import { removeHiddenMessageIdsLocally } from './lib/localHiddenStore';
import { loadLocalPcWifiMessages } from './lib/localPcWifiStore';
import {
  loadLocalWifiTransfers,
  updateLocalWifiReply,
  updateLocalWifiStatus,
} from './lib/localWifiStore';
import type { User } from 'firebase/auth';
import {
  detectSiteDropPlatform,
  resolveDesiredAppMode,
  resolveSiteDropRouteScreen,
} from './lib/authRouting';
import {
  checkOfficeOperatorAccess,
  clearCachedOfficeSession,
  clearOfficePcIdentity,
  isBootstrappedAdminUser,
  loadSavedOfficePcIdentity,
  markOfficeSessionVerified,
  markStaffSessionVerified,
  reconnectFirebaseInBackground,
  saveOfficePcIdentity,
  signOutOffice,
  signOutStaff,
  subscribeMyOfficeOperatorStatus,
  subscribeOfficeAuth,
  waitForFirebaseAuthReady,
  type OfficeOperatorCheckResult,
} from './lib/officeAuth';
import { syncStaffAccountMetaToFirestore } from './lib/officeAccessStore';
import {
  addOfficePc,
  deleteOfficePc,
  FALLBACK_OFFICE_PCS,
  loadCachedOfficePcs,
  renameOfficePc,
  seedDefaultOfficePcsIfEmpty,
  subscribeOfficePcs,
  updateOfficePcLanInfo,
} from './lib/officePcsStore';
import {
  extractNonLoopbackIpv4s,
  normalizeLanPort,
} from './lib/lanTransfer';
import {
  preserveVerifiedSenderUid,
  ReceiptReconciliationTracker,
  reconcileTransfersWithTrustedOwners,
  resolveIncomingLanIdentity,
  runReceiptReconciliationBatch,
} from './lib/lanIdentityVerification';
import {
  buildCanonicalConversationId,
  matchesDestinationPcIdentity,
  resolveStableDestinationPcId,
} from './lib/sitedropIdentity';
import {
  loadCachedOfficeReturns,
  saveCachedOfficeReturns,
} from './lib/mobileHistoryCache';
import { subscribeNetworkChanges } from './lib/networkMode';
import {
  downloadTransferBlob,
  ensureSharedOffice,
  fetchVerifiedSentReceiptStatus,
  permanentlyDeleteStaffMessages,
  relayDeleteDeliveredTransfer,
  sendCloudTransferReply,
  setTransferStatus,
  subscribeMyPrivateOfficeReturns,
  subscribeOfficeReturns,
  subscribeRecentOfficeSentReceipts,
  syncLocalWifiReceiptReply,
  syncLocalWifiReceiptStatus,
  type ClearStaffChatScope,
} from './lib/officeStore';
import {
  getDesktopNotificationPermission,
  loadPcAlertsEnabled,
  notifyIncomingPcMessage,
  notifyIncomingTransfer,
  playNotificationChime,
  requestDesktopNotificationPermission,
  savePcAlertsEnabled,
  unlockAlertAudio,
  type DesktopNotificationPermission,
} from './lib/pcAlerts';
import {
  buildPcPairKey,
  downloadPcMessageBlob,
  isPcTextOnlyMessage,
  isPcVoiceOnlyMessage,
  pcMessageToTransferAdapter,
  permanentlyDeletePcMessages,
  relayDeleteDeliveredPcMessage,
  subscribePcDirectMessages,
} from './lib/pcChatStore';
import {
  extractSupabaseStoragePathFromUrl,
  isValidStorageFileUrl,
  sanitizeStoragePath,
} from './lib/supabaseStorage';
import {
  extractSafeExtension,
  generateTransferDocId,
  inferExtensionFromMimeType,
  inferMimeTypeFromFile,
  isTextOnlyTransfer,
  isVoiceOnlyTransfer,
  sanitizeFileName,
  sanitizeNote,
  sanitizeOfficePcName,
  sanitizeSenderAvatar,
  sanitizeSenderName,
  sanitizeSenderRole,
  sanitizeTargetPc,
  sanitizeTransferMode,
  sanitizeUid,
} from './lib/validation';
import {
  getOrCreatePcSessionId,
  startOfficePresenceHeartbeat,
  startWebRtcReceiver,
  subscribeOnlineOfficePeers,
  type OnlineOfficePeer,
} from './lib/webrtcP2P';
import {
  SHARED_OFFICE_ID,
  type FileTransfer,
  type OfficePc,
  type OfficePcName,
  type OfficeReturn,
  type PcDirectMessage,
  type StaffProfile,
} from './types';

function useLocationHash(): string {
  const [hash, setHash] = useState<string>(() => {
    if (typeof window === 'undefined') return '';
    return window.location.hash || '';
  });

  useEffect(() => {
    const syncHash = () => {
      setHash(window.location.hash || '');
    };
    window.addEventListener('hashchange', syncHash);
    window.addEventListener('popstate', syncHash);
    return () => {
      window.removeEventListener('hashchange', syncHash);
      window.removeEventListener('popstate', syncHash);
    };
  }, []);

  return hash;
}

function matchesOfficePc(
  transfer: FileTransfer,
  myPc: OfficePcName,
  activePcId?: string | null,
  officePcs?: readonly OfficePc[]
): boolean {
  const hasItemPc = Boolean(
    (transfer.targetPc || '').trim() || (transfer.targetPcId || '').trim()
  );
  const hasActivePc = Boolean((myPc || '').trim() || (activePcId || '').trim());
  if (!hasItemPc || !hasActivePc) return false;
  return matchesDestinationPcIdentity({
    itemPcName: transfer.targetPc,
    itemPcId: transfer.targetPcId,
    activePcName: myPc,
    activePcId,
    officePcs,
  });
}

// =============================================================================
// Default Route (/): Authenticated Private Staff Chat (UID-scoped)
// =============================================================================
interface StaffAuthenticatedAppProps {
  userUid: string;
  userEmail?: string;
  authUser: User;
  isFirebaseAuthed: boolean;
  onSignOut: () => Promise<void>;
}

function StaffAuthenticatedApp({
  userUid,
  userEmail,
  authUser,
  isFirebaseAuthed,
  onSignOut,
}: StaffAuthenticatedAppProps) {
  const [officeReturns, setOfficeReturns] = useState<OfficeReturn[]>(() =>
    loadCachedOfficeReturns(userUid)
  );
  const [officePcs, setOfficePcs] = useState<OfficePc[]>(() => loadCachedOfficePcs());
  const [syncEpoch, setSyncEpoch] = useState(0);
  const lastNetworkKindRef = useRef<string | null>(null);

  // Hydrate UID-scoped cached office returns on account switch without clearing during transient offline periods
  useEffect(() => {
    setOfficeReturns(loadCachedOfficeReturns(userUid));
  }, [userUid]);

  // Smoothly re-attach Firestore listeners after Wi-Fi <-> Cellular handoff or reconnect without clearing state
  useEffect(() => {
    return subscribeNetworkChanges((nextKind) => {
      const prevKind = lastNetworkKindRef.current;
      lastNetworkKindRef.current = nextKind;
      if (nextKind !== 'offline' && prevKind !== null && prevKind !== nextKind) {
        setSyncEpoch((epoch) => epoch + 1);
      }
    });
  }, []);

  // Subscribe ONLY to private office returns explicitly addressed to this authenticated UID
  // (enforced server-side by firestore.rules: resource.data.recipientUid == request.auth.uid)
  useEffect(() => {
    if (!isFirebaseAuthed) return;
    return subscribeMyPrivateOfficeReturns(userUid, (items) => {
      setOfficeReturns(items);
      saveCachedOfficeReturns(userUid, items);
    });
  }, [userUid, isFirebaseAuthed, syncEpoch]);

  useEffect(() => {
    if (!isFirebaseAuthed) return;
    return subscribeOfficePcs((pcs) => {
      if (pcs.length > 0) {
        setOfficePcs(pcs);
      }
    });
  }, [isFirebaseAuthed, syncEpoch]);

  const officePcNames = useMemo(
    () =>
      officePcs.length > 0
        ? officePcs.map((pc) => pc.name)
        : FALLBACK_OFFICE_PCS.map((pc) => pc.name),
    [officePcs]
  );

  return (
    <div className="h-[100dvh] w-full bg-[#F1F5F9] overflow-hidden">
      <MobileMessengerView
        currentUserUid={userUid}
        currentUserEmail={userEmail}
        authUser={authUser}
        isFirebaseAuthed={isFirebaseAuthed}
        onSignOut={onSignOut}
        officeReturns={officeReturns}
        officePcNames={officePcNames}
        officePcs={officePcs}
      />
    </div>
  );
}

// =============================================================================
// Hidden Route (/#office): Authenticated Office PC Dashboard + Private PC Chat
// =============================================================================
interface OfficeDeskWorkspaceProps {
  myPc: OfficePcName;
  officePcs: OfficePc[];
  officePcsLoaded: boolean;
  authUser: User;
  isVerifiedAdmin: boolean;
  isFirebaseAuthed: boolean;
  onSelectMyPc: (pc: OfficePcName) => void;
  onAddPc: (name: string) => Promise<OfficePc>;
  onRenamePc: (pc: OfficePc, nextName: string) => Promise<string>;
  onDeletePc: (pc: OfficePc) => Promise<void>;
  onSignOut: () => Promise<void>;
}

function OfficeDeskWorkspace({
  myPc,
  officePcs,
  officePcsLoaded,
  authUser,
  isVerifiedAdmin,
  isFirebaseAuthed,
  onSelectMyPc,
  onAddPc,
  onRenamePc,
  onDeletePc,
  onSignOut,
}: OfficeDeskWorkspaceProps) {
  const mySessionId = useMemo(() => getOrCreatePcSessionId(), []);

  // Bind desktop local history caches to the authenticated operator's immutable UID
  // (non-destructively migrating legacy local records on first upgrade).
  if (typeof window !== 'undefined' && authUser.uid) {
    setPcLocalHistoryStoreUid(authUser.uid);
  }

  const [cloudTransfers, setCloudTransfers] = useState<FileTransfer[]>([]);
  const [wifiTransfers, setWifiTransfers] = useState<FileTransfer[]>([]);
  const [localHistoryTransfers, setLocalHistoryTransfers] = useState<FileTransfer[]>(() =>
    typeof window === 'undefined' ? [] : loadPcHistoryTransfers()
  );
  const [transfersLoading, setTransfersLoading] = useState<boolean>(
    () =>
      isFirebaseAuthed &&
      (typeof navigator === 'undefined' || navigator.onLine !== false) &&
      (typeof window === 'undefined' || loadPcHistoryTransfers().length === 0)
  );
  const [listenerError, setListenerError] = useState<Error | null>(null);

  const [officeReturns, setOfficeReturns] = useState<OfficeReturn[]>([]);
  const [onlinePeers, setOnlinePeers] = useState<OnlineOfficePeer[]>([]);
  const [staffProfiles, setStaffProfiles] = useState<StaffProfile[]>([]);
  const [staffAvatars, setStaffAvatars] = useState<Record<string, string>>({});

  // Private PC-to-PC messages (Cloud Firestore + Local Direct Wi-Fi IndexedDB + PC localStorage History)
  const [cloudPcMessages, setCloudPcMessages] = useState<PcDirectMessage[]>([]);
  const [wifiPcMessages, setWifiPcMessages] = useState<PcDirectMessage[]>([]);
  const [localHistoryPcMessages, setLocalHistoryPcMessages] = useState<PcDirectMessage[]>(() =>
    typeof window === 'undefined' ? [] : loadPcDirectHistoryMessages()
  );

  // Shared preview modal (supports both Staff transfers and PC-to-PC files)
  const [previewItem, setPreviewItem] = useState<FileTransfer | null>(null);

  // Auto-Save to PC Folder state
  const [autoSaveTarget, setAutoSaveTarget] = useState<AutoSaveTarget | null>(null);
  const [autoSaveConfigReady, setAutoSaveConfigReady] = useState<boolean>(
    () => !isDesktopAutoSaveAvailable()
  );
  const [autoSaveError, setAutoSaveError] = useState<string | null>(null);
  const [savedTransferIds, setSavedTransferIds] = useState<Set<string>>(() =>
    typeof window === 'undefined' ? new Set() : loadPersistedSavedIds()
  );
  const [savedTransferPaths, setSavedTransferPaths] = useState<Record<string, string>>(() =>
    typeof window === 'undefined' ? {} : loadPersistedSavedPaths()
  );

  // PC Notification Sound & Desktop Alert state
  const [alertsEnabled, setAlertsEnabled] = useState<boolean>(() =>
    typeof window === 'undefined' ? true : loadPcAlertsEnabled()
  );
  const [notificationPermission, setNotificationPermission] =
    useState<DesktopNotificationPermission>(() => getDesktopNotificationPermission());
  const [blockedHintDismissed, setBlockedHintDismissed] = useState(false);

  const presenceControllerRef = useRef<{
    updateReceivingPc: (pc: OfficePcName) => void;
    stop: () => void;
  } | null>(null);

  const autoSaveInFlightIdsRef = useRef<Set<string>>(new Set());
  const relayInFlightTransferIdsRef = useRef<Set<string>>(new Set());
  const relayInFlightPcMsgIdsRef = useRef<Set<string>>(new Set());
  const savedIdsRef = useRef<Set<string>>(savedTransferIds);
  const localHistoryTransfersRef = useRef<FileTransfer[]>(localHistoryTransfers);
  const localHistoryPcMessagesRef = useRef<PcDirectMessage[]>(localHistoryPcMessages);
  const autoSaveTargetRef = useRef<AutoSaveTarget | null>(autoSaveTarget);
  const myPcRef = useRef<OfficePcName>(myPc);
  const officePcsRef = useRef<OfficePc[]>(officePcs);
  const alertsEnabledRef = useRef<boolean>(alertsEnabled);
  const alertedIdsRef = useRef<Set<string>>(new Set());
  const knownCloudIdsRef = useRef<Set<string>>(new Set());
  const hasLoadedCloudSnapshotRef = useRef<boolean>(false);
  const pendingDeletedTransferIdsRef = useRef<Set<string>>(new Set());
  const pendingDeletedReturnIdsRef = useRef<Set<string>>(new Set());
  const pendingDeletedPcMsgIdsRef = useRef<Set<string>>(new Set());
  const cloudTransfersCountRef = useRef<number>(0);
  const officeReturnsCountRef = useRef<number>(0);
  const cloudPcMessagesCountRef = useRef<number>(0);
  const isFirebaseAuthedRef = useRef<boolean>(isFirebaseAuthed);
  const receiptTrackerRef = useRef<ReceiptReconciliationTracker>(
    new ReceiptReconciliationTracker()
  );
  const [verifiedReceiptOwners, setVerifiedReceiptOwners] = useState<Map<string, string>>(
    () => new Map()
  );
  const [reconcileTick, setReconcileTick] = useState(0);
  const wifiTransfersRef = useRef<FileTransfer[]>(wifiTransfers);

  if (listenerError) {
    throw listenerError;
  }

  useEffect(() => {
    setPcLocalHistoryStoreUid(authUser.uid);
    setLocalHistoryTransfers(loadPcHistoryTransfers());
    setLocalHistoryPcMessages(loadPcDirectHistoryMessages());
  }, [authUser.uid]);

  useEffect(() => {
    isFirebaseAuthedRef.current = isFirebaseAuthed;
  }, [isFirebaseAuthed]);

  useEffect(() => {
    wifiTransfersRef.current = wifiTransfers;
  }, [wifiTransfers]);

  const applyVerifiedReceiptOwners = useCallback(
    (ownerByTransferId: ReadonlyMap<string, string>) => {
      if (ownerByTransferId.size === 0) return;

      const tracker = receiptTrackerRef.current;
      let trackerChanged = false;
      const validPairs: Array<[string, string]> = [];

      for (const [transferId, rawUid] of ownerByTransferId.entries()) {
        const cleanUid = sanitizeUid(rawUid);
        if (!transferId || !cleanUid) continue;
        validPairs.push([transferId, cleanUid]);
        if (tracker.recordVerifiedOwner(transferId, cleanUid)) {
          trackerChanged = true;
        }
      }

      if (validPairs.length === 0) return;

      if (trackerChanged) {
        setVerifiedReceiptOwners(tracker.getVerifiedOwnersSnapshot());
      }

      const pairMap = new Map(validPairs);

      // Reconcile persisted local history records (both pending and previously archived)
      // whenever verified ownership arrives or identityVerificationState needs promotion.
      let latestLocal: FileTransfer[] | null = null;
      for (const item of localHistoryTransfersRef.current) {
        const verifiedUid = pairMap.get(item.id);
        const resolvedPcId =
          item.targetPcId ||
          resolveStableDestinationPcId(
            item.targetPc || myPcRef.current,
            officePcsRef.current,
            stableDestinationPcIdRef.current
          ) ||
          undefined;
        const resolvedConversationId =
          verifiedUid && resolvedPcId
            ? buildCanonicalConversationId(verifiedUid, resolvedPcId) || undefined
            : item.conversationId;
        if (
          verifiedUid &&
          (sanitizeUid(item.senderUid) !== verifiedUid ||
            item.identityVerificationState !== 'verified' ||
            (resolvedConversationId && item.conversationId !== resolvedConversationId))
        ) {
          latestLocal = updatePcHistoryTransferFields(item.id, {
            senderUid: verifiedUid,
            targetPcId: resolvedPcId,
            conversationId: resolvedConversationId,
            identityVerificationState: 'verified',
          });
        }
      }
      if (latestLocal) {
        setLocalHistoryTransfers(latestLocal);
      }

      // Reconcile live Wi-Fi / Fast LAN transfers in memory as well
      setWifiTransfers((prev) => {
        let changed = false;
        const next = prev.map((existing) => {
          const verifiedUid = pairMap.get(existing.id);
          const resolvedPcId =
            existing.targetPcId ||
            resolveStableDestinationPcId(
              existing.targetPc || myPcRef.current,
              officePcsRef.current,
              stableDestinationPcIdRef.current
            ) ||
            undefined;
          const resolvedConversationId =
            verifiedUid && resolvedPcId
              ? buildCanonicalConversationId(verifiedUid, resolvedPcId) || undefined
              : existing.conversationId;
          if (
            !verifiedUid ||
            (sanitizeUid(existing.senderUid) === verifiedUid &&
              existing.identityVerificationState === 'verified' &&
              (!resolvedConversationId || existing.conversationId === resolvedConversationId))
          ) {
            return existing;
          }
          changed = true;
          return {
            ...existing,
            senderUid: verifiedUid,
            targetPcId: resolvedPcId,
            conversationId: resolvedConversationId,
            identityVerificationState: 'verified' as const,
          };
        });
        return changed ? next : prev;
      });
    },
    []
  );

  useEffect(() => {
    alertsEnabledRef.current = alertsEnabled;
  }, [alertsEnabled]);

  useEffect(() => {
    savedIdsRef.current = savedTransferIds;
  }, [savedTransferIds]);

  useEffect(() => {
    localHistoryTransfersRef.current = localHistoryTransfers;
  }, [localHistoryTransfers]);

  useEffect(() => {
    localHistoryPcMessagesRef.current = localHistoryPcMessages;
  }, [localHistoryPcMessages]);

  useEffect(() => {
    autoSaveTargetRef.current = autoSaveTarget;
  }, [autoSaveTarget]);

  useEffect(() => {
    officePcsRef.current = officePcs;
  }, [officePcs]);

  const recordSavedTransferPath = useCallback((id: string, savedPath?: string) => {
    const clean = typeof savedPath === 'string' ? savedPath.trim() : '';
    if (!id || !clean) return;
    setSavedTransferPaths((prev) => {
      if (prev[id] === clean) return prev;
      const next = { ...prev, [id]: clean };
      persistSavedPaths(next);
      return next;
    });
  }, []);

  // On Office Dashboard load inside the Windows Desktop App, restore permanent Auto-Save automatically
  useEffect(() => {
    if (!isDesktopAutoSaveAvailable()) {
      setAutoSaveConfigReady(true);
      return;
    }
    let cancelled = false;
    void loadDesktopAutoSaveTarget()
      .then((target) => {
        if (cancelled) return;
        if (target) {
          autoSaveTargetRef.current = target;
          setAutoSaveTarget(target);
        }
      })
      .catch((err) => {
        console.error('[SiteDrop Desktop Auto-Save] Failed to load config:', err);
      })
      .finally(() => {
        if (!cancelled) setAutoSaveConfigReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    myPcRef.current = myPc;
    presenceControllerRef.current?.updateReceivingPc(myPc);
    window.siteDropDesktop?.setActivePcName?.(myPc);
  }, [myPc]);

  const activePcDocId = useMemo(() => {
    if (!officePcsLoaded) return null;
    const normalized = myPc.trim().toLowerCase();
    const matched = officePcs.find((pc) => pc.name.trim().toLowerCase() === normalized);
    return matched?.id ?? null;
  }, [officePcs, officePcsLoaded, myPc]);

  const stableDestinationPcId = useMemo(
    () => resolveStableDestinationPcId(myPc, officePcs, activePcDocId),
    [myPc, officePcs, activePcDocId]
  );
  const stableDestinationPcIdRef = useRef<string>(stableDestinationPcId);
  useEffect(() => {
    stableDestinationPcIdRef.current = stableDestinationPcId;
  }, [stableDestinationPcId]);

  // Publish this Office PC's local LAN IP(s) and port to its office_pcs Firestore doc
  // so Android Staff devices can reach Fast LAN even on routers that block UDP broadcast.
  useEffect(() => {
    if (!isFirebaseAuthed || !activePcDocId) return;
    if (typeof window === 'undefined') return;
    const desktopBridge = window.siteDropDesktop;
    if (!desktopBridge || typeof desktopBridge.getLanInfo !== 'function') return;

    let cancelled = false;

    const publishLanInfo = async () => {
      if (cancelled) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      try {
        const info = await Promise.resolve(desktopBridge.getLanInfo?.());
        if (cancelled || !info || typeof info !== 'object') return;
        const lanIps = extractNonLoopbackIpv4s([info.ip, info.lanIp, info.ips]);
        if (lanIps.length === 0) return;
        const lanPort = normalizeLanPort(info.port);
        await updateOfficePcLanInfo(activePcDocId, {
          lanIp: lanIps[0],
          lanIps,
          lanPort,
        });
      } catch (err) {
        console.warn('[SiteDrop Desktop LAN] Failed to read or publish LAN info:', err);
      }
    };

    void publishLanInfo();
    const intervalId = window.setInterval(() => {
      void publishLanInfo();
    }, 60_000);
    const handleOnline = () => {
      void publishLanInfo();
    };
    window.addEventListener('online', handleOnline);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
      window.removeEventListener('online', handleOnline);
    };
  }, [isFirebaseAuthed, activePcDocId, myPc]);

  // Subscribe to Fast LAN files received directly by the Windows Desktop App (Electron HTTP receiver)
  useEffect(() => {
    const subscribeLan = window.siteDropDesktop?.onLanFileReceived;
    if (typeof subscribeLan !== 'function') return;

    const safeDecodeUriValue = (raw: unknown): string => {
      if (typeof raw !== 'string') return '';
      let current = raw.trim();
      if (!current) return '';
      for (let pass = 0; pass < 2; pass++) {
        if (!current.includes('%')) break;
        try {
          const decoded = decodeURIComponent(current);
          if (decoded === current) break;
          current = decoded;
        } catch {
          break;
        }
      }
      return current.trim();
    };

    const pickFirstString = (...values: unknown[]): string => {
      for (const val of values) {
        if (typeof val === 'string' && val.trim().length > 0) {
          return val;
        }
      }
      return '';
    };

    let cancelled = false;
    const receiptRetryTimers = new Set<ReturnType<typeof setTimeout>>();
    let pendingBatch: Array<{ transfer: FileTransfer; skipOsNotification: boolean }> = [];
    let flushTimer: ReturnType<typeof setTimeout> | null = null;

    const flushPendingLanTransfers = () => {
      if (flushTimer !== null) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      if (pendingBatch.length === 0) return;
      const batch = pendingBatch;
      pendingBatch = [];

      // Apply any server-verified receipt ownership already resolved during the 100ms batch window
      const tracker = receiptTrackerRef.current;
      const transfersOnly = batch.map((entry) => {
        const verifiedOwner = tracker.getVerifiedOwner(entry.transfer.id);
        const effectiveUid = preserveVerifiedSenderUid(verifiedOwner, entry.transfer.senderUid);
        return effectiveUid &&
          (effectiveUid !== entry.transfer.senderUid ||
            entry.transfer.identityVerificationState !== 'verified')
          ? {
              ...entry.transfer,
              senderUid: effectiveUid,
              identityVerificationState: 'verified' as const,
            }
          : entry.transfer;
      });
      const addedSavedIds: string[] = [];
      const addedSavedPaths: Array<[string, string]> = [];

      for (const t of transfersOnly) {
        if (!savedIdsRef.current.has(t.id)) {
          savedIdsRef.current.add(t.id);
          addedSavedIds.push(t.id);
        }
        if (t.savedPath) {
          addedSavedPaths.push([t.id, t.savedPath]);
        }
      }

      if (addedSavedIds.length > 0) {
        setSavedTransferIds((prev) => {
          const next = new Set(prev);
          for (const id of addedSavedIds) next.add(id);
          persistSavedIds(next);
          return next;
        });
      }

      if (addedSavedPaths.length > 0) {
        setSavedTransferPaths((prev) => {
          let changed = false;
          const next = { ...prev };
          for (const [id, path] of addedSavedPaths) {
            if (next[id] !== path) {
              next[id] = path;
              changed = true;
            }
          }
          if (!changed) return prev;
          persistSavedPaths(next);
          return next;
        });
      }

      setLocalHistoryTransfers(upsertPcHistoryTransfersBatch(transfersOnly));

      setWifiTransfers((prev) => {
        const incomingIds = new Set(transfersOnly.map((t) => t.id));
        const kept = prev.filter((existing) => !incomingIds.has(existing.id));
        return [...transfersOnly.slice().reverse(), ...kept];
      });

      if (alertsEnabledRef.current) {
        for (const { transfer, skipOsNotification } of batch) {
          if (!alertedIdsRef.current.has(transfer.id)) {
            alertedIdsRef.current.add(transfer.id);
            notifyIncomingTransfer(transfer, {
              skipOsNotification,
              coalesceChime: true,
            });
          }
        }
      }
    };

    const scheduleFlushLanTransfers = () => {
      if (flushTimer === null) {
        flushTimer = setTimeout(flushPendingLanTransfers, 100);
      }
    };

    const handlePageHide = () => {
      flushPendingLanTransfers();
      flushPcLocalHistoryStore();
    };
    window.addEventListener('pagehide', handlePageHide);

    const unsubscribe = subscribeLan((rawItem: any) => {
      if (!rawItem || typeof rawItem !== 'object') return;
      const rawTransferId = safeDecodeUriValue(
        pickFirstString(rawItem.transferId, rawItem.messageId, rawItem.id)
      );
      const transferId = rawTransferId || generateTransferDocId();

      const decodedFileName = safeDecodeUriValue(
        pickFirstString(rawItem.fileName, rawItem.filename, rawItem.name)
      );
      const baseFileName = sanitizeFileName(decodedFileName || 'Untitled file');
      const decodedMimeType = safeDecodeUriValue(
        pickFirstString(rawItem.mimeType, rawItem.fileType, rawItem.contentType)
      );

      let fileExt = extractSafeExtension(baseFileName);
      const cleanMimeType = inferMimeTypeFromFile(baseFileName, decodedMimeType);
      if (!fileExt || fileExt === 'bin') {
        const extFromMime = inferExtensionFromMimeType(cleanMimeType);
        if (extFromMime) {
          fileExt = extFromMime;
        }
      }
      const cleanFileName =
        !extractSafeExtension(baseFileName) && fileExt && fileExt !== 'bin'
          ? `${baseFileName}.${fileExt}`
          : baseFileName;
      const finalFileExt = fileExt || 'bin';

      const rawSizeValue = rawItem.fileSize ?? rawItem.size;
      const parsedSize =
        typeof rawSizeValue === 'number'
          ? rawSizeValue
          : typeof rawSizeValue === 'string'
            ? Number(rawSizeValue)
            : 0;
      const fileSize = Number.isFinite(parsedSize) && parsedSize >= 0 ? parsedSize : 0;

      const cleanFileUrl =
        typeof rawItem.fileUrl === 'string' &&
        /^(https?:\/\/|file:\/\/)/i.test(rawItem.fileUrl.trim())
          ? rawItem.fileUrl.trim()
          : undefined;

      const decodedAction = safeDecodeUriValue(
        pickFirstString(rawItem.taskTag, rawItem.action)
      ).toLowerCase();
      const taskTag =
        decodedAction === 'print'
          ? 'Print'
          : decodedAction === 'email'
            ? 'Email'
            : 'Save';

      const decodedNote = safeDecodeUriValue(rawItem.note);
      const isUrgentFlag =
        rawItem.urgent === true ||
        (typeof rawItem.urgent === 'string' && rawItem.urgent.trim().toLowerCase() === 'true');
      const noteWithUrgent = isUrgentFlag
        ? decodedNote
          ? /\burgent\b/i.test(decodedNote)
            ? decodedNote
            : `URGENT · ${decodedNote}`
          : 'URGENT'
        : decodedNote;
      const note = sanitizeNote(noteWithUrgent);

      const lanIdentity = resolveIncomingLanIdentity(rawItem, {
        trustedDesktopBridge: Boolean(window.siteDropDesktop?.isDesktopApp),
      });
      const decodedSenderName = safeDecodeUriValue(
        pickFirstString(rawItem.senderName, rawItem.staffName)
      );
      const decodedSenderRole = safeDecodeUriValue(
        pickFirstString(rawItem.senderRole, rawItem.staffRole)
      );
      const decodedTargetPc = safeDecodeUriValue(
        pickFirstString(rawItem.targetPc, rawItem.pcName)
      );

      const cleanSavedPath =
        typeof rawItem.savedPath === 'string' && rawItem.savedPath.trim()
          ? rawItem.savedPath.trim()
          : undefined;

      const nowTs = Timestamp.now();

      // Pre-populate verified senderUid if the mobile receipt already arrived via real-time listener
      const preVerifiedOwner = receiptTrackerRef.current.getVerifiedOwner(transferId);
      const initialResolvedUid = preserveVerifiedSenderUid(
        preVerifiedOwner,
        lanIdentity.senderUid
      );

      const resolvedTargetPc =
        sanitizeTargetPc(decodedTargetPc, myPcRef.current) || myPcRef.current;
      const resolvedTargetPcId =
        resolveStableDestinationPcId(
          resolvedTargetPc,
          officePcsRef.current,
          resolvedTargetPc.trim().toLowerCase() === myPcRef.current.trim().toLowerCase()
            ? stableDestinationPcIdRef.current
            : undefined
        ) || undefined;
      const resolvedConversationId =
        initialResolvedUid && resolvedTargetPcId
          ? buildCanonicalConversationId(initialResolvedUid, resolvedTargetPcId) || undefined
          : undefined;

      // Store ONLY lightweight metadata — file is already saved once on disk at savedPath by Desktop app.
      // Newly received unverified LAN files enter temporary `'pending'` verification state (NOT legacy archive).
      const transfer: FileTransfer = {
        id: transferId,
        officeId: SHARED_OFFICE_ID,
        senderUid: initialResolvedUid,
        identityVerificationState: initialResolvedUid ? 'verified' : 'pending',
        senderRole: sanitizeSenderRole(decodedSenderRole || 'Office Staff'),
        senderName: sanitizeSenderName(decodedSenderName),
        fileName: cleanFileName,
        fileExt: finalFileExt,
        mimeType: cleanMimeType,
        fileSize,
        chunkCount: 0,
        fileUrl: cleanFileUrl,
        savedPath: cleanSavedPath,
        savedLocally: true,
        isLanDirect: true,
        taskTag,
        note,
        status: 'pending',
        targetPc: resolvedTargetPc,
        targetPcId: resolvedTargetPcId,
        conversationId: resolvedConversationId,
        transferMode: 'wifi',
        pcReply: '',
        forwarded:
          rawItem.forwarded === true ||
          (typeof rawItem.forwarded === 'string' && rawItem.forwarded.trim().toLowerCase() === 'true')
            ? true
            : undefined,
        createdAt: nowTs,
        updatedAt: nowTs,
      };

      // Electron desktop main process emits native Windows LAN alerts; avoid duplicate OS toasts
      // while preserving in-app chimes, urgent alerts, and sound settings.
      const skipOsNotification =
        Boolean(window.siteDropDesktop?.isDesktopApp) && rawItem.nativeNotified !== false;

      pendingBatch.push({ transfer, skipOsNotification });
      scheduleFlushLanTransfers();

      // Cross-check or complete sender identity via TLS-protected Firestore sentReceipts/{transferId}
      // where Security Rules enforce senderUid == request.auth.uid.
      // Uses structured fetchVerifiedSentReceiptStatus with safe finally cleanup.
      if (lanIdentity.needsReceiptVerification && !preVerifiedOwner && isFirebaseAuthedRef.current) {
        const tracker = receiptTrackerRef.current;
        const attemptToken = tracker.markInFlight(transferId);
        if (attemptToken !== null) {
          void (async () => {
            try {
              const outcome = await fetchVerifiedSentReceiptStatus(transferId);
              if (cancelled) return;
              const recorded = tracker.recordLookupOutcome(
                transferId,
                outcome,
                Date.now(),
                attemptToken
              );
              if (recorded.verifiedUid) {
                applyVerifiedReceiptOwners(new Map([[transferId, recorded.verifiedUid]]));
              } else {
                // Schedule bounded exponential backoff retry via reconciliation effect
                setReconcileTick((t) => t + 1);
              }
            } catch {
              if (!cancelled) {
                tracker.recordLookupOutcome(
                  transferId,
                  { status: 'error', errorCode: 'unknown' },
                  Date.now(),
                  attemptToken
                );
                setReconcileTick((t) => t + 1);
              }
            } finally {
              tracker.clearInFlight(transferId, attemptToken);
            }
          })();
        }
      }
    });

    return () => {
      cancelled = true;
      for (const timer of receiptRetryTimers) {
        clearTimeout(timer);
      }
      receiptRetryTimers.clear();
      window.removeEventListener('pagehide', handlePageHide);
      flushPendingLanTransfers();
      if (typeof unsubscribe === 'function') {
        unsubscribe();
      }
    };
  }, [recordSavedTransferPath, applyVerifiedReceiptOwners]);

  // Subscribe to incoming PC-to-PC Fast LAN messages (files, text, voice notes) from SiteDrop Desktop
  useEffect(() => {
    const subscribeLanPc = window.siteDropDesktop?.onLanPcMessageReceived;
    if (typeof subscribeLanPc !== 'function') return;

    const safeDecodeUriValue = (raw: unknown): string => {
      if (typeof raw !== 'string') return '';
      let current = raw.trim();
      if (!current) return '';
      for (let pass = 0; pass < 2; pass++) {
        if (!current.includes('%')) break;
        try {
          const decoded = decodeURIComponent(current);
          if (decoded === current) break;
          current = decoded;
        } catch {
          break;
        }
      }
      return current.trim();
    };

    const canonicalizePcName = (rawName: string, fallback: string): string => {
      const cleaned = sanitizeOfficePcName(rawName);
      if (!cleaned) return fallback;
      const lower = cleaned.toLowerCase();
      const matched = officePcsRef.current.find(
        (pc) => pc.name.trim().toLowerCase() === lower
      );
      return matched ? matched.name : cleaned;
    };

    let pendingPcBatch: Array<{
      message: PcDirectMessage;
      skipOsNotification: boolean;
      shouldAlert: boolean;
    }> = [];
    let pcFlushTimer: ReturnType<typeof setTimeout> | null = null;

    const flushPendingLanPcMessages = () => {
      if (pcFlushTimer !== null) {
        clearTimeout(pcFlushTimer);
        pcFlushTimer = null;
      }
      if (pendingPcBatch.length === 0) return;
      const batch = pendingPcBatch;
      pendingPcBatch = [];

      const messagesOnly = batch.map((entry) => entry.message);
      const addedSavedIds: string[] = [];
      const addedSavedPaths: Array<[string, string]> = [];

      for (const msg of messagesOnly) {
        if (msg.savedPath) {
          if (!savedIdsRef.current.has(msg.id)) {
            savedIdsRef.current.add(msg.id);
            addedSavedIds.push(msg.id);
          }
          addedSavedPaths.push([msg.id, msg.savedPath]);
        }
      }

      if (addedSavedIds.length > 0) {
        setSavedTransferIds((prev) => {
          const next = new Set(prev);
          for (const id of addedSavedIds) next.add(id);
          persistSavedIds(next);
          return next;
        });
      }

      if (addedSavedPaths.length > 0) {
        setSavedTransferPaths((prev) => {
          let changed = false;
          const next = { ...prev };
          for (const [id, path] of addedSavedPaths) {
            if (next[id] !== path) {
              next[id] = path;
              changed = true;
            }
          }
          if (!changed) return prev;
          persistSavedPaths(next);
          return next;
        });
      }

      setLocalHistoryPcMessages(upsertPcDirectHistoryMessagesBatch(messagesOnly));
      setWifiPcMessages((prev) => {
        const incomingIds = new Set(messagesOnly.map((m) => m.id));
        const kept = prev.filter((existing) => !incomingIds.has(existing.id));
        return [...kept, ...messagesOnly];
      });

      if (alertsEnabledRef.current) {
        for (const { message, skipOsNotification, shouldAlert } of batch) {
          if (shouldAlert && !alertedIdsRef.current.has(message.id)) {
            alertedIdsRef.current.add(message.id);
            notifyIncomingPcMessage(message, {
              skipOsNotification,
              coalesceChime: true,
            });
          }
        }
      }
    };

    const scheduleFlushLanPcMessages = () => {
      if (pcFlushTimer === null) {
        pcFlushTimer = setTimeout(flushPendingLanPcMessages, 100);
      }
    };

    const handlePageHide = () => {
      flushPendingLanPcMessages();
      flushPcLocalHistoryStore();
    };
    window.addEventListener('pagehide', handlePageHide);

    const unsubscribe = subscribeLanPc((rawItem) => {
      if (!rawItem || typeof rawItem !== 'object') return;

      const rawId = safeDecodeUriValue(rawItem.messageId);
      const messageId = rawId || generateTransferDocId();

      const fromPc = canonicalizePcName(safeDecodeUriValue(rawItem.fromPc), 'Office PC');
      const toPc = canonicalizePcName(safeDecodeUriValue(rawItem.toPc), myPcRef.current);
      const pairKey = buildPcPairKey(fromPc, toPc);

      const note = sanitizeNote(safeDecodeUriValue(rawItem.note));
      const cleanSavedPath =
        typeof rawItem.savedPath === 'string' && rawItem.savedPath.trim()
          ? rawItem.savedPath.trim()
          : undefined;
      const cleanFileUrl =
        typeof rawItem.fileUrl === 'string' &&
        /^(https?:\/\/|file:\/\/)/i.test(rawItem.fileUrl.trim())
          ? rawItem.fileUrl.trim()
          : undefined;

      const voiceNoteData =
        typeof rawItem.voiceNoteData === 'string' && rawItem.voiceNoteData.trim().length > 0
          ? rawItem.voiceNoteData.trim()
          : undefined;
      const voiceNoteMimeType =
        typeof rawItem.voiceNoteMimeType === 'string' && rawItem.voiceNoteMimeType.trim().length > 0
          ? rawItem.voiceNoteMimeType.trim()
          : undefined;
      const voiceNoteDurationSec =
        typeof rawItem.voiceNoteDurationSec === 'number' &&
        Number.isFinite(rawItem.voiceNoteDurationSec) &&
        rawItem.voiceNoteDurationSec >= 0
          ? rawItem.voiceNoteDurationSec
          : undefined;

      const decodedFileName = safeDecodeUriValue(rawItem.fileName);
      const decodedMimeType = safeDecodeUriValue(rawItem.mimeType);
      const parsedSize =
        typeof rawItem.fileSize === 'number'
          ? rawItem.fileSize
          : typeof rawItem.fileSize === 'string'
            ? Number(rawItem.fileSize)
            : 0;
      const rawFileSize = Number.isFinite(parsedSize) && parsedSize >= 0 ? parsedSize : 0;

      const isVoice = Boolean(voiceNoteData);
      const isText =
        !isVoice &&
        !cleanSavedPath &&
        !cleanFileUrl &&
        (!decodedFileName ||
          decodedFileName === 'PC_Message.txt' ||
          decodedFileName === 'Quick Message.txt');

      let cleanFileName: string;
      let finalFileExt: string;
      let cleanMimeType: string;
      let fileSize: number;

      if (isVoice) {
        cleanFileName = sanitizeFileName(decodedFileName || 'voice_note.webm');
        finalFileExt = extractSafeExtension(cleanFileName) || 'webm';
        cleanMimeType = voiceNoteMimeType || 'audio/webm';
        fileSize = rawFileSize;
      } else if (isText) {
        cleanFileName = 'PC_Message.txt';
        finalFileExt = 'txt';
        cleanMimeType = 'text/plain';
        fileSize = 0;
      } else {
        const baseFileName = sanitizeFileName(decodedFileName || 'Untitled file');
        let fileExt = extractSafeExtension(baseFileName);
        cleanMimeType = inferMimeTypeFromFile(baseFileName, decodedMimeType);
        if (!fileExt || fileExt === 'bin') {
          const extFromMime = inferExtensionFromMimeType(cleanMimeType);
          if (extFromMime) fileExt = extFromMime;
        }
        cleanFileName =
          !extractSafeExtension(baseFileName) && fileExt && fileExt !== 'bin'
            ? `${baseFileName}.${fileExt}`
            : baseFileName;
        finalFileExt = fileExt || 'bin';
        fileSize = rawFileSize;
      }

      const nowTs = Timestamp.now();
      const message: PcDirectMessage = {
        id: messageId,
        officeId: SHARED_OFFICE_ID,
        senderUid: sanitizeUid(safeDecodeUriValue((rawItem as { senderUid?: unknown }).senderUid)) || undefined,
        pairKey,
        fromPc,
        toPc,
        fileName: cleanFileName,
        fileExt: finalFileExt,
        mimeType: cleanMimeType,
        fileSize,
        fileUrl: cleanFileUrl,
        savedPath: cleanSavedPath,
        note,
        transferMode: 'wifi',
        voiceNoteData,
        voiceNoteMimeType,
        voiceNoteDurationSec,
        forwarded:
          rawItem.forwarded === true ||
          String((rawItem as { forwarded?: unknown }).forwarded ?? '')
            .trim()
            .toLowerCase() === 'true'
            ? true
            : undefined,
        createdAt: nowTs,
        updatedAt: nowTs,
      };

      const isForThisPc = toPc.trim().toLowerCase() === myPcRef.current.trim().toLowerCase();
      const isFromAnotherPc = fromPc.trim().toLowerCase() !== myPcRef.current.trim().toLowerCase();
      const skipOsNotification =
        Boolean(window.siteDropDesktop?.isDesktopApp) &&
        (rawItem as { nativeNotified?: boolean }).nativeNotified !== false;

      pendingPcBatch.push({
        message,
        skipOsNotification,
        shouldAlert: isForThisPc && isFromAnotherPc,
      });
      scheduleFlushLanPcMessages();
    });

    return () => {
      window.removeEventListener('pagehide', handlePageHide);
      flushPendingLanPcMessages();
      if (typeof unsubscribe === 'function') {
        unsubscribe();
      }
    };
  }, [recordSavedTransferPath]);

  // Unlock Web Audio context on first interaction & keep Notification permission in sync
  useEffect(() => {
    const syncPermission = () => {
      const latest = getDesktopNotificationPermission();
      setNotificationPermission(latest);
      if (latest !== 'denied') setBlockedHintDismissed(false);
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') syncPermission();
    };
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', syncPermission);

    if (!alertsEnabled) {
      return () => {
        document.removeEventListener('visibilitychange', handleVisibility);
        window.removeEventListener('focus', syncPermission);
      };
    }

    if (getDesktopNotificationPermission() === 'default') {
      void requestDesktopNotificationPermission().then((result) => {
        setNotificationPermission(result);
        if (result === 'denied') {
          setBlockedHintDismissed(false);
        }
      });
    }

    const unlock = () => unlockAlertAudio();
    window.addEventListener('pointerdown', unlock, { passive: true, once: true });
    window.addEventListener('keydown', unlock, { passive: true, once: true });
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', syncPermission);
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
  }, [alertsEnabled]);

  // Auto-save Staff incoming file into SiteDrop/<Name> - <Department>/
  // For Cloud transfers addressed to this PC, implements 100% Receive -> Save Locally -> Auto-Delete Relay.
  const processTransferSaveAndRelay = useCallback(async (transfer: FileTransfer) => {
    // Strict Single-Copy Rule: Fast LAN files are ALREADY saved once on disk at transfer.savedPath
    if (transfer.isLanDirect || transfer.savedPath) return;
    if (!matchesOfficePc(transfer, myPcRef.current, stableDestinationPcIdRef.current, officePcsRef.current)) return;
    if (pendingDeletedTransferIdsRef.current.has(transfer.id)) return;

    const isCloudRelay = transfer.transferMode === 'cloud';
    const isTextOrVoice = isTextOnlyTransfer(transfer) || isVoiceOnlyTransfer(transfer);
    const hasSupabaseFile = Boolean(extractSupabaseStoragePathFromUrl(transfer.fileUrl));
    const hasExternalFile =
      !isTextOrVoice &&
      (hasSupabaseFile ||
        Boolean(transfer.fileUrl) ||
        Boolean(transfer.storagePath) ||
        transfer.chunkCount > 0);

    // Cloud Text / Voice message with no external file:
    // Save immediately to PC localStorage history, then auto-delete from Firestore relay.
    if (isCloudRelay && !hasExternalFile) {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      if (relayInFlightTransferIdsRef.current.has(transfer.id)) return;
      relayInFlightTransferIdsRef.current.add(transfer.id);
      try {
        // Durable local save confirmation BEFORE deleting Cloud relay
        setLocalHistoryTransfers(upsertPcHistoryTransfer(transfer, { immediate: true }));
        await relayDeleteDeliveredTransfer(transfer);
        setCloudTransfers((prev) => prev.filter((item) => item.id !== transfer.id));
      } catch (err) {
        console.warn('[SiteDrop Relay] Deferred Firestore cleanup for text/voice transfer:', err);
      } finally {
        relayInFlightTransferIdsRef.current.delete(transfer.id);
      }
      return;
    }

    // If this Cloud file was ALREADY saved locally on an earlier run (e.g. app closed right before
    // Firestore delete completed), skip re-writing to disk and only finish relay cleanup.
    if (isCloudRelay) {
      const existingLocal = localHistoryTransfersRef.current.find((t) => t.id === transfer.id);
      if (existingLocal?.savedLocally && (existingLocal.savedPath || savedIdsRef.current.has(transfer.id))) {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
        if (relayInFlightTransferIdsRef.current.has(transfer.id)) return;
        relayInFlightTransferIdsRef.current.add(transfer.id);
        try {
          await relayDeleteDeliveredTransfer(transfer);
          setCloudTransfers((prev) => prev.filter((item) => item.id !== transfer.id));
        } catch (err) {
          console.warn('[SiteDrop Relay] Retry Firestore/Supabase cleanup failed:', err);
        } finally {
          relayInFlightTransferIdsRef.current.delete(transfer.id);
        }
        return;
      }
    }

    // External file transfer (Cloud or Direct Wi-Fi): requires Auto-Save active before saving (and before Cloud relay delete)
    const target = autoSaveTargetRef.current;
    if (!target) return;
    if (isTextOrVoice) return;
    if (!isCloudRelay && savedIdsRef.current.has(transfer.id)) return;
    if (autoSaveInFlightIdsRef.current.has(transfer.id)) return;
    if (relayInFlightTransferIdsRef.current.has(transfer.id)) return;

    autoSaveInFlightIdsRef.current.add(transfer.id);
    if (isCloudRelay) {
      relayInFlightTransferIdsRef.current.add(transfer.id);
    }

    try {
      let savedOk = false;
      let savedPath: string | undefined;
      let savedFileUrl: string | undefined;

      if (target.mode === 'desktop') {
        if (transfer.transferMode === 'cloud' && transfer.fileUrl) {
          // Step (a): Download & save Cloud file directly to disk via window.siteDropDesktop.saveFile(...)
          const res = await saveTransferToDesktopDisk(transfer);
          savedOk = res?.ok === true;
          savedPath = extractSavedPathFromResult(res);
          savedFileUrl = extractSavedFileUrlFromResult(res);
        } else {
          // Direct Wi-Fi local blob (or legacy chunked Cloud file)
          let blob: Blob;
          try {
            blob = await downloadTransferBlob(transfer);
          } catch (firstErr) {
            if (transfer.transferMode === 'cloud' && !transfer.fileUrl && transfer.chunkCount > 0) {
              await new Promise((resolve) => setTimeout(resolve, 2_000));
              blob = await downloadTransferBlob(transfer);
            } else {
              throw firstErr;
            }
          }
          if (!autoSaveTargetRef.current) return;
          const res = await saveTransferToDesktopDisk(transfer, blob);
          savedOk = res?.ok === true;
          savedPath = extractSavedPathFromResult(res);
          savedFileUrl = extractSavedFileUrlFromResult(res);
        }
      } else {
        // Browser File System Access API fallback (Chrome / Edge)
        let blob: Blob;
        try {
          blob = await downloadTransferBlob(transfer);
        } catch (firstErr) {
          if (transfer.transferMode === 'cloud' && !transfer.fileUrl && transfer.chunkCount > 0) {
            await new Promise((resolve) => setTimeout(resolve, 2_000));
            blob = await downloadTransferBlob(transfer);
          } else {
            throw firstErr;
          }
        }

        const latestTarget = autoSaveTargetRef.current;
        if (!latestTarget || latestTarget.mode !== 'browser') return;

        savedPath = await saveTransferBlobToFolder(latestTarget, transfer, blob);
        savedOk = true;
      }

      // Step (d): If Auto-Save did NOT confirm ok === true, keep queued safely in Firestore/Supabase
      if (!savedOk) return;

      savedIdsRef.current.add(transfer.id);
      setSavedTransferIds((prev) => {
        if (prev.has(transfer.id)) return prev;
        const next = new Set(prev);
        next.add(transfer.id);
        persistSavedIds(next);
        return next;
      });
      if (savedPath) {
        recordSavedTransferPath(transfer.id, savedPath);
      }

      // Step (b): Persist message durably into PC's localStorage chat history BEFORE deleting Cloud relay
      const persistedTransfer: FileTransfer = isCloudRelay
        ? {
            ...transfer,
            savedPath,
            savedLocally: true,
            fileUrl: savedFileUrl,
            storagePath: undefined,
          }
        : {
            ...transfer,
            savedPath,
            savedLocally: true,
          };
      setLocalHistoryTransfers(
        upsertPcHistoryTransfer(persistedTransfer, { immediate: isCloudRelay })
      );

      // Step (c): ONLY AFTER disk save succeeded and localStorage persisted, delete from Firestore & Supabase
      if (isCloudRelay && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
        try {
          await relayDeleteDeliveredTransfer(transfer);
          setCloudTransfers((prev) => prev.filter((item) => item.id !== transfer.id));
        } catch (relayErr) {
          console.warn('[SiteDrop Relay] Saved locally; cloud cleanup will retry:', relayErr);
        }
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'NotAllowedError') {
        setAutoSaveTarget(null);
        setAutoSaveError('Folder write permission ended. Click "Auto-Save" to re-enable.');
      }
    } finally {
      autoSaveInFlightIdsRef.current.delete(transfer.id);
      relayInFlightTransferIdsRef.current.delete(transfer.id);
    }
  }, [recordSavedTransferPath]);

  // Auto-save incoming PC-to-PC file into SiteDrop/<SenderPCName> PC/
  // For Cloud PC-to-PC messages addressed to this PC, implements Receive -> Save Locally -> Auto-Delete Relay.
  const processPcMessageSaveAndRelay = useCallback(async (message: PcDirectMessage) => {
    // Fast LAN PC-to-PC files are already saved once on disk by SiteDrop Desktop at message.savedPath
    if (message.savedPath) return;
    if (message.toPc.trim().toLowerCase() !== myPcRef.current.trim().toLowerCase()) return;
    if (pendingDeletedPcMsgIdsRef.current.has(message.id)) return;

    const isCloudRelay = message.transferMode === 'cloud';
    const isTextOrVoice = isPcTextOnlyMessage(message) || isPcVoiceOnlyMessage(message);
    const hasExternalFile =
      !isTextOrVoice && (Boolean(message.fileUrl) || Boolean(message.storagePath));

    // Cloud PC-to-PC text/voice message with no external file: save locally then auto-delete from Firestore
    if (isCloudRelay && !hasExternalFile) {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      if (relayInFlightPcMsgIdsRef.current.has(message.id)) return;
      relayInFlightPcMsgIdsRef.current.add(message.id);
      try {
        // Durable local save confirmation BEFORE deleting Cloud relay
        setLocalHistoryPcMessages(upsertPcDirectHistoryMessage(message, { immediate: true }));
        await relayDeleteDeliveredPcMessage(message);
        setCloudPcMessages((prev) => prev.filter((m) => m.id !== message.id));
      } catch (err) {
        console.warn('[SiteDrop Relay] Deferred Firestore cleanup for PC message:', err);
      } finally {
        relayInFlightPcMsgIdsRef.current.delete(message.id);
      }
      return;
    }

    if (isCloudRelay) {
      const existingLocal = localHistoryPcMessagesRef.current.find((m) => m.id === message.id);
      if (existingLocal && (existingLocal.savedPath || savedIdsRef.current.has(message.id))) {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
        if (relayInFlightPcMsgIdsRef.current.has(message.id)) return;
        relayInFlightPcMsgIdsRef.current.add(message.id);
        try {
          await relayDeleteDeliveredPcMessage(message);
          setCloudPcMessages((prev) => prev.filter((m) => m.id !== message.id));
        } catch (err) {
          console.warn('[SiteDrop Relay] Retry PC message cleanup failed:', err);
        } finally {
          relayInFlightPcMsgIdsRef.current.delete(message.id);
        }
        return;
      }
    }

    const target = autoSaveTargetRef.current;
    if (!target) return;
    if (isTextOrVoice) return;
    if (!isCloudRelay && savedIdsRef.current.has(message.id)) return;
    if (autoSaveInFlightIdsRef.current.has(message.id)) return;
    if (relayInFlightPcMsgIdsRef.current.has(message.id)) return;

    autoSaveInFlightIdsRef.current.add(message.id);
    if (isCloudRelay) {
      relayInFlightPcMsgIdsRef.current.add(message.id);
    }

    try {
      const adapted = pcMessageToTransferAdapter(message);
      let savedOk = false;
      let savedPath: string | undefined;
      let savedFileUrl: string | undefined;

      if (target.mode === 'desktop') {
        if (message.transferMode === 'cloud' && message.fileUrl) {
          const res = await saveTransferToDesktopDisk(adapted);
          savedOk = res?.ok === true;
          savedPath = extractSavedPathFromResult(res);
          savedFileUrl = extractSavedFileUrlFromResult(res);
        } else {
          const blob = await downloadPcMessageBlob(message);
          if (!autoSaveTargetRef.current) return;
          const res = await saveTransferToDesktopDisk(adapted, blob);
          savedOk = res?.ok === true;
          savedPath = extractSavedPathFromResult(res);
          savedFileUrl = extractSavedFileUrlFromResult(res);
        }
      } else {
        const blob = await downloadPcMessageBlob(message);
        const latestTarget = autoSaveTargetRef.current;
        if (!latestTarget || latestTarget.mode !== 'browser') return;

        savedPath = await saveTransferBlobToFolder(latestTarget, adapted, blob);
        savedOk = true;
      }

      if (!savedOk) return;

      savedIdsRef.current.add(message.id);
      setSavedTransferIds((prev) => {
        if (prev.has(message.id)) return prev;
        const next = new Set(prev);
        next.add(message.id);
        persistSavedIds(next);
        return next;
      });
      if (savedPath) {
        recordSavedTransferPath(message.id, savedPath);
      }

      const persistedMsg: PcDirectMessage = isCloudRelay
        ? {
            ...message,
            savedPath,
            fileUrl: savedFileUrl,
            storagePath: undefined,
          }
        : {
            ...message,
            savedPath,
          };
      setLocalHistoryPcMessages(
        upsertPcDirectHistoryMessage(persistedMsg, { immediate: isCloudRelay })
      );

      if (isCloudRelay && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
        try {
          await relayDeleteDeliveredPcMessage(message);
          setCloudPcMessages((prev) => prev.filter((m) => m.id !== message.id));
        } catch (relayErr) {
          console.warn('[SiteDrop Relay] Saved PC file locally; cloud cleanup will retry:', relayErr);
        }
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'NotAllowedError') {
        setAutoSaveTarget(null);
        setAutoSaveError('Folder write permission ended. Click "Auto-Save" to re-enable.');
      }
    } finally {
      autoSaveInFlightIdsRef.current.delete(message.id);
      relayInFlightPcMsgIdsRef.current.delete(message.id);
    }
  }, [recordSavedTransferPath]);

  // Ensure the shared office document exists (only when Firebase Auth is live)
  useEffect(() => {
    if (!isFirebaseAuthed) return;
    void ensureSharedOffice().catch(() => {
      // Offline or transient failure — will sync when online
    });
  }, [isFirebaseAuthed]);

  // Load locally saved Direct Wi-Fi Staff files & PC-to-PC files from IndexedDB
  useEffect(() => {
    let cancelled = false;
    void loadLocalWifiTransfers().then((items) => {
      if (!cancelled) setWifiTransfers(items);
    });
    void loadLocalPcWifiMessages().then((items) => {
      if (!cancelled) setWifiPcMessages(items);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Subscribe to PC -> Mobile returns, live online Office PCs, and Staff profile photos
  useEffect(() => {
    if (!isFirebaseAuthed) return;
    const unsubReturns = subscribeOfficeReturns((items) => {
      officeReturnsCountRef.current = items.length;
      const pending = pendingDeletedReturnIdsRef.current;
      setOfficeReturns(pending.size > 0 ? items.filter((r) => !pending.has(r.id)) : items);
    });
    const unsubPeers = subscribeOnlineOfficePeers((peers) => {
      setOnlinePeers(peers);
    });
    const unsubStaffProfiles = subscribeStaffDirectory((profiles, avatarsByUid) => {
      setStaffProfiles(profiles);
      setStaffAvatars(avatarsByUid);
    });
    const unsubSentReceipts = subscribeRecentOfficeSentReceipts((ownerByTransferId) => {
      applyVerifiedReceiptOwners(ownerByTransferId);
    });
    return () => {
      unsubReturns();
      unsubPeers();
      unsubStaffProfiles();
      unsubSentReceipts();
    };
  }, [isFirebaseAuthed, applyVerifiedReceiptOwners]);

  // Reset receipt verification backoff and retry immediately on reconnect or app resume
  useEffect(() => {
    if (!isFirebaseAuthed) return;
    const triggerReconnectReconcile = () => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      receiptTrackerRef.current.resetBackoffForReconnect();
      setReconcileTick((t) => t + 1);
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        triggerReconnectReconcile();
      }
    };
    window.addEventListener('online', triggerReconnectReconcile);
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', triggerReconnectReconcile);
    return () => {
      window.removeEventListener('online', triggerReconnectReconcile);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', triggerReconnectReconcile);
    };
  }, [isFirebaseAuthed]);

  // Publish live online presence heartbeat every 15s & listen for Direct Wi-Fi P2P transfers (Staff + PC-to-PC)
  useEffect(() => {
    if (!isFirebaseAuthed) return;
    const presence = startOfficePresenceHeartbeat(mySessionId, myPc, ensureSharedOffice);
    presenceControllerRef.current = presence;

    const stopReceiver = startWebRtcReceiver({
      sessionId: mySessionId,
      onFileReceived: (rawTransfer) => {
        const verifiedOwner = receiptTrackerRef.current.getVerifiedOwner(rawTransfer.id);
        const resolvedUid = preserveVerifiedSenderUid(verifiedOwner, rawTransfer.senderUid);
        const transfer: FileTransfer = {
          ...rawTransfer,
          senderUid: resolvedUid,
          identityVerificationState: resolvedUid ? 'verified' : 'pending',
        };
        setLocalHistoryTransfers(upsertPcHistoryTransfer(transfer));
        setWifiTransfers((prev) => {
          const withoutDup = prev.filter((item) => item.id !== transfer.id);
          return [transfer, ...withoutDup];
        });
        if (
          alertsEnabledRef.current &&
          matchesOfficePc(transfer, myPcRef.current) &&
          !alertedIdsRef.current.has(transfer.id)
        ) {
          alertedIdsRef.current.add(transfer.id);
          notifyIncomingTransfer(transfer);
        }
        void processTransferSaveAndRelay(transfer);
      },
      onPcMessageReceived: (message) => {
        setLocalHistoryPcMessages(upsertPcDirectHistoryMessage(message));
        setWifiPcMessages((prev) => {
          const withoutDup = prev.filter((item) => item.id !== message.id);
          return [...withoutDup, message];
        });
        if (
          alertsEnabledRef.current &&
          message.toPc === myPcRef.current &&
          message.fromPc !== myPcRef.current &&
          !alertedIdsRef.current.has(message.id)
        ) {
          alertedIdsRef.current.add(message.id);
          notifyIncomingPcMessage(message);
        }
        void processPcMessageSaveAndRelay(message);
      },
    });

    const handlePageHide = () => {
      presence.stop();
    };
    window.addEventListener('pagehide', handlePageHide);

    return () => {
      window.removeEventListener('pagehide', handlePageHide);
      presenceControllerRef.current = null;
      presence.stop();
      stopReceiver();
    };
    // myPc updates are pushed via presenceControllerRef without restarting WebRTC receiver
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isFirebaseAuthed, mySessionId, processTransferSaveAndRelay, processPcMessageSaveAndRelay]);

  // Subscribe to Staff -> Office PC Cloud transfers
  useEffect(() => {
    if (!isFirebaseAuthed) {
      setTransfersLoading(false);
      return;
    }

    const offlineFallbackTimer = window.setTimeout(() => {
      setTransfersLoading(false);
    }, 2_000);

    const subscriptionStartedAtMs = Date.now();
    const transfersPath = `offices/${SHARED_OFFICE_ID}/transfers`;
    const transfersQuery = query(
      collection(db, 'offices', SHARED_OFFICE_ID, 'transfers'),
      orderBy('createdAt', 'desc'),
      limit(100)
    );

    const unsubscribe = onSnapshot(
      transfersQuery,
      (snapshot) => {
        window.clearTimeout(offlineFallbackTimer);
        const list: FileTransfer[] = snapshot.docs.map((docSnap) => {
          const data = docSnap.data();
          return {
            id: docSnap.id,
            officeId: String(data.officeId || SHARED_OFFICE_ID),
            senderUid: sanitizeUid(data.senderUid) || undefined,
            senderRole: sanitizeSenderRole(data.senderRole),
            senderName: String(data.senderName || ''),
            senderAvatar: sanitizeSenderAvatar(data.senderAvatar),
            visibility: data.visibility === 'private' ? 'private' : undefined,
            fileName: String(data.fileName || 'Untitled file'),
            fileExt: String(data.fileExt || 'bin'),
            mimeType: String(data.mimeType || 'application/octet-stream'),
            fileSize: typeof data.fileSize === 'number' ? data.fileSize : 0,
            chunkCount: typeof data.chunkCount === 'number' ? data.chunkCount : 0,
            fileUrl: isValidStorageFileUrl(data.fileUrl) ? data.fileUrl : undefined,
            storagePath: sanitizeStoragePath(data.storagePath),
            storageAccess: data.storageAccess === 'private' ? 'private' : undefined,
            taskTag:
              data.taskTag === 'Print' || data.taskTag === 'Email'
                ? data.taskTag
                : 'Save',
            note: String(data.note || ''),
            status: data.status === 'done' ? 'done' : 'pending',
            targetPc: sanitizeTargetPc(data.targetPc),
            transferMode: sanitizeTransferMode(data.transferMode),
            senderDeviceId:
              typeof data.senderDeviceId === 'string' ? data.senderDeviceId : undefined,
            voiceNoteData:
              typeof data.voiceNoteData === 'string' && data.voiceNoteData.length > 0
                ? data.voiceNoteData
                : undefined,
            voiceNoteMimeType:
              typeof data.voiceNoteMimeType === 'string' && data.voiceNoteMimeType.length > 0
                ? data.voiceNoteMimeType
                : undefined,
            voiceNoteDurationSec:
              typeof data.voiceNoteDurationSec === 'number'
                ? data.voiceNoteDurationSec
                : undefined,
            pcReply: typeof data.pcReply === 'string' ? data.pcReply : '',
            forwarded: data.forwarded === true ? true : undefined,
            createdAt: data.createdAt ?? null,
            updatedAt: data.updatedAt ?? null,
          };
        });

        if (!hasLoadedCloudSnapshotRef.current) {
          knownCloudIdsRef.current = new Set(list.map((item) => item.id));
          hasLoadedCloudSnapshotRef.current = true;
        } else {
          const byId = new Map(list.map((item) => [item.id, item]));
          for (const change of snapshot.docChanges()) {
            if (change.type !== 'added') continue;
            const id = change.doc.id;
            if (knownCloudIdsRef.current.has(id)) continue;
            knownCloudIdsRef.current.add(id);

            const addedItem = byId.get(id);
            if (!addedItem) continue;
            // Skip historical messages that may slide into the limit(100) window after a deletion
            const createdAtMs = addedItem.createdAt ? addedItem.createdAt.toMillis() : null;
            if (createdAtMs !== null && createdAtMs < subscriptionStartedAtMs - 60_000) {
              continue;
            }
            if (
              alertsEnabledRef.current &&
              matchesOfficePc(addedItem, myPcRef.current) &&
              !alertedIdsRef.current.has(id)
            ) {
              alertedIdsRef.current.add(id);
              notifyIncomingTransfer(addedItem);
            }
          }
        }

        cloudTransfersCountRef.current = list.length;
        const pendingTransfers = pendingDeletedTransferIdsRef.current;
        setCloudTransfers(
          pendingTransfers.size > 0
            ? list.filter((item) => !pendingTransfers.has(item.id))
            : list
        );
        setTransfersLoading(false);
      },
      (error) => {
        window.clearTimeout(offlineFallbackTimer);
        setTransfersLoading(false);
        const errCode =
          typeof error === 'object' && error !== null && 'code' in error
            ? String((error as { code?: unknown }).code || '').toLowerCase()
            : '';
        // Never crash the Office Dashboard into ErrorBoundary while offline — keep Fast LAN + local history running
        if (
          (typeof navigator !== 'undefined' && navigator.onLine === false) ||
          errCode === 'unavailable' ||
          errCode === 'failed-precondition'
        ) {
          console.warn('[SiteDrop Offline] Firestore transfers listener unavailable:', error);
          return;
        }
        try {
          handleFirestoreError(error, OperationType.LIST, transfersPath);
        } catch (wrapped) {
          setListenerError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
        }
      }
    );

    return () => {
      window.clearTimeout(offlineFallbackTimer);
      unsubscribe();
    };
  }, [isFirebaseAuthed]);

  // Subscribe to private PC-to-PC Cloud messages for this PC identity
  useEffect(() => {
    if (!isFirebaseAuthed) return;
    return subscribePcDirectMessages(
      myPc,
      (messages) => {
        cloudPcMessagesCountRef.current = messages.length;
        const pendingPc = pendingDeletedPcMsgIdsRef.current;
        const visible =
          pendingPc.size > 0 ? messages.filter((msg) => !pendingPc.has(msg.id)) : messages;
        // Persist messages sent BY this PC into local history so they remain visible after the recipient auto-deletes from Firestore
        let latestPcHistory: PcDirectMessage[] | null = null;
        for (const msg of visible) {
          if (
            msg.fromPc === myPc &&
            !localHistoryPcMessagesRef.current.some((existing) => existing.id === msg.id)
          ) {
            latestPcHistory = upsertPcDirectHistoryMessage(msg);
          }
        }
        if (latestPcHistory) {
          setLocalHistoryPcMessages(latestPcHistory);
        }
        setCloudPcMessages(visible);
      },
      (addedIncoming) => {
        if (
          alertsEnabledRef.current &&
          addedIncoming.toPc === myPcRef.current &&
          addedIncoming.fromPc !== myPcRef.current &&
          !alertedIdsRef.current.has(addedIncoming.id)
        ) {
          alertedIdsRef.current.add(addedIncoming.id);
          notifyIncomingPcMessage(addedIncoming);
        }
        void processPcMessageSaveAndRelay(addedIncoming);
      }
    );
  }, [isFirebaseAuthed, myPc, processPcMessageSaveAndRelay]);

  // Merge PC localStorage chat history, live Cloud relay queue, and live Direct Wi-Fi/Fast LAN transfers
  const transfers = useMemo(() => {
    const byId = new Map<string, FileTransfer>();
    const enrich = (item: FileTransfer): FileTransfer => {
      const resolvedPath = item.savedPath || savedTransferPaths[item.id];
      const isSaved = Boolean(
        item.savedLocally || item.isLanDirect || resolvedPath || savedTransferIds.has(item.id)
      );
      const verifiedOwnerUid = verifiedReceiptOwners.get(item.id);
      const resolvedSenderUid = preserveVerifiedSenderUid(verifiedOwnerUid, item.senderUid);
      const resolvedIdentityState = resolvedSenderUid
        ? ('verified' as const)
        : item.identityVerificationState;
      const resolvedTargetPcId =
        item.targetPcId || stableDestinationPcId || undefined;
      const resolvedConversationId =
        resolvedSenderUid && resolvedTargetPcId
          ? buildCanonicalConversationId(resolvedSenderUid, resolvedTargetPcId) || undefined
          : item.conversationId;
      if (
        resolvedPath === item.savedPath &&
        isSaved === Boolean(item.savedLocally) &&
        resolvedSenderUid === item.senderUid &&
        resolvedIdentityState === item.identityVerificationState &&
        resolvedTargetPcId === item.targetPcId &&
        resolvedConversationId === item.conversationId
      ) {
        return item;
      }
      return {
        ...item,
        senderUid: resolvedSenderUid,
        targetPcId: resolvedTargetPcId,
        conversationId: resolvedConversationId,
        identityVerificationState: resolvedIdentityState,
        savedPath: resolvedPath,
        savedLocally: isSaved,
      };
    };

    for (const item of localHistoryTransfers) {
      if (matchesOfficePc(item, myPc, stableDestinationPcId, officePcs)) {
        byId.set(item.id, enrich(item));
      }
    }
    for (const item of cloudTransfers) {
      if (!matchesOfficePc(item, myPc, stableDestinationPcId, officePcs)) continue;
      const existing = byId.get(item.id);
      if (existing && existing.savedLocally) {
        // Already saved locally & pending relay cleanup — keep local savedPath/savedLocally intact
        // while preserving verified senderUid (never let an empty local UID overwrite a verified Cloud UID).
        byId.set(
          item.id,
          enrich({
            ...item,
            ...existing,
            senderUid: preserveVerifiedSenderUid(item.senderUid, existing.senderUid),
          })
        );
      } else {
        byId.set(
          item.id,
          enrich({
            ...item,
            senderUid: preserveVerifiedSenderUid(item.senderUid, existing?.senderUid),
          })
        );
      }
    }
    for (const item of wifiTransfers) {
      if (matchesOfficePc(item, myPc, stableDestinationPcId, officePcs)) {
        const existing = byId.get(item.id);
        byId.set(
          item.id,
          enrich(
            existing
              ? {
                  ...existing,
                  ...item,
                  senderUid: preserveVerifiedSenderUid(existing.senderUid, item.senderUid),
                }
              : item
          )
        );
      }
    }

    const merged = Array.from(byId.values());
    merged.sort((a, b) => {
      const timeA = a.createdAt ? a.createdAt.toMillis() : Number.MAX_SAFE_INTEGER;
      const timeB = b.createdAt ? b.createdAt.toMillis() : Number.MAX_SAFE_INTEGER;
      if (timeB !== timeA) return timeB - timeA;
      return a.id.localeCompare(b.id);
    });
    return merged;
  }, [
    localHistoryTransfers,
    cloudTransfers,
    wifiTransfers,
    myPc,
    stableDestinationPcId,
    officePcs,
    savedTransferIds,
    savedTransferPaths,
    verifiedReceiptOwners,
  ]);

  // Recover missing senderUid on unverified local/LAN transfers strictly from server-verified
  // Firestore transfers/{id} or sentReceipts/{id} (NEVER by display name, NEVER marking failed
  // or missing receipt lookups as reconciled). Retries with bounded backoff and on reconnect/resume.
  useEffect(() => {
    const unmatchedById = new Map<string, FileTransfer>();
    for (const item of localHistoryTransfers) {
      if (!sanitizeUid(item.senderUid) || item.identityVerificationState === 'pending') {
        unmatchedById.set(item.id, item);
      }
    }
    for (const item of wifiTransfers) {
      if (
        (!sanitizeUid(item.senderUid) || item.identityVerificationState === 'pending') &&
        !unmatchedById.has(item.id)
      ) {
        unmatchedById.set(item.id, item);
      }
    }

    const unmatched = Array.from(unmatchedById.values());
    if (unmatched.length === 0) return;

    const tracker = receiptTrackerRef.current;

    // 1. Immediate recovery from active Firestore cloudTransfers & already-verified real-time sentReceipts
    const trustedOwners = new Map<string, string>(verifiedReceiptOwners);
    for (const cloudItem of cloudTransfers) {
      const verifiedUid = sanitizeUid(cloudItem.senderUid);
      if (verifiedUid) {
        trustedOwners.set(cloudItem.id, verifiedUid);
      }
    }

    if (trustedOwners.size > 0) {
      const { recoveredIds } = reconcileTransfersWithTrustedOwners(unmatched, trustedOwners);
      if (recoveredIds.length > 0) {
        const matchedMap = new Map<string, string>();
        for (const id of recoveredIds) {
          const verifiedUid = trustedOwners.get(id);
          if (verifiedUid) matchedMap.set(id, verifiedUid);
        }
        if (matchedMap.size > 0) {
          applyVerifiedReceiptOwners(matchedMap);
        }
      }
    }

    // 2. Bounded verification from server-verified Firestore sentReceipts/{transferId}
    if (!isFirebaseAuthed) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

    const remainingUnverifiedIds = unmatched
      .map((item) => item.id)
      .filter((id) => !trustedOwners.has(id) && !tracker.isVerified(id));

    if (remainingUnverifiedIds.length === 0) return;

    const { dueIds, nextDueDelayMs } = tracker.selectDueCandidates(
      remainingUnverifiedIds,
      Date.now(),
      40
    );

    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleNextRetry = (delayMs: number | null) => {
      if (delayMs === null || retryTimer !== null) return;
      retryTimer = setTimeout(() => {
        retryTimer = null;
        setReconcileTick((t) => t + 1);
      }, Math.max(250, delayMs));
    };

    if (dueIds.length === 0) {
      scheduleNextRetry(nextDueDelayMs);
      return () => {
        if (retryTimer !== null) clearTimeout(retryTimer);
      };
    }

    let cancelled = false;
    // Uses structured fetchVerifiedSentReceiptStatus (upgraded from nullable fetchVerifiedSentReceiptSenderUid)
    // and marks IDs in-flight strictly per running batch of 5 with safe finally cleanup.
    void runReceiptReconciliationBatch({
      tracker,
      dueIds,
      batchSize: 5,
      initialSoonestRetryMs: nextDueDelayMs,
      isCancelled: () => cancelled,
      lookup: (id) => fetchVerifiedSentReceiptStatus(id),
      onVerifiedBatch: (verifiedBatch) => {
        applyVerifiedReceiptOwners(verifiedBatch);
      },
    }).then((result) => {
      if (!cancelled && !result.cancelled) {
        scheduleNextRetry(result.soonestRetryMs);
      }
    });

    return () => {
      cancelled = true;
      if (retryTimer !== null) clearTimeout(retryTimer);
    };
  }, [
    localHistoryTransfers,
    wifiTransfers,
    cloudTransfers,
    verifiedReceiptOwners,
    isFirebaseAuthed,
    reconcileTick,
    applyVerifiedReceiptOwners,
  ]);

  // Merge PC-to-PC localStorage history, live Cloud relay messages, and Direct Wi-Fi PC messages
  const pcMessages = useMemo(() => {
    const byId = new Map<string, PcDirectMessage>();
    const enrichPc = (msg: PcDirectMessage): PcDirectMessage => {
      const resolvedPath = msg.savedPath || savedTransferPaths[msg.id];
      if (!resolvedPath || resolvedPath === msg.savedPath) return msg;
      return { ...msg, savedPath: resolvedPath };
    };

    for (const msg of localHistoryPcMessages) {
      if (msg.fromPc === myPc || msg.toPc === myPc) {
        byId.set(msg.id, enrichPc(msg));
      }
    }
    for (const msg of cloudPcMessages) {
      if (msg.fromPc !== myPc && msg.toPc !== myPc) continue;
      const existing = byId.get(msg.id);
      byId.set(
        msg.id,
        enrichPc(
          existing?.savedPath
            ? {
                ...msg,
                ...existing,
                senderUid: preserveVerifiedSenderUid(msg.senderUid, existing.senderUid),
              }
            : {
                ...msg,
                senderUid: preserveVerifiedSenderUid(msg.senderUid, existing?.senderUid),
              }
        )
      );
    }
    for (const msg of wifiPcMessages) {
      if (msg.fromPc === myPc || msg.toPc === myPc) {
        const existing = byId.get(msg.id);
        byId.set(
          msg.id,
          enrichPc(
            existing
              ? {
                  ...existing,
                  ...msg,
                  senderUid: preserveVerifiedSenderUid(existing.senderUid, msg.senderUid),
                }
              : msg
          )
        );
      }
    }

    const merged = Array.from(byId.values());
    merged.sort((a, b) => {
      const msA = a.createdAt ? a.createdAt.toMillis() : Number.MAX_SAFE_INTEGER;
      const msB = b.createdAt ? b.createdAt.toMillis() : Number.MAX_SAFE_INTEGER;
      if (msA !== msB) return msA - msB;
      return a.id.localeCompare(b.id);
    });
    return merged;
  }, [localHistoryPcMessages, cloudPcMessages, wifiPcMessages, myPc, savedTransferPaths]);

  // Process all queued Staff Cloud transfers for this Office PC: Save Locally -> LocalStorage -> Auto-Delete Relay
  useEffect(() => {
    if (!autoSaveConfigReady) return;
    const runRelay = () => {
      for (const item of cloudTransfers) {
        if (matchesOfficePc(item, myPc)) {
          void processTransferSaveAndRelay(item);
        }
      }
    };
    runRelay();
    window.addEventListener('online', runRelay);
    return () => {
      window.removeEventListener('online', runRelay);
    };
  }, [cloudTransfers, autoSaveTarget, autoSaveConfigReady, myPc, processTransferSaveAndRelay]);

  // Process all queued PC-to-PC Cloud messages for this Office PC: Save Locally -> LocalStorage -> Auto-Delete Relay
  useEffect(() => {
    if (!autoSaveConfigReady) return;
    const runPcRelay = () => {
      for (const msg of cloudPcMessages) {
        if (msg.toPc === myPc) {
          void processPcMessageSaveAndRelay(msg);
        }
      }
    };
    runPcRelay();
    window.addEventListener('online', runPcRelay);
    return () => {
      window.removeEventListener('online', runPcRelay);
    };
  }, [cloudPcMessages, autoSaveTarget, autoSaveConfigReady, myPc, processPcMessageSaveAndRelay]);

  const handleToggleAutoSave = useCallback(async () => {
    setAutoSaveError(null);

    // Inside the Site Drop Windows Desktop App: let user pick/change permanent folder anytime
    if (isDesktopAutoSaveAvailable()) {
      try {
        const picked = await pickDesktopAutoSaveTarget();
        if (picked === undefined) return; // User canceled dialog
        if (picked) {
          autoSaveTargetRef.current = picked;
          setAutoSaveTarget(picked);
        } else {
          autoSaveTargetRef.current = null;
          setAutoSaveTarget(null);
        }
      } catch (err) {
        setAutoSaveError(getFriendlyErrorMessage(err));
      }
      return;
    }

    // Browser fallback (Chrome / Edge File System Access API)
    if (autoSaveTarget) {
      setAutoSaveTarget(null);
      return;
    }

    if (!isDirectoryPickerSupported()) {
      setAutoSaveError('Auto-Save Folder is supported in Chrome and Edge on desktop PCs.');
      return;
    }

    try {
      const picked = await pickAutoSaveDirectory();
      if (!picked) return;
      setAutoSaveTarget(picked);
    } catch (err) {
      setAutoSaveError(getFriendlyErrorMessage(err));
    }
  }, [autoSaveTarget]);

  const handleToggleAlerts = useCallback(async () => {
    const currentPerm = getDesktopNotificationPermission();

    if (alertsEnabled && currentPerm === 'default') {
      unlockAlertAudio();
      const result = await requestDesktopNotificationPermission();
      setNotificationPermission(result);
      if (result === 'denied') {
        setBlockedHintDismissed(false);
      } else if (result === 'granted') {
        playNotificationChime(false);
      }
      return;
    }

    const next = !alertsEnabled;
    setAlertsEnabled(next);
    savePcAlertsEnabled(next);

    if (next) {
      unlockAlertAudio();
      playNotificationChime(false);
      const result = await requestDesktopNotificationPermission();
      setNotificationPermission(result);
      if (result === 'denied') {
        setBlockedHintDismissed(false);
      }
    }
  }, [alertsEnabled]);

  const handleToggleStatus = useCallback(async (transfer: FileTransfer) => {
    // Ignore status toggle for synthetic PC-to-PC preview items
    if (transfer.senderRole === 'Office PC') return;
    const nextStatus = transfer.status === 'pending' ? 'done' : 'pending';
    setLocalHistoryTransfers(updatePcHistoryTransferFields(transfer.id, { status: nextStatus }));

    if (transfer.transferMode === 'wifi') {
      const updated = await updateLocalWifiStatus(transfer.id, nextStatus);
      if (updated) {
        setWifiTransfers((prev) =>
          prev.map((item) => (item.id === updated.id ? updated : item))
        );
      } else {
        setWifiTransfers((prev) =>
          prev.map((item) =>
            item.id === transfer.id ? { ...item, status: nextStatus } : item
          )
        );
      }
      void syncLocalWifiReceiptStatus(transfer.id, nextStatus);
      return;
    }
    await setTransferStatus(transfer.id, nextStatus);
  }, []);

  const handleSendReply = useCallback(
    async (transfer: FileTransfer, replyText: string, markDone = false) => {
      setLocalHistoryTransfers(
        updatePcHistoryTransferFields(transfer.id, {
          pcReply: replyText,
          ...(markDone ? { status: 'done' as const } : {}),
        })
      );

      if (transfer.transferMode === 'wifi') {
        const updated = await updateLocalWifiReply(transfer.id, replyText, markDone);
        if (updated) {
          setWifiTransfers((prev) =>
            prev.map((item) => (item.id === updated.id ? updated : item))
          );
        } else {
          setWifiTransfers((prev) =>
            prev.map((item) =>
              item.id === transfer.id
                ? {
                    ...item,
                    pcReply: replyText,
                    status: markDone ? 'done' : item.status,
                  }
                : item
            )
          );
        }
        await syncLocalWifiReceiptReply(transfer.id, replyText, markDone);
        return;
      }
      await sendCloudTransferReply(transfer.id, replyText, markDone);
    },
    []
  );

  const clearLocalSavedMetadataForIds = useCallback((ids: ReadonlySet<string>) => {
    if (ids.size === 0) return;
    // Remove only localStorage metadata entries — never touch files on PC local Auto-Save disk (D:\Site Drop)
    setSavedTransferIds((prev) => {
      let changed = false;
      const next = new Set(prev);
      for (const id of ids) {
        if (next.delete(id)) changed = true;
      }
      if (!changed) return prev;
      persistSavedIds(next);
      return next;
    });
    setSavedTransferPaths((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const id of ids) {
        if (Object.prototype.hasOwnProperty.call(next, id)) {
          delete next[id];
          changed = true;
        }
      }
      if (!changed) return prev;
      persistSavedPaths(next);
      return next;
    });
  }, []);

  const handleDeleteStaffItems = useCallback(
    async (params: {
      transfers: readonly FileTransfer[];
      returns: readonly OfficeReturn[];
      clearScope?: Omit<ClearStaffChatScope, 'maybeTruncatedTransfers' | 'maybeTruncatedReturns'>;
    }) => {
      const transferIdList = params.transfers.map((t) => t.id);
      const transferIds = new Set(transferIdList);
      const returnIds = new Set(params.returns.map((r) => r.id));

      for (const id of transferIds) pendingDeletedTransferIdsRef.current.add(id);
      for (const id of returnIds) pendingDeletedReturnIdsRef.current.add(id);

      // Immediately remove from PC localStorage chat history, React state, and localStorage metadata
      // (NEVER deletes files in Windows Auto-Save folder D:\Site Drop)
      if (transferIds.size > 0) {
        setLocalHistoryTransfers(removePcHistoryTransfers(transferIdList));
        setCloudTransfers((prev) => prev.filter((item) => !transferIds.has(item.id)));
        setWifiTransfers((prev) => prev.filter((item) => !transferIds.has(item.id)));
        setPreviewItem((cur) => (cur && transferIds.has(cur.id) ? null : cur));
        clearLocalSavedMetadataForIds(transferIds);
      }
      if (returnIds.size > 0) {
        setOfficeReturns((prev) => prev.filter((item) => !returnIds.has(item.id)));
      }
      const hiddenKeysToRemove = [
        ...transferIdList.map((id) => `tr_${id}`),
        ...Array.from(returnIds).map((id) => `ret_${id}`),
      ];
      if (hiddenKeysToRemove.length > 0) {
        removeHiddenMessageIdsLocally(hiddenKeysToRemove);
      }

      try {
        await permanentlyDeleteStaffMessages({
          transfers: params.transfers,
          returns: params.returns,
          clearScope: params.clearScope
            ? {
                ...params.clearScope,
                maybeTruncatedTransfers: cloudTransfersCountRef.current >= 100,
                maybeTruncatedReturns: officeReturnsCountRef.current >= 50,
              }
            : undefined,
        });

        window.setTimeout(() => {
          for (const id of transferIds) pendingDeletedTransferIdsRef.current.delete(id);
          for (const id of returnIds) pendingDeletedReturnIdsRef.current.delete(id);
        }, 5_000);
      } catch (err) {
        for (const id of transferIds) pendingDeletedTransferIdsRef.current.delete(id);
        for (const id of returnIds) pendingDeletedReturnIdsRef.current.delete(id);
        throw err;
      }
    },
    [clearLocalSavedMetadataForIds]
  );

  const handleDeletePcMessages = useCallback(
    async (params: {
      messages: readonly PcDirectMessage[];
      peerPc: OfficePcName;
      isClearChat: boolean;
    }) => {
      const msgIdList = params.messages.map((m) => m.id);
      const msgIds = new Set(msgIdList);
      for (const id of msgIds) pendingDeletedPcMsgIdsRef.current.add(id);

      if (msgIds.size > 0) {
        setLocalHistoryPcMessages(removePcDirectHistoryMessages(msgIdList));
        setCloudPcMessages((prev) => prev.filter((m) => !msgIds.has(m.id)));
        setWifiPcMessages((prev) => prev.filter((m) => !msgIds.has(m.id)));
        setPreviewItem((cur) => (cur && msgIds.has(cur.id) ? null : cur));
        clearLocalSavedMetadataForIds(msgIds);
      }

      try {
        await permanentlyDeletePcMessages(
          params.messages,
          params.isClearChat
            ? {
                myPc: myPcRef.current,
                peerPc: params.peerPc,
                maybeTruncated: cloudPcMessagesCountRef.current >= 150,
              }
            : undefined
        );

        window.setTimeout(() => {
          for (const id of msgIds) pendingDeletedPcMsgIdsRef.current.delete(id);
        }, 5_000);
      } catch (err) {
        for (const id of msgIds) pendingDeletedPcMsgIdsRef.current.delete(id);
        throw err;
      }
    },
    [clearLocalSavedMetadataForIds]
  );

  // Keep preview modal synchronized if transfer status or savedPath changes while open
  const resolvedPreviewTransfer = useMemo(() => {
    if (!previewItem) return null;
    if (previewItem.senderRole === 'Office PC') {
      const resolvedPath = previewItem.savedPath || savedTransferPaths[previewItem.id];
      return resolvedPath && resolvedPath !== previewItem.savedPath
        ? { ...previewItem, savedPath: resolvedPath }
        : previewItem;
    }
    return transfers.find((t) => t.id === previewItem.id) ?? previewItem;
  }, [previewItem, transfers, savedTransferPaths]);

  return (
    <>
      <DesktopMessengerView
        myPc={myPc}
        destinationPcId={stableDestinationPcId}
        officePcs={officePcs}
        staffProfiles={staffProfiles}
        staffAvatars={staffAvatars}
        onSelectMyPc={onSelectMyPc}
        onAddPc={onAddPc}
        onRenamePc={onRenamePc}
        onDeletePc={onDeletePc}
        onSignOut={onSignOut}
        operatorEmail={authUser.email || undefined}
        operatorUid={authUser.uid}
        operatorDisplayName={authUser.displayName || undefined}
        operatorPhotoUrl={authUser.photoURL || undefined}
        authUser={authUser}
        isVerifiedAdmin={isVerifiedAdmin}
        isFirebaseAuthed={isFirebaseAuthed}
        onlinePeers={onlinePeers}
        mySessionId={mySessionId}
        pcMessages={pcMessages}
        onLocalPcWifiMessageSent={(msg) => {
          setLocalHistoryPcMessages(upsertPcDirectHistoryMessage(msg));
          setWifiPcMessages((prev) => {
            const withoutDup = prev.filter((item) => item.id !== msg.id);
            return [...withoutDup, msg];
          });
        }}
        autoSaveActive={Boolean(autoSaveTarget)}
        autoSaveFolderName={autoSaveTarget?.rootName ?? null}
        onToggleAutoSave={() => void handleToggleAutoSave()}
        alertsEnabled={alertsEnabled}
        notificationPermission={notificationPermission}
        showNotificationsBlockedHint={
          alertsEnabled && notificationPermission === 'denied' && !blockedHintDismissed
        }
        onDismissNotificationsBlockedHint={() => setBlockedHintDismissed(true)}
        onToggleAlerts={() => void handleToggleAlerts()}
        transfers={transfers}
        officeReturns={officeReturns}
        savedTransferIds={savedTransferIds}
        autoSaveError={autoSaveError}
        onDismissAutoSaveError={() => setAutoSaveError(null)}
        loading={transfersLoading}
        hasOpenModal={previewItem !== null}
        onOpenPreview={(item) => setPreviewItem(item)}
        onToggleStatus={handleToggleStatus}
        onSendReply={handleSendReply}
        onDeleteStaffItems={handleDeleteStaffItems}
        onDeletePcMessages={handleDeletePcMessages}
      />

      <FilePreviewModal
        transfer={resolvedPreviewTransfer}
        savedLocally={
          resolvedPreviewTransfer
            ? Boolean(
                resolvedPreviewTransfer.savedLocally ||
                  resolvedPreviewTransfer.isLanDirect ||
                  resolvedPreviewTransfer.savedPath ||
                  savedTransferIds.has(resolvedPreviewTransfer.id)
              )
            : false
        }
        onClose={() => setPreviewItem(null)}
        onToggleStatus={handleToggleStatus}
      />
    </>
  );
}

interface OfficeAuthenticatedAppProps {
  authUser: User;
  isVerifiedAdmin: boolean;
  isFirebaseAuthed: boolean;
  onSignedOut?: () => void;
}

function OfficeAuthenticatedApp({
  authUser,
  isVerifiedAdmin,
  isFirebaseAuthed,
  onSignedOut,
}: OfficeAuthenticatedAppProps) {
  const [myPc, setMyPc] = useState<OfficePcName | null>(() =>
    loadSavedOfficePcIdentity(authUser.uid)
  );
  const [officePcs, setOfficePcs] = useState<OfficePc[]>(() => loadCachedOfficePcs());
  const [officePcsLoaded, setOfficePcsLoaded] = useState(false);

  useEffect(() => {
    if (!isFirebaseAuthed) return;
    const unsub = subscribeOfficePcs((pcs) => {
      if (pcs.length > 0) {
        setOfficePcs(pcs);
      }
      setOfficePcsLoaded(true);
    });
    void seedDefaultOfficePcsIfEmpty();
    return unsub;
  }, [isFirebaseAuthed]);

  const effectiveOfficePcs = useMemo(
    () => (officePcs.length > 0 ? officePcs : [...FALLBACK_OFFICE_PCS]),
    [officePcs]
  );

  const handleSignOut = useCallback(async () => {
    try {
      await signOutOffice();
    } finally {
      onSignedOut?.();
    }
  }, [onSignedOut]);

  const handleSelectPc = useCallback(
    (pc: OfficePcName) => {
      const saved = saveOfficePcIdentity(pc, authUser.uid);
      if (isFirebaseAuthed) {
        markOfficeSessionVerified(authUser.email, authUser.uid);
      }
      setMyPc(saved);
    },
    [authUser.email, authUser.uid, isFirebaseAuthed]
  );

  const handleAddPc = useCallback(
    async (name: string): Promise<OfficePc> => {
      return addOfficePc(name, effectiveOfficePcs);
    },
    [effectiveOfficePcs]
  );

  const handleRenamePc = useCallback(
    async (pc: OfficePc, nextName: string): Promise<string> => {
      const cleanName = await renameOfficePc(pc, nextName, effectiveOfficePcs);
      if (pc.name === myPc) {
        saveOfficePcIdentity(cleanName, authUser.uid);
        setMyPc(cleanName);
      }
      return cleanName;
    },
    [authUser.uid, effectiveOfficePcs, myPc]
  );

  const handleDeletePc = useCallback(
    async (pc: OfficePc): Promise<void> => {
      await deleteOfficePc(pc.id);
      if (pc.name === myPc) {
        const remaining = effectiveOfficePcs.filter((item) => item.id !== pc.id);
        if (remaining.length > 0) {
          const fallback = saveOfficePcIdentity(remaining[0].name, authUser.uid);
          setMyPc(fallback);
        } else {
          clearOfficePcIdentity(authUser.uid);
          setMyPc(null);
        }
      }
    },
    [authUser.uid, effectiveOfficePcs, myPc]
  );

  if (!myPc) {
    return (
      <OfficePcIdentityPicker
        officePcs={effectiveOfficePcs}
        onSelectPc={handleSelectPc}
        onAddPc={handleAddPc}
        onSignOut={() => void handleSignOut()}
      />
    );
  }

  return (
    <OfficeDeskWorkspace
      myPc={myPc}
      officePcs={effectiveOfficePcs}
      officePcsLoaded={officePcsLoaded && officePcs.length > 0}
      authUser={authUser}
      isVerifiedAdmin={isVerifiedAdmin}
      isFirebaseAuthed={isFirebaseAuthed}
      onSelectMyPc={handleSelectPc}
      onAddPc={handleAddPc}
      onRenamePc={handleRenamePc}
      onDeletePc={handleDeletePc}
      onSignOut={handleSignOut}
    />
  );
}

const INITIAL_OPERATOR_ACCESS: OfficeOperatorCheckResult = {
  authorized: false,
  isAdmin: false,
  reason: 'not-authorized',
};

function SiteDropRouter() {
  const locationHash = useLocationHash();
  const platform = useMemo(() => detectSiteDropPlatform(), []);
  const desiredMode = resolveDesiredAppMode(platform, locationHash);
  const desiredModeRef = useRef(desiredMode);
  desiredModeRef.current = desiredMode;

  // Always wait for Firebase Auth initialization before displaying any login screen.
  // Never bypass Firebase Authentication using cached local profiles.
  const [authReady, setAuthReady] = useState<boolean>(false);
  const [authUser, setAuthUser] = useState<User | null>(null);
  const [operatorAccess, setOperatorAccess] = useState<OfficeOperatorCheckResult>(
    INITIAL_OPERATOR_ACCESS
  );
  const [retryingAccess, setRetryingAccess] = useState<boolean>(false);

  const isOperator = operatorAccess.authorized;
  const isVerifiedAdmin = operatorAccess.isAdmin || isBootstrappedAdminUser(authUser);

  const applyOperatorAccessResult = useCallback(
    (user: User, result: OfficeOperatorCheckResult) => {
      setOperatorAccess(result);
      if (desiredModeRef.current === 'office' && result.authorized) {
        markOfficeSessionVerified(user.email, user.uid);
      } else {
        if (result.reason === 'not-authorized' || result.reason === 'operator-disabled') {
          clearCachedOfficeSession();
        }
        markStaffSessionVerified(user.uid, user.email);
      }
    },
    []
  );

  useEffect(() => {
    let active = true;
    let checkGeneration = 0;
    let unsubscribe: (() => void) | null = null;

    const resolveAuthenticatedUser = (user: User | null) => {
      const gen = ++checkGeneration;
      if (!user) {
        setAuthUser(null);
        setOperatorAccess(INITIAL_OPERATOR_ACCESS);
        setAuthReady(true);
        return;
      }

      // Sync PII-isolated account metadata (email & mobile status) so verified admins see
      // this user cleanly in User Management without exposing email to non-admin operators.
      void syncStaffAccountMetaToFirestore(user);

      // Always verify Office Operator authorization against Firebase/Firestore (never trust device type).
      // Staff only requires Firebase authentication. Resolve office privileges
      // separately so mobile startup never waits for the office directory.
      if (desiredModeRef.current !== 'office') {
        setOperatorAccess(INITIAL_OPERATOR_ACCESS);
        setAuthUser(user);
        setAuthReady(true);
      }
      void checkOfficeOperatorAccess(user)
        .then((result) => {
          if (!active || gen !== checkGeneration) return;
          setAuthUser(user);
          applyOperatorAccessResult(user, result);
          setAuthReady(true);
        })
        .catch(() => {
          if (!active || gen !== checkGeneration) return;
          const fallbackResult: OfficeOperatorCheckResult = {
            authorized: false,
            isAdmin: false,
            reason: 'connection-error',
            message:
              'Could not reach Firestore to verify Office PC access. Check your internet connection and click Retry.',
          };
          setAuthUser(user);
          applyOperatorAccessResult(user, fallbackResult);
          setAuthReady(true);
        });
    };

    void waitForFirebaseAuthReady()
      .catch(() => null)
      .then(() => {
        if (!active) return;
        unsubscribe = subscribeOfficeAuth((user) => {
          if (!active) return;
          resolveAuthenticatedUser(user);
        });
      });

    const handleOnline = () => {
      void reconnectFirebaseInBackground();
    };
    window.addEventListener('online', handleOnline);

    return () => {
      active = false;
      checkGeneration += 1;
      window.removeEventListener('online', handleOnline);
      unsubscribe?.();
    };
  }, [applyOperatorAccessResult]);

  // Real-time authorization listener in Office PC mode:
  // Automatically unlocks Desktop EXE / Website /#office the instant an admin approves PC access
  // (and revokes immediately if an admin disables PC access).
  useEffect(() => {
    if (!authReady || !authUser || desiredMode !== 'office') return;
    if (isBootstrappedAdminUser(authUser)) return;

    return subscribeMyOfficeOperatorStatus(authUser, (nextResult) => {
      applyOperatorAccessResult(authUser, nextResult);
    });
  }, [authReady, authUser, desiredMode, applyOperatorAccessResult]);

  // Fade out the frame-0 branded splash smoothly once auth hydrates and the view paints
  useEffect(() => {
    if (!authReady || typeof document === 'undefined') return;
    const splash = document.getElementById('sitedrop-splash');
    if (!splash) return;

    let raf2 = 0;
    let removeTimer = 0;
    const raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => {
        splash.classList.add('sd-splash-hidden');
        removeTimer = window.setTimeout(() => {
          splash.remove();
        }, 170);
      });
    });

    return () => {
      window.cancelAnimationFrame(raf1);
      if (raf2) window.cancelAnimationFrame(raf2);
      if (removeTimer) window.clearTimeout(removeTimer);
    };
  }, [authReady]);

  const handleRetryOfficeAccess = useCallback(async () => {
    if (!authUser || retryingAccess) return;
    setRetryingAccess(true);
    try {
      if (typeof authUser.reload === 'function') {
        await authUser.reload().catch(() => undefined);
      }
      if (typeof authUser.getIdToken === 'function') {
        await authUser.getIdToken(true).catch(() => undefined);
      }
      const freshResult = await checkOfficeOperatorAccess(authUser);
      applyOperatorAccessResult(authUser, freshResult);
    } finally {
      setRetryingAccess(false);
    }
  }, [authUser, retryingAccess, applyOperatorAccessResult]);

  const handleSignOutStaff = useCallback(async () => {
    try {
      await signOutStaff();
    } finally {
      setAuthUser(null);
      setOperatorAccess(INITIAL_OPERATOR_ACCESS);
    }
  }, []);

  const handleSignOutOfficeGate = useCallback(async () => {
    try {
      await signOutOffice();
    } finally {
      setAuthUser(null);
      setOperatorAccess(INITIAL_OPERATOR_ACCESS);
    }
  }, []);

  const routeScreen = resolveSiteDropRouteScreen({
    platform,
    hash: locationHash,
    authReady,
    isAuthenticated: Boolean(authUser),
    isOperator,
  });

  if (routeScreen === 'loading') {
    // Branded splash overlay (#sitedrop-splash) stays cleanly on top until Firebase Auth initializes
    return <div className="h-[100dvh] w-full bg-[#f8fafc]" />;
  }

  // Authorized Office Operators on Desktop EXE or explicit Website /#office route open the Office Dashboard
  if (routeScreen === 'office-dashboard' && authUser) {
    return (
      <OfficeAuthenticatedApp
        key={`office:${authUser.uid}`}
        authUser={authUser}
        isVerifiedAdmin={isVerifiedAdmin}
        isFirebaseAuthed={true}
        onSignedOut={() => {
          setAuthUser(null);
          setOperatorAccess(INITIAL_OPERATOR_ACCESS);
        }}
      />
    );
  }

  // Authenticated user without Office PC access (or Firestore check failure): show Request PC Access / Retry gate
  if (routeScreen === 'office-access-denied' && authUser) {
    return (
      <OfficeAccessGateView
        authUser={authUser}
        accessCheck={operatorAccess}
        retrying={retryingAccess}
        onRetry={handleRetryOfficeAccess}
        onSignOut={handleSignOutOfficeGate}
      />
    );
  }

  // Unauthenticated Office PC login (Desktop EXE or explicit Website /#office route)
  if (routeScreen === 'office-login') {
    return <OfficeLoginView />;
  }

  // Authenticated Mobile Staff mode (Android APK, Mobile PWA, or Website default `/` route —
  // including authorized Office Operators using the same account simultaneously on mobile)
  if (routeScreen === 'staff-app' && authUser) {
    return (
      <StaffAuthenticatedApp
        key={`staff:${authUser.uid}`}
        userUid={authUser.uid}
        userEmail={authUser.email || undefined}
        authUser={authUser}
        isFirebaseAuthed={true}
        onSignOut={handleSignOutStaff}
      />
    );
  }

  const existingLocalName = typeof window !== 'undefined' ? loadUserProfile().name : '';
  return <StaffAuthScreen existingLocalName={existingLocalName} />;
}

export default function App() {
  useEffect(() => {
    return installOutsideFileDropGuard();
  }, []);

  return (
    <ErrorBoundary>
      <SiteDropRouter />
    </ErrorBoundary>
  );
}
