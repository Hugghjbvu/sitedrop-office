import { useCallback, useEffect, useMemo, useState } from 'react';
import { collection, doc, limit, onSnapshot, query, where } from 'firebase/firestore';
import { ErrorBoundary } from './components/ErrorBoundary';
import { FilePreviewModal } from './components/FilePreviewModal';
import { OfficeInboxView } from './components/OfficeInboxView';
import { StaffUploadView } from './components/StaffUploadView';
import { TopBar } from './components/TopBar';
import { db, handleFirestoreError, OperationType } from './lib/firebase';
import {
  ensureSharedOffice,
  removeTransfer,
  renameOffice,
  setTransferStatus,
} from './lib/officeStore';
import {
  DEFAULT_OFFICE_NAME,
  SHARED_OFFICE_ID,
  type AppView,
  type FileTransfer,
  type TargetPc,
} from './types';
import { sanitizeTargetPc } from './lib/validation';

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

function SiteDropWorkspace() {
  const isDesktop = useIsDesktop();
  const [desktopView, setDesktopView] = useState<AppView>('inbox');
  const [officeName, setOfficeName] = useState<string>(DEFAULT_OFFICE_NAME);
  const [receivingPc, setReceivingPc] = useState<TargetPc>(() => {
    if (typeof window === 'undefined') return 'All PCs';
    return sanitizeTargetPc(localStorage.getItem(RECEIVING_PC_STORAGE_KEY));
  });

  const [transfers, setTransfers] = useState<FileTransfer[]>([]);
  const [transfersLoading, setTransfersLoading] = useState(true);
  const [listenerError, setListenerError] = useState<Error | null>(null);

  const [previewTransferId, setPreviewTransferId] = useState<string | null>(null);

  if (listenerError) {
    throw listenerError;
  }

  useEffect(() => {
    localStorage.setItem(RECEIVING_PC_STORAGE_KEY, receivingPc);
  }, [receivingPc]);

  // Mobile (<900px) is strictly locked to Staff Upload; Desktop (>=900px) opens directly in Inbox
  const activeView: AppView = isDesktop ? desktopView : 'upload';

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

  // Only subscribe to Office PC Inbox transfers on Desktop (>=900px)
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
            createdAt: data.createdAt ?? null,
            updatedAt: data.updatedAt ?? null,
          };
        });

        list.sort((a, b) => {
          const timeA = a.createdAt ? a.createdAt.toMillis() : Number.MAX_SAFE_INTEGER;
          const timeB = b.createdAt ? b.createdAt.toMillis() : Number.MAX_SAFE_INTEGER;
          if (timeB !== timeA) return timeB - timeA;
          return a.id.localeCompare(b.id);
        });

        setTransfers(list);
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

  const previewTransfer = useMemo(
    () => (isDesktop ? transfers.find((t) => t.id === previewTransferId) ?? null : null),
    [isDesktop, transfers, previewTransferId]
  );

  const handleToggleStatus = useCallback(async (transfer: FileTransfer) => {
    const nextStatus = transfer.status === 'pending' ? 'done' : 'pending';
    await setTransferStatus(transfer.id, nextStatus);
  }, []);

  const handleDeleteTransfer = useCallback(
    async (transfer: FileTransfer) => {
      if (previewTransferId === transfer.id) {
        setPreviewTransferId(null);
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
