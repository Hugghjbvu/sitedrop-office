import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Timestamp, collection, limit, onSnapshot, query, where } from 'firebase/firestore';
import { DesktopMessengerView } from './components/DesktopMessengerView';
import { ErrorBoundary } from './components/ErrorBoundary';
import { FilePreviewModal } from './components/FilePreviewModal';
import { MobileMessengerView } from './components/MobileMessengerView';
import { OfficeLoginView, OfficePcIdentityPicker } from './components/OfficeLoginView';
import {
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
import { subscribeStaffProfiles } from './lib/staffProfilesStore';
import { db, handleFirestoreError, OperationType } from './lib/firebase';
import { getFriendlyErrorMessage } from './lib/friendlyErrors';
import { loadLocalPcWifiMessages } from './lib/localPcWifiStore';
import {
  loadLocalWifiTransfers,
  updateLocalWifiReply,
  updateLocalWifiStatus,
} from './lib/localWifiStore';
import type { User } from 'firebase/auth';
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
  updateOfficePcLanInfo,
} from './lib/officePcsStore';
import {
  extractNonLoopbackIpv4s,
  normalizeLanPort,
} from './lib/lanTransfer';
import {
  downloadTransferBlob,
  ensureSharedOffice,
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
  extractSafeExtension,
  generateTransferDocId,
  inferExtensionFromMimeType,
  inferMimeTypeFromFile,
  isTextOnlyTransfer,
  isVoiceOnlyTransfer,
  sanitizeFileName,
  sanitizeNote,
  sanitizeSenderAvatar,
  sanitizeSenderName,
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
  BLUEPRINT_LIMITS,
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
        officePcs={officePcs}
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
  officePcsLoaded: boolean;
  onSelectMyPc: (pc: OfficePcName) => void;
  onAddPc: (name: string) => Promise<OfficePc>;
  onRenamePc: (pc: OfficePc, nextName: string) => Promise<string>;
  onDeletePc: (pc: OfficePc) => Promise<void>;
  onSignOut: () => void;
}

function OfficeDeskWorkspace({
  myPc,
  officePcs,
  officePcsLoaded,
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
  const [staffAvatars, setStaffAvatars] = useState<Record<string, string>>({});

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

  const autoSaveBaselineIdsRef = useRef<Set<string>>(new Set());
  const autoSaveInFlightIdsRef = useRef<Set<string>>(new Set());
  const savedIdsRef = useRef<Set<string>>(savedTransferIds);
  const autoSaveTargetRef = useRef<AutoSaveTarget | null>(autoSaveTarget);
  const myPcRef = useRef<OfficePcName>(myPc);
  const alertsEnabledRef = useRef<boolean>(alertsEnabled);
  const alertedIdsRef = useRef<Set<string>>(new Set());
  const knownCloudIdsRef = useRef<Set<string>>(new Set());
  const hasLoadedCloudSnapshotRef = useRef<boolean>(false);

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
    if (!isDesktopAutoSaveAvailable()) return;
    let cancelled = false;
    void loadDesktopAutoSaveTarget()
      .then((target) => {
        if (cancelled || !target) return;
        autoSaveTargetRef.current = target;
        setAutoSaveTarget(target);
      })
      .catch((err) => {
        console.error('[SiteDrop Desktop Auto-Save] Failed to load config:', err);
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

  // Publish this Office PC's local LAN IP(s) and port to its office_pcs Firestore doc
  // so Android Staff devices can reach Fast LAN even on routers that block UDP broadcast.
  useEffect(() => {
    if (!activePcDocId) return;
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
  }, [activePcDocId, myPc]);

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

      // Store ONLY lightweight metadata — file is already saved once on disk at savedPath by Desktop app.
      // Never fetch(), buffer into Blob/ArrayBuffer/IndexedDB/Cache, or re-save via Auto-Save.
      const transfer: FileTransfer = {
        id: transferId,
        officeId: SHARED_OFFICE_ID,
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
        targetPc: sanitizeTargetPc(decodedTargetPc || myPcRef.current),
        transferMode: 'wifi',
        pcReply: '',
        createdAt: nowTs,
        updatedAt: nowTs,
      };

      // Already saved once on disk by SiteDrop Desktop -> mark as Saved and block auto-save permanently
      autoSaveBaselineIdsRef.current.add(transfer.id);
      savedIdsRef.current.add(transfer.id);
      setSavedTransferIds((prev) => {
        if (prev.has(transfer.id)) return prev;
        const next = new Set(prev);
        next.add(transfer.id);
        persistSavedIds(next);
        return next;
      });
      if (cleanSavedPath) {
        recordSavedTransferPath(transfer.id, cleanSavedPath);
      }

      setWifiTransfers((prev) => {
        const withoutDup = prev.filter((existing) => existing.id !== transfer.id);
        return [transfer, ...withoutDup];
      });

      if (!alertedIdsRef.current.has(transfer.id)) {
        alertedIdsRef.current.add(transfer.id);
        if (alertsEnabledRef.current) {
          notifyIncomingTransfer(transfer);
        }
      }
    });

    return () => {
      if (typeof unsubscribe === 'function') {
        unsubscribe();
      }
    };
  }, []);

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
    // Strict Single-Copy Rule: Fast LAN files are ALREADY saved once on disk at transfer.savedPath
    if (transfer.isLanDirect || transfer.savedPath) return;
    const target = autoSaveTargetRef.current;
    if (!target) return;
    if (isTextOnlyTransfer(transfer) || isVoiceOnlyTransfer(transfer)) return;
    if (!matchesOfficePc(transfer, myPcRef.current)) return;
    if (savedIdsRef.current.has(transfer.id)) return;
    if (autoSaveBaselineIdsRef.current.has(transfer.id)) return;
    if (autoSaveInFlightIdsRef.current.has(transfer.id)) return;

    autoSaveInFlightIdsRef.current.add(transfer.id);
    try {
      let savedOk = false;
      let savedPath: string | undefined;

      if (target.mode === 'desktop') {
        if (transfer.transferMode === 'cloud' && transfer.fileUrl) {
          // Cloud file with URL: let the native desktop app download & write directly
          const res = await saveTransferToDesktopDisk(transfer);
          savedOk = Boolean(res?.ok);
          savedPath = extractSavedPathFromResult(res);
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
          savedOk = Boolean(res?.ok);
          savedPath = extractSavedPathFromResult(res);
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

        await saveTransferBlobToFolder(latestTarget, transfer, blob);
        savedOk = true;
      }

      if (savedOk) {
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
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'NotAllowedError') {
        setAutoSaveTarget(null);
        setAutoSaveError('Folder write permission ended. Click "Auto-Save" to re-enable.');
      }
    } finally {
      autoSaveInFlightIdsRef.current.delete(transfer.id);
    }
  }, [recordSavedTransferPath]);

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
      const adapted = pcMessageToTransferAdapter(message);
      let savedOk = false;
      let savedPath: string | undefined;

      if (target.mode === 'desktop') {
        if (message.transferMode === 'cloud' && message.fileUrl) {
          const res = await saveTransferToDesktopDisk(adapted);
          savedOk = Boolean(res?.ok);
          savedPath = extractSavedPathFromResult(res);
        } else {
          const blob = await downloadPcMessageBlob(message);
          if (!autoSaveTargetRef.current) return;
          const res = await saveTransferToDesktopDisk(adapted, blob);
          savedOk = Boolean(res?.ok);
          savedPath = extractSavedPathFromResult(res);
        }
      } else {
        const blob = await downloadPcMessageBlob(message);
        const latestTarget = autoSaveTargetRef.current;
        if (!latestTarget || latestTarget.mode !== 'browser') return;

        await saveTransferBlobToFolder(latestTarget, adapted, blob);
        savedOk = true;
      }

      if (savedOk) {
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
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'NotAllowedError') {
        setAutoSaveTarget(null);
        setAutoSaveError('Folder write permission ended. Click "Auto-Save" to re-enable.');
      }
    } finally {
      autoSaveInFlightIdsRef.current.delete(message.id);
    }
  }, [recordSavedTransferPath]);

  // Ensure the shared office document exists
  useEffect(() => {
    void ensureSharedOffice().catch(() => {
      // Handled by listener error boundary if Firestore is unreachable
    });
  }, []);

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
    const unsubReturns = subscribeOfficeReturns(setOfficeReturns);
    const unsubPeers = subscribeOnlineOfficePeers((peers) => {
      setOnlinePeers(peers);
    });
    const unsubStaffProfiles = subscribeStaffProfiles(setStaffAvatars);
    return () => {
      unsubReturns();
      unsubPeers();
      unsubStaffProfiles();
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
          // Mark older historical transfers from before startup as baseline so native auto-save only saves newly arriving files
          for (const item of list) {
            const createdAtMs = item.createdAt ? item.createdAt.toMillis() : null;
            if (createdAtMs !== null && createdAtMs < subscriptionStartedAtMs - 60_000) {
              autoSaveBaselineIdsRef.current.add(item.id);
            }
          }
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
    const pcSubStartedAtMs = Date.now();
    let initialLoaded = false;
    return subscribePcDirectMessages(
      myPc,
      (messages) => {
        if (!initialLoaded) {
          initialLoaded = true;
          for (const msg of messages) {
            const createdAtMs = msg.createdAt ? msg.createdAt.toMillis() : null;
            if (createdAtMs !== null && createdAtMs < pcSubStartedAtMs - 60_000) {
              autoSaveBaselineIdsRef.current.add(msg.id);
            }
          }
        }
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
    const enrich = (item: FileTransfer): FileTransfer => {
      const resolvedPath = item.savedPath || savedTransferPaths[item.id];
      const isSaved = Boolean(
        item.savedLocally || item.isLanDirect || resolvedPath || savedTransferIds.has(item.id)
      );
      if (resolvedPath === item.savedPath && isSaved === Boolean(item.savedLocally)) {
        return item;
      }
      return {
        ...item,
        savedPath: resolvedPath,
        savedLocally: isSaved,
      };
    };
    for (const item of cloudTransfers) {
      byId.set(item.id, enrich(item));
    }
    for (const item of wifiTransfers) {
      byId.set(item.id, enrich(item));
    }
    const merged = Array.from(byId.values());
    merged.sort((a, b) => {
      const timeA = a.createdAt ? a.createdAt.toMillis() : Number.MAX_SAFE_INTEGER;
      const timeB = b.createdAt ? b.createdAt.toMillis() : Number.MAX_SAFE_INTEGER;
      if (timeB !== timeA) return timeB - timeA;
      return a.id.localeCompare(b.id);
    });
    return merged;
  }, [cloudTransfers, wifiTransfers, savedTransferIds, savedTransferPaths]);

  // Merge PC-to-PC Cloud messages and Local Direct Wi-Fi PC messages (oldest first for chat feed)
  const pcMessages = useMemo(() => {
    const byId = new Map<string, PcDirectMessage>();
    const enrichPc = (msg: PcDirectMessage): PcDirectMessage => {
      const resolvedPath = msg.savedPath || savedTransferPaths[msg.id];
      if (!resolvedPath || resolvedPath === msg.savedPath) return msg;
      return { ...msg, savedPath: resolvedPath };
    };
    for (const msg of cloudPcMessages) {
      byId.set(msg.id, enrichPc(msg));
    }
    for (const msg of wifiPcMessages) {
      if (msg.fromPc === myPc || msg.toPc === myPc) {
        byId.set(msg.id, enrichPc(msg));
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
  }, [cloudPcMessages, wifiPcMessages, myPc, savedTransferPaths]);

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

    // Inside the Site Drop Windows Desktop App: let user pick/change permanent folder anytime
    if (isDesktopAutoSaveAvailable()) {
      try {
        const picked = await pickDesktopAutoSaveTarget();
        if (picked === undefined) return; // User canceled dialog
        if (picked) {
          if (!autoSaveTarget) {
            autoSaveBaselineIdsRef.current = new Set([
              ...autoSaveBaselineIdsRef.current,
              ...transfers.map((t) => t.id),
              ...pcMessages.map((m) => m.id),
            ]);
          }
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
      setAutoSaveError(getFriendlyErrorMessage(err));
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
        officePcs={officePcs}
        staffAvatars={staffAvatars}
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
      officePcsLoaded={officePcsLoaded && officePcs.length > 0}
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

  // Fade out the frame-0 branded splash smoothly (300ms ease-out) once auth hydrates and the view paints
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
        }, 340);
      });
    });

    return () => {
      window.cancelAnimationFrame(raf1);
      if (raf2) window.cancelAnimationFrame(raf2);
      if (removeTimer) window.clearTimeout(removeTimer);
    };
  }, [authReady]);

  if (!authReady) {
    // Branded splash overlay (#sitedrop-splash) stays cleanly on top until authReady is true
    return <div className="h-[100dvh] w-full bg-[#f8fafc]" />;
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
