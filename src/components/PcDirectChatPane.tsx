import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react';
import {
  Check,
  Copy,
  Download,
  FolderCheck,
  Loader2,
  Mic,
  Monitor,
  Paperclip,
  Printer,
  Send,
  Square,
  Trash2,
  Wifi,
  X,
} from 'lucide-react';
import { downloadTransferDirectly, printTransferDirectly } from '../lib/directPrint';
import {
  deletePcDirectMessage,
  isPcTextOnlyMessage,
  isPcVoiceOnlyMessage,
  pcMessageToTransferAdapter,
  sendPcDirectFileMessage,
  sendPcDirectTextMessage,
  sendPcDirectVoiceMessage,
} from '../lib/pcChatStore';
import {
  FILE_INPUT_ACCEPT,
  formatFileSize,
  formatRelativeTime,
  getFileCategory,
  isDirectlyPrintable,
  validateSelectedFile,
} from '../lib/validation';
import {
  formatVoiceDuration,
  isVoiceRecordingSupported,
  startVoiceNoteRecording,
  type ActiveVoiceRecorder,
} from '../lib/voiceNote';
import type { OnlineOfficePeer } from '../lib/webrtcP2P';
import {
  BLUEPRINT_LIMITS,
  type FileTransfer,
  type OfficePcName,
  type PcDirectMessage,
  type VoiceNoteAttachment,
} from '../types';
import { FileTypeIcon } from './FileTypeIcon';
import { TransferImageThumb } from './TransferImageThumb';
import { VoiceNotePlayer } from './VoiceNotePlayer';

interface PcDirectChatPaneProps {
  myPc: OfficePcName;
  peerPc: OfficePcName;
  isPeerOnline: boolean;
  onlinePeers: OnlineOfficePeer[];
  mySessionId: string;
  messages: PcDirectMessage[];
  savedIds: ReadonlySet<string>;
  autoSaveError: string | null;
  onDismissAutoSaveError: () => void;
  onOpenPreview: (transfer: FileTransfer) => void;
  onLocalWifiMessageSent: (message: PcDirectMessage) => void;
  onLocalWifiMessagesDeleted: (ids: string[]) => void;
}

export function PcDirectChatPane({
  myPc,
  peerPc,
  isPeerOnline,
  onlinePeers,
  mySessionId,
  messages,
  savedIds,
  autoSaveError,
  onDismissAutoSaveError,
  onOpenPreview,
  onLocalWifiMessageSent,
  onLocalWifiMessagesDeleted,
}: PcDirectChatPaneProps) {
  const [composerText, setComposerText] = useState('');
  const [attachedFiles, setAttachedFiles] = useState<File[]>([]);
  const [sending, setSending] = useState(false);
  const [uploadPercent, setUploadPercent] = useState(0);
  const [actionError, setActionError] = useState<string | null>(null);

  // Voice recording state
  const [recording, setRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [pendingVoice, setPendingVoice] = useState<VoiceNoteAttachment | null>(null);
  const recorderRef = useRef<ActiveVoiceRecorder | null>(null);

  // Message actions state
  const [printingId, setPrintingId] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [busyDeleteId, setBusyDeleteId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [confirmDeleteChat, setConfirmDeleteChat] = useState(false);
  const [deletingChat, setDeletingChat] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [peerPc, messages.length]);

  useEffect(() => {
    // Reset transient errors and confirmations when switching peer PC
    setActionError(null);
    setConfirmDeleteId(null);
    setConfirmDeleteChat(false);
  }, [peerPc]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      recorderRef.current?.cancel();
    };
  }, []);

  const handleFilePick = (e: ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(e.target.files || []);
    if (fileInputRef.current) fileInputRef.current.value = '';
    if (picked.length === 0) return;

    setActionError(null);
    const valid: File[] = [];
    for (const file of picked) {
      const err = validateSelectedFile(file);
      if (err) {
        setActionError(err);
        continue;
      }
      valid.push(file);
    }
    if (valid.length > 0) {
      setAttachedFiles((prev) => [...prev, ...valid].slice(0, 10));
      setPendingVoice(null);
    }
  };

  const handleStartRecording = async () => {
    if (recording || sending) return;
    setActionError(null);
    try {
      const active = await startVoiceNoteRecording({
        onTick: (sec) => setRecordSeconds(sec),
        onAutoComplete: (att, errMsg) => {
          recorderRef.current = null;
          setRecording(false);
          setRecordSeconds(0);
          if (errMsg) {
            setActionError(errMsg);
          }
          if (att) {
            setPendingVoice(att);
          }
        },
      });
      recorderRef.current = active;
      setRecording(true);
      setRecordSeconds(0);
      setAttachedFiles([]);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to start voice recording.');
    }
  };

  const handleStopRecording = async () => {
    const rec = recorderRef.current;
    if (!rec) return;
    recorderRef.current = null;
    setRecording(false);
    setRecordSeconds(0);
    const att = await rec.stop();
    if (att) {
      setPendingVoice(att);
    }
  };

  const handleCancelRecording = () => {
    recorderRef.current?.cancel();
    recorderRef.current = null;
    setRecording(false);
    setRecordSeconds(0);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (sending) return;

    const trimmed = composerText.trim();
    if (!trimmed && attachedFiles.length === 0 && !pendingVoice) return;

    setSending(true);
    setActionError(null);
    setUploadPercent(0);

    try {
      if (pendingVoice) {
        await sendPcDirectVoiceMessage({
          fromPc: myPc,
          toPc: peerPc,
          voiceNote: pendingVoice,
          note: trimmed,
        });
        setPendingVoice(null);
        setComposerText('');
        return;
      }

      if (attachedFiles.length > 0) {
        const filesToSend = attachedFiles.slice();
        const perFilePct = new Array<number>(filesToSend.length).fill(0);

        const updateAggregate = () => {
          const sum = perFilePct.reduce((acc, val) => acc + val, 0);
          setUploadPercent(Math.round(sum / filesToSend.length));
        };

        const results = await Promise.allSettled(
          filesToSend.map((file, idx) =>
            sendPcDirectFileMessage({
              fromPc: myPc,
              toPc: peerPc,
              file,
              note: idx === 0 ? trimmed : '',
              onlinePeers,
              mySessionId,
              onProgress: (pct) => {
                perFilePct[idx] = pct;
                updateAggregate();
              },
            }).then((res) => {
              if (res.localWifiMessage) {
                onLocalWifiMessageSent(res.localWifiMessage);
              }
              return res;
            })
          )
        );

        const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
        if (failed) {
          setActionError(
            failed.reason instanceof Error
              ? failed.reason.message
              : 'One or more files could not be sent.'
          );
        } else {
          setAttachedFiles([]);
          setComposerText('');
        }
        return;
      }

      await sendPcDirectTextMessage({
        fromPc: myPc,
        toPc: peerPc,
        note: trimmed,
      });
      setComposerText('');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to send message.');
    } finally {
      setSending(false);
      setUploadPercent(0);
    }
  };

  const handlePrint = async (msg: PcDirectMessage) => {
    setPrintingId(msg.id);
    setActionError(null);
    try {
      await printTransferDirectly(pcMessageToTransferAdapter(msg));
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not open print dialog.');
    } finally {
      setPrintingId(null);
    }
  };

  const handleDownload = async (msg: PcDirectMessage) => {
    setDownloadingId(msg.id);
    setActionError(null);
    try {
      await downloadTransferDirectly(pcMessageToTransferAdapter(msg));
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not download file.');
    } finally {
      setDownloadingId(null);
    }
  };

  const handleCopyText = async (msg: PcDirectMessage) => {
    const textToCopy = msg.note.trim() || msg.fileName;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(textToCopy);
      }
      setCopiedId(msg.id);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedId((cur) => (cur === msg.id ? null : cur));
      }, 2_000);
    } catch {
      // Ignore clipboard failures
    }
  };

  const handleDeleteOne = async (msg: PcDirectMessage) => {
    setBusyDeleteId(msg.id);
    setConfirmDeleteId(null);
    setActionError(null);
    try {
      await deletePcDirectMessage(msg);
      if (msg.transferMode === 'wifi') {
        onLocalWifiMessagesDeleted([msg.id]);
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not delete message.');
    } finally {
      setBusyDeleteId(null);
    }
  };

  const handleConfirmDeleteChat = async () => {
    if (deletingChat || messages.length === 0) return;
    setDeletingChat(true);
    setActionError(null);
    try {
      const wifiIds = messages.filter((m) => m.transferMode === 'wifi').map((m) => m.id);
      const results = await Promise.allSettled(messages.map((m) => deletePcDirectMessage(m)));
      if (wifiIds.length > 0) {
        onLocalWifiMessagesDeleted(wifiIds);
      }
      const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
      if (failed) {
        setActionError(
          failed.reason instanceof Error
            ? failed.reason.message
            : 'Some messages could not be deleted.'
        );
      }
      setConfirmDeleteChat(false);
    } finally {
      setDeletingChat(false);
    }
  };

  const voiceSupported = isVoiceRecordingSupported();

  return (
    <section className="flex-1 flex flex-col min-w-0 bg-[#F1F5F9]">
      {/* Chat Header */}
      <header className="pwa-titlebar-drag pwa-wco-right-safe h-14 shrink-0 bg-white border-b border-slate-200/80 px-5 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <div className="relative w-9 h-9 rounded-full bg-slate-900 text-white flex items-center justify-center shrink-0">
            <Monitor className="w-4 h-4" />
            <span
              aria-hidden="true"
              className={`absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full ring-2 ring-white ${
                isPeerOnline ? 'bg-emerald-500' : 'bg-slate-300'
              }`}
            />
          </div>
          <div className="min-w-0">
            <h1 className="font-display text-sm font-bold text-slate-900 truncate leading-tight">
              {peerPc}
            </h1>
            <p className="text-xs text-slate-500 truncate mt-0.5">
              {isPeerOnline
                ? 'Online · Direct Wi-Fi & Cloud ready'
                : 'Office PC · Cloud delivery (up to 50 MB)'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {messages.length > 0 && (
            <button
              type="button"
              onClick={() => setConfirmDeleteChat(true)}
              aria-label="Delete chat"
              title={`Delete chat (${messages.length} ${messages.length === 1 ? 'item' : 'items'})`}
              className="w-8 h-8 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 flex items-center justify-center transition-colors cursor-pointer"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          )}
        </div>
      </header>

      {/* Error Banner */}
      {(autoSaveError || actionError) && (
        <div
          role="alert"
          className="mx-5 mt-3 px-3.5 py-2 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-center justify-between gap-3 shrink-0"
        >
          <span>{actionError || autoSaveError}</span>
          <button
            type="button"
            onClick={() => {
              if (actionError) setActionError(null);
              if (autoSaveError) onDismissAutoSaveError();
            }}
            aria-label="Dismiss error"
            className="text-amber-700 hover:text-amber-950 p-1 cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Messages Canvas */}
      <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3">
        {messages.length === 0 ? (
          <div className="h-full flex items-center justify-center">
            <div className="text-center max-w-xs space-y-1.5">
              <div className="w-11 h-11 rounded-2xl bg-white border border-slate-200/80 shadow-2xs text-slate-500 flex items-center justify-center mx-auto mb-2.5">
                <Monitor className="w-5 h-5" />
              </div>
              <p className="font-display text-sm font-bold text-slate-800">
                Direct PC Chat with {peerPc}
              </p>
              <p className="text-xs text-slate-500 leading-relaxed">
                Privately send text, voice notes, images, and files up to 50 MB between office PCs.
              </p>
            </div>
          </div>
        ) : (
          messages.map((msg) => {
            const isMine = msg.fromPc === myPc;
            const isText = isPcTextOnlyMessage(msg);
            const isVoice = isPcVoiceOnlyMessage(msg);
            const category = getFileCategory(msg.fileExt);
            const isImage = !isText && !isVoice && category === 'Image';
            const canPrint = !isText && !isVoice && isDirectlyPrintable(msg.fileExt);
            const clock = formatRelativeTime(msg.createdAt ? msg.createdAt.toDate() : null).clock;
            const adapted = pcMessageToTransferAdapter(msg);
            const isAutoSaved = savedIds.has(msg.id);
            const isPrinting = printingId === msg.id;
            const isDownloading = downloadingId === msg.id;
            const isDeleting = busyDeleteId === msg.id;

            return (
              <div
                key={msg.id}
                className={`group flex ${isMine ? 'justify-end' : 'justify-start'}`}
              >
                <div
                  className={`max-w-[420px] rounded-2xl shadow-2xs overflow-hidden ${
                    isMine
                      ? 'bg-[#EFF6FF] border border-sky-200/80 rounded-br-sm'
                      : 'bg-white border border-slate-200/80 rounded-bl-sm'
                  }`}
                >
                  {/* Body Content */}
                  <div className="p-3 space-y-2">
                    {/* Image Direct Preview */}
                    {isImage && (
                      <TransferImageThumb
                        transfer={adapted}
                        onClick={() => onOpenPreview(adapted)}
                      />
                    )}

                    {/* Voice Note */}
                    {isVoice && msg.voiceNoteData && (
                      <VoiceNotePlayer
                        base64Data={msg.voiceNoteData}
                        mimeType={msg.voiceNoteMimeType || 'audio/webm'}
                        durationSec={msg.voiceNoteDurationSec ?? 0}
                      />
                    )}

                    {/* Document / Non-Image File Card */}
                    {!isText && !isVoice && !isImage && (
                      <button
                        type="button"
                        onClick={() => onOpenPreview(adapted)}
                        className="w-full flex items-center gap-2.5 p-2.5 rounded-xl bg-white/80 hover:bg-white border border-slate-200/80 text-left transition-colors cursor-pointer"
                      >
                        <FileTypeIcon ext={msg.fileExt} size="sm" />
                        <div className="min-w-0 flex-1">
                          <p className="text-[13px] font-semibold text-slate-900 truncate">
                            {msg.fileName}
                          </p>
                          <p className="text-[11px] text-slate-500 font-mono tabular-nums mt-0.5">
                            {formatFileSize(msg.fileSize)}
                          </p>
                        </div>
                      </button>
                    )}

                    {/* Text Message or File Caption */}
                    {msg.note.trim() && (
                      <p className="text-[13.5px] text-slate-900 leading-relaxed whitespace-pre-wrap break-words">
                        {msg.note}
                      </p>
                    )}

                    {/* Footer: Meta + Compact Action Strip */}
                    <div className="flex items-center justify-between gap-2 pt-0.5">
                      <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
                        <span className="font-mono tabular-nums">{clock}</span>
                        {msg.transferMode === 'wifi' && (
                          <span
                            title="Delivered over Direct Wi-Fi"
                            className="inline-flex items-center gap-0.5 text-emerald-600 font-medium"
                          >
                            <Wifi className="w-3 h-3" />
                          </span>
                        )}
                        {!isMine && isAutoSaved && (
                          <span
                            title={`Auto-saved to SiteDrop/${msg.fromPc} - Office PC/`}
                            className="inline-flex items-center gap-0.5 text-emerald-600 font-medium"
                          >
                            <FolderCheck className="w-3 h-3" />
                            <span>Saved</span>
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-1">
                        {isText && (
                          <button
                            type="button"
                            onClick={() => void handleCopyText(msg)}
                            title="Copy text"
                            aria-label="Copy text"
                            className="w-7 h-7 rounded-lg text-slate-400 hover:text-slate-800 hover:bg-slate-200/60 opacity-0 group-hover:opacity-100 focus:opacity-100 flex items-center justify-center transition-all cursor-pointer"
                          >
                            {copiedId === msg.id ? (
                              <Check className="w-3.5 h-3.5 text-emerald-600" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                          </button>
                        )}

                        {canPrint && (
                          <button
                            type="button"
                            disabled={isPrinting}
                            onClick={() => void handlePrint(msg)}
                            className="h-7 px-2.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-50"
                          >
                            {isPrinting ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <Printer className="w-3 h-3" />
                            )}
                            <span>Print</span>
                          </button>
                        )}

                        {!isText && !isVoice && (
                          <button
                            type="button"
                            disabled={isDownloading}
                            onClick={() => void handleDownload(msg)}
                            title="Download original file"
                            aria-label="Download file"
                            className="w-7 h-7 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-200/70 flex items-center justify-center transition-colors cursor-pointer disabled:opacity-50"
                          >
                            {isDownloading ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Download className="w-3.5 h-3.5" />
                            )}
                          </button>
                        )}

                        {confirmDeleteId === msg.id ? (
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              disabled={isDeleting}
                              onClick={() => void handleDeleteOne(msg)}
                              className="h-6 px-2 rounded-md bg-red-600 hover:bg-red-700 text-white text-[10px] font-semibold cursor-pointer disabled:opacity-50"
                            >
                              {isDeleting ? '...' : 'Delete'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="h-6 px-1.5 rounded-md bg-slate-200 text-slate-700 text-[10px] font-semibold cursor-pointer"
                            >
                              No
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(msg.id)}
                            title="Delete message"
                            aria-label="Delete message"
                            className="w-7 h-7 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 opacity-0 group-hover:opacity-100 focus:opacity-100 flex items-center justify-center transition-all cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            );
          })
        )}
        <div ref={chatEndRef} />
      </div>

      {/* Bottom Direct PC Composer */}
      <div className="shrink-0 bg-white border-t border-slate-200 px-4 py-2.5 space-y-2">
        {/* Attached Files Queue */}
        {attachedFiles.length > 0 && (
          <div className="flex items-center gap-2 flex-wrap">
            {attachedFiles.map((file, idx) => (
              <div
                key={`${file.name}-${file.size}-${idx}`}
                className="inline-flex items-center gap-2 bg-slate-50 border border-slate-200 rounded-xl px-2.5 py-1.5 max-w-[240px]"
              >
                <FileTypeIcon
                  ext={file.name.split('.').pop()?.toLowerCase() || 'file'}
                  size="sm"
                />
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-slate-900 truncate">{file.name}</p>
                  <p className="text-[10px] text-slate-500 font-mono tabular-nums">
                    {formatFileSize(file.size)}
                  </p>
                </div>
                {!sending && (
                  <button
                    type="button"
                    onClick={() =>
                      setAttachedFiles((prev) => prev.filter((_, i) => i !== idx))
                    }
                    aria-label={`Remove ${file.name}`}
                    className="p-0.5 text-slate-400 hover:text-slate-900 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            ))}
            {sending && (
              <span className="text-xs font-mono tabular-nums font-semibold text-orange-700 ml-1">
                {uploadPercent}%
              </span>
            )}
          </div>
        )}

        {/* Pending Voice Note Chip */}
        {pendingVoice && !recording && (
          <div className="flex items-center justify-between gap-2 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-800">
              <Mic className="w-3.5 h-3.5 text-orange-600" />
              <span>Voice Note ready ({formatVoiceDuration(pendingVoice.durationSec)})</span>
            </div>
            <button
              type="button"
              disabled={sending}
              onClick={() => setPendingVoice(null)}
              aria-label="Discard voice note"
              className="p-1 text-slate-400 hover:text-slate-900 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Active Recording Bar OR Standard Input Form */}
        {recording ? (
          <div className="flex items-center justify-between gap-3 h-10 px-3 rounded-full bg-red-50 border border-red-200">
            <div className="flex items-center gap-2 text-xs font-semibold text-red-700">
              <span className="w-2 h-2 rounded-full bg-red-600" />
              <span>Recording voice note</span>
              <span className="font-mono tabular-nums">
                {formatVoiceDuration(recordSeconds)} / 0:30
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleCancelRecording}
                className="h-7 px-2.5 rounded-full bg-white border border-red-200 text-xs font-semibold text-slate-600 hover:text-slate-900 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleStopRecording()}
                className="h-7 px-3 rounded-full bg-red-600 hover:bg-red-700 text-white text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
              >
                <Square className="w-3 h-3 fill-current" />
                <span>Done</span>
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={(e) => void handleSubmit(e)} className="flex items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept={FILE_INPUT_ACCEPT}
              onChange={handleFilePick}
              className="sr-only"
            />
            <button
              type="button"
              disabled={sending}
              onClick={() => fileInputRef.current?.click()}
              aria-label={`Attach files for ${peerPc}`}
              title="Attach images or files (up to 50 MB)"
              className="w-10 h-10 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-700 flex items-center justify-center shrink-0 transition-colors cursor-pointer disabled:opacity-50"
            >
              <Paperclip className="w-4 h-4" />
            </button>

            {voiceSupported && attachedFiles.length === 0 && !pendingVoice && (
              <button
                type="button"
                disabled={sending}
                onClick={() => void handleStartRecording()}
                aria-label="Record voice note"
                title="Record voice note (up to 30s)"
                className="w-10 h-10 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-700 flex items-center justify-center shrink-0 transition-colors cursor-pointer disabled:opacity-50"
              >
                <Mic className="w-4 h-4" />
              </button>
            )}

            <input
              type="text"
              value={composerText}
              disabled={sending}
              onChange={(e) => setComposerText(e.target.value)}
              maxLength={BLUEPRINT_LIMITS.NOTE_MAX_LENGTH}
              placeholder={
                attachedFiles.length > 0
                  ? `Add caption for ${peerPc} (optional)...`
                  : pendingVoice
                    ? `Add caption for voice note (optional)...`
                    : `Message or drop files to ${peerPc}...`
              }
              className="flex-1 min-w-0 h-10 px-4 rounded-full bg-slate-100 border border-transparent focus:bg-white focus:border-slate-300 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none transition-colors disabled:opacity-50"
            />

            <button
              type="submit"
              disabled={
                sending || (!composerText.trim() && attachedFiles.length === 0 && !pendingVoice)
              }
              className="h-10 px-4 rounded-full bg-slate-900 hover:bg-slate-800 disabled:bg-slate-200 disabled:text-slate-400 text-white text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 transition-colors cursor-pointer disabled:cursor-not-allowed"
            >
              {sending ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Send className="w-3.5 h-3.5" />
              )}
              <span>Send</span>
            </button>
          </form>
        )}
      </div>

      {/* Delete Full PC Chat Confirmation Dialog */}
      {confirmDeleteChat && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="sitedrop-delete-pc-chat-title"
          className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-[1px] flex items-center justify-center p-4"
          onClick={() => {
            if (!deletingChat) setConfirmDeleteChat(false);
          }}
        >
          <div
            className="w-full max-w-sm bg-white rounded-2xl border border-slate-200 shadow-xl p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-1.5">
              <h2
                id="sitedrop-delete-pc-chat-title"
                className="font-display text-base font-bold text-slate-900"
              >
                Delete chat with {peerPc}?
              </h2>
              <p className="text-xs text-slate-600 leading-relaxed">
                This will permanently remove {messages.length}{' '}
                {messages.length === 1 ? 'message' : 'messages'} and all attached files from
                Firestore and cloud storage.
              </p>
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={deletingChat}
                onClick={() => setConfirmDeleteChat(false)}
                className="h-9 px-3.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deletingChat}
                onClick={() => void handleConfirmDeleteChat()}
                className="h-9 px-3.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-60"
              >
                {deletingChat ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Deleting...</span>
                  </>
                ) : (
                  <>
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Delete Chat</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
