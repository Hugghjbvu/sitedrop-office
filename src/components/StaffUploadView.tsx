import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type FormEvent,
} from 'react';
import {
  Camera,
  CheckCircle2,
  Cloud,
  FolderDown,
  Loader2,
  Mail,
  Mic,
  Play,
  Plus,
  Printer,
  Send,
  Square,
  Upload,
  Wifi,
  X,
} from 'lucide-react';
import {
  getDetectedNetworkKind,
  getInitialDisplayWifiStatus,
  subscribeNetworkChanges,
  type DetectedNetworkKind,
} from '../lib/networkMode';
import {
  sendFileTransfer,
  sendTextMessageTransfer,
  sendVoiceNoteTransfer,
  subscribeMySentReceipts,
  type UploadProgress,
} from '../lib/officeStore';
import {
  clearSharedQueryParam,
  consumeSharedFiles,
  hasSharedQueryParam,
} from '../lib/shareTarget';
import {
  FILE_INPUT_ACCEPT,
  formatFileSize,
  getFileCategory,
  getOrCreateSenderDeviceId,
  sanitizeTargetPc,
  validateSelectedFile,
} from '../lib/validation';
import {
  base64AudioToBlob,
  formatVoiceDuration,
  isVoiceRecordingSupported,
  startVoiceNoteRecording,
  type ActiveVoiceRecorder,
} from '../lib/voiceNote';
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
  type SentReceipt,
  type TargetPc,
  type TaskTag,
  type TransferMode,
  type VoiceNoteAttachment,
} from '../types';
import { FileTypeIcon } from './FileTypeIcon';
import { MySentStatusBar } from './MySentStatusBar';

const QUICK_NOTES = ['2 copies', 'Color', 'A3', 'Urgent'] as const;
const SENDER_ROLE_STORAGE_KEY = 'sitedrop_sender_role';
const SENDER_NAME_STORAGE_KEY = 'sitedrop_sender_name';
const TARGET_PC_STORAGE_KEY = 'sitedrop_target_pc';

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Ignore storage quota or private mode restrictions
  }
}

interface SelectedFileItem {
  id: string;
  file: File;
  previewUrl: string | null;
}

interface BatchProgress {
  currentIndex: number; // 1-based index of file currently being sent
  total: number;
  currentFileId: string;
  fileProgress: UploadProgress | null;
}

interface SentNotice {
  count: number;
  isTextMessage?: boolean;
  isVoiceNote?: boolean;
  firstFileName: string;
  taskTag: TaskTag;
  targetPc: TargetPc;
  wifiCount: number;
  cloudCount: number;
}

function createSelectedFileItem(file: File): SelectedFileItem {
  const ext = file.name.split('.').pop()?.toLowerCase() || '';
  const previewUrl =
    getFileCategory(ext) === 'Image' && ext !== 'heic' ? URL.createObjectURL(file) : null;
  const id = `${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
  return { id, file, previewUrl };
}

function revokeItemPreview(item: SelectedFileItem) {
  if (item.previewUrl) {
    URL.revokeObjectURL(item.previewUrl);
  }
}

function isSameFileSignature(a: File, b: File): boolean {
  return a.name === b.name && a.size === b.size && a.lastModified === b.lastModified;
}

function TaskIcon({ tag }: { tag: TaskTag }) {
  if (tag === 'Print') return <Printer className="w-4 h-4 shrink-0" />;
  if (tag === 'Email') return <Mail className="w-4 h-4 shrink-0" />;
  return <FolderDown className="w-4 h-4 shrink-0" />;
}

interface StaffUploadViewProps {
  onSenderRoleChange?: (role: SenderRole) => void;
}

export function StaffUploadView({ onSenderRoleChange }: StaffUploadViewProps = {}) {
  const [senderRole, setSenderRole] = useState<SenderRole>(() => {
    const saved = readStorage(SENDER_ROLE_STORAGE_KEY);
    if (saved === 'CEO' || saved === 'Manager' || saved === 'Staff') return saved;
    return 'Staff';
  });
  const [senderName, setSenderName] = useState<string>(
    () => readStorage(SENDER_NAME_STORAGE_KEY) || ''
  );
  const [targetPc, setTargetPc] = useState<TargetPc>(() =>
    sanitizeTargetPc(readStorage(TARGET_PC_STORAGE_KEY))
  );
  const [taskTag, setTaskTag] = useState<TaskTag>('Print');
  const [note, setNote] = useState('');
  const [selectedItems, setSelectedItems] = useState<SelectedFileItem[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [batchProgress, setBatchProgress] = useState<BatchProgress | null>(null);
  const [sentIdsInBatch, setSentIdsInBatch] = useState<Set<string>>(() => new Set());
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [sentNotice, setSentNotice] = useState<SentNotice | null>(null);
  const [networkKind, setNetworkKind] = useState<DetectedNetworkKind>(() =>
    getDetectedNetworkKind()
  );
  const [onlinePeers, setOnlinePeers] = useState<OnlineOfficePeer[]>([]);
  const [presenceLoaded, setPresenceLoaded] = useState(false);
  const [wifiStatus, setWifiStatus] = useState<WifiLinkStatus>(() =>
    getInitialDisplayWifiStatus()
  );

  // Short voice note recording state (up to 30 seconds)
  const voiceSupported = useMemo(() => isVoiceRecordingSupported(), []);
  const [recording, setRecording] = useState(false);
  const [recordingSec, setRecordingSec] = useState(0);
  const [voiceNote, setVoiceNote] = useState<VoiceNoteAttachment | null>(null);
  const [previewingVoice, setPreviewingVoice] = useState(false);

  // Live "My Sent Status" receipts for this device
  const [sentReceipts, setSentReceipts] = useState<SentReceipt[]>([]);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const preconnectorRef = useRef<DirectWifiPreconnector | null>(null);
  const selectedItemsRef = useRef<SelectedFileItem[]>(selectedItems);
  const recorderRef = useRef<ActiveVoiceRecorder | null>(null);
  const voiceAudioRef = useRef<HTMLAudioElement | null>(null);
  const voiceAudioUrlRef = useRef<string | null>(null);

  useEffect(() => {
    selectedItemsRef.current = selectedItems;
  }, [selectedItems]);

  const stopVoicePreview = useCallback(() => {
    if (voiceAudioRef.current) {
      voiceAudioRef.current.pause();
      voiceAudioRef.current = null;
    }
    if (voiceAudioUrlRef.current) {
      URL.revokeObjectURL(voiceAudioUrlRef.current);
      voiceAudioUrlRef.current = null;
    }
    setPreviewingVoice(false);
  }, []);

  // Clean up any active thumbnail URLs, audio preview, and recorder on unmount
  useEffect(() => {
    return () => {
      for (const item of selectedItemsRef.current) {
        revokeItemPreview(item);
      }
      recorderRef.current?.cancel();
      recorderRef.current = null;
      stopVoicePreview();
    };
  }, [stopVoicePreview]);

  useEffect(() => {
    const deviceId = getOrCreateSenderDeviceId();
    return subscribeMySentReceipts(deviceId, setSentReceipts);
  }, []);

  useEffect(() => {
    return subscribeNetworkChanges((nextKind) => {
      setNetworkKind(nextKind);
    });
  }, []);

  useEffect(() => {
    const pool = new DirectWifiPreconnector(setWifiStatus);
    preconnectorRef.current = pool;
    setWifiStatus(pool.getStatus());
    return () => {
      preconnectorRef.current = null;
      pool.destroy();
    };
  }, []);

  const isCellularOrOffline = networkKind === 'cellular' || networkKind === 'offline';

  useEffect(() => {
    if (isCellularOrOffline) {
      setOnlinePeers([]);
      setPresenceLoaded(false);
      return;
    }
    return subscribeOnlineOfficePeers((peers, loaded) => {
      setOnlinePeers(peers);
      setPresenceLoaded(loaded);
    });
  }, [isCellularOrOffline]);

  const matchingPeers = useMemo(
    () => (isCellularOrOffline ? [] : filterMatchingPeers(onlinePeers, targetPc)),
    [isCellularOrOffline, onlinePeers, targetPc]
  );

  // Pre-connect WebRTC DataChannel in the background as soon as matching online PC(s) are detected
  useEffect(() => {
    preconnectorRef.current?.syncTargetPeers(matchingPeers, presenceLoaded);
  }, [matchingPeers, presenceLoaded]);

  useEffect(() => {
    writeStorage(SENDER_ROLE_STORAGE_KEY, senderRole);
    onSenderRoleChange?.(senderRole);
  }, [senderRole, onSenderRoleChange]);

  useEffect(() => {
    writeStorage(SENDER_NAME_STORAGE_KEY, senderName);
  }, [senderName]);

  useEffect(() => {
    writeStorage(TARGET_PC_STORAGE_KEY, targetPc);
  }, [targetPc]);

  const appendFiles = useCallback((incomingFiles: File[]) => {
    if (incomingFiles.length === 0) return;
    setErrorMsg(null);
    setSentNotice(null);

    const validFiles: File[] = [];
    const errors: string[] = [];

    for (const file of incomingFiles) {
      const validationError = validateSelectedFile(file);
      if (validationError) {
        errors.push(`${file.name}: ${validationError}`);
      } else {
        validFiles.push(file);
      }
    }

    if (validFiles.length > 0) {
      setSelectedItems((prev) => {
        const next = [...prev];
        for (const file of validFiles) {
          const alreadyExists = next.some((item) => isSameFileSignature(item.file, file));
          if (!alreadyExists) {
            next.push(createSelectedFileItem(file));
          }
        }
        return next;
      });
    }

    if (errors.length === 1) {
      setErrorMsg(errors[0]);
    } else if (errors.length > 1) {
      setErrorMsg(`${errors.length} files skipped. ${errors[0]}`);
    }
  }, []);

  const removeFileById = useCallback((id: string) => {
    setErrorMsg(null);
    setSelectedItems((prev) => {
      const target = prev.find((item) => item.id === id);
      if (target) revokeItemPreview(target);
      return prev.filter((item) => item.id !== id);
    });
  }, []);

  const clearAllFiles = useCallback(() => {
    setErrorMsg(null);
    setSelectedItems((prev) => {
      for (const item of prev) {
        revokeItemPreview(item);
      }
      return [];
    });
  }, []);

  // Pull ALL files shared from Android Gallery / WhatsApp via Web Share Target (?shared=1)
  useEffect(() => {
    if (!hasSharedQueryParam()) return;

    let cancelled = false;
    clearSharedQueryParam();

    void consumeSharedFiles().then((sharedFiles) => {
      if (cancelled || sharedFiles.length === 0) return;
      appendFiles(sharedFiles);
    });

    return () => {
      cancelled = true;
    };
  }, [appendFiles]);

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const incoming = e.target.files ? Array.from(e.target.files) : [];
    appendFiles(incoming);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handleCameraChange = (e: ChangeEvent<HTMLInputElement>) => {
    const captured = e.target.files ? Array.from(e.target.files) : [];
    if (captured.length > 0) {
      const normalized = captured.map((rawFile) => {
        const hasExt = rawFile.name.includes('.');
        const alreadyInQueue = selectedItemsRef.current.some(
          (item) => item.file.name === rawFile.name
        );
        if (!hasExt || alreadyInQueue || /^image\.(jpg|jpeg|png)$/i.test(rawFile.name)) {
          const ext = rawFile.type === 'image/png' ? 'png' : 'jpg';
          const stamp = new Date()
            .toTimeString()
            .slice(0, 8)
            .replace(/:/g, '');
          return new File([rawFile], `Photo_${stamp}.${ext}`, {
            type: rawFile.type || 'image/jpeg',
            lastModified: Date.now(),
          });
        }
        return rawFile;
      });
      appendFiles(normalized);
    }
    if (cameraInputRef.current) {
      cameraInputRef.current.value = '';
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const incoming = e.dataTransfer.files ? Array.from(e.dataTransfer.files) : [];
    appendFiles(incoming);
  };

  const handleQuickNote = (preset: string) => {
    setNote((prev) => {
      const trimmed = prev.trim();
      if (!trimmed) return preset;
      const lower = trimmed.toLowerCase();
      if (lower.includes(preset.toLowerCase())) {
        // Toggle off if Urgent chip is tapped while already selected
        if (preset.toLowerCase() === 'urgent') {
          return trimmed
            .replace(/(?:,\s*)?\burgent\b(?:\s*,)?/gi, (match, offset) => {
              return offset > 0 && match.startsWith(',') && match.endsWith(',') ? ', ' : '';
            })
            .replace(/^,\s*|\s*,\s*$/g, '')
            .replace(/\s{2,}/g, ' ')
            .trim();
        }
        return trimmed;
      }
      const combined = `${trimmed}, ${preset}`;
      return combined.slice(0, BLUEPRINT_LIMITS.NOTE_MAX_LENGTH);
    });
  };

  const handleStartVoiceRecord = async () => {
    if (recording || submitting) return;
    stopVoicePreview();
    setErrorMsg(null);
    setSentNotice(null);

    try {
      const active = await startVoiceNoteRecording({
        onTick: (sec) => setRecordingSec(sec),
        onAutoComplete: (attachment, err) => {
          recorderRef.current = null;
          setRecording(false);
          if (err) {
            setErrorMsg(err);
          } else if (attachment) {
            setVoiceNote(attachment);
          }
        },
      });
      recorderRef.current = active;
      setRecordingSec(0);
      setRecording(true);
    } catch (err) {
      setRecording(false);
      setErrorMsg(
        err instanceof DOMException && err.name === 'NotAllowedError'
          ? 'Microphone access was denied. Allow mic permission to record a voice note.'
          : err instanceof Error
            ? err.message
            : 'Could not start microphone recording.'
      );
    }
  };

  const handleStopVoiceRecord = async () => {
    const active = recorderRef.current;
    if (!active) return;
    recorderRef.current = null;
    setRecording(false);
    const attachment = await active.stop();
    if (attachment) {
      setVoiceNote(attachment);
    }
  };

  const handleCancelVoiceRecord = () => {
    const active = recorderRef.current;
    recorderRef.current = null;
    setRecording(false);
    setRecordingSec(0);
    active?.cancel();
  };

  const handleToggleVoicePreview = () => {
    if (!voiceNote) return;
    if (previewingVoice) {
      stopVoicePreview();
      return;
    }
    const blob = base64AudioToBlob(voiceNote.data, voiceNote.mimeType);
    const url = URL.createObjectURL(blob);
    const audio = new Audio(url);
    voiceAudioRef.current = audio;
    voiceAudioUrlRef.current = url;
    audio.onended = () => stopVoicePreview();
    audio.onerror = () => stopVoicePreview();
    setPreviewingVoice(true);
    void audio.play().catch(() => stopVoicePreview());
  };

  const handleRemoveVoiceNote = () => {
    stopVoicePreview();
    setVoiceNote(null);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (recording) return;
    const trimmedNote = note.trim();
    if (selectedItems.length === 0 && !trimmedNote && !voiceNote) {
      setErrorMsg('Select a file, type a message, or record a voice note first.');
      return;
    }

    stopVoicePreview();
    const sentTag = taskTag;
    const sentTarget = targetPc;

    // Standalone Voice Note (no file and no text note)
    if (selectedItems.length === 0 && !trimmedNote && voiceNote) {
      setSubmitting(true);
      setErrorMsg(null);
      setSentNotice(null);
      setBatchProgress({
        currentIndex: 1,
        total: 1,
        currentFileId: 'voice-note',
        fileProgress: null,
      });

      try {
        const result = await sendVoiceNoteTransfer(
          {
            voiceNote,
            note: '',
            senderRole,
            senderName,
            targetPc: sentTarget,
            taskTag: sentTag,
            knownPeers: matchingPeers,
            preconnector: preconnectorRef.current,
          },
          (progress) => {
            setBatchProgress({
              currentIndex: 1,
              total: 1,
              currentFileId: 'voice-note',
              fileProgress: progress,
            });
          }
        );

        const durationLabel = formatVoiceDuration(voiceNote.durationSec);
        setVoiceNote(null);
        setSentNotice({
          count: 1,
          isVoiceNote: true,
          firstFileName: `Voice Note (${durationLabel})`,
          taskTag: sentTag,
          targetPc: sentTarget,
          wifiCount: result.mode === 'wifi' ? 1 : 0,
          cloudCount: result.mode === 'cloud' ? 1 : 0,
        });
      } catch (error) {
        let msg = 'Could not send voice note. Please try again.';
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
        setBatchProgress(null);
      }
      return;
    }

    // Quick Text / Message Send (no file attached; optionally includes voice note)
    if (selectedItems.length === 0 && trimmedNote) {
      setSubmitting(true);
      setErrorMsg(null);
      setSentNotice(null);
      setBatchProgress({
        currentIndex: 1,
        total: 1,
        currentFileId: 'quick-text',
        fileProgress: null,
      });

      try {
        const result = await sendTextMessageTransfer(
          {
            note: trimmedNote,
            senderRole,
            senderName,
            targetPc: sentTarget,
            taskTag: sentTag,
            voiceNote,
            knownPeers: matchingPeers,
            preconnector: preconnectorRef.current,
          },
          (progress) => {
            setBatchProgress({
              currentIndex: 1,
              total: 1,
              currentFileId: 'quick-text',
              fileProgress: progress,
            });
          }
        );

        setNote('');
        setVoiceNote(null);
        setSentNotice({
          count: 1,
          isTextMessage: true,
          firstFileName: trimmedNote,
          taskTag: sentTag,
          targetPc: sentTarget,
          wifiCount: result.mode === 'wifi' ? 1 : 0,
          cloudCount: result.mode === 'cloud' ? 1 : 0,
        });
      } catch (error) {
        let msg = 'Could not send message. Please try again.';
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
        setBatchProgress(null);
      }
      return;
    }

    const queue = [...selectedItems];
    const total = queue.length;

    setSubmitting(true);
    setErrorMsg(null);
    setSentNotice(null);
    setSentIdsInBatch(new Set());

    const completedIds = new Set<string>();
    let wifiCount = 0;
    let cloudCount = 0;

    try {
      for (let i = 0; i < queue.length; i++) {
        const item = queue[i];
        setBatchProgress({
          currentIndex: i + 1,
          total,
          currentFileId: item.id,
          fileProgress: null,
        });

        const result = await sendFileTransfer(
          {
            file: item.file,
            senderRole,
            senderName,
            targetPc: sentTarget,
            taskTag: sentTag,
            note,
            voiceNote: i === 0 ? voiceNote : null,
            knownPeers: matchingPeers,
            preconnector: preconnectorRef.current,
          },
          (progress) => {
            setBatchProgress({
              currentIndex: i + 1,
              total,
              currentFileId: item.id,
              fileProgress: progress,
            });
          }
        );

        if (result.mode === 'wifi') {
          wifiCount += 1;
        } else {
          cloudCount += 1;
        }

        completedIds.add(item.id);
        setSentIdsInBatch(new Set(completedIds));
      }

      // All files sent — clear queue, voice note, and revoke preview URLs
      for (const item of queue) {
        revokeItemPreview(item);
      }
      setSelectedItems([]);
      setNote('');
      setVoiceNote(null);
      setSentNotice({
        count: total,
        firstFileName: queue[0].file.name,
        taskTag: sentTag,
        targetPc: sentTarget,
        wifiCount,
        cloudCount,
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

      // Remove already-delivered files from the queue so retrying only sends remaining files
      if (completedIds.size > 0) {
        setSelectedItems((prev) => {
          for (const item of prev) {
            if (completedIds.has(item.id)) revokeItemPreview(item);
          }
          return prev.filter((item) => !completedIds.has(item.id));
        });
        setErrorMsg(`Sent ${completedIds.size} of ${total} files. ${msg}`);
      } else {
        setErrorMsg(msg);
      }
    } finally {
      setSubmitting(false);
      setBatchProgress(null);
      setSentIdsInBatch(new Set());
    }
  };

  const overallPercent = useMemo(() => {
    if (!batchProgress) return 0;
    const filePct = batchProgress.fileProgress?.percent ?? 0;
    if (batchProgress.total <= 1) return filePct;
    const doneFiles = Math.max(0, batchProgress.currentIndex - 1);
    return Math.min(100, Math.round(((doneFiles + filePct / 100) / batchProgress.total) * 100));
  }, [batchProgress]);

  const currentProgressMode: TransferMode | null = batchProgress?.fileProgress?.mode ?? null;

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
                {sentNotice.isVoiceNote
                  ? `Sent voice note to ${sentNotice.targetPc}`
                  : sentNotice.isTextMessage
                    ? `Sent message to ${sentNotice.targetPc}`
                    : sentNotice.count === 1
                      ? `Sent to ${sentNotice.targetPc} · ${sentNotice.firstFileName} (${sentNotice.taskTag})`
                      : `Sent ${sentNotice.count} files to ${sentNotice.targetPc} (${sentNotice.taskTag})`}
              </p>
            </div>
            <span
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border whitespace-nowrap shrink-0 ${
                sentNotice.wifiCount > 0 && sentNotice.cloudCount === 0
                  ? 'bg-emerald-100/80 border-emerald-300 text-emerald-800'
                  : 'bg-sky-50 border-sky-200 text-sky-800'
              }`}
            >
              {sentNotice.wifiCount > 0 && sentNotice.cloudCount === 0 ? (
                <>
                  <Wifi className="w-3 h-3 shrink-0" />
                  <span>Direct Wi-Fi</span>
                </>
              ) : sentNotice.wifiCount === 0 ? (
                <>
                  <Cloud className="w-3 h-3 shrink-0" />
                  <span>Cloud</span>
                </>
              ) : (
                <>
                  <Wifi className="w-3 h-3 shrink-0" />
                  <span>
                    {sentNotice.wifiCount} Wi-Fi · {sentNotice.cloudCount} Cloud
                  </span>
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
                  disabled={submitting}
                  onClick={() => setSenderRole(role)}
                  className={`min-h-[44px] px-3 py-2 rounded-lg text-sm font-semibold border transition-colors whitespace-nowrap cursor-pointer disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-600 ${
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
            disabled={submitting}
            onChange={(e) => setSenderName(e.target.value)}
            maxLength={BLUEPRINT_LIMITS.SENDER_NAME_MAX_LENGTH}
            placeholder="Name (optional)"
            aria-label="Sender name"
            className="mt-2 w-full min-h-[42px] px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-sm text-slate-900 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:border-amber-600 focus:ring-2 focus:ring-amber-600/15 transition-colors disabled:opacity-60"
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
                  wifiStatus === 'connected' ? 'bg-emerald-500' : 'bg-sky-500'
                }`}
              />
              <span>
                {wifiStatus === 'connected' ? 'Direct Wi-Fi Connected' : 'Cloud Mode'}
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
                  disabled={submitting}
                  onClick={() => setTargetPc(pc)}
                  aria-pressed={active}
                  className={`min-h-[40px] px-2 py-1.5 rounded-full text-xs font-semibold border transition-colors whitespace-nowrap cursor-pointer disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-600 ${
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

        {/* 3. File Picker (Multi-File + Mobile Camera) */}
        <div>
          <div className="flex items-center justify-between gap-2 mb-1.5">
            <label className="block text-xs font-semibold text-slate-700">
              {selectedItems.length > 1 ? `Files (${selectedItems.length})` : 'File'}
            </label>
            {selectedItems.length > 0 && !submitting && (
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => cameraInputRef.current?.click()}
                  className="min-[900px]:hidden inline-flex items-center gap-1 text-xs font-semibold text-slate-700 hover:text-slate-900 cursor-pointer"
                >
                  <Camera className="w-3.5 h-3.5" />
                  <span>Camera</span>
                </button>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700 hover:text-amber-800 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add</span>
                </button>
                {selectedItems.length > 1 && (
                  <button
                    type="button"
                    onClick={clearAllFiles}
                    className="text-xs font-medium text-slate-500 hover:text-slate-800 cursor-pointer"
                  >
                    Clear
                  </button>
                )}
              </div>
            )}
          </div>

          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept={FILE_INPUT_ACCEPT}
            onChange={handleFileChange}
            className="sr-only"
            id="sitedrop-file-input"
          />
          <input
            ref={cameraInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            onChange={handleCameraChange}
            className="sr-only"
            id="sitedrop-camera-input"
          />

          {selectedItems.length === 0 ? (
            <div className="flex items-stretch gap-2">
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
                className={`flex-1 min-h-[100px] rounded-xl border-2 border-dashed px-3.5 py-4 flex flex-col items-center justify-center text-center transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-600 ${
                  isDragging
                    ? 'border-amber-600 bg-amber-50/60'
                    : 'border-slate-300 bg-slate-50 hover:border-slate-400 hover:bg-slate-100/70'
                }`}
              >
                <Upload className="w-5 h-5 text-slate-600 mb-1" />
                <p className="text-sm font-semibold text-slate-900">Choose files</p>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  PDF, Image, Excel, Word
                </p>
              </div>

              <button
                type="button"
                disabled={submitting}
                onClick={() => cameraInputRef.current?.click()}
                className="min-[900px]:hidden w-[92px] shrink-0 min-h-[100px] rounded-xl border-2 border-dashed border-amber-300 bg-amber-50/60 hover:bg-amber-50 active:bg-amber-100/70 text-amber-900 px-2 py-4 flex flex-col items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-600"
              >
                <Camera className="w-5 h-5 text-amber-700 shrink-0" />
                <span className="text-xs font-semibold">Camera</span>
              </button>
            </div>
          ) : (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={handleDrop}
              className={`space-y-1.5 max-h-[240px] overflow-y-auto rounded-xl transition-colors ${
                isDragging ? 'ring-2 ring-amber-500/60 bg-amber-50/30 p-1' : ''
              }`}
            >
              {selectedItems.map((item) => {
                const ext = item.file.name.split('.').pop()?.toLowerCase() || 'file';
                const isDone = sentIdsInBatch.has(item.id);
                const isSendingThis =
                  submitting && batchProgress?.currentFileId === item.id;

                return (
                  <div
                    key={item.id}
                    className={`rounded-xl border px-2.5 py-2 flex items-center gap-2.5 transition-colors ${
                      isDone
                        ? 'border-emerald-200 bg-emerald-50/60'
                        : isSendingThis
                          ? 'border-amber-300 bg-amber-50/50'
                          : 'border-slate-200 bg-slate-50'
                    }`}
                  >
                    {item.previewUrl ? (
                      <img
                        src={item.previewUrl}
                        alt={item.file.name}
                        className="w-10 h-10 rounded-lg object-cover border border-slate-200 shrink-0 bg-white"
                      />
                    ) : (
                      <FileTypeIcon ext={ext} size="sm" />
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold text-slate-900 truncate">
                        {item.file.name}
                      </p>
                      <p className="text-xs text-slate-500 font-mono tabular-nums">
                        {getFileCategory(ext)} · {formatFileSize(item.file.size)}
                      </p>
                    </div>
                    {isDone ? (
                      <CheckCircle2
                        aria-label="Sent"
                        className="w-4 h-4 text-emerald-600 shrink-0 mr-2"
                      />
                    ) : isSendingThis ? (
                      <Loader2
                        aria-label="Sending"
                        className="w-4 h-4 text-amber-600 animate-spin shrink-0 mr-2"
                      />
                    ) : (
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => removeFileById(item.id)}
                        aria-label={`Remove ${item.file.name}`}
                        className="min-h-[38px] min-w-[38px] flex items-center justify-center text-slate-500 hover:text-slate-900 hover:bg-slate-200/70 rounded-lg transition-colors cursor-pointer shrink-0 disabled:opacity-40"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* 4. Task */}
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
                  disabled={submitting}
                  onClick={() => setTaskTag(tag)}
                  className={`min-h-[44px] px-3 py-2 rounded-lg text-sm font-semibold border transition-colors flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-600 ${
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

        {/* 5. Note / Quick Message + Short Voice Note */}
        <div>
          <label
            htmlFor="sitedrop-note-input"
            className="block text-xs font-semibold text-slate-700 mb-1.5"
          >
            Note / Message
          </label>
          <div className="flex items-center gap-2">
            <input
              id="sitedrop-note-input"
              type="text"
              value={note}
              disabled={submitting}
              onChange={(e) => setNote(e.target.value)}
              maxLength={BLUEPRINT_LIMITS.NOTE_MAX_LENGTH}
              placeholder='e.g. "2 copies" or PO #, rate, email'
              className="flex-1 min-w-0 min-h-[44px] px-3 py-2 bg-white border border-slate-200 rounded-lg text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-amber-600 focus:ring-2 focus:ring-amber-600/15 transition-colors disabled:opacity-60"
            />
            {voiceSupported && (
              <button
                type="button"
                disabled={submitting}
                onClick={() =>
                  recording ? void handleStopVoiceRecord() : void handleStartVoiceRecord()
                }
                aria-label={recording ? 'Stop recording voice note' : 'Record voice note'}
                title={
                  recording
                    ? 'Stop voice recording'
                    : voiceNote
                      ? 'Re-record voice note (up to 30s)'
                      : 'Record short voice note (up to 30s)'
                }
                className={`min-h-[44px] min-w-[44px] px-2.5 rounded-lg border flex items-center justify-center transition-colors shrink-0 cursor-pointer disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-600 ${
                  recording
                    ? 'bg-red-600 border-red-600 text-white hover:bg-red-700'
                    : voiceNote
                      ? 'bg-rose-50 border-rose-300 text-rose-700 hover:bg-rose-100'
                      : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                {recording ? (
                  <Square className="w-4 h-4 fill-current shrink-0" />
                ) : (
                  <Mic className="w-4 h-4 shrink-0" />
                )}
              </button>
            )}
          </div>

          {recording && (
            <div
              role="status"
              aria-live="polite"
              className="mt-2 px-3 py-2 rounded-lg bg-red-50 border border-red-200 flex items-center justify-between gap-2 text-xs text-red-800"
            >
              <div className="inline-flex items-center gap-2 min-w-0">
                <span className="w-2 h-2 rounded-full bg-red-600 animate-pulse shrink-0" />
                <span className="font-semibold font-mono tabular-nums">
                  Recording {formatVoiceDuration(recordingSec)} / 0:30
                </span>
              </div>
              <div className="inline-flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => void handleStopVoiceRecord()}
                  className="px-2.5 py-1 bg-red-600 hover:bg-red-700 text-white font-semibold rounded-md cursor-pointer"
                >
                  Done
                </button>
                <button
                  type="button"
                  onClick={handleCancelVoiceRecord}
                  aria-label="Cancel voice recording"
                  className="p-1 text-red-600 hover:text-red-900 rounded cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}

          {!recording && voiceNote && (
            <div className="mt-2 px-2.5 py-1.5 rounded-lg bg-rose-50 border border-rose-200 flex items-center justify-between gap-2 text-xs text-rose-900">
              <div className="inline-flex items-center gap-2 min-w-0">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={handleToggleVoicePreview}
                  aria-label={previewingVoice ? 'Stop voice preview' : 'Play voice preview'}
                  className="min-h-[28px] px-2 py-0.5 rounded-md bg-rose-600 hover:bg-rose-700 text-white font-semibold inline-flex items-center gap-1 shrink-0 cursor-pointer disabled:opacity-50"
                >
                  {previewingVoice ? (
                    <>
                      <Square className="w-2.5 h-2.5 fill-current shrink-0" />
                      <span>Stop</span>
                    </>
                  ) : (
                    <>
                      <Play className="w-2.5 h-2.5 fill-current shrink-0" />
                      <span>Play</span>
                    </>
                  )}
                </button>
                <span className="font-medium truncate">
                  Voice note ·{' '}
                  <span className="font-mono tabular-nums">
                    {formatVoiceDuration(voiceNote.durationSec)}
                  </span>
                </span>
              </div>
              <button
                type="button"
                disabled={submitting}
                onClick={handleRemoveVoiceNote}
                aria-label="Remove voice note"
                className="p-1 text-rose-600 hover:text-rose-900 rounded cursor-pointer disabled:opacity-40"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          <div className="mt-2 flex flex-wrap gap-1.5">
            {QUICK_NOTES.map((preset) => {
              const isUrgentPreset = preset === 'Urgent';
              const isActive = note.toLowerCase().includes(preset.toLowerCase());
              return (
                <button
                  key={preset}
                  type="button"
                  disabled={submitting}
                  aria-pressed={isUrgentPreset ? isActive : undefined}
                  onClick={() => handleQuickNote(preset)}
                  className={`px-2.5 py-1 min-h-[34px] text-xs font-medium border rounded-md transition-colors whitespace-nowrap cursor-pointer disabled:opacity-60 ${
                    isUrgentPreset && isActive
                      ? 'bg-red-50 border-red-300 text-red-700 font-semibold hover:bg-red-100/80'
                      : isActive
                        ? 'bg-amber-50 border-amber-300 text-amber-800 font-semibold'
                        : 'text-slate-600 bg-slate-50 hover:bg-slate-100 hover:text-slate-900 border-slate-200'
                  }`}
                >
                  {isActive ? preset : `+ ${preset}`}
                </button>
              );
            })}
          </div>
        </div>

        {/* 6. Send */}
        <div className="pt-1 space-y-2">
          {submitting && batchProgress && (
            <div className="space-y-1" aria-live="polite">
              <div className="flex items-center justify-between text-xs text-slate-600 font-mono tabular-nums">
                <span className="inline-flex items-center gap-1.5 font-sans font-medium truncate">
                  {currentProgressMode === 'wifi' ? (
                    <>
                      <Wifi className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                      <span className="truncate">
                        {batchProgress.total > 1
                          ? `Sending ${batchProgress.currentIndex} of ${batchProgress.total} · Direct Wi-Fi`
                          : batchProgress.fileProgress?.stage === 'connecting'
                            ? 'Connecting Direct Wi-Fi...'
                            : 'Direct Wi-Fi'}
                      </span>
                    </>
                  ) : currentProgressMode === 'cloud' ? (
                    <>
                      <Cloud className="w-3.5 h-3.5 text-sky-600 shrink-0" />
                      <span className="truncate">
                        {batchProgress.total > 1
                          ? `Sending ${batchProgress.currentIndex} of ${batchProgress.total} · Cloud`
                          : `Cloud · Part ${batchProgress.fileProgress?.completedChunks ?? 0}/${batchProgress.fileProgress?.totalChunks ?? 1}`}
                      </span>
                    </>
                  ) : (
                    <span>
                      {batchProgress.total > 1
                        ? `Sending ${batchProgress.currentIndex} of ${batchProgress.total}...`
                        : 'Sending...'}
                    </span>
                  )}
                </span>
                <span className="shrink-0">{overallPercent}%</span>
              </div>
              <progress
                value={overallPercent}
                max={100}
                aria-label="Upload progress"
                className="w-full h-1.5 rounded-full overflow-hidden accent-amber-600"
              />
            </div>
          )}

          <button
            type="submit"
            disabled={
              submitting ||
              recording ||
              (selectedItems.length === 0 && note.trim().length === 0 && !voiceNote)
            }
            className="w-full min-h-[48px] px-5 py-2.5 bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 disabled:text-slate-500 text-white text-sm font-semibold rounded-xl transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900"
          >
            {submitting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                <span>
                  {batchProgress && batchProgress.total > 1
                    ? `Sending ${batchProgress.currentIndex} of ${batchProgress.total}...`
                    : currentProgressMode === 'wifi'
                      ? batchProgress?.fileProgress?.stage === 'connecting'
                        ? 'Connecting Direct Wi-Fi...'
                        : `Direct Wi-Fi (${overallPercent}%)`
                      : batchProgress?.fileProgress &&
                          batchProgress.fileProgress.totalChunks > 1
                        ? `Uploading Cloud (${overallPercent}%)`
                        : 'Sending...'}
                </span>
              </>
            ) : (
              <>
                <Send className="w-4 h-4 shrink-0" />
                <span>
                  {selectedItems.length > 1
                    ? `Send ${selectedItems.length} Files`
                    : selectedItems.length === 0 && !note.trim() && voiceNote
                      ? 'Send Voice Note'
                      : selectedItems.length === 0 && note.trim().length > 0
                        ? 'Send Message'
                        : 'Send'}
                </span>
              </>
            )}
          </button>
        </div>
      </form>

      <MySentStatusBar receipts={sentReceipts} />
    </div>
  );
}
