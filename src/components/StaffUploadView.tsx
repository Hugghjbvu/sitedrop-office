import { useEffect, useRef, useState, type ChangeEvent, type DragEvent, type FormEvent } from 'react';
import {
  CheckCircle2,
  Clock,
  FolderDown,
  Loader2,
  Mail,
  Printer,
  Send,
  Upload,
  X,
} from 'lucide-react';
import { sendFileTransfer } from '../lib/officeStore';
import {
  FILE_INPUT_ACCEPT,
  formatFileSize,
  formatRelativeTime,
  getFileCategory,
  validateSelectedFile,
} from '../lib/validation';
import {
  BLUEPRINT_LIMITS,
  SENDER_ROLES,
  TASK_TAGS,
  type FileTransfer,
  type SenderRole,
  type TaskTag,
} from '../types';
import { FileTypeIcon } from './FileTypeIcon';

interface StaffUploadViewProps {
  officeName: string;
  recentTransfers: FileTransfer[];
  onSwitchToInbox: () => void;
  onOpenTransfer: (transfer: FileTransfer) => void;
}

const QUICK_NOTES = ['2 copies', 'Color print', 'A3 size', 'Urgent', 'Email to client'] as const;
const SENDER_ROLE_STORAGE_KEY = 'sitedrop_sender_role';
const SENDER_NAME_STORAGE_KEY = 'sitedrop_sender_name';

function TaskIcon({ tag }: { tag: TaskTag }) {
  if (tag === 'Print') return <Printer className="w-4 h-4 shrink-0" />;
  if (tag === 'Email') return <Mail className="w-4 h-4 shrink-0" />;
  return <FolderDown className="w-4 h-4 shrink-0" />;
}

export function StaffUploadView({
  officeName,
  recentTransfers,
  onSwitchToInbox,
  onOpenTransfer,
}: StaffUploadViewProps) {
  const [senderRole, setSenderRole] = useState<SenderRole>(() => {
    const saved = localStorage.getItem(SENDER_ROLE_STORAGE_KEY);
    if (saved === 'CEO' || saved === 'Manager' || saved === 'Staff') return saved;
    return 'Staff';
  });
  const [senderName, setSenderName] = useState<string>(
    () => localStorage.getItem(SENDER_NAME_STORAGE_KEY) || ''
  );
  const [taskTag, setTaskTag] = useState<TaskTag>('Print');
  const [note, setNote] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [imagePreviewUrl, setImagePreviewUrl] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<{
    completedChunks: number;
    totalChunks: number;
    percent: number;
  } | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [sentNotice, setSentNotice] = useState<{ fileName: string; taskTag: TaskTag } | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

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
      setErrorMsg('Please attach a file before sending.');
      return;
    }

    setSubmitting(true);
    setUploadProgress(null);
    setErrorMsg(null);
    setSentNotice(null);

    try {
      const sentName = selectedFile.name;
      const sentTag = taskTag;
      await sendFileTransfer(
        {
          file: selectedFile,
          senderRole,
          senderName,
          taskTag,
          note,
        },
        (progress) => setUploadProgress(progress)
      );

      setSelectedFile(null);
      setNote('');
      setSentNotice({ fileName: sentName, taskTag: sentTag });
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

  const recentPreview = recentTransfers.slice(0, 6);

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-6 sm:py-8">
      <div className="mb-6 flex flex-col sm:flex-row sm:items-end justify-between gap-2">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">
            Staff Upload
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Sending to <span className="font-medium text-slate-900">{officeName}</span>
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 items-start">
        {/* Main Mobile-Friendly Upload Form */}
        <form
          onSubmit={handleSubmit}
          className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-6"
        >
          {sentNotice && (
            <div
              role="status"
              className="p-4 rounded-lg bg-emerald-50 border border-emerald-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
            >
              <div className="flex items-start gap-2.5 text-sm text-emerald-900">
                <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold">Sent to Office PC Inbox</p>
                  <p className="text-emerald-800 text-xs mt-0.5 break-all">
                    {sentNotice.fileName} · {sentNotice.taskTag}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onSwitchToInbox}
                className="px-3.5 py-2 min-h-[40px] bg-white border border-emerald-300 text-emerald-900 text-xs font-semibold rounded-lg hover:bg-emerald-100/60 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Open Inbox
              </button>
            </div>
          )}

          {errorMsg && (
            <div
              role="alert"
              className="p-3.5 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700"
            >
              {errorMsg}
            </div>
          )}

          {/* 1. Sender Selection */}
          <div>
            <label className="block text-sm font-semibold text-slate-900 mb-2.5">
              Sender
            </label>
            <div className="grid grid-cols-3 gap-2.5">
              {SENDER_ROLES.map((role) => {
                const active = senderRole === role;
                return (
                  <button
                    key={role}
                    type="button"
                    onClick={() => setSenderRole(role)}
                    className={`min-h-[48px] px-3 py-2.5 rounded-lg text-sm font-semibold border transition-colors whitespace-nowrap cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-600 ${
                      active
                        ? 'bg-slate-900 border-slate-900 text-white'
                        : 'bg-white border-slate-200 text-slate-700 hover:border-slate-300 hover:bg-slate-50'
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
              placeholder="Optional name or site (e.g. Site B Foreman)"
              aria-label="Optional sender name or site"
              className="mt-2.5 w-full min-h-[44px] px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-lg text-sm text-slate-900 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:border-amber-600 focus:ring-2 focus:ring-amber-600/15 transition-colors"
            />
          </div>

          {/* 2. File Upload */}
          <div>
            <label className="block text-sm font-semibold text-slate-900 mb-2.5">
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
                className={`min-h-[144px] rounded-xl border-2 border-dashed p-6 flex flex-col items-center justify-center text-center transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-600 ${
                  isDragging
                    ? 'border-amber-600 bg-amber-50/60'
                    : 'border-slate-300 bg-slate-50 hover:border-slate-400 hover:bg-slate-100/70'
                }`}
              >
                <div className="w-11 h-11 rounded-lg bg-white border border-slate-200 flex items-center justify-center text-slate-700 mb-3">
                  <Upload className="w-5 h-5" />
                </div>
                <p className="text-sm font-semibold text-slate-900">
                  Tap to choose file or drop here
                </p>
                <p className="text-xs text-slate-500 mt-1">
                  PDF, Images, Excel, Word · Max 10 MB
                </p>
              </div>
            ) : (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 flex items-center gap-3.5">
                {imagePreviewUrl ? (
                  <img
                    src={imagePreviewUrl}
                    alt={selectedFile.name}
                    className="w-14 h-14 rounded-lg object-cover border border-slate-200 shrink-0 bg-white"
                  />
                ) : (
                  <FileTypeIcon
                    ext={selectedFile.name.split('.').pop()?.toLowerCase() || 'file'}
                  />
                )}
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-slate-900 truncate">
                    {selectedFile.name}
                  </p>
                  <p className="text-xs text-slate-500 mt-0.5 font-mono tabular-nums">
                    {getFileCategory(selectedFile.name.split('.').pop() || '')} ·{' '}
                    {formatFileSize(selectedFile.size)}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => applyFile(null)}
                  aria-label="Remove selected file"
                  className="min-h-[44px] min-w-[44px] flex items-center justify-center text-slate-500 hover:text-slate-900 hover:bg-slate-200/70 rounded-lg transition-colors cursor-pointer shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}
          </div>

          {/* 3. Task Tag */}
          <div>
            <label className="block text-sm font-semibold text-slate-900 mb-2.5">
              Task
            </label>
            <div className="grid grid-cols-3 gap-2.5">
              {TASK_TAGS.map((tag) => {
                const active = taskTag === tag;
                return (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => setTaskTag(tag)}
                    className={`min-h-[48px] px-3 py-2.5 rounded-lg text-sm font-semibold border transition-colors flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-600 ${
                      active
                        ? 'bg-amber-600 border-amber-600 text-white'
                        : 'bg-white border-slate-200 text-slate-700 hover:border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    <TaskIcon tag={tag} />
                    <span>{tag}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 4. Short Note */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <label
                htmlFor="sitedrop-note-input"
                className="text-sm font-semibold text-slate-900"
              >
                Short note
              </label>
              <span className="text-xs text-slate-400 font-mono tabular-nums">
                {note.length}/{BLUEPRINT_LIMITS.NOTE_MAX_LENGTH}
              </span>
            </div>
            <input
              id="sitedrop-note-input"
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={BLUEPRINT_LIMITS.NOTE_MAX_LENGTH}
              placeholder='e.g. "2 copies", "Print A3", "Save in Site B folder"'
              className="w-full min-h-[48px] px-3.5 py-2.5 bg-white border border-slate-200 rounded-lg text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-amber-600 focus:ring-2 focus:ring-amber-600/15 transition-colors"
            />
            <div className="mt-2.5 flex flex-wrap gap-2">
              {QUICK_NOTES.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => handleQuickNote(preset)}
                  className="px-2.5 py-1.5 min-h-[36px] text-xs font-medium text-slate-600 bg-slate-50 hover:bg-slate-100 hover:text-slate-900 border border-slate-200 rounded-md transition-colors whitespace-nowrap cursor-pointer"
                >
                  + {preset}
                </button>
              ))}
            </div>
          </div>

          {/* 5. Send Button */}
          <div className="pt-2 space-y-2.5">
            {submitting && uploadProgress && (
              <div className="space-y-1.5" aria-live="polite">
                <div className="flex items-center justify-between text-xs text-slate-600 font-mono tabular-nums">
                  <span>
                    Saving part {uploadProgress.completedChunks} of{' '}
                    {uploadProgress.totalChunks}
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
              className="w-full min-h-[52px] px-6 py-3 bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 disabled:text-slate-500 text-white text-sm font-semibold rounded-xl transition-colors flex items-center justify-center gap-2.5 cursor-pointer disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                  <span>
                    {uploadProgress && uploadProgress.totalChunks > 1
                      ? `Uploading (${uploadProgress.percent}%)...`
                      : 'Sending file...'}
                  </span>
                </>
              ) : (
                <>
                  <Send className="w-4 h-4 shrink-0" />
                  <span>Send to Office PC</span>
                </>
              )}
            </button>
          </div>
        </form>

        {/* Right Column: Live Recent Dispatches Feed */}
        <section className="lg:col-span-5 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
            <h2 className="font-display text-base font-semibold text-slate-900">
              Recent dispatches
            </h2>
            <button
              type="button"
              onClick={onSwitchToInbox}
              className="text-xs font-semibold text-amber-700 hover:text-amber-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              View all in Inbox
            </button>
          </div>

          {recentPreview.length === 0 ? (
            <div className="p-8 text-center">
              <p className="text-sm font-medium text-slate-700">No files sent yet</p>
              <p className="text-xs text-slate-500 mt-1">
                Files you send from mobile appear here and on the Office PC immediately.
              </p>
            </div>
          ) : (
            <ul className="divide-y divide-slate-100">
              {recentPreview.map((item) => {
                const time = formatRelativeTime(item.createdAt ? item.createdAt.toDate() : null);
                const isDone = item.status === 'done';
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      onClick={() => onOpenTransfer(item)}
                      className="w-full text-left px-5 py-3.5 hover:bg-slate-50 transition-colors flex items-start gap-3 cursor-pointer"
                    >
                      <FileTypeIcon ext={item.fileExt} size="sm" />
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium text-slate-900 truncate">
                          {item.fileName}
                        </p>
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
                          <span className="font-medium text-slate-700">{item.senderRole}</span>
                          <span aria-hidden="true">·</span>
                          <span>{item.taskTag}</span>
                          {item.note && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="truncate max-w-[160px] text-slate-600">
                                {item.note}
                              </span>
                            </>
                          )}
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <div
                          className={`inline-flex items-center gap-1 text-xs font-semibold ${
                            isDone ? 'text-emerald-700' : 'text-amber-700'
                          }`}
                        >
                          {isDone ? (
                            <CheckCircle2 className="w-3.5 h-3.5" />
                          ) : (
                            <Clock className="w-3.5 h-3.5" />
                          )}
                          <span>{isDone ? 'Done' : 'Pending'}</span>
                        </div>
                        <p className="text-[11px] text-slate-400 font-mono tabular-nums mt-0.5">
                          {time.relative}
                        </p>
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
