import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  FolderOpen,
  Loader2,
  Printer,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { copyImageUrlToClipboard, copyTextToClipboard } from '../lib/copyImage';
import { getFriendlyErrorMessage } from '../lib/friendlyErrors';
import { downloadTransferBlob } from '../lib/officeStore';
import { openDesktopSavedFileOrFolder } from '../lib/pcAutoSave';
import {
  formatFileSize,
  formatRelativeTime,
  getFileCategory,
  isTextOnlyTransfer,
  visibleTask,
} from '../lib/validation';
import { useAnimatedValue } from '../hooks/useAnimatedMount';
import type { FileTransfer } from '../types';
import { FileTypeIcon } from './FileTypeIcon';

interface FilePreviewModalProps {
  transfer: FileTransfer | null;
  savedLocally?: boolean;
  onClose: () => void;
  onToggleStatus: (transfer: FileTransfer) => Promise<void>;
}

export function FilePreviewModal({
  transfer,
  savedLocally = false,
  onClose,
  onToggleStatus,
}: FilePreviewModalProps) {
  const { renderedValue: activeTransfer, closing } = useAnimatedValue(transfer, 190);
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingLabel, setLoadingLabel] = useState('Loading document...');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [zoomed, setZoomed] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copyingImage, setCopyingImage] = useState(false);
  const [copiedImage, setCopiedImage] = useState(false);

  const pdfIframeRef = useRef<HTMLIFrameElement | null>(null);
  const copyImageTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyImageTimerRef.current !== null) window.clearTimeout(copyImageTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!activeTransfer) {
      setObjectUrl(null);
      setErrorMsg(null);
      setZoomed(false);
      setCopyingImage(false);
      setCopiedImage(false);
      return;
    }

    if (isTextOnlyTransfer(activeTransfer)) {
      setObjectUrl(null);
      setLoading(false);
      setErrorMsg(null);
      setCopied(false);
      setCopyingImage(false);
      setCopiedImage(false);
      return;
    }

    const previewCategory = getFileCategory(activeTransfer.fileExt, activeTransfer.mimeType);
    const directUrl = activeTransfer.fileUrl?.trim() || '';
    const isLanSingleCopy = Boolean(activeTransfer.isLanDirect || activeTransfer.savedPath);
    const canStreamDirectVideo =
      previewCategory === 'Video' && /^(https?:\/\/|file:\/\/)/i.test(directUrl);
    const isLocalFileUrl = /^file:\/\//i.test(directUrl);

    // Strict Single-Copy Rule: never fetch() or buffer Fast LAN files (or large videos) into RAM/Blob/Cache.
    // Open and stream directly from data.fileUrl only when clicked.
    if (isLanSingleCopy || canStreamDirectVideo || isLocalFileUrl) {
      setObjectUrl(directUrl || null);
      setLoading(false);
      setErrorMsg(
        !directUrl && isLanSingleCopy
          ? 'This file is already saved on your PC.'
          : null
      );
      setZoomed(false);
      setCopied(false);
      setCopyingImage(false);
      setCopiedImage(false);
      return;
    }

    let cancelled = false;
    let activeUrl: string | null = null;

    setLoading(true);
    setLoadingLabel(
      activeTransfer.transferMode === 'wifi'
        ? 'Opening Direct Wi-Fi file...'
        : 'Loading document from Cloud...'
    );
    setErrorMsg(null);
    setZoomed(false);
    setCopied(false);
    setCopyingImage(false);
    setCopiedImage(false);

    downloadTransferBlob(activeTransfer, (statusMsg) => {
      if (!cancelled) setLoadingLabel(statusMsg);
    })
      .then((blob) => {
        if (cancelled) return;
        activeUrl = URL.createObjectURL(blob);
        setObjectUrl(activeUrl);
      })
      .catch((error) => {
        if (cancelled) return;
        setErrorMsg(getFriendlyErrorMessage(error));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
      if (activeUrl) URL.revokeObjectURL(activeUrl);
    };
  }, [activeTransfer]);

  useEffect(() => {
    if (!transfer) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [transfer, onClose]);

  if (!activeTransfer) return null;
  const viewTransfer = activeTransfer;

  const isText = isTextOnlyTransfer(viewTransfer);
  const category = getFileCategory(viewTransfer.fileExt, viewTransfer.mimeType);
  const isPdf = !isText && category === 'PDF';
  const isImage = !isText && category === 'Image';
  const isVideo = !isText && category === 'Video';
  const isPlayableVideo =
    isVideo &&
    (['mp4', 'webm'].includes(viewTransfer.fileExt.toLowerCase()) ||
      ['video/mp4', 'video/webm'].includes(
        (viewTransfer.mimeType || '').split(';')[0].trim().toLowerCase()
      ));
  const hasDesktopBridge =
    typeof window !== 'undefined' && Boolean(window.siteDropDesktop);
  const isSavedLocally = Boolean(
    savedLocally || viewTransfer.savedLocally || viewTransfer.isLanDirect || viewTransfer.savedPath
  );
  const showOpenFolder = hasDesktopBridge && isSavedLocally;
  const isDone = viewTransfer.status === 'done';

  const handleOpenFolder = () => {
    void openDesktopSavedFileOrFolder(viewTransfer.savedPath);
  };
  const time = formatRelativeTime(
    viewTransfer.createdAt ? viewTransfer.createdAt.toDate() : null
  );

  const handleCopyMessage = async () => {
    const text = viewTransfer.note.trim() || viewTransfer.fileName;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const textarea = document.createElement('textarea');
        textarea.value = text;
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        document.body.removeChild(textarea);
      }
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2_000);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleCopyImage = async () => {
    if (!objectUrl || copyingImage) return;
    setCopyingImage(true);
    try {
      await copyImageUrlToClipboard(objectUrl);
      setCopiedImage(true);
      if (copyImageTimerRef.current !== null) window.clearTimeout(copyImageTimerRef.current);
      copyImageTimerRef.current = window.setTimeout(() => setCopiedImage(false), 1_500);
    } catch {
      // Clipboard write unavailable or permission denied
    } finally {
      setCopyingImage(false);
    }
  };

  const handleCopyFileLink = async () => {
    const safeUrl =
      viewTransfer.storageAccess === 'private' ? '' : viewTransfer.fileUrl?.trim() || '';
    const payload = safeUrl || viewTransfer.note.trim() || viewTransfer.fileName.trim();
    if (!payload) return;
    try {
      await copyTextToClipboard(payload);
      setCopied(true);
      if (copyImageTimerRef.current !== null) window.clearTimeout(copyImageTimerRef.current);
      copyImageTimerRef.current = window.setTimeout(() => setCopied(false), 1_500);
    } catch {
      // Clipboard write unavailable
    }
  };

  const handlePrint = () => {
    if (!objectUrl) return;

    if (isPdf && pdfIframeRef.current?.contentWindow) {
      try {
        pdfIframeRef.current.contentWindow.focus();
        pdfIframeRef.current.contentWindow.print();
        return;
      } catch {
        // Fall through if iframe print is restricted
      }
    }

    if (isImage) {
      const printFrame = document.createElement('iframe');
      printFrame.style.position = 'fixed';
      printFrame.style.right = '0';
      printFrame.style.bottom = '0';
      printFrame.style.width = '0';
      printFrame.style.height = '0';
      printFrame.style.border = '0';
      document.body.appendChild(printFrame);

      const frameDoc = printFrame.contentDocument;
      if (frameDoc) {
        const styleEl = frameDoc.createElement('style');
        styleEl.textContent =
          '@page { margin: 12mm; } body { margin: 0; display: flex; justify-content: center; align-items: center; } img { max-width: 100%; max-height: 100vh; object-fit: contain; }';
        frameDoc.head.appendChild(styleEl);

        const imgEl = frameDoc.createElement('img');
        imgEl.src = objectUrl;
        imgEl.alt = viewTransfer.fileName;
        imgEl.onload = () => {
          printFrame.contentWindow?.focus();
          printFrame.contentWindow?.print();
          setTimeout(() => {
            if (printFrame.parentNode) printFrame.parentNode.removeChild(printFrame);
          }, 1500);
        };
        frameDoc.body.appendChild(imgEl);
      }
      return;
    }

    window.print();
  };

  const handleToggle = async () => {
    setToggling(true);
    try {
      await onToggleStatus(viewTransfer);
    } finally {
      setToggling(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Preview ${viewTransfer.fileName}`}
      className={`fixed inset-0 z-50 bg-slate-950/55 flex items-center justify-center p-3 sm:p-6 ${
        closing ? 'animate-backdrop-out' : 'animate-backdrop-in'
      }`}
      onClick={(e) => {
        if (e.target === e.currentTarget && !closing) onClose();
      }}
    >
      <div
        className={`w-full max-w-5xl max-h-[92vh] bg-white border border-slate-200 rounded-2xl overflow-hidden flex flex-col shadow-2xl ${
          closing ? 'animate-lightbox-out' : 'animate-lightbox-in'
        }`}
      >
        {/* Header Bar */}
        <div className="px-4 sm:px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 bg-white">
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <FileTypeIcon
              ext={isText ? 'txt' : viewTransfer.fileExt}
              mimeType={isText ? 'text/plain' : viewTransfer.mimeType}
              size="sm"
            />
            <div className="min-w-0">
              <h2 className="font-display text-base font-semibold text-slate-900 truncate">
                {isText ? 'Quick Message' : viewTransfer.fileName}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5 truncate">
                {viewTransfer.senderRole === 'Office PC' ? (
                  <>
                    <span className="font-semibold text-slate-700">
                      {viewTransfer.senderName || 'Office PC'}
                    </span>{' '}
                    · Office PC · To: {viewTransfer.targetPc} ·{' '}
                    {viewTransfer.transferMode === 'wifi' ? 'Direct Wi-Fi' : 'Cloud'} ·{' '}
                  </>
                ) : (
                  <>
                    <span className="font-semibold text-slate-700">{viewTransfer.senderRole}</span>
                    {viewTransfer.senderName ? ` (${viewTransfer.senderName})` : ''} · To:{' '}
                    {viewTransfer.targetPc} ·{' '}
                    {viewTransfer.transferMode === 'wifi' ? 'Direct Wi-Fi' : 'Cloud'} ·{' '}
                    {visibleTask(viewTransfer.id, viewTransfer.taskTag) && <>{viewTransfer.taskTag} ·{' '}</>}
                  </>
                )}
                <span className="font-mono tabular-nums">
                  {isText ? 'Text' : formatFileSize(viewTransfer.fileSize)} · {time.clock}
                </span>
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {viewTransfer.senderRole !== 'Office PC' && (
              <button
                type="button"
                disabled={toggling}
                onClick={() => void handleToggle()}
                className={`min-h-[40px] px-3.5 py-2 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 transition-all duration-150 active:scale-95 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 ${
                  isDone
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800 hover:bg-emerald-100/70'
                    : 'bg-white border-amber-300 text-amber-800 hover:bg-amber-50'
                }`}
              >
                {isDone ? (
                  <>
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span>Done</span>
                  </>
                ) : (
                  <>
                    <Clock className="w-4 h-4 text-amber-600 shrink-0" />
                    <span>Mark Done</span>
                  </>
                )}
              </button>
            )}

            {isText && (
              <button
                type="button"
                onClick={() => void handleCopyMessage()}
                className={`min-h-[40px] px-3.5 py-2 text-xs font-semibold rounded-lg transition-all duration-150 active:scale-95 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer ${
                  copied
                    ? 'bg-emerald-600 text-white'
                    : 'bg-slate-900 hover:bg-slate-800 text-white'
                }`}
              >
                {copied ? (
                  <>
                    <Check className="w-4 h-4 shrink-0" />
                    <span>Copied!</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-4 h-4 shrink-0" />
                    <span>Copy</span>
                  </>
                )}
              </button>
            )}

            {isImage && objectUrl && (
              <button
                type="button"
                disabled={copyingImage}
                onClick={() => void handleCopyImage()}
                className={`min-h-[40px] px-3.5 py-2 text-xs font-semibold rounded-lg transition-all duration-150 active:scale-95 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60 ${
                  copiedImage
                    ? 'bg-emerald-600 text-white'
                    : 'bg-slate-100 hover:bg-slate-200 text-slate-900'
                }`}
              >
                {copyingImage ? (
                  <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                ) : copiedImage ? (
                  <Check className="w-4 h-4 shrink-0" />
                ) : (
                  <Copy className="w-4 h-4 shrink-0" />
                )}
                <span>{copiedImage ? 'Copied' : 'Copy Image'}</span>
              </button>
            )}

            {!isText && !isImage && (
              <button
                type="button"
                onClick={() => void handleCopyFileLink()}
                className={`min-h-[40px] px-3.5 py-2 text-xs font-semibold rounded-lg transition-all duration-150 active:scale-95 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer ${
                  copied
                    ? 'bg-emerald-600 text-white'
                    : 'bg-slate-100 hover:bg-slate-200 text-slate-900'
                }`}
              >
                {copied ? (
                  <Check className="w-4 h-4 shrink-0" />
                ) : (
                  <Copy className="w-4 h-4 shrink-0" />
                )}
                <span>{copied ? 'Copied' : 'Copy'}</span>
              </button>
            )}

            {(isPdf || isImage) && objectUrl && (
              <button
                type="button"
                onClick={handlePrint}
                className="min-h-[40px] px-3.5 py-2 bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold rounded-lg transition-all duration-150 active:scale-95 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Printer className="w-4 h-4 shrink-0" />
                <span>Print</span>
              </button>
            )}

            {!isText &&
              (showOpenFolder ? (
                <button
                  type="button"
                  onClick={handleOpenFolder}
                  className="min-h-[40px] px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg transition-all duration-150 active:scale-95 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <FolderOpen className="w-4 h-4 shrink-0" />
                  <span>Open Folder</span>
                </button>
              ) : objectUrl ? (
                <a
                  href={objectUrl}
                  download={viewTransfer.fileName}
                  className="min-h-[40px] px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg transition-all duration-150 active:scale-95 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <Download className="w-4 h-4 shrink-0" />
                  <span>Download</span>
                </a>
              ) : null)}

            <button
              type="button"
              onClick={onClose}
              aria-label="Close preview"
              className="min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-all duration-150 active:scale-95 cursor-pointer shrink-0"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Instruction Note Strip (for file transfers with a note) */}
        {!isText && viewTransfer.note && (
          <div className="px-4 sm:px-6 py-2.5 bg-amber-50/70 border-b border-amber-200/70 text-sm text-amber-950 flex items-center gap-2">
            <span className="font-semibold shrink-0">Note:</span>
            <span>{viewTransfer.note}</span>
          </div>
        )}

        {/* File Viewer Body */}
        <div className="flex-1 bg-slate-100 overflow-auto min-h-[360px] flex items-center justify-center relative">
          {isText ? (
            <div className="max-w-lg w-full mx-auto bg-white border border-slate-200 rounded-xl p-6 m-6 space-y-4">
              <div className="flex items-center gap-2">
                <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-semibold bg-violet-50 border border-violet-200 text-violet-700">
                  Text
                </span>
                <span className="text-xs text-slate-500">Quick Message</span>
              </div>
              <p className="text-base text-slate-900 whitespace-pre-wrap break-words select-all leading-relaxed bg-slate-50 border border-slate-200 rounded-lg p-4">
                {viewTransfer.note || viewTransfer.fileName}
              </p>
              <button
                type="button"
                onClick={() => void handleCopyMessage()}
                className={`w-full min-h-[44px] px-4 py-2 text-sm font-semibold rounded-lg transition-all duration-150 active:scale-95 inline-flex items-center justify-center gap-2 cursor-pointer ${
                  copied
                    ? 'bg-emerald-600 text-white'
                    : 'bg-slate-900 hover:bg-slate-800 text-white'
                }`}
              >
                {copied ? (
                  <>
                    <Check className="w-4 h-4 shrink-0" />
                    <span>Copied!</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-4 h-4 shrink-0" />
                    <span>Copy Message</span>
                  </>
                )}
              </button>
            </div>
          ) : loading ? (
            <div className="flex flex-col items-center gap-2.5 text-slate-600 py-16">
              <Loader2 className="w-6 h-6 animate-spin text-amber-600" />
              <p className="text-sm font-medium">{loadingLabel}</p>
            </div>
          ) : errorMsg ? (
            <div className="max-w-md mx-auto p-8 text-center">
              <div className="w-11 h-11 rounded-xl bg-red-50 border border-red-200 text-red-600 flex items-center justify-center mx-auto mb-3">
                <AlertCircle className="w-5 h-5" />
              </div>
              <p className="text-sm font-semibold text-slate-900">Could not open file</p>
              <p className="text-xs text-slate-600 mt-1">{errorMsg}</p>
            </div>
          ) : isPdf && objectUrl ? (
            <iframe
              ref={pdfIframeRef}
              src={objectUrl}
              title={viewTransfer.fileName}
              className="w-full h-[70vh] border-0 bg-white"
            />
          ) : isImage && objectUrl ? (
            <div className="w-full h-full min-h-[420px] flex flex-col items-center justify-center p-4 sm:p-6">
              <button
                type="button"
                onClick={() => setZoomed((z) => !z)}
                className="mb-3 min-h-[36px] px-3 py-1.5 bg-white border border-slate-200 text-xs font-semibold text-slate-700 hover:text-slate-900 rounded-lg inline-flex items-center gap-1.5 transition-all duration-150 active:scale-95 cursor-pointer"
              >
                {zoomed ? (
                  <>
                    <ZoomOut className="w-3.5 h-3.5" />
                    <span>Fit to screen</span>
                  </>
                ) : (
                  <>
                    <ZoomIn className="w-3.5 h-3.5" />
                    <span>Full size</span>
                  </>
                )}
              </button>
              <img
                src={objectUrl}
                alt={viewTransfer.fileName}
                className={
                  zoomed
                    ? 'max-w-none rounded-lg border border-slate-200 bg-white'
                    : 'max-w-full max-h-[64vh] object-contain rounded-lg border border-slate-200 bg-white'
                }
              />
            </div>
          ) : isPlayableVideo && objectUrl ? (
            <div className="w-full h-full min-h-[380px] flex flex-col items-center justify-center p-4 sm:p-6">
              <video
                src={objectUrl}
                controls
                playsInline
                preload="none"
                className="w-full max-w-4xl max-h-[68vh] rounded-xl bg-black shadow-md"
              />
            </div>
          ) : (
            <div className="max-w-md mx-auto bg-white border border-slate-200 rounded-xl p-8 text-center m-6">
              <div className="flex justify-center mb-4">
                <FileTypeIcon
                  ext={viewTransfer.fileExt}
                  mimeType={viewTransfer.mimeType}
                  size="md"
                />
              </div>
              <h3 className="font-display text-base font-semibold text-slate-900 break-all">
                {viewTransfer.fileName}
              </h3>
              <p className="text-xs text-slate-500 mt-1.5 font-mono tabular-nums">
                {category} · {formatFileSize(viewTransfer.fileSize)}
              </p>
              {showOpenFolder ? (
                <>
                  <p className="text-sm text-slate-600 mt-4 leading-relaxed">
                    {category === 'APK' || category === 'EXE' || category === 'File' || category === 'Text'
                      ? `This ${category === 'File' ? 'file' : `${category} file`} is saved on your PC. Open the folder to locate it.`
                      : `This ${category} file is already saved on your PC. Open the folder to view or play it directly in your desktop app.`}
                  </p>
                  <button
                    type="button"
                    onClick={handleOpenFolder}
                    className="mt-5 w-full min-h-[46px] px-5 py-2.5 bg-slate-900 hover:bg-slate-800 text-white text-sm font-semibold rounded-lg transition-all duration-150 active:scale-95 inline-flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <FolderOpen className="w-4 h-4 shrink-0" />
                    <span>Open Folder</span>
                  </button>
                </>
              ) : (
                <>
                  <p className="text-sm text-slate-600 mt-4 leading-relaxed">
                    {category === 'APK'
                      ? 'Download this Android APK package to save it to your device. Files are never installed or run automatically.'
                      : category === 'EXE'
                        ? 'Download this Windows EXE file to save it to your computer. Files are never executed or installed automatically.'
                        : category === 'Excel'
                          ? 'Download this Excel file to open or print it directly in Microsoft Excel.'
                          : category === 'Word'
                            ? 'Download this Word file to open or print it directly in Microsoft Word.'
                            : 'Download this file to save it to your computer. Files are never opened or run automatically.'}
                  </p>
                  {objectUrl && (
                    <a
                      href={objectUrl}
                      download={viewTransfer.fileName}
                      className="mt-5 w-full min-h-[46px] px-5 py-2.5 bg-amber-600 hover:bg-amber-700 text-white text-sm font-semibold rounded-lg transition-all duration-150 active:scale-95 inline-flex items-center justify-center gap-2"
                    >
                      <Download className="w-4 h-4 shrink-0" />
                      <span>{category === 'File' ? 'Download File' : `Download ${category} File`}</span>
                    </a>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
