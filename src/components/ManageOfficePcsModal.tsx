import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Check,
  Loader2,
  Monitor,
  Pencil,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import { useAnimatedMount } from '../hooks/useAnimatedMount';
import { getFriendlyErrorMessage } from '../lib/friendlyErrors';
import { BLUEPRINT_LIMITS, type OfficePc, type OfficePcName } from '../types';
import { ErrorBanner } from './ErrorBanner';

interface ManageOfficePcsModalProps {
  open: boolean;
  initialFocusAdd?: boolean;
  officePcs: OfficePc[];
  myPc: OfficePcName;
  onAddPc: (name: string) => Promise<OfficePc>;
  onRenamePc: (pc: OfficePc, nextName: string) => Promise<string>;
  onDeletePc: (pc: OfficePc) => Promise<void>;
  onClose: () => void;
}

export function ManageOfficePcsModal({
  open,
  initialFocusAdd = false,
  officePcs,
  myPc,
  onAddPc,
  onRenamePc,
  onDeletePc,
  onClose,
}: ManageOfficePcsModalProps) {
  const { mounted, closing } = useAnimatedMount(open, 180);
  const [newPcName, setNewPcName] = useState('');
  const [adding, setAdding] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const [savingId, setSavingId] = useState<string | null>(null);

  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);

  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const addInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setErrorMsg(null);
    setEditingId(null);
    setConfirmRemoveId(null);
    if (initialFocusAdd) {
      window.setTimeout(() => addInputRef.current?.focus(), 40);
    }
  }, [open, initialFocusAdd]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !adding && !savingId && !removingId) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, adding, savingId, removingId, onClose]);

  if (!mounted) return null;

  const isBusy = adding || savingId !== null || removingId !== null;
  const canRemoveAny = officePcs.length > 1;

  const handleAddSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (isBusy) return;
    const trimmed = newPcName.trim();
    if (!trimmed) {
      setErrorMsg('Enter a PC name.');
      return;
    }

    setErrorMsg(null);
    setAdding(true);
    try {
      await onAddPc(trimmed);
      setNewPcName('');
    } catch (err) {
      setErrorMsg(getFriendlyErrorMessage(err));
    } finally {
      setAdding(false);
    }
  };

  const handleStartEdit = (pc: OfficePc) => {
    setErrorMsg(null);
    setConfirmRemoveId(null);
    setEditingId(pc.id);
    setEditingName(pc.name);
  };

  const handleSaveRename = async (pc: OfficePc) => {
    if (isBusy) return;
    const trimmed = editingName.trim();
    if (!trimmed) {
      setErrorMsg('PC name cannot be empty.');
      return;
    }

    setErrorMsg(null);
    setSavingId(pc.id);
    try {
      await onRenamePc(pc, trimmed);
      setEditingId(null);
    } catch (err) {
      setErrorMsg(getFriendlyErrorMessage(err));
    } finally {
      setSavingId(null);
    }
  };

  const handleConfirmRemove = async (pc: OfficePc) => {
    if (isBusy || !canRemoveAny) return;
    setErrorMsg(null);
    setRemovingId(pc.id);
    try {
      await onDeletePc(pc);
      setConfirmRemoveId(null);
    } catch (err) {
      setErrorMsg(getFriendlyErrorMessage(err));
    } finally {
      setRemovingId(null);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="sitedrop-manage-pcs-title"
      className={`fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-xs flex items-center justify-center p-4 ${
        closing ? 'animate-backdrop-out' : 'animate-backdrop-in'
      }`}
      onClick={() => {
        if (!isBusy && !closing) onClose();
      }}
    >
      <div
        className={`w-full max-w-[440px] bg-white rounded-2xl border border-slate-200 shadow-xl overflow-hidden flex flex-col max-h-[85dvh] ${
          closing ? 'animate-modal-out' : 'animate-modal-in'
        }`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200/80 flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <h2
              id="sitedrop-manage-pcs-title"
              className="font-display text-[15px] font-bold text-slate-900 leading-tight"
            >
              Manage Office PCs
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Changes sync live to all staff devices and office PCs.
            </p>
          </div>
          <button
            type="button"
            disabled={isBusy}
            onClick={onClose}
            aria-label="Close"
            className="w-8 h-8 rounded-lg text-slate-400 hover:text-slate-900 hover:bg-slate-100 flex items-center justify-center shrink-0 transition-all duration-150 active:scale-95 cursor-pointer disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Add New PC Form */}
        <form
          onSubmit={(e) => void handleAddSubmit(e)}
          className="px-5 py-3.5 bg-slate-50/70 border-b border-slate-200/80 flex items-center gap-2 shrink-0"
        >
          <input
            ref={addInputRef}
            type="text"
            value={newPcName}
            disabled={isBusy}
            maxLength={BLUEPRINT_LIMITS.TARGET_PC_MAX_LENGTH}
            onChange={(e) => {
              setNewPcName(e.target.value);
              if (errorMsg) setErrorMsg(null);
            }}
            placeholder="Add PC name (e.g. Accounts PC)"
            aria-label="New PC name"
            className="flex-1 min-w-0 h-9 px-3 rounded-lg bg-white border border-slate-200 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none transition-colors disabled:opacity-60"
          />
          <button
            type="submit"
            disabled={isBusy || !newPcName.trim()}
            className="h-9 px-3.5 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:bg-slate-200 disabled:text-slate-400 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-all duration-150 active:scale-95 cursor-pointer disabled:cursor-not-allowed"
          >
            {adding ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Plus className="w-3.5 h-3.5" />
            )}
            <span>Add PC</span>
          </button>
        </form>

        {/* Error Notice */}
        <ErrorBanner
          message={errorMsg}
          onDismiss={() => setErrorMsg(null)}
          variant="red"
          className="mx-5 mt-3"
        />

        {/* Active Office PCs List */}
        <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
          {officePcs.map((pc) => {
            const isCurrent = pc.name === myPc;
            const isEditing = editingId === pc.id;
            const isConfirmingRemove = confirmRemoveId === pc.id;
            const isSaving = savingId === pc.id;
            const isRemoving = removingId === pc.id;

            return (
              <div
                key={pc.id}
                className="px-5 py-3 flex items-center justify-between gap-2.5 min-h-[52px]"
              >
                {isEditing ? (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleSaveRename(pc);
                    }}
                    className="flex items-center gap-2 flex-1 min-w-0"
                  >
                    <input
                      type="text"
                      autoFocus
                      value={editingName}
                      disabled={isSaving}
                      maxLength={BLUEPRINT_LIMITS.TARGET_PC_MAX_LENGTH}
                      onChange={(e) => {
                        setEditingName(e.target.value);
                        if (errorMsg) setErrorMsg(null);
                      }}
                      aria-label={`Rename ${pc.name}`}
                      className="flex-1 min-w-0 h-8 px-2.5 rounded-lg bg-white border border-slate-900 text-sm text-slate-900 focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={isSaving || !editingName.trim()}
                      className="h-8 px-2.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition-all duration-150 active:scale-95 cursor-pointer disabled:opacity-50"
                    >
                      {isSaving ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Check className="w-3.5 h-3.5" />
                      )}
                      <span>Save</span>
                    </button>
                    <button
                      type="button"
                      disabled={isSaving}
                      onClick={() => setEditingId(null)}
                      className="h-8 w-8 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 flex items-center justify-center shrink-0 transition-all duration-150 active:scale-95 cursor-pointer"
                      aria-label="Cancel rename"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </form>
                ) : isConfirmingRemove ? (
                  <div className="flex items-center justify-between gap-2 flex-1 min-w-0">
                    <p className="text-xs font-medium text-slate-700 truncate">
                      Remove <strong className="text-slate-900">{pc.name}</strong>?
                    </p>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={isRemoving}
                        onClick={() => void handleConfirmRemove(pc)}
                        className="h-8 px-3 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap transition-all duration-150 active:scale-95 cursor-pointer disabled:opacity-60"
                      >
                        {isRemoving ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <span>Remove</span>
                        )}
                      </button>
                      <button
                        type="button"
                        disabled={isRemoving}
                        onClick={() => setConfirmRemoveId(null)}
                        className="h-8 px-2.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold transition-all duration-150 active:scale-95 cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-8 h-8 rounded-lg bg-slate-100 text-slate-700 flex items-center justify-center shrink-0">
                        <Monitor className="w-4 h-4" />
                      </div>
                      <div className="min-w-0 flex items-center gap-1.5">
                        <span className="text-[13.5px] font-semibold text-slate-900 truncate">
                          {pc.name}
                        </span>
                        {isCurrent && (
                          <span className="text-xs text-slate-400 whitespace-nowrap shrink-0">
                            · This PC
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleStartEdit(pc)}
                        aria-label={`Rename ${pc.name}`}
                        title="Rename PC"
                        className="w-8 h-8 rounded-lg text-slate-400 hover:text-slate-900 hover:bg-slate-100 flex items-center justify-center transition-all duration-150 active:scale-95 cursor-pointer disabled:opacity-40"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={isBusy || !canRemoveAny}
                        onClick={() => {
                          setErrorMsg(null);
                          setEditingId(null);
                          setConfirmRemoveId(pc.id);
                        }}
                        aria-label={`Remove ${pc.name}`}
                        title={
                          canRemoveAny ? 'Remove PC' : 'At least one office PC must remain'
                        }
                        className="w-8 h-8 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 flex items-center justify-center transition-all duration-150 active:scale-95 cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
