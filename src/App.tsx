import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { collection, limit, onSnapshot, query, where } from 'firebase/firestore';
import { DesktopMessengerView } from './components/DesktopMessengerView';
import { ErrorBoundary } from './components/ErrorBoundary';
import { FilePreviewModal } from './components/FilePreviewModal';
import { MobileMessengerView } from './components/MobileMessengerView';
import { OfficeLoginView, OfficePcIdentityPicker } from './components/OfficeLoginView';
import {
  isDirectoryPickerSupported,
  loadPersistedSavedIds,
  persistSavedIds,
  pickAutoSaveDirectory,
  saveTransferBlobToFolder,
  type AutoSaveTarget,
} from './lib/autoSaveFolder';
import { db, handleFirestoreError, OperationType } from './lib/firebase';
import { loadLocalPcWifiMessages } from './lib/localPcWifiStore';
import {
  deleteLocalWifiTransfer,
  loadLocalWifiTransfers,
  updateLocalWifiReply,
  updateLocalWifiStatus,
} from './lib/localWifiStore';
import type { User } from 'firebase/auth';
import { Loader2 } from 'lucide-react';
import {
  clearOfficePcIdentity,
  isOfficeHashRoute,
  loadSavedOfficePcIdentity,
  saveOfficePcIdentity,
  signOutOffice,
  subscribeOfficeAuth,
} from './lib/officeAuth';
import {
  addOfficePc,
  deleteOfficePc,
  FALLBACK_OFFICE_PCS,
  renameOfficePc,
  seedDefaultOfficePcsIfEmpty,
  subscribeOfficePcs,
} from './lib/officePcsStore';
import {
  deleteSentReceiptBestEffort,
  downloadTransferBlob,
  ensureSharedOffice,
  removeTransfer,
  sendCloudTransferReply,
  setTransferStatus,
  subscribeOfficeReturns,
  syncLocalWifiReceiptReply,
  syncLocalWifiReceiptStatus,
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
  downloadPcMessageBlob,
  isPcTextOnlyMessage,
  isPcVoiceOnlyMessage,
  pcMessageToTransferAdapter,
  subscribePcDirectMessages,
} from './lib/pcChatStore';
import { isValidStorageFileUrl, sanitizeStoragePath } from './lib/supabaseStorage';
import {
  isTextOnlyTransfer,
  isVoiceOnlyTransfer,
  sanitizeSenderAvatar,
  sanitizeSenderRole,
  sanitizeTargetPc,
  sanitizeTransferMode,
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
  type SenderRole,
} from './types';

const SENDER_ROLE_STORAGE_KEY = 'sitedrop_sender_role';

function useIsOfficeRoute(): boolean {
  const [isOffice, setIsOffice] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return isOfficeHashRoute(window.location.hash);
  });

  useEffect(() => {
    const syncRoute = () => {
      setIsOffice(isOfficeHashRoute(window.location.hash));
    };
    window.addEventListener('hashchange', syncRoute);
    window.addEventListener('popstate', syncRoute);
    return () => {
      window.removeEventListener('hashchange', syncRoute);
      window.removeEventListener('popstate', syncRoute);
    };
  }, []);

  return isOffice;
}

function matchesOfficePc(transfer: FileTransfer, myPc: OfficePcName): boolean {
  return transfer.targetPc === myPc || transfer.targetPc === 'All PCs';
}

// =============================================================================
// Default Route (/): Public Staff WhatsApp Chat for Mobile & PC (NO login)
// =============================================================================
function StaffPublicApp() {
  const [officeReturns, setOfficeReturns] = useState<OfficeReturn[]>([]);
  const [officePcs, setOfficePcs] = useState<OfficePc[]>([]);
  const [mobileSenderRole, setMobileSenderRole] = useState<SenderRole>(() => {
    if (typeof window === 'undefined') return 'Office Staff';
    try {
      const saved = localStorage.getItem(SENDER_ROLE_STORAGE_KEY);
      if (saved && saved.trim()) return sanitizeSenderRole(saved);
    } catch {
      // Ignore storage error
    }
    return 'Office Staff';
  });

  useEffect(() => {
    return subscribeOfficeReturns(setOfficeReturns);
  }, []);

  useEffect(() => {
    return subscribeOfficePcs(setOfficePcs);
  }, []);

  const officePcNames = useMemo(
    () =>
      officePcs.length > 0
        ? officePcs.map((pc) => pc.name)
        : FALLBACK_OFFICE_PCS.map((pc) => pc.name),
    [officePcs]
  );

  const visibleOfficeReturns = useMemo(() => {
    return officeReturns.filter(
      (item) => item.recipientRole === 'All' || item.recipientRole === mobileSenderRole
    );
  }, [officeReturns, mobileSenderRole]);

  return (
    <div className="h-[100dvh] w-full bg-[#F1F5F9] overflow-hidden">
      <MobileMessengerView
        officeReturns={visibleOfficeReturns}
        officePcNames={officePcNames}
        onSenderRoleChange={setMobileSenderRole}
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
  onSelectMyPc: (pc: OfficePcName) => void;
  onAddPc: (name: string) => Promise<OfficePc>;
  onRenamePc: (pc: OfficePc, nextName: string) => Promise<string>;
  onDeletePc: (pc: OfficePc) => Promise<void>;
  onSignOut: () => void;
}

function OfficeDeskWorkspace({
  myPc,
  officePcs,
  onSelectMyPc,
  onAddPc,
  onRenamePc,
  onDeletePc,
  onSignOut,
}: OfficeDeskWorkspaceProps) {
  const mySessionId = useMemo(() => getOrCreatePcSessionId(), []);

  const [cloudTransfers, setCloudTransfers] = useState<FileTransfer[]>([]);
  const [wifiTransfers, setWifiTransfers] = useState<FileTransfer[]>([]);
  const [transfersLoading, setTransfersLoading] = useState(true);
  const [listenerError, setListenerError] = useState<Error | null>(null);

  const [officeReturns, setOfficeReturns] = useState<OfficeReturn[]>([]);
  const [onlinePeers, setOnlinePeers] = useState<OnlineOfficePeer[]>([]);

  // Private PC-to-PC messages (Cloud Firestore + Local Direct Wi-Fi IndexedDB)
  const [cloudPcMessages, setCloudPcMessages] = useState<PcDirectMessage[]>([]);
  const [wifiPcMessages, setWifiPcMessages] = useState<PcDirectMessage[]>([]);

  // Shared preview modal (supports both Staff transfers and PC-to-PC files)
  const [previewItem, setPreviewItem] = useState<FileTransfer | null>(null);

  // Auto-Save to PC Folder state
  const [autoSaveTarget, setAutoSaveTarget] = useState<AutoSaveTarget | null>(null);
  const [autoSaveError, setAutoSaveError] = useState<string | null>(null);
  const [savedTransferIds, setSavedTransferIds] = useState<Set<string>>(() =>
    typeof window === 'undefined' ? new Set() : loadPersistedSavedIds()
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

  const autoSaveBaselineIdsRef = useRef<Set<string>>(new Set());
  const autoSaveInFlightIdsRef = useRef<Set<string>>(new Set());
  const savedIdsRef = useRef<Set<string>>(savedTransferIds);
  const autoSaveTargetRef = useRef<AutoSaveTarget | null>(autoSaveTarget);
  const myPcRef = useRef<OfficePcName>(myPc);
  const alertsEnabledRef = useRef<boolean>(alertsEnabled);
  const alertedIdsRef = useRef<Set<string>>(new Set());
  const knownCloudIdsRef = useRef<Set<string>>(new Set());
  const hasLoadedCloudSnapshotRef = useRef<boolean>(false);
  const wifiTransfersLoadedRef = useRef<boolean>(false);
  const initialReceiptSyncRef = useRef<{ ids: Set<string>; complete: boolean } | null>(null);
  const hasReconciledInitialWifiRef = useRef<boolean>(false);

  if (listenerError) {
    throw listenerError;
  }

  useEffect(() => {
    alertsEnabledRef.current = alertsEnabled;
  }, [alertsEnabled]);

  useEffect(() => {
    savedIdsRef.current = savedTransferIds;
  }, [savedTransferIds]);

  useEffect(() => {
    autoSaveTargetRef.current = autoSaveTarget;
  }, [autoSaveTarget]);

  useEffect(() => {
    myPcRef.current = myPc;
    presenceControllerRef.current?.updateReceivingPc(myPc);
  }, [myPc]);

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
  const autoSaveTransferIfEligible = useCallback(async (transfer: FileTransfer) => {
    const target = autoSaveTargetRef.current;
    if (!target) return;
    if (isTextOnlyTransfer(transfer) || isVoiceOnlyTransfer(transfer)) return;
    if (!matchesOfficePc(transfer, myPcRef.current)) return;
    if (savedIdsRef.current.has(transfer.id)) return;
    if (autoSaveBaselineIdsRef.current.has(transfer.id)) return;
    if (autoSaveInFlightIdsRef.current.has(transfer.id)) return;

    autoSaveInFlightIdsRef.current.add(transfer.id);
    try {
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
      if (!latestTarget) return;

      await saveTransferBlobToFolder(latestTarget, transfer, blob);

      setSavedTransferIds((prev) => {
        if (prev.has(transfer.id)) return prev;
        const next = new Set(prev);
        next.add(transfer.id);
        persistSavedIds(next);
        return next;
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'NotAllowedError') {
        setAutoSaveTarget(null);
        setAutoSaveError('Folder write permission ended. Click "Auto-Save" to re-enable.');
      }
    } finally {
      autoSaveInFlightIdsRef.current.delete(transfer.id);
    }
  }, []);

  // Auto-save incoming PC-to-PC file into SiteDrop/<SenderPC> - Office PC/
  const autoSavePcMessageIfEligible = useCallback(async (message: PcDirectMessage) => {
    const target = autoSaveTargetRef.current;
    if (!target) return;
    if (message.toPc !== myPcRef.current) return;
    if (isPcTextOnlyMessage(message) || isPcVoiceOnlyMessage(message)) return;
    if (savedIdsRef.current.has(message.id)) return;
    if (autoSaveBaselineIdsRef.current.has(message.id)) return;
    if (autoSaveInFlightIdsRef.current.has(message.id)) return;

    autoSaveInFlightIdsRef.current.add(message.id);
    try {
      const blob = await downloadPcMessageBlob(message);
      const latestTarget = autoSaveTargetRef.current;
      if (!latestTarget) return;

      await saveTransferBlobToFolder(latestTarget, pcMessageToTransferAdapter(message), blob);

      setSavedTransferIds((prev) => {
        if (prev.has(message.id)) return prev;
        const next = new Set(prev);
        next.add(message.id);
        persistSavedIds(next);
        return next;
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'NotAllowedError') {
        setAutoSaveTarget(null);
        setAutoSaveError('Folder write permission ended. Click "Auto-Save" to re-enable.');
      }
    } finally {
      autoSaveInFlightIdsRef.current.delete(message.id);
    }
  }, []);

  // Ensure the shared office document exists
  useEffect(() => {
    void ensureSharedOffice().catch(() => {
      // Handled by listener error boundary if Firestore is unreachable
    });
  }, []);

  // Helper: remove any locally stored Wi-Fi transfers (>15s old) whose receipt was deleted while PC was offline
  const pruneOfflineDeletedWifiTransfers = useCallback((items: FileTransfer[]): FileTransfer[] => {
    const sync = initialReceiptSyncRef.current;
    if (!sync || !sync.complete || hasReconciledInitialWifiRef.current) {
      return items;
    }
    hasReconciledInitialWifiRef.current = true;
    const nowMs = Date.now();
    const staleIds = new Set<string>();

    for (const item of items) {
      const createdAtMs = item.createdAt ? item.createdAt.toMillis() : null;
      if (createdAtMs !== null && nowMs - createdAtMs > 15_000 && !sync.ids.has(item.id)) {
        staleIds.add(item.id);
      }
    }

    if (staleIds.size === 0) return items;

    for (const id of staleIds) {
      void deleteLocalWifiTransfer(id);
    }
    setPreviewItem((cur) => (cur && staleIds.has(cur.id) ? null : cur));
    return items.filter((item) => !staleIds.has(item.id));
  }, []);

  // Load locally saved Direct Wi-Fi Staff files & PC-to-PC files from IndexedDB
  useEffect(() => {
    let cancelled = false;
    void loadLocalWifiTransfers().then((items) => {
      if (cancelled) return;
      wifiTransfersLoadedRef.current = true;
      setWifiTransfers(pruneOfflineDeletedWifiTransfers(items));
    });
    void loadLocalPcWifiMessages().then((items) => {
      if (!cancelled) setWifiPcMessages(items);
    });
    return () => {
      cancelled = true;
    };
  }, [pruneOfflineDeletedWifiTransfers]);

  // Sync "Delete for Everyone" in real time (and on startup) for Direct Wi-Fi Staff transfers via sentReceipts
  useEffect(() => {
    const RECEIPTS_LIMIT = 250;
    const receiptsPath = `offices/${SHARED_OFFICE_ID}/sentReceipts`;
    const receiptsQuery = query(
      collection(db, 'offices', SHARED_OFFICE_ID, 'sentReceipts'),
      where('officeId', '==', SHARED_OFFICE_ID),
      limit(RECEIPTS_LIMIT)
    );

    const unsubscribe = onSnapshot(
      receiptsQuery,
      (snapshot) => {
        if (!initialReceiptSyncRef.current) {
          initialReceiptSyncRef.current = {
            ids: new Set(snapshot.docs.map((docSnap) => docSnap.id)),
            complete: snapshot.docs.length < RECEIPTS_LIMIT,
          };
          if (wifiTransfersLoadedRef.current) {
            setWifiTransfers((prev) => pruneOfflineDeletedWifiTransfers(prev));
          }
          return;
        }

        const removedIds = new Set<string>();
        for (const change of snapshot.docChanges()) {
          if (change.type === 'removed') {
            removedIds.add(change.doc.id);
          }
        }

        if (removedIds.size > 0) {
          for (const id of removedIds) {
            void deleteLocalWifiTransfer(id);
          }
          setWifiTransfers((prev) => prev.filter((item) => !removedIds.has(item.id)));
          setPreviewItem((cur) => (cur && removedIds.has(cur.id) ? null : cur));
        }
      },
      (error) => {
        try {
          handleFirestoreError(error, OperationType.LIST, receiptsPath);
        } catch {
          // Keep dashboard responsive if sentReceipts sync hits a transient network error
        }
      }
    );

    return unsubscribe;
  }, [pruneOfflineDeletedWifiTransfers]);

  // Subscribe to PC -> Mobile returns & live online Office PCs
  useEffect(() => {
    const unsubReturns = subscribeOfficeReturns(setOfficeReturns);
    const unsubPeers = subscribeOnlineOfficePeers((peers) => {
      setOnlinePeers(peers);
    });
    return () => {
      unsubReturns();
      unsubPeers();
    };
  }, []);

  // Publish live online presence heartbeat every 15s & listen for Direct Wi-Fi P2P transfers (Staff + PC-to-PC)
  useEffect(() => {
    const presence = startOfficePresenceHeartbeat(mySessionId, myPc, ensureSharedOffice);
    presenceControllerRef.current = presence;

    const stopReceiver = startWebRtcReceiver({
      sessionId: mySessionId,
      onFileReceived: (transfer) => {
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
        void autoSaveTransferIfEligible(transfer);
      },
      onPcMessageReceived: (message) => {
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
        void autoSavePcMessageIfEligible(message);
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
  }, [mySessionId, autoSaveTransferIfEligible, autoSavePcMessageIfEligible]);

  // Subscribe to Staff -> Office PC Cloud transfers
  useEffect(() => {
    setTransfersLoading(true);
    const subscriptionStartedAtMs = Date.now();
    const transfersPath = `offices/${SHARED_OFFICE_ID}/transfers`;
    const transfersQuery = query(
      collection(db, 'offices', SHARED_OFFICE_ID, 'transfers'),
      where('officeId', '==', SHARED_OFFICE_ID),
      limit(100)
    );

    const unsubscribe = onSnapshot(
      transfersQuery,
      (snapshot) => {
        const list: FileTransfer[] = snapshot.docs.map((docSnap) => {
          const data = docSnap.data();
          return {
            id: docSnap.id,
            officeId: String(data.officeId || SHARED_OFFICE_ID),
            senderRole: sanitizeSenderRole(data.senderRole),
            senderName: String(data.senderName || ''),
            senderAvatar: sanitizeSenderAvatar(data.senderAvatar),
            fileName: String(data.fileName || 'Untitled file'),
            fileExt: String(data.fileExt || 'bin'),
            mimeType: String(data.mimeType || 'application/octet-stream'),
            fileSize: typeof data.fileSize === 'number' ? data.fileSize : 0,
            chunkCount: typeof data.chunkCount === 'number' ? data.chunkCount : 0,
            fileUrl: isValidStorageFileUrl(data.fileUrl) ? data.fileUrl : undefined,
            storagePath: sanitizeStoragePath(data.storagePath),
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

        setCloudTransfers(list);
        setTransfersLoading(false);
      },
      (error) => {
        try {
          handleFirestoreError(error, OperationType.LIST, transfersPath);
        } catch (wrapped) {
          setListenerError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
        }
      }
    );

    return unsubscribe;
  }, []);

  // Subscribe to private PC-to-PC Cloud messages for this PC identity
  useEffect(() => {
    return subscribePcDirectMessages(
      myPc,
      (messages) => {
        setCloudPcMessages(messages);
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
        void autoSavePcMessageIfEligible(addedIncoming);
      }
    );
  }, [myPc, autoSavePcMessageIfEligible]);

  // Merge Staff Direct Wi-Fi transfers and Cloud transfers chronologically (newest first)
  const transfers = useMemo(() => {
    const byId = new Map<string, FileTransfer>();
    for (const item of cloudTransfers) {
      byId.set(item.id, item);
    }
    for (const item of wifiTransfers) {
      byId.set(item.id, item);
    }
    const merged = Array.from(byId.values());
    merged.sort((a, b) => {
      const timeA = a.createdAt ? a.createdAt.toMillis() : Number.MAX_SAFE_INTEGER;
      const timeB = b.createdAt ? b.createdAt.toMillis() : Number.MAX_SAFE_INTEGER;
      if (timeB !== timeA) return timeB - timeA;
      return a.id.localeCompare(b.id);
    });
    return merged;
  }, [cloudTransfers, wifiTransfers]);

  // Merge PC-to-PC Cloud messages and Local Direct Wi-Fi PC messages (oldest first for chat feed)
  const pcMessages = useMemo(() => {
    const byId = new Map<string, PcDirectMessage>();
    for (const msg of cloudPcMessages) {
      byId.set(msg.id, msg);
    }
    for (const msg of wifiPcMessages) {
      if (msg.fromPc === myPc || msg.toPc === myPc) {
        byId.set(msg.id, msg);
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
  }, [cloudPcMessages, wifiPcMessages, myPc]);

  // Auto-save newly arriving Staff Cloud files when Auto-Save Folder is active
  useEffect(() => {
    if (!autoSaveTarget) return;
    for (const item of cloudTransfers) {
      void autoSaveTransferIfEligible(item);
    }
  }, [cloudTransfers, autoSaveTarget, myPc, autoSaveTransferIfEligible]);

  // Auto-save newly arriving PC-to-PC Cloud files when Auto-Save Folder is active
  useEffect(() => {
    if (!autoSaveTarget) return;
    for (const msg of cloudPcMessages) {
      void autoSavePcMessageIfEligible(msg);
    }
  }, [cloudPcMessages, autoSaveTarget, myPc, autoSavePcMessageIfEligible]);

  const handleToggleAutoSave = useCallback(async () => {
    setAutoSaveError(null);
    if (autoSaveTarget) {
      setAutoSaveTarget(null);
      autoSaveBaselineIdsRef.current = new Set();
      return;
    }

    if (!isDirectoryPickerSupported()) {
      setAutoSaveError('Auto-Save Folder is supported in Chrome and Edge on desktop PCs.');
      return;
    }

    try {
      const picked = await pickAutoSaveDirectory();
      if (!picked) return;
      // Record currently existing items as baseline so only NEW incoming files auto-save
      autoSaveBaselineIdsRef.current = new Set([
        ...transfers.map((t) => t.id),
        ...pcMessages.map((m) => m.id),
      ]);
      setAutoSaveTarget(picked);
    } catch (err) {
      setAutoSaveError(
        err instanceof Error ? err.message : 'Unable to access the selected folder.'
      );
    }
  }, [autoSaveTarget, transfers, pcMessages]);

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
    if (transfer.transferMode === 'wifi') {
      const updated = await updateLocalWifiStatus(transfer.id, nextStatus);
      if (updated) {
        setWifiTransfers((prev) =>
          prev.map((item) => (item.id === updated.id ? updated : item))
        );
      }
      void syncLocalWifiReceiptStatus(transfer.id, nextStatus);
      return;
    }
    await setTransferStatus(transfer.id, nextStatus);
  }, []);

  const handleSendReply = useCallback(
    async (transfer: FileTransfer, replyText: string, markDone = false) => {
      if (transfer.transferMode === 'wifi') {
        const updated = await updateLocalWifiReply(transfer.id, replyText, markDone);
        if (updated) {
          setWifiTransfers((prev) =>
            prev.map((item) => (item.id === updated.id ? updated : item))
          );
        }
        await syncLocalWifiReceiptReply(transfer.id, replyText, markDone);
        return;
      }
      await sendCloudTransferReply(transfer.id, replyText, markDone);
    },
    []
  );

  const handleDeleteTransfer = useCallback(
    async (transfer: FileTransfer) => {
      if (previewItem?.id === transfer.id) {
        setPreviewItem(null);
      }
      if (transfer.transferMode === 'wifi') {
        await deleteLocalWifiTransfer(transfer.id);
        setWifiTransfers((prev) => prev.filter((item) => item.id !== transfer.id));
        void deleteSentReceiptBestEffort(transfer.id);
        return;
      }
      await removeTransfer(transfer);
    },
    [previewItem]
  );

  const handleDeleteTransfers = useCallback(
    async (items: FileTransfer[]) => {
      if (items.length === 0) return;
      const deletingIds = new Set(items.map((item) => item.id));
      if (previewItem && deletingIds.has(previewItem.id)) {
        setPreviewItem(null);
      }

      const wifiItems = items.filter((item) => item.transferMode === 'wifi');
      const cloudItems = items.filter((item) => item.transferMode !== 'wifi');

      const tasks: Promise<unknown>[] = [];

      if (wifiItems.length > 0) {
        for (const item of wifiItems) {
          tasks.push(deleteLocalWifiTransfer(item.id));
          tasks.push(deleteSentReceiptBestEffort(item.id));
        }
        setWifiTransfers((prev) => prev.filter((item) => !deletingIds.has(item.id)));
      }

      for (const item of cloudItems) {
        tasks.push(removeTransfer(item));
      }

      const results = await Promise.allSettled(tasks);
      const firstRejected = results.find(
        (res): res is PromiseRejectedResult => res.status === 'rejected'
      );
      if (firstRejected) {
        throw firstRejected.reason instanceof Error
          ? firstRejected.reason
          : new Error('Some messages could not be deleted.');
      }
    },
    [previewItem]
  );

  // Keep preview modal synchronized if transfer status changes while open
  const resolvedPreviewTransfer = useMemo(() => {
    if (!previewItem) return null;
    if (previewItem.senderRole === 'Office PC') return previewItem;
    return transfers.find((t) => t.id === previewItem.id) ?? previewItem;
  }, [previewItem, transfers]);

  return (
    <>
      <DesktopMessengerView
        myPc={myPc}
        officePcs={officePcs}
        onSelectMyPc={onSelectMyPc}
        onAddPc={onAddPc}
        onRenamePc={onRenamePc}
        onDeletePc={onDeletePc}
        onSignOut={onSignOut}
        onlinePeers={onlinePeers}
        mySessionId={mySessionId}
        pcMessages={pcMessages}
        onLocalPcWifiMessageSent={(msg) => {
          setWifiPcMessages((prev) => {
            const withoutDup = prev.filter((item) => item.id !== msg.id);
            return [...withoutDup, msg];
          });
        }}
        onLocalPcWifiMessagesDeleted={(ids) => {
          const idSet = new Set(ids);
          setWifiPcMessages((prev) => prev.filter((item) => !idSet.has(item.id)));
          if (previewItem && idSet.has(previewItem.id)) {
            setPreviewItem(null);
          }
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
        onOpenPreview={(item) => setPreviewItem(item)}
        onToggleStatus={handleToggleStatus}
        onSendReply={handleSendReply}
        onDeleteTransfer={handleDeleteTransfer}
        onDeleteTransfers={handleDeleteTransfers}
      />

      <FilePreviewModal
        transfer={resolvedPreviewTransfer}
        onClose={() => setPreviewItem(null)}
        onToggleStatus={handleToggleStatus}
      />
    </>
  );
}

function OfficeAuthenticatedApp() {
  const [myPc, setMyPc] = useState<OfficePcName | null>(() => loadSavedOfficePcIdentity());
  const [officePcs, setOfficePcs] = useState<OfficePc[]>([]);
  const [officePcsLoaded, setOfficePcsLoaded] = useState(false);

  useEffect(() => {
    const unsub = subscribeOfficePcs((pcs) => {
      setOfficePcs(pcs);
      setOfficePcsLoaded(true);
    });
    void seedDefaultOfficePcsIfEmpty();
    return unsub;
  }, []);

  const effectiveOfficePcs = useMemo(
    () => (officePcsLoaded && officePcs.length > 0 ? officePcs : [...FALLBACK_OFFICE_PCS]),
    [officePcs, officePcsLoaded]
  );

  const handleSignOut = useCallback(() => {
    void signOutOffice();
  }, []);

  const handleSelectPc = useCallback((pc: OfficePcName) => {
    const saved = saveOfficePcIdentity(pc);
    setMyPc(saved);
  }, []);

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
        saveOfficePcIdentity(cleanName);
        setMyPc(cleanName);
      }
      return cleanName;
    },
    [effectiveOfficePcs, myPc]
  );

  const handleDeletePc = useCallback(
    async (pc: OfficePc): Promise<void> => {
      await deleteOfficePc(pc.id);
      if (pc.name === myPc) {
        const remaining = effectiveOfficePcs.filter((item) => item.id !== pc.id);
        if (remaining.length > 0) {
          const fallback = saveOfficePcIdentity(remaining[0].name);
          setMyPc(fallback);
        } else {
          clearOfficePcIdentity();
          setMyPc(null);
        }
      }
    },
    [effectiveOfficePcs, myPc]
  );

  if (!myPc) {
    return (
      <OfficePcIdentityPicker
        officePcs={effectiveOfficePcs}
        onSelectPc={handleSelectPc}
        onAddPc={handleAddPc}
        onSignOut={handleSignOut}
      />
    );
  }

  return (
    <OfficeDeskWorkspace
      myPc={myPc}
      officePcs={effectiveOfficePcs}
      onSelectMyPc={handleSelectPc}
      onAddPc={handleAddPc}
      onRenamePc={handleRenamePc}
      onDeletePc={handleDeletePc}
      onSignOut={handleSignOut}
    />
  );
}

function SiteDropRouter() {
  const isOfficeRoute = useIsOfficeRoute();
  const [authReady, setAuthReady] = useState(false);
  const [officeUser, setOfficeUser] = useState<User | null>(null);

  useEffect(() => {
    return subscribeOfficeAuth((user) => {
      setOfficeUser(user);
      setAuthReady(true);
    });
  }, []);

  if (!authReady) {
    if (isOfficeRoute) {
      return (
        <div className="min-h-[100dvh] w-full bg-[#F1F5F9] flex items-center justify-center p-4">
          <div className="flex items-center gap-2.5 text-sm font-medium text-slate-500">
            <Loader2 className="w-4 h-4 animate-spin text-slate-600" />
            <span>Checking office session...</span>
          </div>
        </div>
      );
    }
    return <div className="h-[100dvh] w-full bg-[#e6ecf2]" />;
  }

  // Signed-in Office PCs open directly into the Office Dashboard even on root "/" (installed PWA launch)
  if (officeUser) {
    return <OfficeAuthenticatedApp />;
  }

  if (isOfficeRoute) {
    return <OfficeLoginView />;
  }

  return <StaffPublicApp />;
}

export default function App() {
  return (
    <ErrorBoundary>
      <SiteDropRouter />
    </ErrorBoundary>
  );
}
