import { memo, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  FolderDown,
  FolderOpen,
  Inbox,
  Loader2,
  Lock,
  Mail,
  MoreVertical,
  Play,
  Printer,
  Reply,
  Trash2,
  Wifi,
} from 'lucide-react';
import { parseVoiceDurationFromFileName } from '../lib/officeStore';
import { isUrgentTransfer } from '../lib/pcAlerts';
import { resolveStaffAvatar } from '../lib/staffProfilesStore';
import {
  formatFileSize,
  formatRelativeTime,
  getFileCategory,
  isDirectlyPrintable,
  isTextOnlyTransfer,
  isVoiceOnlyTransfer,
  visibleTask,
} from '../lib/validation';
import type { FileTransfer, OfficeReturn, TaskTag } from '../types';
import { FileTypeIcon } from './FileTypeIcon';
import { ForwardedBadge } from './ForwardedBadge';
import type { MessageContextMenuAnchor } from './MessageContextMenu';
import { TransferImageThumb } from './TransferImageThumb';
import { UserAvatar } from './UserAvatar';
import { VoiceNotePlayer } from './VoiceNotePlayer';

export type DesktopChatFeedItem =
  | { kind: 'transfer'; id: string; createdAtMs: number; item: FileTransfer }
  | { kind: 'return'; id: string; createdAtMs: number; item: OfficeReturn };

const INITIAL_VISIBLE_MESSAGES = 80;
const LOAD_MORE_STEP = 80;

function TaskMiniLabel({ tag }: { tag: TaskTag }) {
  if (tag === 'Print') {
    return (
      <span className="inline-flex items-center gap-1 text-[#F97316] font-medium">
        <Printer className="w-3 h-3 shrink-0" />
        <span>Print</span>
      </span>
    );
  }
  if (tag === 'Email') {
    return (
      <span className="inline-flex items-center gap-1 text-blue-600 font-medium">
        <Mail className="w-3 h-3 shrink-0" />
        <span>Email</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-slate-500 font-medium">
      <FolderDown className="w-3 h-3 shrink-0" />
      <span>Save</span>
    </span>
  );
}

interface OutgoingReturnRowProps {
  entry: Extract<DesktopChatFeedItem, { kind: 'return' }>;
  selectionMode: boolean;
  isSelected: boolean;
  isDeleting: boolean;
  isBusy: boolean;
  isCopyingImage: boolean;
  isCopied: boolean;
  onToggleSelect: (entryId: string) => void;
  onOpenContextMenu: (entry: DesktopChatFeedItem, anchor: MessageContextMenuAnchor) => void;
  onCopyReturnImage: (ret: OfficeReturn) => void;
  onCopyFileLink: (id: string, fileUrl?: string, note?: string, fileName?: string) => void;
  onRequestDelete: (entry: DesktopChatFeedItem) => void;
}

const OutgoingReturnRow = memo(function OutgoingReturnRow({
  entry,
  selectionMode,
  isSelected,
  isDeleting,
  isBusy,
  isCopyingImage,
  isCopied,
  onToggleSelect,
  onOpenContextMenu,
  onCopyReturnImage,
  onCopyFileLink,
  onRequestDelete,
}: OutgoingReturnRowProps) {
  const ret = entry.item;
  const time = formatRelativeTime(new Date(entry.createdAtMs));
  const isText = isTextOnlyTransfer(ret);
  const isVoice = isVoiceOnlyTransfer(ret) && Boolean(ret.voiceNoteData || ret.fileUrl);
  const retCategory = getFileCategory(ret.fileExt, ret.mimeType);
  const isReturnImage = !isText && !isVoice && retCategory === 'Image';
  const safePublicUrl = ret.storageAccess === 'private' ? undefined : ret.fileUrl;
  const isLegacyReturn = !ret.recipientUid;

  return (
    <div
      onContextMenu={(e) => {
        e.preventDefault();
        onOpenContextMenu(entry, { x: e.clientX, y: e.clientY });
      }}
      onClick={(e) => {
        if (!selectionMode) return;
        e.preventDefault();
        e.stopPropagation();
        onToggleSelect(entry.id);
      }}
      className={`group/outgoing [content-visibility:auto] [contain-intrinsic-size:1px_96px] flex items-end justify-end gap-2 rounded-2xl transition-colors duration-150 ${
        selectionMode ? 'cursor-pointer px-2 py-1 -mx-2' : ''
      } ${isSelected ? 'bg-orange-100/75 ring-1 ring-orange-300' : ''} ${
        isDeleting ? 'animate-msg-out' : 'animate-msg-in'
      }`}
    >
      {selectionMode && (
        <div
          aria-hidden="true"
          className={`w-5 h-5 mb-2 mr-auto rounded-md border flex items-center justify-center shrink-0 transition-colors ${
            isSelected
              ? 'bg-[#F97316] border-[#F97316] text-white'
              : 'bg-white border-slate-300'
          }`}
        >
          {isSelected && <Check className="w-3.5 h-3.5 stroke-[2.75]" />}
        </div>
      )}

      <div className="max-w-[380px] bg-[#0F172A] text-white rounded-2xl rounded-br-sm px-3 py-2 space-y-1.5">
        {ret.forwarded && <ForwardedBadge variant="dark" />}

        {isVoice && (ret.voiceNoteData || ret.fileUrl) ? (
          <VoiceNotePlayer
            base64Data={ret.voiceNoteData}
            audioUrl={ret.voiceNoteData ? undefined : ret.fileUrl}
            mimeType={ret.voiceNoteMimeType || ret.mimeType}
            durationSec={ret.voiceNoteDurationSec || parseVoiceDurationFromFileName(ret.fileName)}
            variant="outgoing"
          />
        ) : isText ? (
          <p className="text-[13.5px] text-white whitespace-pre-wrap break-words leading-snug">
            {ret.note || ret.fileName}
          </p>
        ) : (
          <>
            <div className="flex items-center gap-2.5 bg-white/10 rounded-xl px-2.5 py-2">
              <FileTypeIcon ext={ret.fileExt} mimeType={ret.mimeType} size="sm" />
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold text-white truncate">{ret.fileName}</p>
                <p className="text-[11px] text-slate-300 font-mono tabular-nums">
                  {retCategory} · {formatFileSize(ret.fileSize)}
                </p>
              </div>
            </div>
            {ret.note && (
              <p className="text-xs text-slate-200 whitespace-pre-wrap break-words leading-snug">
                {ret.note}
              </p>
            )}
          </>
        )}

        <div className="flex items-center justify-end gap-1.5 text-[11px] text-slate-400">
          {isLegacyReturn && (
            <span
              title="Archived message sent before private UID messaging"
              aria-label="Archived message"
              className="mr-auto text-slate-400 inline-flex items-center"
            >
              <Lock className="w-3 h-3" />
            </span>
          )}

          {!isText && !isVoice && (
            <button
              type="button"
              disabled={isReturnImage && isCopyingImage}
              onClick={() =>
                isReturnImage
                  ? onCopyReturnImage(ret)
                  : onCopyFileLink(ret.id, safePublicUrl, ret.note, ret.fileName)
              }
              aria-label={isCopied ? 'Copied' : isReturnImage ? 'Copy image' : 'Copy filename'}
              title={
                isCopied
                  ? 'Copied'
                  : isReturnImage
                    ? 'Copy image'
                    : safePublicUrl
                      ? 'Copy file link'
                      : 'Copy filename'
              }
              className={`w-6 h-6 rounded-md inline-flex items-center justify-center transition-opacity duration-150 cursor-pointer disabled:opacity-50 ${
                isCopied
                  ? 'bg-emerald-600 text-white opacity-100'
                  : 'text-slate-300 hover:text-white hover:bg-white/15 opacity-0 group-hover/outgoing:opacity-100 group-focus-within/outgoing:opacity-100 focus-visible:opacity-100'
              }`}
            >
              {isReturnImage && isCopyingImage ? (
                <Loader2 className="w-3 h-3 animate-spin" />
              ) : isCopied ? (
                <Check className="w-3 h-3" />
              ) : (
                <Copy className="w-3 h-3" />
              )}
            </button>
          )}

          {!selectionMode && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                const rect = e.currentTarget.getBoundingClientRect();
                onOpenContextMenu(entry, { x: rect.left, y: rect.bottom + 4 });
              }}
              aria-label="Message options"
              title="Forward or select"
              className="w-6 h-6 rounded-md text-slate-400 hover:text-white hover:bg-white/15 inline-flex items-center justify-center opacity-0 group-hover/outgoing:opacity-100 group-focus-within/outgoing:opacity-100 focus-visible:opacity-100 transition-opacity duration-150 cursor-pointer"
            >
              <MoreVertical className="w-3.5 h-3.5" />
            </button>
          )}

          <button
            type="button"
            disabled={isBusy}
            onClick={() => onRequestDelete(entry)}
            aria-label="Delete message"
            title="Delete message"
            className="w-6 h-6 rounded-md text-slate-400 hover:text-red-400 hover:bg-white/10 inline-flex items-center justify-center opacity-0 group-hover/outgoing:opacity-100 group-focus-within/outgoing:opacity-100 focus-visible:opacity-100 transition-opacity duration-150 cursor-pointer disabled:opacity-40"
          >
            <Trash2 className="w-3 h-3" />
          </button>

          <span className="font-mono tabular-nums shrink-0">{time.clock}</span>
        </div>
      </div>
    </div>
  );
});

interface IncomingTransferRowProps {
  entry: Extract<DesktopChatFeedItem, { kind: 'transfer' }>;
  showSenderIdentity: boolean;
  isReadOnlyThread: boolean;
  staffAvatars: Readonly<Record<string, string>>;
  isSavedLocally: boolean;
  hasDesktopBridge: boolean;
  selectionMode: boolean;
  isSelected: boolean;
  isDeleting: boolean;
  isBusy: boolean;
  isPrinting: boolean;
  isDownloading: boolean;
  isCopied: boolean;
  isCopyingImage: boolean;
  onToggleSelect: (entryId: string) => void;
  onOpenContextMenu: (entry: DesktopChatFeedItem, anchor: MessageContextMenuAnchor) => void;
  onOpenPreview: (transfer: FileTransfer) => void;
  onDirectPrint: (transfer: FileTransfer) => void;
  onDirectDownload: (transfer: FileTransfer) => void;
  onOpenAutoSaveFolder: (savedPath?: string) => void;
  onCopyText: (transfer: FileTransfer) => void;
  onCopyTransferImage: (transfer: FileTransfer) => void;
  onCopyFileLink: (id: string, fileUrl?: string, note?: string, fileName?: string) => void;
  onReply: (transfer: FileTransfer) => void;
  onToggleStatus: (transfer: FileTransfer) => void;
  onRequestDelete: (entry: DesktopChatFeedItem) => void;
}

const IncomingTransferRow = memo(function IncomingTransferRow({
  entry,
  showSenderIdentity,
  isReadOnlyThread,
  staffAvatars,
  isSavedLocally,
  hasDesktopBridge,
  selectionMode,
  isSelected,
  isDeleting,
  isBusy,
  isPrinting,
  isDownloading,
  isCopied,
  isCopyingImage,
  onToggleSelect,
  onOpenContextMenu,
  onOpenPreview,
  onDirectPrint,
  onDirectDownload,
  onOpenAutoSaveFolder,
  onCopyText,
  onCopyTransferImage,
  onCopyFileLink,
  onReply,
  onToggleStatus,
  onRequestDelete,
}: IncomingTransferRowProps) {
  const item = entry.item;
  const time = formatRelativeTime(new Date(entry.createdAtMs));
  const isDone = item.status === 'done';
  const isUrgent = isUrgentTransfer(item);
  const isUrgentPending = !isDone && isUrgent;
  const isText = isTextOnlyTransfer(item);
  const isVoiceOnly = isVoiceOnlyTransfer(item);
  const fileCategory = getFileCategory(item.fileExt, item.mimeType);
  const isImage = !isText && !isVoiceOnly && fileCategory === 'Image';
  const isVideo = !isText && !isVoiceOnly && fileCategory === 'Video';
  const isBrowserPlayableVideo =
    isVideo &&
    (['mp4', 'webm'].includes(item.fileExt.toLowerCase()) ||
      ['video/mp4', 'video/webm'].includes(
        (item.mimeType || '').split(';')[0].trim().toLowerCase()
      ));
  const savedLocally = Boolean(
    item.savedLocally || item.isLanDirect || item.savedPath || isSavedLocally
  );
  const showOpenFolder = hasDesktopBridge && savedLocally;
  const canDirectPrint =
    !isText && !isVoiceOnly && isDirectlyPrintable(item.fileExt, item.mimeType);

  // Avoid duplicate "Print" label when the card already shows the primary Print button
  const showTopTaskTag = !(item.taskTag === 'Print' && canDirectPrint) &&
    Boolean(visibleTask(item.id, item.taskTag));

  return (
    <div
      className={`${selectionMode ? '' : '[content-visibility:auto] [contain-intrinsic-size:1px_140px]'} space-y-1.5 ${
        isDeleting ? 'animate-msg-out' : 'animate-msg-in'
      }`}
    >
      <div
        onContextMenu={(e) => {
          e.preventDefault();
          onOpenContextMenu(entry, { x: e.clientX, y: e.clientY });
        }}
        onClick={(e) => {
          if (!selectionMode) return;
          e.preventDefault();
          e.stopPropagation();
          onToggleSelect(entry.id);
        }}
        className={`group/bubble flex items-start gap-2 rounded-2xl transition-colors duration-150 ${
          selectionMode ? 'cursor-pointer px-2 py-1 -mx-2' : ''
        } ${isSelected ? 'bg-orange-100/75 ring-1 ring-orange-300' : ''}`}
      >
        {selectionMode && (
          <div
            aria-hidden="true"
            className={`w-5 h-5 mt-2 rounded-md border flex items-center justify-center shrink-0 transition-colors ${
              isSelected
                ? 'bg-[#F97316] border-[#F97316] text-white'
                : 'bg-white border-slate-300'
            }`}
          >
            {isSelected && <Check className="w-3.5 h-3.5 stroke-[2.75]" />}
          </div>
        )}

        {showSenderIdentity && (
          <UserAvatar
            name={item.senderName}
            role={item.senderRole}
            avatarUrl={resolveStaffAvatar(item.senderUid, staffAvatars, item.senderAvatar)}
            size="sm"
            className="mt-0.5 shrink-0"
          />
        )}

        <div
          className={`w-full max-w-[420px] rounded-2xl rounded-tl-sm border px-3 py-2 space-y-1.5 transition-colors duration-150 ${
            isUrgentPending
              ? 'bg-white border-red-200'
              : isDone
                ? 'bg-white/80 border-slate-200/60'
                : 'bg-white border-slate-200/80'
          }`}
        >
          {item.forwarded && <ForwardedBadge variant="light" />}

          {/* Compact Top Metadata Row (no duplicate Print label, green check instead of "Saved" text) */}
          <div className="flex items-center justify-between gap-2 text-[11px] min-h-[18px]">
            <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
              {showSenderIdentity && (
                <>
                  <span className="font-display font-semibold text-[#0F172A] truncate max-w-[140px]">
                    {item.senderName.trim() || item.senderRole}
                  </span>
                  {showTopTaskTag && (
                    <span className="text-slate-300" aria-hidden="true">
                      ·
                    </span>
                  )}
                </>
              )}

              {showTopTaskTag && <TaskMiniLabel tag={item.taskTag} />}

              {isUrgent && (
                <span className="text-red-600 font-semibold inline-flex items-center gap-0.5">
                  <AlertTriangle className="w-3 h-3 shrink-0" />
                  <span>Urgent</span>
                </span>
              )}

              {item.transferMode === 'wifi' && (
                <span
                  title="Received via Direct Wi-Fi"
                  aria-label="Received via Direct Wi-Fi"
                  className="text-emerald-600 inline-flex items-center"
                >
                  <Wifi className="w-3 h-3 shrink-0" />
                </span>
              )}

              {isSavedLocally && (
                <span
                  title="Auto-saved to PC folder"
                  aria-label="Auto-saved to PC folder"
                  className="text-emerald-600 inline-flex items-center"
                >
                  <Check className="w-3.5 h-3.5 stroke-[2.5] shrink-0" />
                </span>
              )}
            </div>

            <span className="text-[11px] text-slate-400 font-mono tabular-nums shrink-0">
              {time.clock}
            </span>
          </div>

          {/* Lazy-Loaded Uncropped Image Preview */}
          {isImage && (
            <TransferImageThumb transfer={item} onClick={() => onOpenPreview(item)} />
          )}

          {/* Compact Video Card / Preview */}
          {isVideo && (
            <div className="overflow-hidden rounded-xl bg-[#F8FAFC]">
              {item.fileUrl &&
                !item.isLanDirect &&
                !item.savedPath &&
                !savedLocally &&
                isBrowserPlayableVideo &&
                item.fileSize <= 20 * 1024 * 1024 && (
                  <video
                    src={item.fileUrl}
                    controls
                    playsInline
                    preload="none"
                    className="w-full max-h-[240px] bg-slate-950 block"
                  />
                )}
              <button
                type="button"
                onClick={() => {
                  if (showOpenFolder && !isBrowserPlayableVideo) {
                    onOpenAutoSaveFolder(item.savedPath);
                  } else {
                    onOpenPreview(item);
                  }
                }}
                title={
                  showOpenFolder && !isBrowserPlayableVideo
                    ? `Open folder for ${item.fileName}`
                    : `Play ${item.fileName}`
                }
                className="w-full flex items-center gap-2.5 hover:bg-slate-100 px-2.5 py-2 text-left transition-colors duration-150 cursor-pointer"
              >
                <FileTypeIcon ext={item.fileExt} size="sm" />
                <div className="min-w-0 flex-1">
                  <p
                    className={`text-[12.5px] font-semibold truncate ${
                      isDone ? 'text-slate-500 line-through' : 'text-[#0F172A]'
                    }`}
                  >
                    {item.fileName}
                  </p>
                  <p className="text-[11px] text-slate-500 font-mono tabular-nums">
                    Video · {formatFileSize(item.fileSize)}
                  </p>
                </div>
                <span
                  aria-hidden="true"
                  className="w-7 h-7 rounded-lg bg-[#0F172A] text-white inline-flex items-center justify-center shrink-0"
                >
                  {showOpenFolder && !isBrowserPlayableVideo ? (
                    <FolderOpen className="w-3.5 h-3.5" />
                  ) : (
                    <Play className="w-3.5 h-3.5" />
                  )}
                </span>
              </button>
            </div>
          )}

          {/* Compact Document Card (flat surface, no nested card border) */}
          {!isText && !isVoiceOnly && !isImage && !isVideo && (
            <button
              type="button"
              onClick={() => onOpenPreview(item)}
              title={item.fileName}
              className="w-full flex items-center gap-2.5 bg-[#F8FAFC] hover:bg-slate-100 rounded-xl px-2.5 py-2 text-left transition-colors duration-150 cursor-pointer"
            >
              <FileTypeIcon ext={item.fileExt} mimeType={item.mimeType} size="sm" />
              <div className="min-w-0 flex-1">
                <p
                  className={`text-[12.5px] font-semibold truncate ${
                    isDone ? 'text-slate-500 line-through' : 'text-[#0F172A]'
                  }`}
                >
                  {item.fileName}
                </p>
                <p className="text-[11px] text-slate-500 font-mono tabular-nums">
                  {fileCategory} · {formatFileSize(item.fileSize)}
                </p>
              </div>
            </button>
          )}

          {/* Inline Voice Note Player */}
          {item.voiceNoteData && (
            <VoiceNotePlayer
              base64Data={item.voiceNoteData}
              mimeType={item.voiceNoteMimeType}
              durationSec={item.voiceNoteDurationSec}
              variant="incoming"
            />
          )}

          {/* Text Message or Attached Note */}
          {isText ? (
            <p
              className={`text-[13.5px] whitespace-pre-wrap break-words leading-snug ${
                isDone ? 'text-slate-500 line-through' : 'text-[#0F172A]'
              }`}
            >
              {item.note || item.fileName}
            </p>
          ) : item.note ? (
            <p className="text-[12.5px] text-slate-700 whitespace-pre-wrap break-words leading-snug">
              {item.note}
            </p>
          ) : null}

          {/* Clean Action Bar: 1 Primary Action + Icon-Only Open Folder / Download / Copy + Hover/Focus Secondary Actions */}
          <div className="pt-1 flex items-center justify-between gap-2">
            <div className="flex items-center gap-1">
              {canDirectPrint ? (
                <>
                  <button
                    type="button"
                    disabled={isPrinting}
                    onClick={() => onDirectPrint(item)}
                    className="h-7 px-2.5 rounded-lg bg-[#F97316] hover:bg-orange-600 disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors duration-150 active:scale-[0.98] cursor-pointer"
                  >
                    {isPrinting ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Printer className="w-3.5 h-3.5" />
                    )}
                    <span>{isPrinting ? 'Printing...' : 'Print'}</span>
                  </button>

                  {showOpenFolder ? (
                    <button
                      type="button"
                      onClick={() => onOpenAutoSaveFolder(item.savedPath)}
                      aria-label={`Open folder for ${item.fileName}`}
                      title="Open saved folder"
                      className="h-7 w-7 rounded-lg text-slate-500 hover:text-[#0F172A] hover:bg-slate-100 flex items-center justify-center transition-colors duration-150 cursor-pointer"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={isDownloading}
                      onClick={() => onDirectDownload(item)}
                      aria-label={`Download ${item.fileName}`}
                      title="Download"
                      className="h-7 w-7 rounded-lg text-slate-500 hover:text-[#0F172A] hover:bg-slate-100 flex items-center justify-center transition-colors duration-150 cursor-pointer disabled:opacity-50"
                    >
                      {isDownloading ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Download className="w-3.5 h-3.5" />
                      )}
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={isImage && isCopyingImage}
                    onClick={() =>
                      isImage
                        ? onCopyTransferImage(item)
                        : onCopyFileLink(
                            item.id,
                            item.storageAccess === 'private' ? undefined : item.fileUrl,
                            item.note,
                            item.fileName
                          )
                    }
                    aria-label={isCopied ? 'Copied' : isImage ? 'Copy image' : 'Copy filename'}
                    title={
                      isCopied
                        ? 'Copied'
                        : isImage
                          ? 'Copy image'
                          : item.storageAccess === 'private' || !item.fileUrl
                            ? 'Copy filename'
                            : 'Copy file link'
                    }
                    className={`h-7 w-7 rounded-lg flex items-center justify-center transition-all duration-150 cursor-pointer disabled:opacity-50 ${
                      isCopied
                        ? 'bg-emerald-600 text-white opacity-100'
                        : 'text-slate-500 hover:text-[#0F172A] hover:bg-slate-100 opacity-0 group-hover/bubble:opacity-100 group-focus-within/bubble:opacity-100 focus-visible:opacity-100'
                    }`}
                  >
                    {isImage && isCopyingImage ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : isCopied ? (
                      <Check className="w-3.5 h-3.5" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                  </button>
                </>
              ) : isText ? (
                <button
                  type="button"
                  onClick={() => onCopyText(item)}
                  aria-label={isCopied ? 'Copied' : 'Copy message'}
                  title={isCopied ? 'Copied' : 'Copy message'}
                  className={`h-7 w-7 rounded-lg flex items-center justify-center transition-all duration-150 cursor-pointer ${
                    isCopied
                      ? 'bg-emerald-600 text-white opacity-100'
                      : 'text-slate-500 hover:text-[#0F172A] hover:bg-slate-100 opacity-0 group-hover/bubble:opacity-100 group-focus-within/bubble:opacity-100 focus-visible:opacity-100'
                  }`}
                >
                  {isCopied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                </button>
              ) : !isVoiceOnly ? (
                <>
                  {showOpenFolder ? (
                    <button
                      type="button"
                      onClick={() => onOpenAutoSaveFolder(item.savedPath)}
                      aria-label={`Open folder for ${item.fileName}`}
                      title="Open saved folder"
                      className="h-7 w-7 rounded-lg bg-slate-100 hover:bg-slate-200 text-[#0F172A] flex items-center justify-center transition-colors duration-150 cursor-pointer"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={isDownloading}
                      onClick={() => onDirectDownload(item)}
                      aria-label={`Download ${item.fileName}`}
                      title={isDownloading ? 'Saving...' : 'Download'}
                      className="h-7 w-7 rounded-lg bg-slate-100 hover:bg-slate-200 disabled:opacity-60 text-[#0F172A] flex items-center justify-center transition-colors duration-150 cursor-pointer"
                    >
                      {isDownloading ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Download className="w-3.5 h-3.5" />
                      )}
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() =>
                      onCopyFileLink(
                        item.id,
                        item.storageAccess === 'private' ? undefined : item.fileUrl,
                        item.note,
                        item.fileName
                      )
                    }
                    aria-label={isCopied ? 'Copied' : 'Copy filename'}
                    title={
                      isCopied
                        ? 'Copied'
                        : item.storageAccess === 'private' || !item.fileUrl
                          ? 'Copy filename'
                          : 'Copy file link'
                    }
                    className={`h-7 w-7 rounded-lg flex items-center justify-center transition-all duration-150 cursor-pointer ${
                      isCopied
                        ? 'bg-emerald-600 text-white opacity-100'
                        : 'text-slate-500 hover:text-[#0F172A] hover:bg-slate-100 opacity-0 group-hover/bubble:opacity-100 group-focus-within/bubble:opacity-100 focus-visible:opacity-100'
                    }`}
                  >
                    {isCopied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  </button>
                </>
              ) : null}
            </div>

            <div className="flex items-center gap-0.5">
              {!selectionMode && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    const rect = e.currentTarget.getBoundingClientRect();
                    onOpenContextMenu(entry, { x: rect.left, y: rect.bottom + 4 });
                  }}
                  aria-label="Message options"
                  title="Forward or select"
                  className="h-7 w-7 rounded-lg text-slate-400 hover:text-[#0F172A] hover:bg-slate-100 flex items-center justify-center opacity-0 group-hover/bubble:opacity-100 group-focus-within/bubble:opacity-100 focus-visible:opacity-100 transition-opacity duration-150 cursor-pointer"
                >
                  <MoreVertical className="w-3.5 h-3.5" />
                </button>
              )}

              {!isReadOnlyThread && (
                <button
                  type="button"
                  onClick={() => onReply(item)}
                  aria-label="Reply"
                  title="Reply"
                  className="h-7 w-7 rounded-lg text-slate-400 hover:text-[#0F172A] hover:bg-slate-100 flex items-center justify-center opacity-0 group-hover/bubble:opacity-100 group-focus-within/bubble:opacity-100 focus-visible:opacity-100 transition-opacity duration-150 cursor-pointer"
                >
                  <Reply className="w-3.5 h-3.5" />
                </button>
              )}

              <button
                type="button"
                disabled={isBusy}
                onClick={() => onRequestDelete(entry)}
                aria-label={`Delete ${item.fileName}`}
                title="Delete message"
                className="h-7 w-7 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 flex items-center justify-center opacity-0 group-hover/bubble:opacity-100 group-focus-within/bubble:opacity-100 focus-visible:opacity-100 transition-opacity duration-150 cursor-pointer disabled:opacity-40"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>

              <button
                type="button"
                disabled={isBusy}
                onClick={() => onToggleStatus(item)}
                aria-label={isDone ? 'Mark as pending' : 'Mark as done'}
                title={isDone ? 'Done (click to reopen)' : 'Mark done'}
                className={`h-7 px-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1 transition-all duration-150 cursor-pointer disabled:opacity-50 ${
                  isDone
                    ? 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100 opacity-100'
                    : 'text-slate-400 hover:text-emerald-700 hover:bg-emerald-50 opacity-0 group-hover/bubble:opacity-100 group-focus-within/bubble:opacity-100 focus-visible:opacity-100'
                }`}
              >
                <CheckCircle2
                  className={`w-3.5 h-3.5 shrink-0 ${
                    isDone ? 'text-emerald-600' : 'text-slate-400'
                  }`}
                />
                {isDone && <span>Done</span>}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Right-aligned PC Quick Reply Bubble for this item */}
      {item.pcReply && (
        <div className="flex justify-end">
          <div className="max-w-[360px] bg-[#0F172A] text-white rounded-2xl rounded-br-sm px-3 py-2 space-y-0.5">
            <p className="text-[11px] text-slate-400 truncate">
              Re: {isText ? item.note : item.fileName}
            </p>
            <p className="text-[13px] font-medium text-white break-words">{item.pcReply}</p>
          </div>
        </div>
      )}
    </div>
  );
});

export interface DesktopMessageFeedProps {
  threadKey: string;
  chatFeed: readonly DesktopChatFeedItem[];
  showSenderIdentity: boolean;
  isReadOnlyThread: boolean;
  staffAvatars: Readonly<Record<string, string>>;
  savedTransferIds: ReadonlySet<string>;
  deletingIds: ReadonlySet<string>;
  selectionMode: boolean;
  selectedForwardIds: ReadonlySet<string>;
  busyId: string | null;
  printingId: string | null;
  downloadingId: string | null;
  copiedId: string | null;
  copyingImageId: string | null;
  onToggleSelect: (entryId: string) => void;
  onOpenContextMenu: (entry: DesktopChatFeedItem, anchor: MessageContextMenuAnchor) => void;
  onOpenPreview: (transfer: FileTransfer) => void;
  onDirectPrint: (transfer: FileTransfer) => void;
  onDirectDownload: (transfer: FileTransfer) => void;
  onOpenAutoSaveFolder: (savedPath?: string) => void;
  onCopyText: (transfer: FileTransfer) => void;
  onCopyTransferImage: (transfer: FileTransfer) => void;
  onCopyReturnImage: (ret: OfficeReturn) => void;
  onCopyFileLink: (id: string, fileUrl?: string, note?: string, fileName?: string) => void;
  onReply: (transfer: FileTransfer) => void;
  onToggleStatus: (transfer: FileTransfer) => void;
  onRequestDelete: (entry: DesktopChatFeedItem) => void;
}

export const DesktopMessageFeed = memo(function DesktopMessageFeed({
  threadKey,
  chatFeed,
  showSenderIdentity,
  isReadOnlyThread,
  staffAvatars,
  savedTransferIds,
  deletingIds,
  selectionMode,
  selectedForwardIds,
  busyId,
  printingId,
  downloadingId,
  copiedId,
  copyingImageId,
  onToggleSelect,
  onOpenContextMenu,
  onOpenPreview,
  onDirectPrint,
  onDirectDownload,
  onOpenAutoSaveFolder,
  onCopyText,
  onCopyTransferImage,
  onCopyReturnImage,
  onCopyFileLink,
  onReply,
  onToggleStatus,
  onRequestDelete,
}: DesktopMessageFeedProps) {
  const [visibleCount, setVisibleCount] = useState(INITIAL_VISIBLE_MESSAGES);
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const prevThreadKeyRef = useRef(threadKey);
  const prevFeedLenRef = useRef(chatFeed.length);

  const hasDesktopBridge =
    typeof window !== 'undefined' && Boolean(window.siteDropDesktop);

  // Reset progressive render window when switching conversations
  useEffect(() => {
    setVisibleCount(INITIAL_VISIBLE_MESSAGES);
  }, [threadKey]);

  // Smoothly scroll to bottom when switching thread or receiving a new message
  useEffect(() => {
    const switched = prevThreadKeyRef.current !== threadKey;
    const grew = chatFeed.length > prevFeedLenRef.current;
    prevThreadKeyRef.current = threadKey;
    prevFeedLenRef.current = chatFeed.length;
    if (switched || grew) {
      chatEndRef.current?.scrollIntoView({
        behavior: switched ? 'auto' : 'smooth',
        block: 'end',
      });
    }
  }, [threadKey, chatFeed.length]);

  const hiddenOlderCount = Math.max(0, chatFeed.length - visibleCount);
  const visibleFeed = useMemo(
    () => (hiddenOlderCount > 0 ? chatFeed.slice(hiddenOlderCount) : chatFeed),
    [chatFeed, hiddenOlderCount]
  );

  return (
    <div
      key={threadKey}
      className={
        chatFeed.length === 0
          ? 'flex-1 min-h-0 overflow-hidden overscroll-y-contain flex flex-col items-center justify-center px-6 animate-tab-fade'
          : 'flex-1 min-h-0 overflow-y-auto overscroll-y-contain px-5 py-4 space-y-2.5 animate-tab-fade'
      }
    >
      {chatFeed.length === 0 ? (
        <div className="flex flex-col items-center justify-center text-center gap-2">
          <Inbox className="w-5 h-5 text-slate-300" />
          <p className="text-xs font-medium text-slate-400">No messages</p>
        </div>
      ) : (
        <>
          {hiddenOlderCount > 0 && (
            <div className="flex justify-center pb-1">
              <button
                type="button"
                onClick={() => setVisibleCount((prev) => prev + LOAD_MORE_STEP)}
                className="h-7 px-3 rounded-lg bg-white hover:bg-slate-50 border border-slate-200/80 text-xs font-medium text-slate-600 hover:text-[#0F172A] transition-colors duration-150 cursor-pointer"
              >
                Show earlier ({hiddenOlderCount})
              </button>
            </div>
          )}

          {visibleFeed.map((entry) => {
            const isDeleting = deletingIds.has(entry.id);
            const isSelected = selectedForwardIds.has(entry.id);

            if (entry.kind === 'return') {
              const ret = entry.item;
              return (
                <OutgoingReturnRow
                  key={entry.id}
                  entry={entry}
                  selectionMode={selectionMode}
                  isSelected={isSelected}
                  isDeleting={isDeleting}
                  isBusy={busyId === ret.id}
                  isCopyingImage={copyingImageId === ret.id}
                  isCopied={copiedId === ret.id}
                  onToggleSelect={onToggleSelect}
                  onOpenContextMenu={onOpenContextMenu}
                  onCopyReturnImage={onCopyReturnImage}
                  onCopyFileLink={onCopyFileLink}
                  onRequestDelete={onRequestDelete}
                />
              );
            }

            const item = entry.item;
            return (
              <IncomingTransferRow
                key={entry.id}
                entry={entry}
                showSenderIdentity={showSenderIdentity}
                isReadOnlyThread={isReadOnlyThread}
                staffAvatars={staffAvatars}
                isSavedLocally={savedTransferIds.has(item.id)}
                hasDesktopBridge={hasDesktopBridge}
                selectionMode={selectionMode}
                isSelected={isSelected}
                isDeleting={isDeleting}
                isBusy={busyId === item.id}
                isPrinting={printingId === item.id}
                isDownloading={downloadingId === item.id}
                isCopied={copiedId === item.id}
                isCopyingImage={copyingImageId === item.id}
                onToggleSelect={onToggleSelect}
                onOpenContextMenu={onOpenContextMenu}
                onOpenPreview={onOpenPreview}
                onDirectPrint={onDirectPrint}
                onDirectDownload={onDirectDownload}
                onOpenAutoSaveFolder={onOpenAutoSaveFolder}
                onCopyText={onCopyText}
                onCopyTransferImage={onCopyTransferImage}
                onCopyFileLink={onCopyFileLink}
                onReply={onReply}
                onToggleStatus={onToggleStatus}
                onRequestDelete={onRequestDelete}
              />
            );
          })}
          <div ref={chatEndRef} />
        </>
      )}
    </div>
  );
});
