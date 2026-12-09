import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type FormEvent,
} from 'react';
import {
  CheckCircle2,
  Cloud,
  FolderDown,
  Loader2,
  Mail,
  Printer,
  Send,
  Upload,
  Wifi,
  X,
} from 'lucide-react';
import { sendFileTransfer, type UploadProgress } from '../lib/officeStore';
import {
  clearSharedQueryParam,
  consumeSharedFile,
  hasSharedQueryParam,
} from '../lib/shareTarget';
import {
  FILE_INPUT_ACCEPT,
  formatFileSize,
  getFileCategory,
  validateSelectedFile,
} from '../lib/validation';
import {
  DirectWifiPreconnector,
  filterMatchingPeers,
  subscribeOnlineOfficePeers,
  type OnlineOfficePeer,
  type WifiLinkStatus,
} from '../lib/webrtcP2P';
import {
  BLUEPRINT_LIMITS,
  SENDER_ROLES,
  TARGET_PCS,
  TASK_TAGS,
  type SenderRole,
  type TargetPc,
  type TaskTag,
  type TransferMode,
} from '../types';
import { FileTypeIcon } from './FileTypeIcon';

const QUICK_NOTES = ['2 copies', 'Color', 'A3', 'Urgent'] as const;
const SENDER_ROLE_STORAGE_KEY = 'sitedrop_sender_role';
const SENDER_NAME_STORAGE_KEY = 'sitedrop_sender_name';

function TaskIcon({ tag }: { tag: TaskTag }) {
  if (tag === 'Print') return <Printer className="w-4 h-4 shrink-0" />;
  if (tag === 'Email') return <Mail className="w-4 h-4 shrink-0" />;
  return <FolderDown className="w-4 h-4 shrink-0" />;
}

export function StaffUploadView() {
  const [senderRole, setSenderRole] = useState<SenderRole>(() => {
    const saved = localStorage.getItem(SENDER_ROLE_STORAGE_KEY);
    if (saved === 'CEO' || saved === 'Manager' || saved === 'Staff') return saved;
    return 'Staff';
  });
  const [senderName, setSenderName] = useState<string>(
    () => localStorage.getItem(SENDER_NAME_STORAGE_KEY) || ''
  );
  const [targetPc, setTargetPc] = useState<TargetPc>('All PCs');
  const [taskTag, setTaskTag] = useState<TaskTag>('Print');
  const [note, setNote] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [imagePreviewUrl, setImagePreviewUrl] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<UploadProgress | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [sentNotice, setSentNotice] = useState<{
    fileName: string;
    taskTag: TaskTag;
    targetPc: TargetPc;
    mode: TransferMode;
  } | null>(null);
  const [onlinePeers, setOnlinePeers] = useState<OnlineOfficePeer[]>([]);
  const [presenceLoaded, setPresenceLoaded] = useState(false);
  const [wifiStatus, setWifiStatus] = useState<WifiLinkStatus>('checking');

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const preconnectorRef = useRef<DirectWifiPreconnector | null>(null);

  useEffect(() => {
    const pool = new DirectWifiPreconnector(setWifiStatus);
    preconnectorRef.current = pool;
    return () => {
      preconnectorRef.current = null;
      pool.destroy();
    };
  }, []);

  useEffect(() => {
    return subscribeOnlineOfficePeers((peers, loaded) => {
      setOnlinePeers(peers);
      setPresenceLoaded(loaded);
    });
  }, []);

  const matchingPeers = useMemo(
    () => filterMatchingPeers(onlinePeers, targetPc),
    [onlinePeers, targetPc]
  );

  // Pre-connect WebRTC DataChannel in the background as soon as matching online PC(s) are detected
  useEffect(() => {
    preconnectorRef.current?.syncTargetPeers(matchingPeers, presenceLoaded);
  }, [matchingPeers, presenceLoaded]);

  useEffect(() => {
    localStorage.setItem(SENDER_ROLE_STORAGE_KEY, senderRole);
  }, [senderRole]);

  useEffect(() => {
    localStorage.setItem(SENDER_NAME_STORAGE_KEY, senderName);
  }, [senderName]);

  useEffect(() => {
    if (!selectedFile) {
      setImagePreviewUrl(null);
      return;
    }
    const ext = selectedFile.name.split('.').pop()?.toLowerCase() || '';
    if (getFileCategory(ext) === 'Image' && ext !== 'heic') {
      const url = URL.createObjectURL(selectedFile);
      setImagePreviewUrl(url);
      return () => URL.revokeObjectURL(url);
    }
    setImagePreviewUrl(null);
  }, [selectedFile]);

  const applyFile = (file: File | null) => {
    setErrorMsg(null);
    setSentNotice(null);
    if (!file) {
      setSelectedFile(null);
      return;
    }
    const validationError = validateSelectedFile(file);
    if (validationError) {
      setErrorMsg(validationError);
      setSelectedFile(null);
      return;
    }
    setSelectedFile(file);
  };

  // Pull files shared from Android Gallery / WhatsApp via Web Share Target (?shared=1)
  useEffect(() => {
    if (!hasSharedQueryParam()) return;

    let cancelled = false;
    clearSharedQueryParam();

    void consumeSharedFile().then((sharedFile) => {
      if (cancelled || !sharedFile) return;
      applyFile(sharedFile);
    });

    return () => {
      cancelled = true;
    };
  }, []);

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] ?? null;
    applyFile(file);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0] ?? null;
    applyFile(file);
  };

  const handleQuickNote = (preset: string) => {
    setNote((prev) => {
      const trimmed = prev.trim();
      if (!trimmed) return preset;
      if (trimmed.toLowerCase().includes(preset.toLowerCase())) return trimmed;
      const combined = `${trimmed}, ${preset}`;
      return combined.slice(0, BLUEPRINT_LIMITS.NOTE_MAX_LENGTH);
    });
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedFile) {
      setErrorMsg('Select a file first.');
      return;
    }

    setSubmitting(true);
    setUploadProgress(null);
    setErrorMsg(null);
    setSentNotice(null);

    try {
      const sentName = selectedFile.name;
      const sentTag = taskTag;
      const sentTarget = targetPc;
      const result = await sendFileTransfer(
        {
          file: selectedFile,
          senderRole,
          senderName,
          targetPc: sentTarget,
          taskTag,
          note,
          knownPeers: matchingPeers,
          preconnector: preconnectorRef.current,
        },
        (progress) => setUploadProgress(progress)
      );

      setSelectedFile(null);
      setNote('');
      setSentNotice({
        fileName: sentName,
        taskTag: sentTag,
        targetPc: sentTarget,
        mode: result.mode,
      });
    } catch (error) {
      let msg = 'Could not send file. Please try again.';
      if (error instanceof Error) {
        try {
          const parsed = JSON.parse(error.message) as { error?: string };
          msg = parsed?.error || error.message;
        } catch {
          msg = error.message;
        }
      }
      setErrorMsg(msg);
    } finally {
      setSubmitting(false);
      setUploadProgress(null);
    }
  };

  return (
    <div className="max-w-lg mx-auto px-4 py-4 sm:py-6">
      <form
        onSubmit={handleSubmit}
        className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-4"
      >
        {sentNotice && (
          <div
            role="status"
            className="px-3.5 py-2.5 rounded-lg bg-emerald-50 border border-emerald-200 flex items-center justify-between gap-2 text-sm text-emerald-900"
          >
            <div className="flex items-center gap-2 min-w-0">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <p className="min-w-0 truncate font-medium">
                Sent to {sentNotice.targetPc} · {sentNotice.fileName} ({sentNotice.taskTag})
              </p>
            </div>
            <span
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border whitespace-nowrap shrink-0 ${
                sentNotice.mode === 'wifi'
                  ? 'bg-emerald-100/80 border-emerald-300 text-emerald-800'
                  : 'bg-sky-50 border-sky-200 text-sky-800'
              }`}
            >
              {sentNotice.mode === 'wifi' ? (
                <>
                  <Wifi className="w-3 h-3 shrink-0" />
                  <span>Direct Wi-Fi</span>
                </>
              ) : (
                <>
                  <Cloud className="w-3 h-3 shrink-0" />
                  <span>Cloud</span>
                </>
              )}
            </span>
          </div>
        )}

        {errorMsg && (
          <div
            role="alert"
            className="px-3.5 py-2.5 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700"
          >
            {errorMsg}
          </div>
        )}

        {/* 1. Sender */}
        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1.5">
            Sender
          </label>
          <div className="grid grid-cols-3 gap-2">
            {SENDER_ROLES.map((role) => {
              const active = senderRole === role;
              return (
                <button
                  key={role}
                  type="button"
                  onClick={() => setSenderRole(role)}
                  className={`min-h-[44px] px-3 py-2 rounded-lg text-sm font-semibold border transition-colors whitespace-nowrap cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-600 ${
                    active
                      ? 'bg-slate-900 border-slate-900 text-white'
                      : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {role}
                </button>
              );
            })}
          </div>
          <input
            type="text"
            value={senderName}
            onChange={(e) => setSenderName(e.target.value)}
            maxLength={BLUEPRINT_LIMITS.SENDER_NAME_MAX_LENGTH}
            placeholder="Name (optional)"
            aria-label="Sender name"
            className="mt-2 w-full min-h-[42px] px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-sm text-slate-900 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:border-amber-600 focus:ring-2 focus:ring-amber-600/15 transition-colors"
          />
        </div>

        {/* 2. Send To */}
        <div>
          <div className="flex items-center justify-between gap-2 mb-1.5">
            <label className="block text-xs font-semibold text-slate-700">
              Send To
            </label>
            <span
              className={`inline-flex items-center gap-1.5 text-[11px] font-medium whitespace-nowrap ${
                wifiStatus === 'connected' ? 'text-emerald-700' : 'text-slate-500'
              }`}
            >
              <span
                aria-hidden="true"
                className={`w-2 h-2 rounded-full shrink-0 ${
                  wifiStatus === 'connected'
                    ? 'bg-emerald-500'
                    : wifiStatus === 'checking'
                      ? 'bg-slate-300 animate-pulse'
                      : 'bg-slate-400'
                }`}
              />
              <span>
                {wifiStatus === 'connected'
                  ? 'Direct Wi-Fi Connected'
                  : wifiStatus === 'checking'
                    ? 'Checking...'
                    : 'Cloud Mode'}
              </span>
            </span>
          </div>
          <div className="grid grid-cols-4 gap-1.5" role="group" aria-label="Send to PC">
            {TARGET_PCS.map((pc) => {
              const active = targetPc === pc;
              return (
                <button
                  key={pc}
                  type="button"
                  onClick={() => setTargetPc(pc)}
                  aria-pressed={active}
                  className={`min-h-[40px] px-2 py-1.5 rounded-full text-xs font-semibold border transition-colors whitespace-nowrap cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-600 ${
                    active
                      ? 'bg-slate-900 border-slate-900 text-white'
                      : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {pc}
                </button>
              );
            })}
          </div>
        </div>

        {/* 2. File Picker */}
        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1.5">
            File
          </label>
          <input
            ref={fileInputRef}
            type="file"
            accept={FILE_INPUT_ACCEPT}
            onChange={handleFileChange}
            className="sr-only"
            id="sitedrop-file-input"
          />

          {!selectedFile ? (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={handleDrop}
              onClick={() => fileInputRef.current?.click()}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  fileInputRef.current?.click();
                }
              }}
              className={`min-h-[104px] rounded-xl border-2 border-dashed px-4 py-5 flex flex-col items-center justify-center text-center transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-600 ${
                isDragging
                  ? 'border-amber-600 bg-amber-50/60'
                  : 'border-slate-300 bg-slate-50 hover:border-slate-400 hover:bg-slate-100/70'
              }`}
            >
              <Upload className="w-5 h-5 text-slate-600 mb-1.5" />
              <p className="text-sm font-semibold text-slate-900">Choose file</p>
              <p className="text-xs text-slate-500 mt-0.5">
                PDF, Image, Excel, Word · 100 MB Wi-Fi / 10 MB Cloud
              </p>
            </div>
          ) : (
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 flex items-center gap-3">
              {imagePreviewUrl ? (
                <img
                  src={imagePreviewUrl}
                  alt={selectedFile.name}
                  className="w-12 h-12 rounded-lg object-cover border border-slate-200 shrink-0 bg-white"
                />
              ) : (
                <FileTypeIcon
                  ext={selectedFile.name.split('.').pop()?.toLowerCase() || 'file'}
                  size="sm"
                />
              )}
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-slate-900 truncate">
                  {selectedFile.name}
                </p>
                <p className="text-xs text-slate-500 font-mono tabular-nums">
                  {getFileCategory(selectedFile.name.split('.').pop() || '')} ·{' '}
                  {formatFileSize(selectedFile.size)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => applyFile(null)}
                aria-label="Remove file"
                className="min-h-[44px] min-w-[44px] flex items-center justify-center text-slate-500 hover:text-slate-900 hover:bg-slate-200/70 rounded-lg transition-colors cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}
        </div>

        {/* 3. Task */}
        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1.5">
            Task
          </label>
          <div className="grid grid-cols-3 gap-2">
            {TASK_TAGS.map((tag) => {
              const active = taskTag === tag;
              return (
                <button
                  key={tag}
                  type="button"
                  onClick={() => setTaskTag(tag)}
                  className={`min-h-[44px] px-3 py-2 rounded-lg text-sm font-semibold border transition-colors flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-600 ${
                    active
                      ? 'bg-amber-600 border-amber-600 text-white'
                      : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <TaskIcon tag={tag} />
                  <span>{tag}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* 4. Note */}
        <div>
          <label
            htmlFor="sitedrop-note-input"
            className="block text-xs font-semibold text-slate-700 mb-1.5"
          >
            Note
          </label>
          <input
            id="sitedrop-note-input"
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={BLUEPRINT_LIMITS.NOTE_MAX_LENGTH}
            placeholder='e.g. "2 copies"'
            className="w-full min-h-[44px] px-3 py-2 bg-white border border-slate-200 rounded-lg text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-amber-600 focus:ring-2 focus:ring-amber-600/15 transition-colors"
          />
          <div className="mt-2 flex flex-wrap gap-1.5">
            {QUICK_NOTES.map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => handleQuickNote(preset)}
                className="px-2.5 py-1 min-h-[34px] text-xs font-medium text-slate-600 bg-slate-50 hover:bg-slate-100 hover:text-slate-900 border border-slate-200 rounded-md transition-colors whitespace-nowrap cursor-pointer"
              >
                + {preset}
              </button>
            ))}
          </div>
        </div>

        {/* 5. Send */}
        <div className="pt-1 space-y-2">
          {submitting && uploadProgress && (
            <div className="space-y-1" aria-live="polite">
              <div className="flex items-center justify-between text-xs text-slate-600 font-mono tabular-nums">
                <span className="inline-flex items-center gap-1.5 font-sans font-medium">
                  {uploadProgress.mode === 'wifi' ? (
                    <>
                      <Wifi className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                      <span>
                        {uploadProgress.stage === 'connecting'
                          ? 'Connecting Direct Wi-Fi...'
                          : 'Direct Wi-Fi'}
                      </span>
                    </>
                  ) : (
                    <>
                      <Cloud className="w-3.5 h-3.5 text-sky-600 shrink-0" />
                      <span>
                        Cloud · Part {uploadProgress.completedChunks}/{uploadProgress.totalChunks}
                      </span>
                    </>
                  )}
                </span>
                <span>{uploadProgress.percent}%</span>
              </div>
              <progress
                value={uploadProgress.percent}
                max={100}
                aria-label="Upload progress"
                className="w-full h-1.5 rounded-full overflow-hidden accent-amber-600"
              />
            </div>
          )}

          <button
            type="submit"
            disabled={submitting || !selectedFile}
            className="w-full min-h-[48px] px-5 py-2.5 bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 disabled:text-slate-500 text-white text-sm font-semibold rounded-xl transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900"
          >
            {submitting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                <span>
                  {uploadProgress?.mode === 'wifi'
                    ? uploadProgress.stage === 'connecting'
                      ? 'Connecting Direct Wi-Fi...'
                      : `Direct Wi-Fi (${uploadProgress.percent}%)`
                    : uploadProgress && uploadProgress.totalChunks > 1
                      ? `Uploading Cloud (${uploadProgress.percent}%)`
                      : 'Sending...'}
                </span>
              </>
            ) : (
              <>
                <Send className="w-4 h-4 shrink-0" />
                <span>Send</span>
              </>
            )}
          </button>
        </div>
      </form>
    </div>
  );
}
