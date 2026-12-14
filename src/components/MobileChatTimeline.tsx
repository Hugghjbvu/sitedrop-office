import { memo } from 'react';
import {
  Check,
  CheckCheck,
  Cloud,
  Download,
  FolderDown,
  Loader2,
  Mail,
  Printer,
  Trash2,
  Wifi,
} from 'lucide-react';
import { parseVoiceDurationFromFileName } from '../lib/officeStore';
import {
  formatFileSize,
  formatRelativeTime,
  getFileCategory,
  isPreviewableInBrowser,
  isTextOnlyTransfer,
  isVoiceOnlyTransfer,
} from '../lib/validation';
import type { OfficeReturn, TargetPc, TaskTag, TransferMode } from '../types';
import { FileTypeIcon } from './FileTypeIcon';
import { TransferImageThumb } from './TransferImageThumb';
import { UserAvatar } from './UserAvatar';
import { VoiceNotePlayer } from './VoiceNotePlayer';

export type TimelineEntry =
  | {
      kind: 'outgoing';
      id: string;
      createdAtMs: number;
      fileName: string;
      fileExt: string;
      fileSize: number;
      note: string;
      taskTag: TaskTag;
      targetPc: TargetPc;
      transferMode: TransferMode;
      status: 'pending' | 'done';
      pcReply: string;
      isTextOnly: boolean;
      isVoiceOnly: boolean;
      isSending?: boolean;
      sendingPercent?: number;
      fileUrl?: string;
      imageThumbDataUrl?: string;
      voiceNoteData?: string;
      voiceNoteMimeType?: string;
      voiceNoteDurationSec?: number;
    }
  | {
      kind: 'incoming';
      id: string;
      createdAtMs: number;
      item: OfficeReturn;
    };

export function TaskMiniIcon({ tag }: { tag: TaskTag }) {
  if (tag === 'Print') return <Printer className="w-3 h-3 shrink-0" />;
  if (tag === 'Email') return <Mail className="w-3 h-3 shrink-0" />;
  return <FolderDown className="w-3 h-3 shrink-0" />;
}

interface MobileChatTimelineProps {
  timeline: readonly TimelineEntry[];
  targetPc: TargetPc;
  deletingIds: ReadonlySet<string>;
  downloadingReturnId: string | null;
  onDeleteEntry: (entry: TimelineEntry) => void;
  onDownloadReturn: (ret: OfficeReturn) => void;
  onPreviewReturn: (ret: OfficeReturn) => void;
  onOpenImageViewer: (name: string, url: string) => void;
}

export const MobileChatTimeline = memo(function MobileChatTimeline({
  timeline,
  targetPc,
  deletingIds,
  downloadingReturnId,
  onDeleteEntry,
  onDownloadReturn,
  onPreviewReturn,
  onOpenImageViewer,
}: MobileChatTimelineProps) {
  if (timeline.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center text-center select-none">
        <div className="w-12 h-12 rounded-2xl bg-white border border-slate-200/90 flex items-center justify-center mb-2.5 shadow-xs">
          <img src="./icon.svg" alt="" width={28} height={28} className="w-7 h-7" />
        </div>
        <p className="font-display text-sm font-bold text-slate-900">Send to {targetPc}</p>
      </div>
    );
  }

  return (
    <>
      {timeline.map((entry) => {
        const time = formatRelativeTime(new Date(entry.createdAtMs));
        const isDeletingEntry = deletingIds.has(entry.id);

        if (entry.kind === 'incoming') {
          const ret = entry.item;
          const isText = isTextOnlyTransfer(ret);
          const isVoice = isVoiceOnlyTransfer(ret) && Boolean(ret.fileUrl);
          const isImg =
            !isVoice &&
            getFileCategory(ret.fileExt, ret.mimeType) === 'Image' &&
            ret.fileExt.toLowerCase() !== 'heic';
          const isPdf = ret.fileExt.toLowerCase() === 'pdf';
          const isBusy = downloadingReturnId === ret.id;

          return (
            <div
              key={entry.id}
              className={`group flex items-end gap-2 max-w-[88%] md:max-w-[460px] ${
                isDeletingEntry ? 'animate-msg-out' : 'animate-msg-in'
              }`}
            >
              <UserAvatar name={ret.fromPc} role="Office" size="xs" />
              <div className="bg-white border border-slate-200/90 text-slate-900 rounded-2xl rounded-bl-sm px-3 py-2.5 shadow-2xs space-y-2 min-w-0">
                <div className="flex items-center justify-between gap-3 text-[11px]">
                  <span className="font-semibold text-orange-700">
                    {ret.fromPc ? `${ret.fromPc} · Office` : 'Office PC'}
                  </span>
                  <div className="inline-flex items-center gap-1.5 shrink-0">
                    <span className="text-slate-400 font-mono tabular-nums">{time.clock}</span>
                    <button
                      type="button"
                      onClick={() => onDeleteEntry(entry)}
                      aria-label="Delete message"
                      title="Delete message"
                      className="w-6 h-6 -mr-1 rounded-md text-slate-400 hover:text-red-600 hover:bg-red-50 flex items-center justify-center opacity-70 md:opacity-0 md:group-hover:opacity-100 focus-visible:opacity-100 transition-all duration-150 active:scale-[0.97] cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {isVoice && ret.fileUrl ? (
                  <VoiceNotePlayer
                    audioUrl={ret.fileUrl}
                    mimeType={ret.mimeType}
                    durationSec={parseVoiceDurationFromFileName(ret.fileName)}
                    variant="incoming"
                  />
                ) : isText ? (
                  <p className="text-sm text-slate-900 whitespace-pre-wrap break-words leading-snug">
                    {ret.note || ret.fileName}
                  </p>
                ) : (
                  <>
                    {isImg ? (
                      <TransferImageThumb
                        officeReturn={ret}
                        onClick={() => onPreviewReturn(ret)}
                      />
                    ) : null}

                    <div className="flex items-center gap-2.5 bg-slate-50 border border-slate-200/80 rounded-xl p-2">
                      <FileTypeIcon ext={ret.fileExt} mimeType={ret.mimeType} size="sm" />
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-semibold text-slate-900 truncate">
                          {ret.fileName}
                        </p>
                        <p className="text-[11px] text-slate-500 font-mono tabular-nums">
                          {getFileCategory(ret.fileExt, ret.mimeType)} · {formatFileSize(ret.fileSize)}
                        </p>
                      </div>
                    </div>

                    {ret.note && (
                      <p className="text-sm text-slate-800 whitespace-pre-wrap break-words leading-snug">
                        {ret.note}
                      </p>
                    )}

                    <div className="flex items-center gap-1.5 pt-0.5">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => onDownloadReturn(ret)}
                        className="min-h-[36px] flex-1 px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg inline-flex items-center justify-center gap-1.5 transition-all duration-150 active:scale-[0.97] cursor-pointer disabled:opacity-50"
                      >
                        {isBusy ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Download className="w-3.5 h-3.5" />
                        )}
                        <span>Download</span>
                      </button>
                      {(isPdf || isImg) && isPreviewableInBrowser(ret.fileExt) && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => onPreviewReturn(ret)}
                          className="min-h-[36px] px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-semibold rounded-lg transition-all duration-150 active:scale-[0.97] cursor-pointer disabled:opacity-50"
                        >
                          View
                        </button>
                      )}
                    </div>
                  </>
                )}
              </div>
            </div>
          );
        }

        const isUrgentMsg = entry.note.toLowerCase().includes('urgent');
        const isDone = entry.status === 'done';

        return (
          <div
            key={entry.id}
            className={`space-y-1.5 ${isDeletingEntry ? 'animate-msg-out' : 'animate-msg-in'}`}
          >
            <div className="group flex justify-end">
              <div
                className={`max-w-[85%] md:max-w-[460px] rounded-2xl rounded-br-sm px-3 py-2.5 shadow-2xs space-y-2 ${
                  isUrgentMsg
                    ? 'bg-slate-900 text-white ring-1 ring-red-500/80'
                    : 'bg-slate-900 text-white'
                }`}
              >
                {entry.imageThumbDataUrl && (
                  <div className="relative">
                    <button
                      type="button"
                      disabled={entry.isSending}
                      onClick={() => {
                        if (entry.isSending) return;
                        onOpenImageViewer(entry.fileName, entry.imageThumbDataUrl!);
                      }}
                      className={`block w-full overflow-hidden rounded-xl bg-slate-800 ${
                        entry.isSending ? 'cursor-default' : 'cursor-pointer'
                      }`}
                    >
                      <img
                        src={entry.imageThumbDataUrl}
                        alt={entry.fileName}
                        referrerPolicy="no-referrer"
                        className={`w-full max-h-[210px] object-cover transition-opacity duration-150 ${
                          entry.isSending ? 'opacity-80' : 'opacity-100'
                        }`}
                      />
                    </button>
                    {entry.isSending && (
                      <div
                        aria-label="Sending photo"
                        className="absolute inset-0 rounded-xl bg-slate-950/35 flex items-center justify-center pointer-events-none"
                      >
                        <div className="w-10 h-10 rounded-full bg-slate-950/75 flex items-center justify-center shadow-sm">
                          <Loader2 className="w-5 h-5 animate-spin text-white" />
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {!entry.isTextOnly && !entry.isVoiceOnly && !entry.imageThumbDataUrl && (
                  <div className="flex items-center gap-2.5 bg-white/10 rounded-xl p-2">
                    <FileTypeIcon ext={entry.fileExt} size="sm" />
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-semibold text-white truncate">
                        {entry.fileName}
                      </p>
                      {entry.fileSize > 0 && (
                        <p className="text-[11px] text-slate-300 font-mono tabular-nums">
                          {getFileCategory(entry.fileExt)} · {formatFileSize(entry.fileSize)}
                        </p>
                      )}
                    </div>
                    {entry.isSending && (
                      <div
                        aria-label="Sending file"
                        className="w-7 h-7 rounded-lg bg-white/10 flex items-center justify-center shrink-0"
                      >
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-orange-300" />
                      </div>
                    )}
                  </div>
                )}

                {entry.voiceNoteData && (
                  <VoiceNotePlayer
                    base64Data={entry.voiceNoteData}
                    mimeType={entry.voiceNoteMimeType}
                    durationSec={entry.voiceNoteDurationSec}
                    variant="outgoing"
                  />
                )}

                {entry.isTextOnly ? (
                  <p className="text-sm text-white whitespace-pre-wrap break-words leading-snug">
                    {entry.note || entry.fileName}
                  </p>
                ) : entry.note ? (
                  <p className="text-xs text-slate-200 whitespace-pre-wrap break-words leading-snug">
                    {entry.note}
                  </p>
                ) : null}

                <div className="flex items-center justify-between gap-3 pt-0.5 text-[10px] text-slate-300">
                  <div className="flex items-center gap-1.5 min-w-0 truncate">
                    <span className="inline-flex items-center gap-1 font-medium text-amber-300">
                      <TaskMiniIcon tag={entry.taskTag} />
                      <span>{entry.taskTag}</span>
                    </span>
                    {isUrgentMsg && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-bold text-red-400">Urgent</span>
                      </>
                    )}
                    <span aria-hidden="true">·</span>
                    <span className="inline-flex items-center gap-0.5 text-slate-400">
                      {entry.transferMode === 'wifi' ? (
                        <Wifi className="w-2.5 h-2.5 text-emerald-400" />
                      ) : (
                        <Cloud className="w-2.5 h-2.5 text-sky-400" />
                      )}
                      <span className="truncate">{entry.targetPc}</span>
                    </span>
                  </div>

                  <div className="inline-flex items-center gap-1.5 shrink-0 font-mono tabular-nums">
                    {entry.isSending ? (
                      <span className="inline-flex items-center gap-1 text-orange-300 font-sans font-medium">
                        <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                        <span>Sending</span>
                      </span>
                    ) : (
                      <>
                        <span>{time.clock}</span>
                        {isDone ? (
                          <CheckCheck
                            aria-label="Done"
                            className="w-3.5 h-3.5 text-emerald-400 shrink-0"
                          />
                        ) : (
                          <Check
                            aria-label="Pending"
                            className="w-3.5 h-3.5 text-slate-400 shrink-0"
                          />
                        )}
                        <button
                          type="button"
                          onClick={() => onDeleteEntry(entry)}
                          aria-label="Delete message"
                          title="Delete message"
                          className="w-6 h-6 -mr-1 rounded-md text-slate-400 hover:text-red-400 hover:bg-white/10 flex items-center justify-center opacity-75 md:opacity-0 md:group-hover:opacity-100 focus-visible:opacity-100 transition-all duration-150 active:scale-[0.97] cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </div>
            </div>

            {entry.pcReply && (
              <div className="flex items-end gap-2 max-w-[85%] md:max-w-[460px]">
                <UserAvatar name={entry.targetPc} role="Office" size="xs" />
                <div className="bg-white border border-slate-200/90 text-slate-900 rounded-2xl rounded-bl-sm px-3 py-2 shadow-2xs space-y-1 min-w-0">
                  <p className="text-[11px] text-slate-500 truncate bg-slate-50 rounded-md px-2 py-0.5">
                    Re: {entry.fileName}
                  </p>
                  <p className="text-sm text-slate-900 font-medium break-words">
                    {entry.pcReply}
                  </p>
                </div>
              </div>
            )}
          </div>
        );
      })}
    </>
  );
});
