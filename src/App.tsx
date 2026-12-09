import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { collection, doc, limit, onSnapshot, query, where } from 'firebase/firestore';
import { ErrorBoundary } from './components/ErrorBoundary';
import { FilePreviewModal } from './components/FilePreviewModal';
import { OfficeInboxView } from './components/OfficeInboxView';
import { StaffUploadView } from './components/StaffUploadView';
import { TopBar } from './components/TopBar';
import {
  isDirectoryPickerSupported,
  loadPersistedSavedIds,
  persistSavedIds,
  pickAutoSaveDirectory,
  saveTransferBlobToFolder,
  type AutoSaveTarget,
} from './lib/autoSaveFolder';
import { db, handleFirestoreError, OperationType } from './lib/firebase';
import {
  deleteLocalWifiTransfer,
  loadLocalWifiTransfers,
  updateLocalWifiStatus,
} from './lib/localWifiStore';
import {
  downloadTransferBlob,
  ensureSharedOffice,
  removeTransfer,
  renameOffice,
  setTransferStatus,
} from './lib/officeStore';
import { hasSharedQueryParam } from './lib/shareTarget';
import { sanitizeTargetPc, sanitizeTransferMode } from './lib/validation';
import {
  getOrCreatePcSessionId,
  startOfficePresenceHeartbeat,
  startWebRtcReceiver,
} from './lib/webrtcP2P';
import {
  DEFAULT_OFFICE_NAME,
  SHARED_OFFICE_ID,
  type AppView,
  type FileTransfer,
  type TargetPc,
} from './types';

const DESKTOP_MEDIA_QUERY = '(min-width: 900px)';
const RECEIVING_PC_STORAGE_KEY = 'sitedrop_receiving_pc';

function useIsDesktop(): boolean {
  const [isDesktop, setIsDesktop] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    return window.matchMedia(DESKTOP_MEDIA_QUERY).matches;
  });

  useEffect(() => {
    const mq = window.matchMedia(DESKTOP_MEDIA_QUERY);
    const onChange = (event: MediaQueryListEvent) => setIsDesktop(event.matches);
    setIsDesktop(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  return isDesktop;
}

function matchesReceivingPc(transfer: FileTransfer, receivingPc: TargetPc): boolean {
  if (receivingPc === 'All PCs') return true;
  return transfer.targetPc === receivingPc || transfer.targetPc === 'All PCs';
}

function SiteDropWorkspace() {
  const isDesktop = useIsDesktop();
  const [desktopView, setDesktopView] = useState<AppView>(() =>
    hasSharedQueryParam() ? 'upload' : 'inbox'
  );
  const [officeName, setOfficeName] = useState<string>(DEFAULT_OFFICE_NAME);
  const [receivingPc, setReceivingPc] = useState<TargetPc>(() => {
    if (typeof window === 'undefined') return 'All PCs';
    return sanitizeTargetPc(localStorage.getItem(RECEIVING_PC_STORAGE_KEY));
  });

  const [cloudTransfers, setCloudTransfers] = useState<FileTransfer[]>([]);
  const [wifiTransfers, setWifiTransfers] = useState<FileTransfer[]>([]);
  const [transfersLoading, setTransfersLoading] = useState(true);
  const [listenerError, setListenerError] = useState<Error | null>(null);

  const [previewTransferId, setPreviewTransferId] = useState<string | null>(null);

  // Auto-Save to PC Folder state (Desktop PC Inbox only)
  const [autoSaveTarget, setAutoSaveTarget] = useState<AutoSaveTarget | null>(null);
  const [autoSaveError, setAutoSaveError] = useState<string | null>(null);
  const [savedTransferIds, setSavedTransferIds] = useState<Set<string>>(() =>
    typeof window === 'undefined' ? new Set() : loadPersistedSavedIds()
  );

  const presenceControllerRef = useRef<{
    updateReceivingPc: (pc: TargetPc) => void;
    stop: () => void;
  } | null>(null);

  // Track baseline IDs that existed before Auto-Save was enabled + currently in-flight writes
  const autoSaveBaselineIdsRef = useRef<Set<string>>(new Set());
  const autoSaveInFlightIdsRef = useRef<Set<string>>(new Set());
  const savedIdsRef = useRef<Set<string>>(savedTransferIds);
  const autoSaveTargetRef = useRef<AutoSaveTarget | null>(autoSaveTarget);
  const receivingPcRef = useRef<TargetPc>(receivingPc);

  if (listenerError) {
    throw listenerError;
  }

  useEffect(() => {
    savedIdsRef.current = savedTransferIds;
  }, [savedTransferIds]);

  useEffect(() => {
    autoSaveTargetRef.current = autoSaveTarget;
  }, [autoSaveTarget]);

  useEffect(() => {
    receivingPcRef.current = receivingPc;
    localStorage.setItem(RECEIVING_PC_STORAGE_KEY, receivingPc);
    presenceControllerRef.current?.updateReceivingPc(receivingPc);
  }, [receivingPc]);

  // Mobile (<900px) is strictly locked to Staff Upload; Desktop (>=900px) opens directly in Inbox
  const activeView: AppView = isDesktop ? desktopView : 'upload';

  const autoSaveTransferIfEligible = useCallback(async (transfer: FileTransfer) => {
    const target = autoSaveTargetRef.current;
    if (!target) return;
    if (!matchesReceivingPc(transfer, receivingPcRef.current)) return;
    if (savedIdsRef.current.has(transfer.id)) return;
    if (autoSaveBaselineIdsRef.current.has(transfer.id)) return;
    if (autoSaveInFlightIdsRef.current.has(transfer.id)) return;

    autoSaveInFlightIdsRef.current.add(transfer.id);
    try {
      let blob: Blob;
      try {
        blob = await downloadTransferBlob(transfer);
      } catch (firstErr) {
        // If a multi-chunk Cloud transfer is still finishing its last chunks, retry once more
        if (transfer.transferMode === 'cloud') {
          await new Promise((resolve) => setTimeout(resolve, 2_000));
          blob = await downloadTransferBlob(transfer);
        } else {
          throw firstErr;
        }
      }

      // Confirm Auto-Save wasn't turned off while downloading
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
      // If folder permission was revoked or lost, turn Auto-Save off gracefully
      if (err instanceof DOMException && err.name === 'NotAllowedError') {
        setAutoSaveTarget(null);
        setAutoSaveError('Folder write permission ended. Click "Auto-Save Folder" to re-enable.');
      }
    } finally {
      autoSaveInFlightIdsRef.current.delete(transfer.id);
    }
  }, []);

  // Ensure the shared "Main Site Office" document exists and sync its display name
  useEffect(() => {
    let cancelled = false;

    void ensureSharedOffice()
      .then((office) => {
        if (!cancelled) setOfficeName(office.name);
      })
      .catch((error) => {
        if (!cancelled) {
          setListenerError(error instanceof Error ? error : new Error(String(error)));
        }
      });

    const officePath = `offices/${SHARED_OFFICE_ID}`;
    const unsubscribeOffice = onSnapshot(
      doc(db, 'offices', SHARED_OFFICE_ID),
      (snap) => {
        if (snap.exists()) {
          const data = snap.data();
          if (typeof data.name === 'string' && data.name.trim()) {
            setOfficeName(data.name);
          }
        }
      },
      (error) => {
        try {
          handleFirestoreError(error, OperationType.GET, officePath);
        } catch (wrapped) {
          setListenerError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
        }
      }
    );

    return () => {
      cancelled = true;
      unsubscribeOffice();
    };
  }, []);

  // Load any previously received local Direct Wi-Fi files on Desktop
  useEffect(() => {
    if (!isDesktop) return;
    let cancelled = false;
    void loadLocalWifiTransfers().then((items) => {
      if (!cancelled) setWifiTransfers(items);
    });
    return () => {
      cancelled = true;
    };
  }, [isDesktop]);

  // Publish live online presence heartbeat every 15s & listen for Direct Wi-Fi P2P transfers on Desktop
  useEffect(() => {
    if (!isDesktop) return;

    const sessionId = getOrCreatePcSessionId();
    const presence = startOfficePresenceHeartbeat(sessionId, receivingPc, ensureSharedOffice);
    presenceControllerRef.current = presence;

    const stopReceiver = startWebRtcReceiver({
      sessionId,
      onFileReceived: (transfer) => {
        setWifiTransfers((prev) => {
          const withoutDup = prev.filter((item) => item.id !== transfer.id);
          return [transfer, ...withoutDup];
        });
        // Immediately auto-save newly received Direct Wi-Fi files when Auto-Save is ON
        void autoSaveTransferIfEligible(transfer);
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
    // receivingPc updates are pushed via presenceControllerRef without restarting WebRTC receiver
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isDesktop, autoSaveTransferIfEligible]);

  // Only subscribe to Office PC Inbox Cloud transfers on Desktop (>=900px)
  useEffect(() => {
    if (!isDesktop) {
      setPreviewTransferId(null);
      return;
    }

    setTransfersLoading(true);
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
            senderRole:
              data.senderRole === 'CEO' || data.senderRole === 'Manager'
                ? data.senderRole
                : 'Staff',
            senderName: String(data.senderName || ''),
            fileName: String(data.fileName || 'Untitled file'),
            fileExt: String(data.fileExt || 'bin'),
            mimeType: String(data.mimeType || 'application/octet-stream'),
            fileSize: typeof data.fileSize === 'number' ? data.fileSize : 0,
            chunkCount: typeof data.chunkCount === 'number' ? data.chunkCount : 1,
            taskTag:
              data.taskTag === 'Print' || data.taskTag === 'Email'
                ? data.taskTag
                : 'Save',
            note: String(data.note || ''),
            status: data.status === 'done' ? 'done' : 'pending',
            targetPc: sanitizeTargetPc(data.targetPc),
            transferMode: sanitizeTransferMode(data.transferMode),
            createdAt: data.createdAt ?? null,
            updatedAt: data.updatedAt ?? null,
          };
        });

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
  }, [isDesktop]);

  // Merge Direct Wi-Fi transfers and Cloud transfers chronologically (newest first)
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

  // Automatically save newly arriving Cloud (or Wi-Fi) transfers while Auto-Save is ON
  useEffect(() => {
    if (!isDesktop || !autoSaveTarget) return;
    for (const transfer of transfers) {
      if (
        matchesReceivingPc(transfer, receivingPc) &&
        !autoSaveBaselineIdsRef.current.has(transfer.id) &&
        !savedIdsRef.current.has(transfer.id) &&
        !autoSaveInFlightIdsRef.current.has(transfer.id)
      ) {
        void autoSaveTransferIfEligible(transfer);
      }
    }
  }, [isDesktop, autoSaveTarget, transfers, receivingPc, autoSaveTransferIfEligible]);

  const handleToggleAutoSave = useCallback(async () => {
    setAutoSaveError(null);

    if (autoSaveTarget) {
      setAutoSaveTarget(null);
      return;
    }

    if (!isDirectoryPickerSupported()) {
      setAutoSaveError('Auto-Save Folder requires Chrome or Edge on desktop.');
      return;
    }

    try {
      const target = await pickAutoSaveDirectory();
      if (!target) return;

      // Record currently existing inbox items so only newly arriving files are auto-saved
      const existingIds = new Set<string>();
      for (const item of transfers) {
        existingIds.add(item.id);
      }
      autoSaveBaselineIdsRef.current = existingIds;
      setAutoSaveTarget(target);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Could not access the selected folder.';
      setAutoSaveError(message);
    }
  }, [autoSaveTarget, transfers]);

  const previewTransfer = useMemo(
    () => (isDesktop ? transfers.find((t) => t.id === previewTransferId) ?? null : null),
    [isDesktop, transfers, previewTransferId]
  );

  const handleToggleStatus = useCallback(async (transfer: FileTransfer) => {
    const nextStatus = transfer.status === 'pending' ? 'done' : 'pending';
    if (transfer.transferMode === 'wifi') {
      const updated = await updateLocalWifiStatus(transfer.id, nextStatus);
      if (updated) {
        setWifiTransfers((prev) =>
          prev.map((item) => (item.id === updated.id ? updated : item))
        );
      }
      return;
    }
    await setTransferStatus(transfer.id, nextStatus);
  }, []);

  const handleDeleteTransfer = useCallback(
    async (transfer: FileTransfer) => {
      if (previewTransferId === transfer.id) {
        setPreviewTransferId(null);
      }
      if (transfer.transferMode === 'wifi') {
        await deleteLocalWifiTransfer(transfer.id);
        setWifiTransfers((prev) => prev.filter((item) => item.id !== transfer.id));
        return;
      }
      await removeTransfer(transfer);
    },
    [previewTransferId]
  );

  const handleRenameOffice = useCallback(async (nextName: string) => {
    const saved = await renameOffice(nextName);
    setOfficeName(saved);
  }, []);

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      <TopBar
        isDesktop={isDesktop}
        activeView={activeView}
        receivingPc={receivingPc}
        onSelectReceivingPc={setReceivingPc}
        autoSaveActive={Boolean(autoSaveTarget)}
        autoSaveFolderName={autoSaveTarget?.rootName ?? null}
        onToggleAutoSave={() => void handleToggleAutoSave()}
        onSelectView={setDesktopView}
      />

      <main className="flex-1">
        {activeView === 'upload' ? (
          <StaffUploadView />
        ) : (
          <OfficeInboxView
            officeName={officeName}
            receivingPc={receivingPc}
            transfers={transfers}
            savedTransferIds={savedTransferIds}
            autoSaveError={autoSaveError}
            onDismissAutoSaveError={() => setAutoSaveError(null)}
            loading={transfersLoading}
            onRenameOffice={handleRenameOffice}
            onOpenPreview={(item) => setPreviewTransferId(item.id)}
            onToggleStatus={handleToggleStatus}
            onDeleteTransfer={handleDeleteTransfer}
          />
        )}
      </main>

      {isDesktop && (
        <FilePreviewModal
          transfer={previewTransfer}
          onClose={() => setPreviewTransferId(null)}
          onToggleStatus={handleToggleStatus}
        />
      )}
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <SiteDropWorkspace />
    </ErrorBoundary>
  );
}
