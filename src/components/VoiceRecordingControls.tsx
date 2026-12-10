import { ChevronUp, Lock, Send, Trash2 } from 'lucide-react';
import { formatVoiceDuration } from '../lib/voiceNote';

interface VoiceLockHintBadgeProps {
  dragUpPx: number;
}

/**
 * Floating WhatsApp-style lock pill positioned directly above the held mic button.
 * Smoothly rises and highlights as the user slides upward toward the 50px lock threshold.
 */
export function VoiceLockHintBadge({ dragUpPx }: VoiceLockHintBadgeProps) {
  const stepClasses =
    dragUpPx >= 40
      ? '-translate-y-5 scale-110 bg-orange-50 border-orange-400 text-orange-600 shadow-xl'
      : dragUpPx >= 28
        ? '-translate-y-3.5 scale-105 bg-orange-50/70 border-orange-300 text-orange-600 shadow-lg'
        : dragUpPx >= 16
          ? '-translate-y-2 scale-105 bg-white border-slate-300 text-slate-800 shadow-lg'
          : dragUpPx >= 6
            ? '-translate-y-1 bg-white border-slate-200 text-slate-700 shadow-lg'
            : 'translate-y-0 bg-white border-slate-200/90 text-slate-600 shadow-lg';

  const nearLock = dragUpPx >= 28;

  return (
    <div
      aria-hidden="true"
      className="absolute left-1/2 -translate-x-1/2 bottom-full mb-3 pointer-events-none select-none z-30 animate-pop-up"
    >
      <div
        className={`w-11 py-2.5 rounded-full border flex flex-col items-center justify-center gap-1 transition-all duration-150 ${stepClasses}`}
      >
        <Lock className="w-4 h-4 shrink-0" />
        <ChevronUp
          className={`w-3.5 h-3.5 shrink-0 ${nearLock ? 'text-orange-600' : 'text-slate-400 animate-bounce'}`}
        />
      </div>
    </div>
  );
}

interface VoiceHoldRecordingBarProps {
  recordingSec: number;
  dragLeftPx: number;
}

/**
 * Inline recording bar shown while pressing & holding the mic button.
 */
export function VoiceHoldRecordingBar({
  recordingSec,
  dragLeftPx,
}: VoiceHoldRecordingBarProps) {
  return (
    <div className="flex-1 min-w-0 flex items-center justify-between gap-2 h-12 bg-red-50/90 border border-red-200 rounded-full px-4 select-none overflow-hidden animate-tab-fade">
      <div className="inline-flex items-center gap-2 shrink-0">
        <span className="w-2.5 h-2.5 rounded-full bg-red-600 animate-pulse shrink-0" />
        <span className="font-mono tabular-nums text-sm font-semibold text-red-700">
          {formatVoiceDuration(recordingSec)}
        </span>
      </div>
      <span
        className={`text-xs truncate transition-all duration-150 ${
          dragLeftPx >= 45
            ? 'text-red-600 font-semibold -translate-x-2.5'
            : dragLeftPx >= 20
              ? 'text-slate-500 font-medium -translate-x-1'
              : 'text-slate-400 font-medium'
        }`}
      >
        ‹ Slide left to cancel
      </span>
    </div>
  );
}

interface VoiceLockedRecordingRowProps {
  recordingSec: number;
  onCancel: () => void;
  onSend: () => void;
  sendTone?: 'orange' | 'dark';
}

/**
 * Full hands-free Locked Recording bar:
 * Trash/Cancel on the left, pulsing red dot + live timer in the center, circular Send button on the right.
 */
export function VoiceLockedRecordingRow({
  recordingSec,
  onCancel,
  onSend,
  sendTone = 'orange',
}: VoiceLockedRecordingRowProps) {
  return (
    <>
      <button
        type="button"
        onClick={onCancel}
        aria-label="Discard voice note"
        title="Discard voice note"
        className="w-12 h-12 rounded-full bg-slate-100 hover:bg-red-50 active:bg-red-100 text-slate-500 hover:text-red-600 flex items-center justify-center shrink-0 transition-all duration-150 active:scale-95 cursor-pointer animate-pop-up"
      >
        <Trash2 className="w-[22px] h-[22px]" />
      </button>

      <div className="flex-1 min-w-0 flex items-center justify-center gap-2.5 h-12 bg-red-50/90 border border-red-200 rounded-full px-4 select-none overflow-hidden animate-tab-fade">
        <span className="w-2.5 h-2.5 rounded-full bg-red-600 animate-pulse shrink-0" />
        <span className="font-mono tabular-nums text-[15px] font-semibold text-red-700">
          {formatVoiceDuration(recordingSec)}
        </span>
        <Lock className="w-3.5 h-3.5 text-red-400 shrink-0" aria-hidden="true" />
      </div>

      <button
        type="button"
        onClick={onSend}
        aria-label="Send voice note"
        title="Send voice note"
        className={`w-12 h-12 rounded-full text-white flex items-center justify-center shrink-0 transition-all duration-150 active:scale-95 cursor-pointer shadow-xs animate-pop-up ${
          sendTone === 'orange'
            ? 'bg-orange-600 hover:bg-orange-700 active:bg-orange-800'
            : 'bg-slate-900 hover:bg-slate-800 active:bg-slate-950'
        }`}
      >
        <Send className="w-[22px] h-[22px]" />
      </button>
    </>
  );
}
