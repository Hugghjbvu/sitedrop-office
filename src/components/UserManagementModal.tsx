import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Clock,
  Loader2,
  Mail,
  Monitor,
  RefreshCw,
  Search,
  ShieldCheck,
  Smartphone,
  Users,
  X,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import { useAnimatedMount } from '../hooks/useAnimatedMount';
import { getFriendlyErrorMessage } from '../lib/friendlyErrors';
import {
  buildManagedUserDirectory,
  reviewPcAccessRequest,
  setUserOfficePcAccess,
  subscribeAdminOfficeOperators,
  subscribeAdminPcAccessRequests,
  subscribeAdminStaffAccountMeta,
  type ManagedUserRecord,
} from '../lib/officeAccessStore';
import { formatSiteDropDisplayId } from '../lib/sitedropIdentity';
import { formatRelativeTime } from '../lib/validation';
import type {
  OfficeOperator,
  PcAccessRequest,
  StaffAccountMeta,
  StaffProfile,
} from '../types';
import { ErrorBanner } from './ErrorBanner';
import { UserAvatar } from './UserAvatar';

interface UserManagementModalProps {
  open: boolean;
  isVerifiedAdmin: boolean;
  currentAdminUser?: User | null;
  staffProfiles: readonly StaffProfile[];
  onClose: () => void;
}

type UserFilterTab = 'all' | 'pending' | 'pc-enabled' | 'mobile-only';

function describeAdminFirestoreError(err: unknown): string {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code || '').toLowerCase()
      : '';
  if (code.includes('permission-denied')) {
    return 'Firestore denied admin read/write access. Ensure the updated Firestore security rules are deployed and your admin email is verified.';
  }
  return getFriendlyErrorMessage(err);
}

export function UserManagementModal({
  open,
  isVerifiedAdmin,
  currentAdminUser,
  staffProfiles,
  onClose,
}: UserManagementModalProps) {
  const { mounted, closing } = useAnimatedMount(open && isVerifiedAdmin, 200);

  const [operators, setOperators] = useState<OfficeOperator[]>([]);
  const [accountMetas, setAccountMetas] = useState<StaffAccountMeta[]>([]);
  const [accessRequests, setAccessRequests] = useState<PcAccessRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [busyUids, setBusyUids] = useState<Set<string>>(() => new Set());
  const [searchQuery, setSearchQuery] = useState('');
  const [activeFilter, setActiveFilter] = useState<UserFilterTab>('all');

  useEffect(() => {
    if (!open || !isVerifiedAdmin) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, isVerifiedAdmin, onClose]);

  useEffect(() => {
    if (!open || !isVerifiedAdmin) return;

    setLoading(true);
    setSyncError(null);
    let opsLoaded = false;
    let metasLoaded = false;
    let reqsLoaded = false;

    const markLoaded = () => {
      if (opsLoaded && metasLoaded && reqsLoaded) {
        setLoading(false);
      }
    };

    const unsubOps = subscribeAdminOfficeOperators(
      (list) => {
        setOperators(list);
        opsLoaded = true;
        markLoaded();
      },
      (err) => {
        setSyncError(describeAdminFirestoreError(err));
        opsLoaded = true;
        markLoaded();
      }
    );

    const unsubMetas = subscribeAdminStaffAccountMeta(
      (list) => {
        setAccountMetas(list);
        metasLoaded = true;
        markLoaded();
      },
      (err) => {
        setSyncError(describeAdminFirestoreError(err));
        metasLoaded = true;
        markLoaded();
      }
    );

    const unsubReqs = subscribeAdminPcAccessRequests(
      (list) => {
        setAccessRequests(list);
        reqsLoaded = true;
        markLoaded();
      },
      (err) => {
        setSyncError(describeAdminFirestoreError(err));
        reqsLoaded = true;
        markLoaded();
      }
    );

    return () => {
      unsubOps();
      unsubMetas();
      unsubReqs();
    };
  }, [open, isVerifiedAdmin, reloadNonce]);

  useEffect(() => {
    if (!actionSuccess) return;
    const timer = window.setTimeout(() => setActionSuccess(null), 4_000);
    return () => window.clearTimeout(timer);
  }, [actionSuccess]);

  const managedUsers = useMemo(
    () =>
      buildManagedUserDirectory({
        staffProfiles,
        accountMetas,
        operators,
        accessRequests,
        currentAdminUser,
      }),
    [staffProfiles, accountMetas, operators, accessRequests, currentAdminUser]
  );

  const pendingRequests = useMemo(
    () =>
      accessRequests.filter(
        (req) =>
          req.status === 'pending' &&
          !operators.some((op) => op.uid === req.uid && op.active === true)
      ),
    [accessRequests, operators]
  );

  const pcEnabledCount = useMemo(
    () => managedUsers.filter((u) => u.pcAccessEnabled).length,
    [managedUsers]
  );

  const filteredUsers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return managedUsers.filter((user) => {
      if (activeFilter === 'pending' && user.pcAccessStatus !== 'pending') return false;
      if (activeFilter === 'pc-enabled' && !user.pcAccessEnabled) return false;
      if (activeFilter === 'mobile-only' && user.pcAccessEnabled) return false;

      if (!q) return true;
      return (
        user.name.toLowerCase().includes(q) ||
        user.role.toLowerCase().includes(q) ||
        user.email.toLowerCase().includes(q) ||
        formatSiteDropDisplayId(user.uid).toLowerCase().includes(q)
      );
    });
  }, [managedUsers, activeFilter, searchQuery]);

  if (!mounted || !isVerifiedAdmin) return null;

  const setRowBusy = (uid: string, busy: boolean) => {
    setBusyUids((prev) => {
      const next = new Set(prev);
      if (busy) next.add(uid);
      else next.delete(uid);
      return next;
    });
  };

  const handleTogglePcAccess = async (record: ManagedUserRecord) => {
    if (record.isVerifiedAdmin || busyUids.has(record.uid)) return;
    const nextEnabled = !record.pcAccessEnabled;
    setActionError(null);
    setActionSuccess(null);
    setRowBusy(record.uid, true);

    try {
      await setUserOfficePcAccess({
        targetUid: record.uid,
        enabled: nextEnabled,
        displayName: record.name,
        hasExistingOperatorDoc: record.hasOperatorDoc,
        pendingRequestUid:
          nextEnabled && record.accessRequest?.status === 'pending' ? record.uid : null,
      });
      setActionSuccess(
        nextEnabled
          ? `Enabled Office PC access for ${record.name}.`
          : `Disabled Office PC access for ${record.name}.`
      );
    } catch (err) {
      setActionError(describeAdminFirestoreError(err));
    } finally {
      setRowBusy(record.uid, false);
    }
  };

  const handleReviewRequest = async (
    request: PcAccessRequest,
    decision: 'approved' | 'rejected'
  ) => {
    if (busyUids.has(request.uid)) return;
    setActionError(null);
    setActionSuccess(null);
    setRowBusy(request.uid, true);

    try {
      const hasExistingOperatorDoc = operators.some((op) => op.uid === request.uid);
      await reviewPcAccessRequest({
        request,
        decision,
        hasExistingOperatorDoc,
      });
      setActionSuccess(
        decision === 'approved'
          ? `Approved Office PC access for ${request.name}.`
          : `Declined Office PC request from ${request.name}.`
      );
    } catch (err) {
      setActionError(describeAdminFirestoreError(err));
    } finally {
      setRowBusy(request.uid, false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="User Management"
      className={`fixed inset-0 z-50 bg-slate-950/45 flex items-center justify-center p-4 ${
        closing ? 'animate-backdrop-out' : 'animate-backdrop-in'
      }`}
      onClick={(e) => {
        if (e.target === e.currentTarget && !closing) onClose();
      }}
    >
      <div
        className={`w-full max-w-[780px] max-h-[88dvh] bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-2xl flex flex-col ${
          closing ? 'animate-sheet-out' : 'animate-sheet-in'
        }`}
      >
        {/* Top Header */}
        <div className="px-6 py-4 border-b border-slate-200/80 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-slate-900 text-white flex items-center justify-center shrink-0">
              <Users className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="font-display text-base font-bold text-slate-900 truncate">
                User Management
              </h2>
              <p className="text-xs text-slate-500 truncate">
                Approve Office PC access and manage operator permissions
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close User Management"
            className="min-h-[38px] min-w-[38px] flex items-center justify-center text-slate-400 hover:text-slate-900 hover:bg-slate-100 rounded-full transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Summary Metrics Strip */}
        <div className="grid grid-cols-3 border-b border-slate-200/80 bg-slate-50/70 shrink-0">
          <div className="px-5 py-3 border-r border-slate-200/70">
            <p className="text-[11px] font-medium text-slate-500">Registered Staff</p>
            <p className="font-display text-lg font-bold text-slate-900 tabular-nums mt-0.5">
              {managedUsers.length}
            </p>
          </div>
          <div className="px-5 py-3 border-r border-slate-200/70">
            <p className="text-[11px] font-medium text-slate-500">Office PC Enabled</p>
            <p className="font-display text-lg font-bold text-emerald-700 tabular-nums mt-0.5">
              {pcEnabledCount}
            </p>
          </div>
          <div className="px-5 py-3">
            <p className="text-[11px] font-medium text-slate-500">Pending Requests</p>
            <p
              className={`font-display text-lg font-bold tabular-nums mt-0.5 ${
                pendingRequests.length > 0 ? 'text-orange-600' : 'text-slate-900'
              }`}
            >
              {pendingRequests.length}
            </p>
          </div>
        </div>

        {/* Search & Filter Controls */}
        <div className="px-6 py-3.5 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center gap-3 shrink-0">
          <div className="relative flex-1 min-w-0">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search name, email, or role..."
              aria-label="Search registered staff"
              className="w-full h-9 pl-9 pr-3 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-slate-900 focus:outline-none transition-colors"
            />
          </div>

          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-xl shrink-0 overflow-x-auto">
            {(
              [
                { id: 'all', label: 'All' },
                {
                  id: 'pending',
                  label:
                    pendingRequests.length > 0 ? `Pending (${pendingRequests.length})` : 'Pending',
                },
                { id: 'pc-enabled', label: 'Office PC' },
                { id: 'mobile-only', label: 'Mobile Only' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveFilter(tab.id)}
                className={`h-7 px-2.5 rounded-lg text-[11px] font-semibold whitespace-nowrap transition-colors cursor-pointer ${
                  activeFilter === tab.id
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 min-h-0 overflow-y-auto px-6 py-4 space-y-5">
          {syncError && (
            <div className="rounded-xl bg-red-50 border border-red-200 p-3.5 flex items-center justify-between gap-3">
              <p className="text-xs text-red-800 leading-relaxed">{syncError}</p>
              <button
                type="button"
                onClick={() => setReloadNonce((n) => n + 1)}
                className="h-8 px-3 rounded-lg bg-white border border-red-200 text-xs font-semibold text-red-700 hover:bg-red-100 inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Retry</span>
              </button>
            </div>
          )}

          <ErrorBanner
            message={actionError}
            onDismiss={() => setActionError(null)}
            variant="red"
          />

          {actionSuccess && (
            <div
              role="status"
              className="rounded-xl bg-emerald-50 border border-emerald-200 px-3.5 py-2.5 flex items-center gap-2 text-xs font-medium text-emerald-800"
            >
              <Check className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>{actionSuccess}</span>
            </div>
          )}

          {/* Pending PC Access Requests Section */}
          {pendingRequests.length > 0 &&
            (activeFilter === 'all' || activeFilter === 'pending') && (
              <section aria-label="Pending PC Access Requests" className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-bold uppercase tracking-wide text-orange-700 flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5" />
                    <span>Pending PC Access Requests ({pendingRequests.length})</span>
                  </h3>
                </div>

                <div className="divide-y divide-orange-100 rounded-xl border border-orange-200/90 bg-orange-50/40 overflow-hidden">
                  {pendingRequests.map((req) => {
                    const rowBusy = busyUids.has(req.uid);
                    return (
                      <div
                        key={req.uid}
                        className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <UserAvatar
                            name={req.name}
                            role={req.role}
                            avatarUrl={req.avatar}
                            size="md"
                          />
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <p className="font-display text-sm font-bold text-slate-900 truncate">
                                {req.name}
                              </p>
                              <span className="text-[11px] text-slate-500">{req.role}</span>
                            </div>
                            {req.email && (
                              <p className="text-xs text-slate-600 truncate flex items-center gap-1 mt-0.5">
                                <Mail className="w-3 h-3 text-slate-400 shrink-0" />
                                <span className="truncate">{req.email}</span>
                              </p>
                            )}
                            <p className="text-[11px] text-slate-500 mt-0.5">
                              {req.note ? `Note: ${req.note}` : 'Requested Office PC access'}
                              {req.updatedAt && typeof req.updatedAt.toDate === 'function'
                                ? ` · ${formatRelativeTime(req.updatedAt.toDate())}`
                                : ''}
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
                          <button
                            type="button"
                            disabled={rowBusy}
                            onClick={() => void handleReviewRequest(req, 'rejected')}
                            className="h-8 px-3 rounded-lg border border-slate-200 bg-white hover:border-red-200 hover:bg-red-50 text-slate-700 hover:text-red-700 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
                          >
                            Reject
                          </button>
                          <button
                            type="button"
                            disabled={rowBusy}
                            onClick={() => void handleReviewRequest(req, 'approved')}
                            className="h-8 px-3.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
                          >
                            {rowBusy ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Check className="w-3.5 h-3.5" />
                            )}
                            <span>Approve</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

          {/* Registered Staff Directory */}
          <section aria-label="Registered Staff Profiles" className="space-y-2.5">
            <h3 className="text-xs font-bold uppercase tracking-wide text-slate-500">
              Registered Staff Accounts
            </h3>

            {loading && managedUsers.length === 0 ? (
              <div className="py-12 flex flex-col items-center justify-center gap-2 text-xs text-slate-500">
                <Loader2 className="w-5 h-5 animate-spin text-orange-600" />
                <span>Loading registered staff accounts...</span>
              </div>
            ) : filteredUsers.length === 0 ? (
              <div className="py-10 rounded-xl border border-dashed border-slate-200 text-center px-4">
                <p className="text-sm font-semibold text-slate-700">No matching users found</p>
                <p className="text-xs text-slate-500 mt-1">
                  {searchQuery.trim()
                    ? 'Try a different name, email, or filter.'
                    : 'Registered staff profiles will appear here once team members sign in.'}
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-200/80 rounded-xl border border-slate-200/90 bg-white overflow-hidden">
                {filteredUsers.map((record) => {
                  const rowBusy = busyUids.has(record.uid);
                  const pcStatusLabel =
                    record.pcAccessStatus === 'admin'
                      ? 'Verified Admin'
                      : record.pcAccessStatus === 'enabled'
                        ? 'Enabled'
                        : record.pcAccessStatus === 'pending'
                          ? 'Pending Request'
                          : record.pcAccessStatus === 'disabled'
                            ? 'Disabled'
                            : 'Not Enabled';

                  const pcStatusColor =
                    record.pcAccessStatus === 'admin' || record.pcAccessStatus === 'enabled'
                      ? 'text-emerald-700'
                      : record.pcAccessStatus === 'pending'
                        ? 'text-orange-700'
                        : 'text-slate-500';

                  return (
                    <div
                      key={record.uid}
                      className="px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-50/70 transition-colors"
                    >
                      {/* Profile Picture, Full Name, Email */}
                      <div className="flex items-center gap-3 min-w-0 flex-1">
                        <UserAvatar
                          name={record.name}
                          role={record.role}
                          avatarUrl={record.avatar}
                          size="md"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 min-w-0 flex-wrap">
                            <p className="font-display text-sm font-bold text-slate-900 truncate">
                              {record.name}
                            </p>
                            <span className="text-[11px] text-slate-500 shrink-0">
                              {record.role}
                            </span>
                            {formatSiteDropDisplayId(record.uid) && (
                              <span className="font-mono text-[10px] font-medium text-slate-400 shrink-0">
                                {formatSiteDropDisplayId(record.uid)}
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-slate-600 truncate mt-0.5 flex items-center gap-1.5">
                            <Mail className="w-3 h-3 text-slate-400 shrink-0" />
                            <span className="truncate">
                              {record.email || 'Email not synced yet'}
                            </span>
                          </p>
                          <div className="mt-1.5 flex items-center flex-wrap gap-x-4 gap-y-1 text-[11px]">
                            <span className="inline-flex items-center gap-1 font-medium text-emerald-700">
                              <Smartphone className="w-3 h-3 shrink-0" />
                              <span>
                                Mobile: {record.mobileAccessActive ? 'Active' : 'Inactive'}
                              </span>
                            </span>
                            <span className={`inline-flex items-center gap-1 font-medium ${pcStatusColor}`}>
                              <Monitor className="w-3 h-3 shrink-0" />
                              <span>Office PC: {pcStatusLabel}</span>
                            </span>
                          </div>
                        </div>
                      </div>

                      {/* Enable / Disable PC Access Toggle */}
                      <div className="flex items-center justify-end gap-3 shrink-0 pl-12 sm:pl-0">
                        {record.isVerifiedAdmin ? (
                          <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-100 border border-slate-200 text-xs font-semibold text-slate-700">
                            <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                            <span>Verified Admin</span>
                          </div>
                        ) : (
                          <label className="inline-flex items-center gap-2.5 cursor-pointer select-none">
                            <span className="text-xs font-semibold text-slate-700 whitespace-nowrap">
                              {rowBusy
                                ? 'Saving...'
                                : record.pcAccessEnabled
                                  ? 'PC Access On'
                                  : 'PC Access Off'}
                            </span>
                            <button
                              type="button"
                              role="switch"
                              aria-checked={record.pcAccessEnabled}
                              aria-label={`Toggle Office PC access for ${record.name}`}
                              disabled={rowBusy}
                              onClick={() => void handleTogglePcAccess(record)}
                              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors focus:outline-none focus:ring-2 focus:ring-orange-500/35 disabled:opacity-60 cursor-pointer ${
                                record.pcAccessEnabled
                                  ? 'bg-orange-600 border-orange-600'
                                  : 'bg-slate-200 border-slate-300'
                              }`}
                            >
                              <span
                                className={`inline-flex h-4 w-4 transform items-center justify-center rounded-full bg-white shadow-xs transition-transform ${
                                  record.pcAccessEnabled ? 'translate-x-5.5' : 'translate-x-0.5'
                                }`}
                              >
                                {rowBusy && (
                                  <Loader2 className="w-2.5 h-2.5 animate-spin text-slate-500" />
                                )}
                              </span>
                            </button>
                          </label>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>

        {/* Footer */}
        <div className="px-6 py-3 border-t border-slate-100 bg-slate-50/70 flex items-center justify-between gap-2 text-[11px] text-slate-500 shrink-0">
          <span className="inline-flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
            <span>Changes sync automatically to approved Desktop PCs via Firestore.</span>
          </span>
          <button
            type="button"
            onClick={onClose}
            className="h-8 px-3.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
