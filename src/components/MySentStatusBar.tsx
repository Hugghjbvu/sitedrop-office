import { useState } from 'react';
import { CheckCircle2, ChevronDown, ChevronUp, Clock, MessageSquare } from 'lucide-react';
import { formatRelativeTime } from '../lib/validation';
import type { SentReceipt } from '../types';

interface MySentStatusBarProps {
  receipts: SentReceipt[];
}

export function MySentStatusBar({ receipts }: MySentStatusBarProps) {
  const [expanded, setExpanded] = useState(false);

  if (receipts.length === 0) return null;

  const replyCount = receipts.filter((r) => r.pcReply.trim().length > 0).length;
  const doneCount = receipts.filter((r) => r.status === 'done').length;

  return (
    <div className="mt-3 bg-white border border-slate-200 rounded-xl overflow-hidden">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-slate-50 transition-colors cursor-pointer"
      >
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-xs font-semibold text-slate-800 whitespace-nowrap">
            My Sent Status ({receipts.length})
          </span>
          {doneCount > 0 && (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-50 border border-emerald-200 text-emerald-700 whitespace-nowrap">
              {doneCount} Done
            </span>
          )}
          {replyCount > 0 && (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-amber-50 border border-amber-200 text-amber-800 whitespace-nowrap">
              <MessageSquare className="w-2.5 h-2.5 shrink-0" />
              <span>{replyCount} Reply</span>
            </span>
          )}
        </div>
        {expanded ? (
          <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
        ) : (
          <ChevronUp className="w-4 h-4 text-slate-400 shrink-0" />
        )}
      </button>

      {expanded && (
        <div className="border-t border-slate-100 divide-y divide-slate-100">
          {receipts.map((item) => {
            const isDone = item.status === 'done';
            const time = formatRelativeTime(item.createdAt ? item.createdAt.toDate() : null);

            return (
              <div key={item.id} className="px-3.5 py-2.5 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-semibold text-slate-900 truncate flex-1">
                    {item.fileName}
                  </p>
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold border whitespace-nowrap shrink-0 ${
                      isDone
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                        : 'bg-amber-50 border-amber-200 text-amber-800'
                    }`}
                  >
                    {isDone ? (
                      <>
                        <CheckCircle2 className="w-3 h-3 shrink-0" />
                        <span>Done</span>
                      </>
                    ) : (
                      <>
                        <Clock className="w-3 h-3 shrink-0" />
                        <span>Pending</span>
                      </>
                    )}
                  </span>
                </div>

                <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
                  <span>
                    To: {item.targetPc} · {item.taskTag}
                  </span>
                  <span className="font-mono tabular-nums">{time.relative}</span>
                </div>

                {item.pcReply && (
                  <div className="mt-1 px-2.5 py-1.5 rounded-lg bg-sky-50 border border-sky-200/80 text-xs text-sky-900 flex items-center gap-1.5">
                    <MessageSquare className="w-3 h-3 text-sky-600 shrink-0" />
                    <span className="font-medium break-words">Office: {item.pcReply}</span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
