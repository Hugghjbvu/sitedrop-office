import { ArrowLeft, Upload } from 'lucide-react';
import type { AppView } from '../types';
import { PWAInstallButton } from './PWAInstallButton';

interface TopBarProps {
  isDesktop: boolean;
  activeView: AppView;
  onSelectView: (view: AppView) => void;
}

export function TopBar({
  isDesktop,
  activeView,
  onSelectView,
}: TopBarProps) {
  return (
    <header className="sticky top-0 z-30 w-full bg-white border-b border-slate-200">
      <div
        className={`mx-auto px-4 sm:px-6 flex items-center justify-between gap-4 ${
          isDesktop ? 'max-w-7xl h-13' : 'max-w-lg h-12'
        }`}
      >
        <div className="inline-flex items-center gap-2 shrink-0">
          <img
            src="./icon.svg"
            alt=""
            aria-hidden="true"
            className="w-6 h-6 shrink-0"
          />
          <span className="font-display text-base font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
            SiteDrop
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <PWAInstallButton />
          {isDesktop &&
            (activeView === 'inbox' ? (
              <button
                type="button"
                onClick={() => onSelectView('upload')}
                className="px-3.5 py-1.5 min-h-[36px] text-xs font-semibold text-white bg-amber-600 hover:bg-amber-700 rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-600"
              >
                <Upload className="w-3.5 h-3.5 shrink-0" />
                <span>Upload</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onSelectView('inbox')}
                className="px-3.5 py-1.5 min-h-[36px] text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900"
              >
                <ArrowLeft className="w-3.5 h-3.5 shrink-0" />
                <span>Inbox</span>
              </button>
            ))}
        </div>
      </div>
    </header>
  );
}
