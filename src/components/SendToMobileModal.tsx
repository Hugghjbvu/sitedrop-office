import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { CheckCircle2, Loader2, Send, Smartphone, Upload, X } from 'lucide-react';
import { sendOfficeReturnFile } from '../lib/officeStore';
import {
  FILE_INPUT_ACCEPT,
  formatFileSize,
  getFileCategory,
  validateCloudFileSize,
  validateSelectedFile,
} from '../lib/validation';
import {
  BLUEPRINT_LIMITS,
  OFFICE_RETURN_RECIPIENTS,
  type OfficeReturnRecipient,
  type TargetPc,
} from '../types';
import { FileTypeIcon } from './FileTypeIcon';

interface SendToMobileModalProps {
  open: boolean;
  fromPc: TargetPc;
  onClose: () => void;
}

export function SendToMobileModal({ open, fromPc, onClose }: SendToMobileModalProps) {
  const [recipientRole, setRecipientRole] = useState<OfficeReturnRecipient>('Office Staff');
  const [file, setFile] = useState<File | null>(null);
  const [note, setNote] = useState('');
  const [sending, setSending] = useState(false);
  const [progress, setProgress] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [sentLabel, setSentLabel] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !sending) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, sending, onClose]);

  if (!open) return null;

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    setErrorMsg(null);
    setSentLabel(null);
    const chosen = e.target.files?.[0] ?? null;
    if (fileInputRef.current) fileInputRef.current.value = '';
    if (!chosen) return;

    const valErr = validateSelectedFile(chosen);
    if (valErr) {
      setErrorMsg(valErr);
      return;
    }
    const sizeErr = validateCloudFileSize(chosen);
    if (sizeErr) {
      setErrorMsg('Maximum file size for Send to Mobile is 10 MB.');
      return;
    }
    setFile(chosen);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!file) {
      setErrorMsg('Choose a file to send.');
      return;
    }

    setSending(true);
    setProgress(5);
    setErrorMsg(null);
    setSentLabel(null);

    try {
      const sentName = file.name;
      const sentTo = recipientRole;
      await sendOfficeReturnFile(
        {
          file,
          fromPc,
          recipientRole: sentTo,
          note,
        },
        (pct) => setProgress(pct)
      );
      setFile(null);
      setNote('');
      setSentLabel(`Sent "${sentName}" to ${sentTo}`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not send file to mobile.');
    } finally {
      setSending(false);
      setProgress(0);
    }
  };

  const ext = file ? file.name.split('.').pop()?.toLowerCase() || 'file' : '';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Send file to mobile"
      className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs flex items-center justify-center p-4 animate-backdrop-in"
      onClick={(e) => {
        if (e.target === e.currentTarget && !sending) onClose();
      }}
    >
      <div className="w-full max-w-md bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-xl animate-modal-in">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-3">
          <div className="inline-flex items-center gap-2">
            <Smartphone className="w-4 h-4 text-amber-600 shrink-0" />
            <h2 className="font-display text-sm font-bold text-slate-900">Send to Mobile</h2>
          </div>
          <button
            type="button"
            disabled={sending}
            onClick={onClose}
            aria-label="Close"
            className="min-h-[34px] min-w-[34px] flex items-center justify-center text-slate-400 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          {sentLabel && (
            <div
              role="status"
              className="px-3 py-2 rounded-lg bg-emerald-50 border border-emerald-200 text-xs font-medium text-emerald-900 flex items-center gap-2"
            >
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span className="truncate">{sentLabel}</span>
            </div>
          )}

          {errorMsg && (
            <div
              role="alert"
              className="px-3 py-2 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700"
            >
              {errorMsg}
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">
              Send To
            </label>
            <div className="grid grid-cols-4 gap-1.5" role="group" aria-label="Recipient role">
              {OFFICE_RETURN_RECIPIENTS.map((role) => {
                const active = recipientRole === role;
                return (
                  <button
                    key={role}
                    type="button"
                    disabled={sending}
                    onClick={() => setRecipientRole(role)}
                    className={`min-h-[38px] px-2 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer disabled:opacity-60 ${
                      active
                        ? 'bg-slate-900 border-slate-900 text-white'
                        : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    {role}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">
              File (PDF, Image, Excel, Word · max 10 MB)
            </label>
            <input
              ref={fileInputRef}
              type="file"
              accept={FILE_INPUT_ACCEPT}
              onChange={handleFileChange}
              className="sr-only"
            />
            {!file ? (
              <button
                type="button"
                disabled={sending}
                onClick={() => fileInputRef.current?.click()}
                className="w-full min-h-[88px] rounded-xl border-2 border-dashed border-slate-300 bg-slate-50 hover:border-slate-400 hover:bg-slate-100/70 px-4 py-4 flex flex-col items-center justify-center text-center transition-colors cursor-pointer disabled:opacity-60"
              >
                <Upload className="w-5 h-5 text-slate-500 mb-1" />
                <span className="text-sm font-semibold text-slate-900">Choose file</span>
              </button>
            ) : (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-2.5 flex items-center gap-2.5">
                <FileTypeIcon ext={ext} size="sm" />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-slate-900 truncate">{file.name}</p>
                  <p className="text-xs text-slate-500 font-mono tabular-nums">
                    {getFileCategory(ext)} · {formatFileSize(file.size)}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={sending}
                  onClick={() => setFile(null)}
                  aria-label="Remove file"
                  className="min-h-[34px] min-w-[34px] flex items-center justify-center text-slate-500 hover:text-slate-900 hover:bg-slate-200/70 rounded-lg cursor-pointer disabled:opacity-40"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}
          </div>

          <div>
            <label
              htmlFor="sitedrop-return-note"
              className="block text-xs font-semibold text-slate-700 mb-1.5"
            >
              Short Note (optional)
            </label>
            <input
              id="sitedrop-return-note"
              type="text"
              value={note}
              disabled={sending}
              onChange={(e) => setNote(e.target.value)}
              maxLength={BLUEPRINT_LIMITS.NOTE_MAX_LENGTH}
              placeholder='e.g. "Signed PO copy"'
              className="w-full min-h-[40px] px-3 py-2 bg-white border border-slate-200 rounded-lg text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-amber-600 focus:ring-2 focus:ring-amber-600/15"
            />
          </div>

          {sending && (
            <div className="space-y-1">
              <div className="flex items-center justify-between text-xs text-slate-600 font-mono tabular-nums">
                <span className="font-sans font-medium">Sending to {recipientRole}...</span>
                <span>{progress}%</span>
              </div>
              <progress
                value={progress}
                max={100}
                className="w-full h-1.5 rounded-full overflow-hidden accent-amber-600"
              />
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              disabled={sending}
              onClick={onClose}
              className="min-h-[40px] px-4 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
            >
              Close
            </button>
            <button
              type="submit"
              disabled={sending || !file}
              className="min-h-[40px] px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 disabled:text-slate-500 rounded-lg transition-colors inline-flex items-center gap-1.5 cursor-pointer disabled:cursor-not-allowed"
            >
              {sending ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                  <span>Sending...</span>
                </>
              ) : (
                <>
                  <Send className="w-3.5 h-3.5 shrink-0" />
                  <span>Send to {recipientRole}</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
