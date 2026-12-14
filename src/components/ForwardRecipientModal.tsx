import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Forward,
  Loader2,
  Lock,
  Monitor,
  RefreshCw,
  Search,
  Send,
  Users,
  Wifi,
  X,
} from 'lucide-react';
import {
  filterForwardRecipients,
  runForwardBatch,
  type ForwardActorContext,
  type ForwardBatchProgress,
  type ForwardBatchResult,
  type ForwardRecipient,
  type ForwardableMessage,
} from '../lib/forwardEngine';
import { formatFileSize } from '../lib/validation';
import { UserAvatar } from './UserAvatar';

interface ForwardRecipientModalProps {
  open: boolean;
  messages: readonly ForwardableMessage[];
  recipients: readonly ForwardRecipient[];
  actor: ForwardActorContext;
  onClose: () => void;
  onCompleted?: (summary: {
    deliveredCount: number;
    recipientCount: number;
    recipientNames: string[];
  }) => void;
}

export function ForwardRecipientModal({
  open,
  messages,
  recipients,
  actor,
  onClose,
  onCompleted,
}: ForwardRecipientModalProps) {
  const [search, setSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [additionalNote, setAdditionalNote] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [progress, setProgress] = useState<ForwardBatchProgress | null>(null);
  const [lastResult, setLastResult] = useState<ForwardBatchResult | null>(null);

  const abortControllerRef = useRef<AbortController | null>(null);
  const completedKeysRef = useRef<Set<string>>(new Set());
  const stableDocIdsRef = useRef<Map<string, string>>(new Map());
  const searchInputRef = useRef<HTMLInputElement>(null);

  // Reset modal state whenever opened with a fresh selection
  useEffect(() => {
    if (!open) return;
    setSearch('');
    setSelectedIds(new Set());
    setAdditionalNote('');
    setIsSending(false);
    setProgress(null);
    setLastResult(null);
    completedKeysRef.current = new Set();
    stableDocIdsRef.current = new Map();
    const timer = window.setTimeout(() => {
      searchInputRef.current?.focus();
    }, 60);
    return () => {
      window.clearTimeout(timer);
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
    };
  }, [open, messages]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isSending) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, isSending, onClose]);

  const filteredRecipients = useMemo(
    () => filterForwardRecipients(recipients, search),
    [recipients, search]
  );

  const pcRecipients = useMemo(
    () => filteredRecipients.filter((r) => r.kind === 'pc'),
    [filteredRecipients]
  );
  const staffRecipients = useMemo(
    () => filteredRecipients.filter((r) => r.kind === 'staff'),
    [filteredRecipients]
  );

  const selectedRecipients = useMemo(
    () => recipients.filter((r) => selectedIds.has(r.id)),
    [recipients, selectedIds]
  );

  const toggleRecipient = useCallback(
    (id: string) => {
      if (isSending) return;
      setSelectedIds((prev) => {
        const next = new Set(prev);
        if (next.has(id)) {
          next.delete(id);
        } else {
          next.add(id);
        }
        return next;
      });
    },
    [isSending]
  );

  const messagesSummary = useMemo(() => {
    if (messages.length === 0) return '';
    if (messages.length === 1) {
      const m = messages[0];
      if (m.contentKind === 'text') {
        const snippet = (m.note || m.fileName).trim();
        return snippet.length > 64 ? `"${snippet.slice(0, 61)}..."` : `"${snippet}"`;
      }
      if (m.contentKind === 'voice') {
        return 'Voice note';
      }
      return m.fileSize > 0 ? `${m.fileName} (${formatFileSize(m.fileSize)})` : m.fileName;
    }
    const fileCount = messages.filter((m) => m.contentKind === 'file').length;
    const totalBytes = messages.reduce((sum, m) => sum + (m.fileSize || 0), 0);
    if (fileCount === messages.length && totalBytes > 0) {
      return `${messages.length} files (${formatFileSize(totalBytes)})`;
    }
    return `${messages.length} selected items`;
  }, [messages]);

  const executeForward = useCallback(
    async (isRetry: boolean) => {
      if (selectedRecipients.length === 0 || messages.length === 0 || isSending) return;
      if (!isRetry) {
        completedKeysRef.current = new Set();
        stableDocIdsRef.current = new Map();
      }
      const controller = new AbortController();
      abortControllerRef.current = controller;
      setIsSending(true);
      setLastResult(null);

      try {
        const result = await runForwardBatch({
          messages,
          recipients: selectedRecipients,
          additionalNote: additionalNote.trim(),
          actor,
          alreadyCompletedKeys: completedKeysRef.current,
          stableDocIds: stableDocIdsRef.current,
          signal: controller.signal,
          onProgress: (snap) => {
            setProgress(snap);
          },
        });

        completedKeysRef.current = result.completedKeys;
        setLastResult(result);

        if (result.failedTasks.length === 0 && !result.canceled) {
          onCompleted?.({
            deliveredCount: result.completedKeys.size,
            recipientCount: selectedRecipients.length,
            recipientNames: selectedRecipients.map((r) => r.name),
          });
          onClose();
        }
      } finally {
        abortControllerRef.current = null;
        setIsSending(false);
      }
    },
    [selectedRecipients, messages, isSending, additionalNote, actor, onCompleted, onClose]
  );

  const handleCancelSending = useCallback(() => {
    abortControllerRef.current?.abort();
  }, []);

  if (!open) return null;

  const failedTasks = lastResult?.failedTasks ?? [];
  const hasFailures = failedTasks.length > 0;
  const wasCanceled = Boolean(lastResult?.canceled);
  const completedCount = lastResult?.completedKeys.size ?? progress?.completedTasks ?? 0;

  return (
    <div
      className="fixed inset-0 z-[80] bg-slate-950/55 backdrop-blur-[2px] flex items-center justify-center p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="forward-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isSending) {
          onClose();
        }
      }}
    >
      <div className="w-full max-w-md max-h-[88dvh] bg-white border border-slate-200 rounded-2xl shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-4 py-3.5 border-b border-slate-200 flex items-center justify-between gap-3 bg-slate-50/70 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-orange-600 text-white flex items-center justify-center shrink-0 shadow-xs">
              <Forward className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2
                id="forward-modal-title"
                className="font-display text-sm font-bold text-slate-900 truncate"
              >
                Forward {messages.length === 1 ? 'Message' : `${messages.length} Messages`}
              </h2>
              <p className="text-[11px] text-slate-500 truncate">{messagesSummary}</p>
            </div>
          </div>
          <button
            type="button"
            disabled={isSending}
            onClick={onClose}
            aria-label="Close forward dialog"
            className="w-8 h-8 rounded-lg text-slate-500 hover:text-slate-800 hover:bg-slate-200/70 flex items-center justify-center transition-colors cursor-pointer disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Search box */}
        <div className="px-4 pt-3 pb-2 border-b border-slate-100 shrink-0 space-y-2">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref={searchInputRef}
              type="text"
              value={search}
              disabled={isSending}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={
                actor.isOperator
                  ? 'Search staff or Office PCs...'
                  : 'Search Office PCs...'
              }
              className="w-full pl-9 pr-8 py-2 bg-slate-100/80 border border-slate-200 rounded-xl text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:bg-white focus:border-orange-500 focus:ring-2 focus:ring-orange-500/15 disabled:opacity-60"
            />
            {search && !isSending && (
              <button
                type="button"
                onClick={() => setSearch('')}
                aria-label="Clear search"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
            <span className="inline-flex items-center gap-1">
              <Lock className="w-3 h-3 text-emerald-600 shrink-0" />
              <span>Private delivery · only selected recipients receive this</span>
            </span>
            {selectedRecipients.length > 0 && (
              <span className="font-semibold text-orange-700 shrink-0 tabular-nums">
                {selectedRecipients.length} selected
              </span>
            )}
          </div>
        </div>

        {/* Recipient List */}
        <div className="flex-1 min-h-0 overflow-y-auto px-3 py-2 space-y-3">
          {pcRecipients.length > 0 && (
            <section className="space-y-1">
              <div className="px-2 py-1 flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                <Monitor className="w-3 h-3" />
                <span>Office PCs ({pcRecipients.length})</span>
              </div>
              {pcRecipients.map((recipient) => {
                const checked = selectedIds.has(recipient.id);
                return (
                  <button
                    key={recipient.id}
                    type="button"
                    disabled={isSending}
                    onClick={() => toggleRecipient(recipient.id)}
                    aria-pressed={checked}
                    className={`w-full px-2.5 py-2 rounded-xl flex items-center gap-3 text-left transition-colors cursor-pointer disabled:cursor-default ${
                      checked
                        ? 'bg-orange-50/90 ring-1 ring-orange-300'
                        : 'hover:bg-slate-100/80'
                    }`}
                  >
                    <div
                      className={`w-5 h-5 rounded-md border flex items-center justify-center shrink-0 transition-colors ${
                        checked
                          ? 'bg-orange-600 border-orange-600 text-white'
                          : 'bg-white border-slate-300'
                      }`}
                    >
                      {checked && <Check className="w-3.5 h-3.5 stroke-[2.75]" />}
                    </div>

                    <div className="relative shrink-0">
                      <div className="w-9 h-9 rounded-full bg-slate-900 text-white flex items-center justify-center">
                        <Monitor className="w-4 h-4" />
                      </div>
                      <span
                        aria-label={recipient.isOnline ? 'Online' : 'Offline'}
                        className={`absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full border-2 border-white ${
                          recipient.isFastLan
                            ? 'bg-emerald-500'
                            : recipient.isOnline
                              ? 'bg-sky-500'
                              : 'bg-slate-300'
                        }`}
                      />
                    </div>

                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-bold text-slate-900 truncate">
                        {recipient.name}
                      </p>
                      <p className="text-[11px] text-slate-500 truncate flex items-center gap-1">
                        {recipient.isFastLan && (
                          <Wifi className="w-3 h-3 text-emerald-600 shrink-0" />
                        )}
                        <span
                          className={
                            recipient.isFastLan
                              ? 'text-emerald-700 font-medium'
                              : recipient.isOnline
                                ? 'text-sky-700'
                                : 'text-slate-400'
                          }
                        >
                          {recipient.subtitle}
                        </span>
                      </p>
                    </div>
                  </button>
                );
              })}
            </section>
          )}

          {staffRecipients.length > 0 && (
            <section className="space-y-1">
              <div className="px-2 py-1 flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                <Users className="w-3 h-3" />
                <span>Authorized Staff ({staffRecipients.length})</span>
              </div>
              {staffRecipients.map((recipient) => {
                const checked = selectedIds.has(recipient.id);
                return (
                  <button
                    key={recipient.id}
                    type="button"
                    disabled={isSending}
                    onClick={() => toggleRecipient(recipient.id)}
                    aria-pressed={checked}
                    className={`w-full px-2.5 py-2 rounded-xl flex items-center gap-3 text-left transition-colors cursor-pointer disabled:cursor-default ${
                      checked
                        ? 'bg-orange-50/90 ring-1 ring-orange-300'
                        : 'hover:bg-slate-100/80'
                    }`}
                  >
                    <div
                      className={`w-5 h-5 rounded-md border flex items-center justify-center shrink-0 transition-colors ${
                        checked
                          ? 'bg-orange-600 border-orange-600 text-white'
                          : 'bg-white border-slate-300'
                      }`}
                    >
                      {checked && <Check className="w-3.5 h-3.5 stroke-[2.75]" />}
                    </div>

                    <div className="relative shrink-0">
                      <UserAvatar
                        name={recipient.name}
                        role={recipient.role}
                        avatarUrl={recipient.avatarUrl}
                        size="sm"
                      />
                      <span
                        aria-label={recipient.isOnline ? 'Active recently' : 'Offline'}
                        className={`absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full border-2 border-white ${
                          recipient.isOnline ? 'bg-emerald-500' : 'bg-slate-300'
                        }`}
                      />
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <p className="text-xs font-bold text-slate-900 truncate">
                          {recipient.name}
                        </p>
                        {recipient.disambiguationTag && (
                          <span className="text-[10px] font-mono text-slate-400 shrink-0">
                            {recipient.disambiguationTag}
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-500 truncate">
                        {recipient.subtitle}
                      </p>
                    </div>
                  </button>
                );
              })}
            </section>
          )}

          {pcRecipients.length === 0 && staffRecipients.length === 0 && (
            <div className="py-10 text-center text-xs text-slate-500">
              {search.trim()
                ? `No recipients matching "${search.trim()}"`
                : 'No authorized recipients available.'}
            </div>
          )}
        </div>

        {/* Live progress / failure feedback */}
        {(isSending || hasFailures || wasCanceled) && (
          <div className="px-4 py-2.5 border-t border-slate-200 bg-slate-50 space-y-2 shrink-0">
            {isSending && progress && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-slate-800 truncate inline-flex items-center gap-1.5">
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-orange-600 shrink-0" />
                    <span className="truncate">{progress.currentLabel || 'Forwarding...'}</span>
                  </span>
                  <span className="font-mono text-[11px] text-slate-600 shrink-0 tabular-nums">
                    {progress.completedTasks}/{progress.totalTasks} · {progress.percent}%
                  </span>
                </div>
                <div className="w-full h-1.5 bg-slate-200 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-orange-600 rounded-full transition-all duration-150"
                    style={{ width: `${Math.min(100, Math.max(4, progress.percent))}%` }}
                  />
                </div>
              </div>
            )}

            {!isSending && (hasFailures || wasCanceled) && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-red-700 inline-flex items-center gap-1.5">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      {wasCanceled
                        ? `Forwarding canceled (${completedCount} delivered)`
                        : `${failedTasks.length} failed · ${completedCount} delivered`}
                    </span>
                  </span>
                  {completedCount > 0 && (
                    <span className="text-[11px] text-emerald-700 inline-flex items-center gap-1">
                      <CheckCircle2 className="w-3 h-3" />
                      <span>Won&apos;t resend delivered</span>
                    </span>
                  )}
                </div>
                {failedTasks.length > 0 && (
                  <div className="max-h-24 overflow-y-auto space-y-1">
                    {failedTasks.map((task) => (
                      <div
                        key={task.taskKey}
                        className="text-[11px] bg-red-50 border border-red-200/80 rounded-lg px-2.5 py-1.5 text-red-800"
                      >
                        <p className="font-semibold truncate">
                          {task.messageLabel} → {task.recipientName}
                        </p>
                        <p className="text-red-700/90 break-words">
                          {task.error || 'Could not forward item.'}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Optional additional note + Footer actions */}
        <div className="p-3.5 border-t border-slate-200 bg-white space-y-2.5 shrink-0">
          {selectedRecipients.length > 0 && (
            <div className="flex flex-wrap gap-1 max-h-14 overflow-y-auto">
              {selectedRecipients.map((r) => (
                <span
                  key={r.id}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-slate-100 text-slate-800 text-[11px] font-medium"
                >
                  <span className="truncate max-w-[130px]">{r.name}</span>
                  {!isSending && (
                    <button
                      type="button"
                      onClick={() => toggleRecipient(r.id)}
                      aria-label={`Remove ${r.name}`}
                      className="text-slate-400 hover:text-slate-700 cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </span>
              ))}
            </div>
          )}

          <input
            type="text"
            value={additionalNote}
            disabled={isSending}
            onChange={(e) => setAdditionalNote(e.target.value)}
            maxLength={400}
            placeholder="Add an optional message (sent separately)..."
            className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:bg-white focus:border-orange-500 focus:ring-2 focus:ring-orange-500/15 disabled:opacity-60"
          />

          <div className="flex items-center justify-end gap-2">
            {isSending ? (
              <button
                type="button"
                onClick={handleCancelSending}
                className="px-3.5 py-2 rounded-xl bg-red-50 hover:bg-red-100 text-red-700 text-xs font-semibold transition-colors cursor-pointer"
              >
                Cancel Forwarding
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={onClose}
                  className="px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                {hasFailures || wasCanceled ? (
                  <button
                    type="button"
                    disabled={selectedRecipients.length === 0}
                    onClick={() => void executeForward(true)}
                    className="px-4 py-2 rounded-xl bg-orange-600 hover:bg-orange-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-xs transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Retry Remaining</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={selectedRecipients.length === 0 || messages.length === 0}
                    onClick={() => void executeForward(false)}
                    className="px-4 py-2 rounded-xl bg-orange-600 hover:bg-orange-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-xs transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>
                      Forward
                      {selectedRecipients.length > 0 ? ` (${selectedRecipients.length})` : ''}
                    </span>
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
