import type { AppView } from '../types';

interface TopBarProps {
  activeView: AppView;
  pendingCount: number;
  onSelectView: (view: AppView) => void;
}

export function TopBar({
  activeView,
  pendingCount,
  onSelectView,
}: TopBarProps) {
  return (
    <header className="sticky top-0 z-30 w-full bg-white/95 backdrop-blur-sm border-b border-slate-200">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-4 sm:gap-8">
        {/* Zone 1: Brand wordmark (single text element) */}
        <button
          type="button"
          onClick={() => onSelectView('inbox')}
          className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-600 rounded"
        >
          SiteDrop
        </button>

        {/* Zone 2: Clean single-line text navigation links */}
        <nav aria-label="Primary views" className="flex items-center gap-5 sm:gap-8 h-full">
          <button
            type="button"
            onClick={() => onSelectView('upload')}
            className={`relative h-full inline-flex items-center text-sm font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-600 ${
              activeView === 'upload'
                ? 'text-slate-900'
                : 'text-slate-500 hover:text-slate-900'
            }`}
          >
            <span>Staff Upload</span>
            {activeView === 'upload' && (
              <span
                aria-hidden="true"
                className="absolute bottom-0 left-0 right-0 h-0.5 bg-amber-600"
              />
            )}
          </button>

          <button
            type="button"
            onClick={() => onSelectView('inbox')}
            className={`relative h-full inline-flex items-center gap-1.5 text-sm font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-600 ${
              activeView === 'inbox'
                ? 'text-slate-900'
                : 'text-slate-500 hover:text-slate-900'
            }`}
          >
            <span>Office PC Inbox</span>
            {pendingCount > 0 && (
              <span className="font-mono text-xs font-semibold tabular-nums text-amber-700">
                ({pendingCount})
              </span>
            )}
            {activeView === 'inbox' && (
              <span
                aria-hidden="true"
                className="absolute bottom-0 left-0 right-0 h-0.5 bg-amber-600"
              />
            )}
          </button>
        </nav>

        {/* Zone 3: Single contextual view action */}
        <div className="flex items-center shrink-0">
          {activeView === 'inbox' ? (
            <button
              type="button"
              onClick={() => onSelectView('upload')}
              className="px-3.5 py-2 min-h-[40px] text-xs sm:text-sm font-semibold text-white bg-amber-600 hover:bg-amber-700 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-600"
            >
              Upload File
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onSelectView('inbox')}
              className="px-3.5 py-2 min-h-[40px] text-xs sm:text-sm font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900"
            >
              Open Inbox
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
