import { isDirectReturn } from '../lib/directReturns';
import { memo, useCallback, useEffect, useRef, type MouseEvent, type PointerEvent } from 'react';
import {
  Check,
  CheckCheck,
  Cloud,
  Download,
  FolderOpen,
  FolderDown,
  Loader2,
  Mail,
  MoreVertical,
  Printer,
  Trash2,
  Wifi,
} from 'lucide-react';
import { parseVoiceDurationFromFileName } from '../lib/officeStore';
import {
  formatFileSize,
  formatRelativeTime,
  getFileCategory,
  isTextOnlyTransfer,
  isVoiceOnlyTransfer,
  visibleTask,
} from '../lib/validation';
import type {
  OfficeReturn,
  StorageAccessMode,
  TargetPc,
  TaskTag,
  TransferMode,
} from '../types';
import { FileTypeIcon } from './FileTypeIcon';
import { ForwardedBadge } from './ForwardedBadge';
import type { MessageContextMenuAnchor } from './MessageContextMenu';
import { TransferImageThumb } from './TransferImageThumb';

import { VoiceNotePlayer } from './VoiceNotePlayer';

export type TimelineEntry =
  | {
      kind: 'outgoing';
      id: string;
      createdAtMs: number;
      fileName: string;
      fileExt: string;
      mimeType?: string;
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
      storagePath?: string;
      storageAccess?: StorageAccessMode;
      forwarded?: boolean;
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
  selectionMode?: boolean;
  selectedIds?: ReadonlySet<string>;
  onToggleSelect?: (entry: TimelineEntry) => void;
  onOpenMessageMenu?: (entry: TimelineEntry, anchor: MessageContextMenuAnchor) => void;
  onDeleteEntry: (entry: TimelineEntry) => void;
  profilePhoto: string;
  savedFiles: Record<string,string>;
  onDownloadReturn: (ret: OfficeReturn) => void;
  onPreviewReturn: (ret: OfficeReturn) => void;
  onOpenImageViewer: (name: string, url: string) => void;
}

const LONG_PRESS_MS = 420;
const LONG_PRESS_MOVE_TOLERANCE_PX = 10;

export const MobileChatTimeline = memo(function MobileChatTimeline({
  timeline,
  targetPc,
  deletingIds,
  downloadingReturnId,
  selectionMode = false,
  selectedIds,
  onToggleSelect,
  onOpenMessageMenu,
  onDeleteEntry,
  profilePhoto,
  savedFiles,
  onDownloadReturn,
  onPreviewReturn,
  onOpenImageViewer,
}: MobileChatTimelineProps) {
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressOriginRef = useRef<{ x: number; y: number } | null>(null);
  const longPressTriggeredRef = useRef(false);

  const clearLongPress = useCallback(() => {
    if (longPressTimerRef.current !== null) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    longPressOriginRef.current = null;
  }, []);

  useEffect(() => clearLongPress, [clearLongPress]);

  const startLongPress = useCallback(
    (entry: TimelineEntry, e: PointerEvent<HTMLDivElement>) => {
      if (!onOpenMessageMenu) return;
      if (entry.kind === 'outgoing' && entry.isSending) return;
      // Ignore right-clicks (handled by onContextMenu) and interactive buttons inside the bubble
      if (e.button === 2) return;
      const targetEl = e.target as HTMLElement | null;
      if (targetEl?.closest('button, a, audio, input')) return;

      clearLongPress();
      longPressTriggeredRef.current = false;
      const clientX = e.clientX;
      const clientY = e.clientY;
      longPressOriginRef.current = { x: clientX, y: clientY };

      longPressTimerRef.current = setTimeout(() => {
        longPressTimerRef.current = null;
        longPressTriggeredRef.current = true;
        if (selectionMode) {
          onToggleSelect?.(entry);
        } else {
          onOpenMessageMenu(entry, { x: clientX, y: clientY });
        }
      }, LONG_PRESS_MS);
    },
    [clearLongPress, onOpenMessageMenu, onToggleSelect, selectionMode]
  );

  const handlePointerMove = useCallback(
    (e: PointerEvent<HTMLDivElement>) => {
      const origin = longPressOriginRef.current;
      if (!origin) return;
      const dx = Math.abs(e.clientX - origin.x);
      const dy = Math.abs(e.clientY - origin.y);
      if (dx > LONG_PRESS_MOVE_TOLERANCE_PX || dy > LONG_PRESS_MOVE_TOLERANCE_PX) {
        clearLongPress();
      }
    },
    [clearLongPress]
  );

  const handleContextMenu = useCallback(
    (entry: TimelineEntry, e: MouseEvent<HTMLDivElement>) => {
      if (!onOpenMessageMenu) return;
      if (entry.kind === 'outgoing' && entry.isSending) return;
      e.preventDefault();
      clearLongPress();
      onOpenMessageMenu(entry, { x: e.clientX, y: e.clientY });
    },
    [clearLongPress, onOpenMessageMenu]
  );

  const handleRowClick = useCallback(
    (entry: TimelineEntry, e: MouseEvent<HTMLDivElement>) => {
      if (longPressTriggeredRef.current) {
        longPressTriggeredRef.current = false;
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (!selectionMode) return;
      if (entry.kind === 'outgoing' && entry.isSending) return;
      e.preventDefault();
      e.stopPropagation();
      onToggleSelect?.(entry);
    },
    [onToggleSelect, selectionMode]
  );

  if (timeline.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center text-center select-none gap-2.5">
        <img
          src="./icon.svg"
          alt="SiteDrop"
          width={36}
          height={36}
          draggable={false}
          className="w-9 h-9 rounded-xl"
        />
        <p className="font-display text-sm font-semibold text-[#0F172A]">{targetPc}</p>
      </div>
    );
  }

  return (
    <>
      {timeline.map((entry) => {
        const time = formatRelativeTime(new Date(entry.createdAtMs));
        const isDeletingEntry = deletingIds.has(entry.id);
        const isSelected = Boolean(selectedIds?.has(entry.id));

        if (entry.kind === 'incoming') {
          const ret = entry.item;
          const isText = isTextOnlyTransfer(ret);
          const isVoice =
            isVoiceOnlyTransfer(ret) && Boolean(ret.voiceNoteData || ret.fileUrl);
          const isImg =
            !isVoice &&
            getFileCategory(ret.fileExt, ret.mimeType) === 'Image' &&
            ret.fileExt.toLowerCase() !== 'heic';
          const isBusy = downloadingReturnId === ret.id;
          const saved = typeof savedFiles[ret.id] === 'string';

          return (
            <div
              key={entry.id}
              onPointerDown={(e) => startLongPress(entry, e)}
              onPointerMove={handlePointerMove}
              onPointerUp={clearLongPress}
              onPointerCancel={clearLongPress}
              onContextMenu={(e) => handleContextMenu(entry, e)}
              onClick={(e) => handleRowClick(entry, e)}
              className={`group flex items-end gap-2 max-w-[92%] md:max-w-[490px] rounded-2xl transition-colors ${
                selectionMode ? 'cursor-pointer px-1.5 py-1 -mx-1.5' : ''
              } ${isSelected ? 'bg-orange-100/75 ring-1 ring-orange-300' : ''} ${
                isDeletingEntry ? 'animate-msg-out' : 'animate-msg-in'
              }`}
            >
              {selectionMode && (
                <div
                  aria-hidden="true"
                  className={`w-5 h-5 mb-2 rounded-md border flex items-center justify-center shrink-0 transition-colors ${
                    isSelected
                      ? 'bg-orange-600 border-orange-600 text-white'
                      : 'bg-white border-slate-300'
                  }`}
                >
                  {isSelected && <Check className="w-3.5 h-3.5 stroke-[2.75]" />}
                </div>
              )}
              {profilePhoto && <img src={profilePhoto} alt="" className="w-7 h-7 shrink-0 rounded-full object-cover" onError={e => { e.currentTarget.hidden = true; }} key={profilePhoto} />}
              <div className="bg-white border border-slate-200/80 text-[#0F172A] rounded-2xl rounded-bl-sm px-3 py-2.5 space-y-2 min-w-0">
                <div className="flex items-center justify-between gap-3 text-[11px]">
                  <span className="font-semibold text-orange-700">
                    {ret.fromPc ? `${ret.fromPc} · Office` : 'Office PC'}
                  </span>
                  <div className="inline-flex items-center gap-1 shrink-0">
                    <span className="text-slate-400 font-mono tabular-nums">{time.clock}</span>
                    {!selectionMode && onOpenMessageMenu && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          const rect = e.currentTarget.getBoundingClientRect();
                          onOpenMessageMenu(entry, { x: rect.left, y: rect.bottom + 4 });
                        }}
                        aria-label="Message options"
                        title="Message options"
                        className="w-6 h-6 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100 flex items-center justify-center opacity-70 md:opacity-0 md:group-hover:opacity-100 focus-visible:opacity-100 transition-all duration-150 cursor-pointer"
                      >
                        <MoreVertical className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {!selectionMode && (
                      <button
                        type="button"
                        onClick={() => onDeleteEntry(entry)}
                        aria-label="Delete message"
                        title="Delete message"
                        className="w-6 h-6 -mr-1 rounded-md text-slate-400 hover:text-red-600 hover:bg-red-50 flex items-center justify-center opacity-70 md:opacity-0 md:group-hover:opacity-100 focus-visible:opacity-100 transition-all duration-150 active:scale-[0.97] cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                {ret.forwarded && <ForwardedBadge variant="light" />}

                {isVoice && (ret.voiceNoteData || ret.fileUrl) ? (
                  <VoiceNotePlayer
                    base64Data={ret.voiceNoteData}
                    audioUrl={ret.voiceNoteData ? undefined : ret.fileUrl}
                    mimeType={ret.voiceNoteMimeType || ret.mimeType}
                    durationSec={
                      ret.voiceNoteDurationSec || parseVoiceDurationFromFileName(ret.fileName)
                    }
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
                        onClick={() => {
                          if (!selectionMode) onPreviewReturn(ret);
                        }}
                      />
                    ) : null}

                    <div className="flex items-center gap-2.5 bg-slate-50 border border-slate-200/80 rounded-xl p-2">
                      <FileTypeIcon ext={ret.fileExt} mimeType={ret.mimeType} size="sm" />
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-semibold text-slate-900 truncate">
                          {ret.fileName}
                        </p>
                        <p className="text-[11px] text-slate-500 font-mono tabular-nums">
                          {getFileCategory(ret.fileExt, ret.mimeType)} · {formatFileSize(ret.fileSize)}{isDirectReturn(ret.id) ? ' · Wi-Fi' : ''}
                        </p>
                      </div>
                    </div>

                    {ret.note && (
                      <p className="text-sm text-slate-800 whitespace-pre-wrap break-words leading-snug">
                        {ret.note}
                      </p>
                    )}

                    {!selectionMode && (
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
                            saved ? <FolderOpen className="w-3.5 h-3.5" /> : <Download className="w-3.5 h-3.5" />
                          )}
                          <span>{saved ? 'Open' : 'Download'}</span>
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          );
        }

        const hasTask = !entry.isSending && Boolean(visibleTask(entry.id, entry.taskTag));
        const isUrgentMsg = entry.note.toLowerCase().includes('urgent');
        const isDone = entry.status === 'done';

        return (
          <div
            key={entry.id}
            className={`space-y-1.5 ${isDeletingEntry ? 'animate-msg-out' : 'animate-msg-in'}`}
          >
            <div
              onPointerDown={(e) => startLongPress(entry, e)}
              onPointerMove={handlePointerMove}
              onPointerUp={clearLongPress}
              onPointerCancel={clearLongPress}
              onContextMenu={(e) => handleContextMenu(entry, e)}
              onClick={(e) => handleRowClick(entry, e)}
              className={`group flex items-end justify-end gap-2 rounded-2xl transition-colors ${
                selectionMode && !entry.isSending ? 'cursor-pointer px-1.5 py-1 -mx-1.5' : ''
              } ${isSelected ? 'bg-orange-100/75 ring-1 ring-orange-300' : ''}`}
            >
              {selectionMode && !entry.isSending && (
                <div
                  aria-hidden="true"
                  className={`w-5 h-5 mb-2 mr-auto rounded-md border flex items-center justify-center shrink-0 transition-colors ${
                    isSelected
                      ? 'bg-orange-600 border-orange-600 text-white'
                      : 'bg-white border-slate-300'
                  }`}
                >
                  {isSelected && <Check className="w-3.5 h-3.5 stroke-[2.75]" />}
                </div>
              )}
              <div
                className={`min-w-0 max-w-[85%] md:max-w-[460px] rounded-2xl rounded-br-sm px-3 py-2.5 space-y-2 ${
                  isUrgentMsg
                    ? 'bg-[#0F172A] text-white ring-1 ring-red-500/80'
                    : 'bg-[#0F172A] text-white'
                }`}
              >
                {entry.forwarded && <ForwardedBadge variant="dark" />}

                {entry.imageThumbDataUrl && (
                  <div className="relative">
                    <button
                      type="button"
                      disabled={entry.isSending}
                      onClick={() => {
                        if (entry.isSending || selectionMode) return;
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
                    <FileTypeIcon ext={entry.fileExt} mimeType={entry.mimeType} size="sm" />
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-semibold text-white truncate">
                        {entry.fileName}
                      </p>
                      {entry.fileSize > 0 && (
                        <p className="text-[11px] text-slate-300 font-mono tabular-nums">
                          {getFileCategory(entry.fileExt, entry.mimeType)} ·{' '}
                          {formatFileSize(entry.fileSize)}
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

                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 pt-0.5 text-[10px] text-slate-300">
                  <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 min-w-0 max-w-full">
                    {hasTask && (
                      <span className="inline-flex items-center gap-1 font-medium text-amber-300">
                        <TaskMiniIcon tag={entry.taskTag} />
                        <span>{entry.taskTag}</span>
                      </span>
                    )}
                    {isUrgentMsg && (
                      <>
                        {hasTask && <span aria-hidden="true">·</span>}
                        <span className="font-bold text-red-400">Urgent</span>
                      </>
                    )}
                    <span className="inline-flex min-w-0 max-w-full items-center gap-1 text-slate-400 [&>svg]:shrink-0">
                      {(hasTask || isUrgentMsg) && <span aria-hidden="true">·</span>}
                      {entry.transferMode === 'wifi' ? (
                        <Wifi className="w-2.5 h-2.5 text-emerald-400" />
                      ) : (
                        <Cloud className="w-2.5 h-2.5 text-sky-400" />
                      )}
                      <span className="min-w-0 whitespace-normal [overflow-wrap:anywhere]">{entry.targetPc}</span>
                    </span>
                  </div>

                  <div className="ml-auto inline-flex items-center gap-1 shrink-0 font-mono tabular-nums">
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
                        {!selectionMode && onOpenMessageMenu && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              const rect = e.currentTarget.getBoundingClientRect();
                              onOpenMessageMenu(entry, { x: rect.left, y: rect.bottom + 4 });
                            }}
                            aria-label="Message options"
                            title="Message options"
                            className="w-6 h-6 rounded-md text-slate-400 hover:text-white hover:bg-white/10 flex items-center justify-center opacity-75 md:opacity-0 md:group-hover:opacity-100 focus-visible:opacity-100 transition-all duration-150 cursor-pointer"
                          >
                            <MoreVertical className="w-3 h-3" />
                          </button>
                        )}
                        {!selectionMode && (
                          <button
                            type="button"
                            onClick={() => onDeleteEntry(entry)}
                            aria-label="Delete message"
                            title="Delete message"
                            className="w-6 h-6 -mr-1 rounded-md text-slate-400 hover:text-red-400 hover:bg-white/10 flex items-center justify-center opacity-75 md:opacity-0 md:group-hover:opacity-100 focus-visible:opacity-100 transition-all duration-150 active:scale-[0.97] cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>
              </div>
            </div>

            {entry.pcReply && (
              <div className="flex items-end gap-2 max-w-[85%] md:max-w-[460px]">
                {profilePhoto && <img src={profilePhoto} alt="" className="w-7 h-7 shrink-0 rounded-full object-cover" onError={e => { e.currentTarget.hidden = true; }} key={profilePhoto} />}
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
