import { ArrowLeft, FolderCheck, FolderDown, Monitor, Upload } from 'lucide-react';
import { TARGET_PCS, type AppView, type TargetPc } from '../types';
import { PWAInstallButton } from './PWAInstallButton';

interface TopBarProps {
  isDesktop: boolean;
  activeView: AppView;
  receivingPc: TargetPc;
  onSelectReceivingPc: (pc: TargetPc) => void;
  autoSaveActive: boolean;
  autoSaveFolderName: string | null;
  onToggleAutoSave: () => void;
  onSelectView: (view: AppView) => void;
}

export function TopBar({
  isDesktop,
  activeView,
  receivingPc,
  onSelectReceivingPc,
  autoSaveActive,
  autoSaveFolderName,
  onToggleAutoSave,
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
          {isDesktop && activeView === 'inbox' && (
            <>
              <button
                type="button"
                onClick={onToggleAutoSave}
                title={
                  autoSaveActive
                    ? `Auto-saving new files to ${autoSaveFolderName ? `${autoSaveFolderName}/SiteDrop` : 'SiteDrop'} (click to turn off)`
                    : 'Pick a PC folder (e.g. Downloads) to auto-save incoming files'
                }
                className={`px-3 py-1.5 min-h-[36px] text-xs font-semibold rounded-lg border transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-600 ${
                  autoSaveActive
                    ? 'bg-emerald-50 border-emerald-300 text-emerald-800 hover:bg-emerald-100/80'
                    : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                {autoSaveActive ? (
                  <>
                    <FolderCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                    <span>Auto-Save: ON</span>
                  </>
                ) : (
                  <>
                    <FolderDown className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                    <span>Auto-Save Folder</span>
                  </>
                )}
              </button>

              <label className="inline-flex items-center gap-1.5 min-h-[36px] pl-2.5 pr-2 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-500 shrink-0 focus-within:border-amber-600 focus-within:ring-2 focus-within:ring-amber-600/15">
                <Monitor className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                <span className="font-medium whitespace-nowrap">Receiving PC</span>
                <select
                  value={receivingPc}
                  onChange={(e) => onSelectReceivingPc(e.target.value as TargetPc)}
                  aria-label="Receiving PC"
                  className="bg-transparent text-xs font-semibold text-slate-900 focus:outline-none cursor-pointer pr-1"
                >
                  {TARGET_PCS.map((pc) => (
                    <option key={pc} value={pc}>
                      {pc}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}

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
