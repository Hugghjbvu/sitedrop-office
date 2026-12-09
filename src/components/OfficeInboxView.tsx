import { useMemo, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Clock,
  FolderDown,
  Mail,
  Pencil,
  Printer,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  formatFileSize,
  formatRelativeTime,
  getFileCategory,
  isPreviewableInBrowser,
} from '../lib/validation';
import {
  BLUEPRINT_LIMITS,
  SENDER_ROLES,
  TASK_TAGS,
  type FileTransfer,
  type SenderRole,
  type TaskTag,
  type TransferStatus,
} from '../types';
import { FileTypeIcon } from './FileTypeIcon';

interface OfficeInboxViewProps {
  officeName: string;
  transfers: FileTransfer[];
  loading: boolean;
  onRenameOffice: (name: string) => Promise<void>;
  onOpenPreview: (transfer: FileTransfer) => void;
  onToggleStatus: (transfer: FileTransfer) => Promise<void>;
  onDeleteTransfer: (transfer: FileTransfer) => Promise<void>;
  onSwitchToUpload: () => void;
}

type StatusFilter = 'all' | TransferStatus;
type TaskFilter = 'all' | TaskTag;
type SenderFilter = 'all' | SenderRole;

function TaskTextLabel({ tag }: { tag: TaskTag }) {
  if (tag === 'Print') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-800 whitespace-nowrap">
        <Printer className="w-3.5 h-3.5 text-amber-600 shrink-0" />
        <span>Print</span>
      </span>
    );
  }
  if (tag === 'Email') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-800 whitespace-nowrap">
        <Mail className="w-3.5 h-3.5 text-blue-600 shrink-0" />
        <span>Email</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 whitespace-nowrap">
      <FolderDown className="w-3.5 h-3.5 text-slate-500 shrink-0" />
      <span>Save</span>
    </span>
  );
}

export function OfficeInboxView({
  officeName,
  transfers,
  loading,
  onRenameOffice,
  onOpenPreview,
  onToggleStatus,
  onDeleteTransfer,
  onSwitchToUpload,
}: OfficeInboxViewProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [taskFilter, setTaskFilter] = useState<TaskFilter>('all');
  const [senderFilter, setSenderFilter] = useState<SenderFilter>('all');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState(false);
  const [draftOfficeName, setDraftOfficeName] = useState(officeName);

  const metrics = useMemo(() => {
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);

    let pending = 0;
    let printPending = 0;
    let doneToday = 0;

    for (const item of transfers) {
      if (item.status === 'pending') {
        pending += 1;
        if (item.taskTag === 'Print') printPending += 1;
      } else {
        const updatedDate = item.updatedAt ? item.updatedAt.toDate() : null;
        if (!updatedDate || updatedDate >= startOfToday) {
          doneToday += 1;
        }
      }
    }

    return {
      pending,
      printPending,
      doneToday,
      total: transfers.length,
    };
  }, [transfers]);

  const filteredTransfers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return transfers.filter((item) => {
      if (statusFilter !== 'all' && item.status !== statusFilter) return false;
      if (taskFilter !== 'all' && item.taskTag !== taskFilter) return false;
      if (senderFilter !== 'all' && item.senderRole !== senderFilter) return false;
      if (q) {
        const haystack =
          `${item.fileName} ${item.note} ${item.senderRole} ${item.senderName} ${item.taskTag}`.toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [transfers, searchQuery, statusFilter, taskFilter, senderFilter]);

  const hasActiveFilters =
    searchQuery.trim().length > 0 ||
    statusFilter !== 'all' ||
    taskFilter !== 'all' ||
    senderFilter !== 'all';

  const clearFilters = () => {
    setSearchQuery('');
    setStatusFilter('all');
    setTaskFilter('all');
    setSenderFilter('all');
  };

  const handleToggle = async (item: FileTransfer) => {
    setBusyId(item.id);
    try {
      await onToggleStatus(item);
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (item: FileTransfer) => {
    setBusyId(item.id);
    setConfirmDeleteId(null);
    try {
      await onDeleteTransfer(item);
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveOfficeName = async () => {
    const trimmed = draftOfficeName.trim();
    setEditingName(false);
    if (!trimmed || trimmed === officeName) {
      setDraftOfficeName(officeName);
      return;
    }
    await onRenameOffice(trimmed);
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 sm:py-8">
      {/* Workspace Header Row */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-6">
        <div className="min-w-0">
          {editingName ? (
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={draftOfficeName}
                onChange={(e) => setDraftOfficeName(e.target.value)}
                maxLength={BLUEPRINT_LIMITS.OFFICE_NAME_MAX_LENGTH}
                autoFocus
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleSaveOfficeName();
                  if (e.key === 'Escape') {
                    setEditingName(false);
                    setDraftOfficeName(officeName);
                  }
                }}
                aria-label="Office desk name"
                className="min-h-[40px] px-3 py-1.5 bg-white border border-amber-600 rounded-lg font-display text-xl font-bold text-slate-900 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => void handleSaveOfficeName()}
                aria-label="Save office name"
                className="min-h-[40px] min-w-[40px] flex items-center justify-center bg-slate-900 text-white rounded-lg hover:bg-slate-800 cursor-pointer"
              >
                <Check className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setEditingName(false);
                  setDraftOfficeName(officeName);
                }}
                aria-label="Cancel rename"
                className="min-h-[40px] min-w-[40px] flex items-center justify-center bg-white border border-slate-200 text-slate-600 rounded-lg hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2.5">
              <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 truncate">
                {officeName}
              </h1>
              <button
                type="button"
                onClick={() => {
                  setDraftOfficeName(officeName);
                  setEditingName(true);
                }}
                aria-label="Rename office desk"
                className="min-h-[36px] min-w-[36px] flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 rounded-lg transition-colors cursor-pointer shrink-0"
              >
                <Pencil className="w-4 h-4" />
              </button>
            </div>
          )}
          <p className="text-sm text-slate-600 mt-1">
            Office PC Inbox · Shared live queue synced with mobile Staff Upload
          </p>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={onSwitchToUpload}
            className="min-h-[44px] px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white text-sm font-semibold rounded-lg transition-colors inline-flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Upload className="w-4 h-4 shrink-0" />
            <span>Upload File</span>
          </button>
        </div>
      </div>

      {/* Flat Hairline-Divided Summary Strip (Zero Nested Cards) */}
      <div className="bg-white border border-slate-200 rounded-xl grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 divide-x divide-slate-200 mb-6">
        <div className="px-5 py-4">
          <p className="text-xs font-medium text-slate-500">Pending action</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-amber-700">
            {metrics.pending}
          </p>
        </div>
        <div className="px-5 py-4">
          <p className="text-xs font-medium text-slate-500">Print queue</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900">
            {metrics.printPending}
          </p>
        </div>
        <div className="px-5 py-4">
          <p className="text-xs font-medium text-slate-500">Done today</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-emerald-700">
            {metrics.doneToday}
          </p>
        </div>
        <div className="px-5 py-4">
          <p className="text-xs font-medium text-slate-500">Total received</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900">
            {metrics.total}
          </p>
        </div>
      </div>

      {/* Filter & Search Toolbar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 mb-4">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search file name, note, or sender..."
            aria-label="Search received files"
            className="w-full min-h-[42px] pl-10 pr-3.5 py-2 bg-white border border-slate-200 rounded-lg text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-amber-600 focus:ring-2 focus:ring-amber-600/15"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* Status segmented filter */}
          <div
            role="group"
            aria-label="Filter by status"
            className="inline-flex items-center p-1 bg-slate-200/70 rounded-lg"
          >
            {(['all', 'pending', 'done'] as const).map((status) => (
              <button
                key={status}
                type="button"
                onClick={() => setStatusFilter(status)}
                className={`px-3 py-1.5 min-h-[34px] text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  statusFilter === status
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {status === 'all' ? 'All' : status === 'pending' ? 'Pending' : 'Done'}
              </button>
            ))}
          </div>

          {/* Task segmented filter */}
          <div
            role="group"
            aria-label="Filter by task"
            className="inline-flex items-center p-1 bg-slate-200/70 rounded-lg"
          >
            <button
              type="button"
              onClick={() => setTaskFilter('all')}
              className={`px-3 py-1.5 min-h-[34px] text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                taskFilter === 'all'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              All Tasks
            </button>
            {TASK_TAGS.map((tag) => (
              <button
                key={tag}
                type="button"
                onClick={() => setTaskFilter(tag)}
                className={`px-3 py-1.5 min-h-[34px] text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  taskFilter === tag
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tag}
              </button>
            ))}
          </div>

          {/* Sender filter */}
          <select
            value={senderFilter}
            onChange={(e) => setSenderFilter(e.target.value as SenderFilter)}
            aria-label="Filter by sender"
            className="min-h-[42px] px-3 py-2 bg-white border border-slate-200 rounded-lg text-xs font-semibold text-slate-700 focus:outline-none focus:border-amber-600 cursor-pointer"
          >
            <option value="all">All Senders</option>
            {SENDER_ROLES.map((role) => (
              <option key={role} value={role}>
                {role}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Main Queue Container */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading ? (
          <div className="divide-y divide-slate-100">
            {[1, 2, 3, 4].map((row) => (
              <div key={row} className="px-5 py-4 flex items-center gap-4">
                <div className="w-10 h-10 rounded-lg bg-slate-100 shrink-0" />
                <div className="flex-1 space-y-2">
                  <div className="h-4 w-56 bg-slate-100 rounded" />
                  <div className="h-3 w-36 bg-slate-100 rounded" />
                </div>
                <div className="hidden md:block h-8 w-24 bg-slate-100 rounded-lg" />
                <div className="hidden md:block h-8 w-28 bg-slate-100 rounded-lg" />
              </div>
            ))}
          </div>
        ) : transfers.length === 0 ? (
          <div className="px-6 py-16 text-center">
            <h2 className="font-display text-lg font-semibold text-slate-900">
              Office PC Inbox is clear
            </h2>
            <p className="text-sm text-slate-500 mt-1.5 max-w-md mx-auto">
              Files uploaded from Staff Upload on mobile or desktop will appear here in real time ready to print, email, or save.
            </p>
            <button
              type="button"
              onClick={onSwitchToUpload}
              className="mt-5 min-h-[44px] px-5 py-2.5 bg-slate-900 hover:bg-slate-800 text-white text-sm font-semibold rounded-lg transition-colors inline-flex items-center gap-2 cursor-pointer"
            >
              <Upload className="w-4 h-4" />
              <span>Upload First File</span>
            </button>
          </div>
        ) : filteredTransfers.length === 0 ? (
          <div className="px-6 py-14 text-center">
            <p className="text-sm font-semibold text-slate-900">No matching files</p>
            <p className="text-xs text-slate-500 mt-1">
              Try clearing one of your filters or search terms.
            </p>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={clearFilters}
                className="mt-4 min-h-[40px] px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-semibold rounded-lg transition-colors cursor-pointer"
              >
                Clear filters
              </button>
            )}
          </div>
        ) : (
          <>
            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-semibold text-slate-500">
                    <th className="py-3 pl-5 pr-3">File</th>
                    <th className="py-3 px-3">Sender</th>
                    <th className="py-3 px-3">Task</th>
                    <th className="py-3 px-3">Note</th>
                    <th className="py-3 px-3">Time</th>
                    <th className="py-3 px-3">Status</th>
                    <th className="py-3 pl-3 pr-5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredTransfers.map((item) => {
                    const time = formatRelativeTime(
                      item.createdAt ? item.createdAt.toDate() : null
                    );
                    const isDone = item.status === 'done';
                    const isBusy = busyId === item.id;
                    const previewable = isPreviewableInBrowser(item.fileExt);

                    return (
                      <tr
                        key={item.id}
                        className={`transition-colors ${
                          isDone ? 'bg-slate-50/50 hover:bg-slate-50' : 'hover:bg-amber-50/30'
                        }`}
                      >
                        <td className="py-3.5 pl-5 pr-3 max-w-[300px]">
                          <div className="flex items-center gap-3 min-w-0">
                            <FileTypeIcon ext={item.fileExt} size="sm" />
                            <div className="min-w-0">
                              <button
                                type="button"
                                onClick={() => onOpenPreview(item)}
                                className={`text-sm font-semibold text-left truncate block max-w-full hover:underline cursor-pointer ${
                                  isDone ? 'text-slate-500 line-through' : 'text-slate-900'
                                }`}
                                title={item.fileName}
                              >
                                {item.fileName}
                              </button>
                              <p className="text-xs text-slate-500 font-mono tabular-nums mt-0.5">
                                {getFileCategory(item.fileExt)} · {formatFileSize(item.fileSize)}
                              </p>
                            </div>
                          </div>
                        </td>

                        <td className="py-3.5 px-3 whitespace-nowrap">
                          <span className="text-sm font-semibold text-slate-900">
                            {item.senderRole}
                          </span>
                          {item.senderName && (
                            <span className="text-xs text-slate-500 block truncate max-w-[140px]">
                              {item.senderName}
                            </span>
                          )}
                        </td>

                        <td className="py-3.5 px-3 whitespace-nowrap">
                          <TaskTextLabel tag={item.taskTag} />
                        </td>

                        <td className="py-3.5 px-3 max-w-[240px]">
                          {item.note ? (
                            <p className="text-sm text-slate-700 line-clamp-2">{item.note}</p>
                          ) : (
                            <span className="text-xs text-slate-400">—</span>
                          )}
                        </td>

                        <td className="py-3.5 px-3 whitespace-nowrap">
                          <p className="text-xs font-medium text-slate-700 font-mono tabular-nums">
                            {time.clock}
                          </p>
                          <p className="text-[11px] text-slate-400 font-mono tabular-nums">
                            {time.relative}
                          </p>
                        </td>

                        <td className="py-3.5 px-3 whitespace-nowrap">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleToggle(item)}
                            title={isDone ? 'Mark as Pending' : 'Mark as Done'}
                            className={`min-h-[38px] px-3 py-1.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                              isDone
                                ? 'bg-emerald-50 border-emerald-200 text-emerald-800 hover:bg-emerald-100/70'
                                : 'bg-white border-amber-300 text-amber-800 hover:bg-amber-50'
                            }`}
                          >
                            {isDone ? (
                              <>
                                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                                <span>Done</span>
                              </>
                            ) : (
                              <>
                                <Clock className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                                <span>Pending</span>
                              </>
                            )}
                          </button>
                        </td>

                        <td className="py-3.5 pl-3 pr-5 whitespace-nowrap text-right">
                          <div className="inline-flex items-center justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => onOpenPreview(item)}
                              className="min-h-[38px] px-3.5 py-1.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                            >
                              {previewable ? 'Open / Print' : 'Open File'}
                            </button>

                            {confirmDeleteId === item.id ? (
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleDelete(item)}
                                  className="min-h-[38px] px-2.5 py-1.5 bg-red-600 hover:bg-red-700 text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer"
                                >
                                  Delete
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteId(null)}
                                  aria-label="Cancel delete"
                                  className="min-h-[38px] min-w-[34px] flex items-center justify-center text-slate-500 hover:text-slate-900 rounded-lg cursor-pointer"
                                >
                                  <X className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(item.id)}
                                aria-label={`Delete ${item.fileName}`}
                                className="min-h-[38px] min-w-[38px] flex items-center justify-center text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors cursor-pointer"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile Card List */}
            <ul className="md:hidden divide-y divide-slate-200">
              {filteredTransfers.map((item) => {
                const time = formatRelativeTime(
                  item.createdAt ? item.createdAt.toDate() : null
                );
                const isDone = item.status === 'done';
                const isBusy = busyId === item.id;
                const previewable = isPreviewableInBrowser(item.fileExt);

                return (
                  <li
                    key={item.id}
                    className={`p-4 space-y-3 ${isDone ? 'bg-slate-50/70' : 'bg-white'}`}
                  >
                    <div className="flex items-start gap-3">
                      <FileTypeIcon ext={item.fileExt} size="sm" />
                      <div className="min-w-0 flex-1">
                        <p
                          className={`text-sm font-semibold truncate ${
                            isDone ? 'text-slate-500 line-through' : 'text-slate-900'
                          }`}
                        >
                          {item.fileName}
                        </p>
                        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
                          <span className="font-semibold text-slate-800">{item.senderRole}</span>
                          {item.senderName && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{item.senderName}</span>
                            </>
                          )}
                          <span aria-hidden="true">·</span>
                          <TaskTextLabel tag={item.taskTag} />
                        </div>
                        <p className="mt-1 text-xs text-slate-400 font-mono tabular-nums">
                          {getFileCategory(item.fileExt)} · {formatFileSize(item.fileSize)} ·{' '}
                          {time.clock} ({time.relative})
                        </p>
                      </div>
                    </div>

                    {item.note && (
                      <p className="text-sm text-slate-700 bg-slate-50 border border-slate-200/80 rounded-lg px-3 py-2">
                        {item.note}
                      </p>
                    )}

                    <div className="flex items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => onOpenPreview(item)}
                        className="flex-1 min-h-[44px] px-3 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                      >
                        {previewable ? 'Open / Print' : 'Open File'}
                      </button>

                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleToggle(item)}
                        className={`flex-1 min-h-[44px] px-3 py-2 rounded-lg border text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50 ${
                          isDone
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                            : 'bg-white border-amber-300 text-amber-800'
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
                            <span>Pending</span>
                          </>
                        )}
                      </button>

                      {confirmDeleteId === item.id ? (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleDelete(item)}
                          className="min-h-[44px] px-3 py-2 bg-red-600 text-white text-xs font-semibold rounded-lg whitespace-nowrap cursor-pointer"
                        >
                          Confirm
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(item.id)}
                          aria-label={`Delete ${item.fileName}`}
                          className="min-h-[44px] min-w-[44px] flex items-center justify-center border border-slate-200 text-slate-500 hover:text-red-600 rounded-lg cursor-pointer shrink-0"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>
    </div>
  );
}
