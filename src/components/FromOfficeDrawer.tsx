import { useEffect, useState } from 'react';
import { Download, Eye, Inbox, Loader2, Trash2, X } from 'lucide-react';
import { deleteOfficeReturn, downloadOfficeReturnBlob } from '../lib/officeStore';
import {
  formatFileSize,
  formatRelativeTime,
  getFileCategory,
  isPreviewableInBrowser,
} from '../lib/validation';
import type { OfficeReturn } from '../types';
import { FileTypeIcon } from './FileTypeIcon';

interface FromOfficeDrawerProps {
  open: boolean;
  items: OfficeReturn[];
  onClose: () => void;
}

export function FromOfficeDrawer({ open, items, onClose }: FromOfficeDrawerProps) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [viewer, setViewer] = useState<{ item: OfficeReturn; url: string } | null>(null);

  useEffect(() => {
    return () => {
      if (viewer?.url) URL.revokeObjectURL(viewer.url);
    };
  }, [viewer]);

  if (!open) return null;

  const closeViewer = () => {
    if (viewer?.url) URL.revokeObjectURL(viewer.url);
    setViewer(null);
  };

  const handleDownload = async (item: OfficeReturn) => {
    setErrorMsg(null);
    setBusyId(item.id);
    try {
      const blob = await downloadOfficeReturnBlob(item);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = item.fileName;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not download file.');
    } finally {
      setBusyId(null);
    }
  };

  const handleView = async (item: OfficeReturn) => {
    setErrorMsg(null);
    setBusyId(item.id);
    try {
      const blob = await downloadOfficeReturnBlob(item);
      const url = URL.createObjectURL(blob);
      setViewer((prev) => {
        if (prev?.url) URL.revokeObjectURL(prev.url);
        return { item, url };
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not open file.');
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (item: OfficeReturn) => {
    setErrorMsg(null);
    setBusyId(item.id);
    try {
      await deleteOfficeReturn(item);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not remove file.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Files from Office PC"
      className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs flex justify-end animate-backdrop-in"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          closeViewer();
          onClose();
        }
      }}
    >
      <div className="w-full max-w-md bg-white h-full flex flex-col shadow-2xl animate-drawer-right">
        <div className="px-4 py-3.5 border-b border-slate-200 flex items-center justify-between gap-2 shrink-0">
          <div className="inline-flex items-center gap-2">
            <Inbox className="w-4 h-4 text-amber-600 shrink-0" />
            <h2 className="font-display text-sm font-bold text-slate-900">
              From Office ({items.length})
            </h2>
          </div>
          <button
            type="button"
            onClick={() => {
              closeViewer();
              onClose();
            }}
            aria-label="Close drawer"
            className="min-h-[36px] min-w-[36px] flex items-center justify-center text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-lg cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {errorMsg && (
          <div className="mx-4 mt-3 px-3 py-2 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
            {errorMsg}
          </div>
        )}

        {viewer ? (
          <div className="flex-1 flex flex-col overflow-hidden bg-slate-100">
            <div className="px-4 py-2.5 bg-white border-b border-slate-200 flex items-center justify-between gap-2">
              <p className="text-xs font-semibold text-slate-900 truncate flex-1">
                {viewer.item.fileName}
              </p>
              <a
                href={viewer.url}
                download={viewer.item.fileName}
                className="px-2.5 py-1 bg-slate-900 text-white text-xs font-semibold rounded-md inline-flex items-center gap-1 shrink-0"
              >
                <Download className="w-3 h-3" />
                <span>Download</span>
              </a>
              <button
                type="button"
                onClick={closeViewer}
                className="px-2.5 py-1 bg-slate-100 text-slate-700 text-xs font-semibold rounded-md shrink-0 cursor-pointer"
              >
                Back
              </button>
            </div>
            <div className="flex-1 overflow-auto flex items-center justify-center p-3">
              {getFileCategory(viewer.item.fileExt) === 'PDF' ? (
                <iframe
                  src={viewer.url}
                  title={viewer.item.fileName}
                  className="w-full h-full min-h-[70vh] border-0 bg-white rounded-lg"
                />
              ) : (
                <img
                  src={viewer.url}
                  alt={viewer.item.fileName}
                  className="max-w-full max-h-[75vh] object-contain rounded-lg bg-white border border-slate-200"
                />
              )}
            </div>
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto p-3 space-y-2">
            {items.length === 0 ? (
              <div className="py-16 px-4 text-center">
                <p className="text-sm font-semibold text-slate-800">No files from office yet</p>
                <p className="text-xs text-slate-500 mt-1">
                  Files sent back from the Office PC appear here.
                </p>
              </div>
            ) : (
              items.map((item) => {
                const time = formatRelativeTime(item.createdAt ? item.createdAt.toDate() : null);
                const isBusy = busyId === item.id;
                const canPreview =
                  isPreviewableInBrowser(item.fileExt) && item.fileExt.toLowerCase() !== 'heic';

                return (
                  <div
                    key={item.id}
                    className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-2"
                  >
                    <div className="flex items-start gap-2.5">
                      <FileTypeIcon ext={item.fileExt} size="sm" />
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-semibold text-slate-900 truncate">
                          {item.fileName}
                        </p>
                        <p className="text-[11px] text-slate-500 font-mono tabular-nums mt-0.5">
                          From {item.fromPc} · To {item.recipientRole} ·{' '}
                          {formatFileSize(item.fileSize)} · {time.relative}
                        </p>
                        {item.note && (
                          <p className="text-xs text-slate-700 mt-1 bg-white border border-slate-200/80 rounded-md px-2 py-1">
                            {item.note}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center justify-end gap-1.5 pt-0.5">
                      {canPreview && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleView(item)}
                          className="min-h-[34px] px-3 py-1 bg-white border border-slate-200 hover:bg-slate-100 text-slate-800 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                        >
                          {isBusy ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Eye className="w-3.5 h-3.5" />
                          )}
                          <span>View</span>
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleDownload(item)}
                        className="min-h-[34px] px-3 py-1 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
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
                        disabled={isBusy}
                        onClick={() => void handleDelete(item)}
                        aria-label={`Remove ${item.fileName}`}
                        className="min-h-[34px] min-w-[34px] flex items-center justify-center text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg cursor-pointer disabled:opacity-40"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>
    </div>
  );
}
