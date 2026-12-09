import {
  ArrowLeft,
  Bell,
  BellOff,
  FolderCheck,
  FolderDown,
  Inbox,
  Monitor,
  Smartphone,
  Upload,
} from 'lucide-react';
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
  alertsEnabled: boolean;
  onToggleAlerts: () => void;
  onOpenSendToMobile: () => void;
  officeReturnUnreadCount: number;
  onOpenFromOffice: () => void;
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
  alertsEnabled,
  onToggleAlerts,
  onOpenSendToMobile,
  officeReturnUnreadCount,
  onOpenFromOffice,
  onSelectView,
}: TopBarProps) {
  return (
    <header className="sticky top-0 z-30 w-full bg-white border-b border-slate-200">
      <div
        className={`mx-auto px-4 sm:px-6 flex items-center justify-between gap-3 ${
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
          {!isDesktop && (
            <button
              type="button"
              onClick={onOpenFromOffice}
              className={`px-2.5 py-1 min-h-[34px] text-xs font-semibold rounded-full border transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer ${
                officeReturnUnreadCount > 0
                  ? 'bg-amber-50 border-amber-300 text-amber-900 hover:bg-amber-100/80'
                  : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
              }`}
            >
              <Inbox className="w-3.5 h-3.5 text-amber-600 shrink-0" />
              <span>From Office</span>
              {officeReturnUnreadCount > 0 && (
                <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-red-600 text-white text-[10px] font-bold leading-none inline-flex items-center justify-center font-mono tabular-nums">
                  {officeReturnUnreadCount > 9 ? '9+' : officeReturnUnreadCount}
                </span>
              )}
            </button>
          )}

          {isDesktop && activeView === 'inbox' && (
            <>
              <button
                type="button"
                onClick={onToggleAlerts}
                aria-pressed={alertsEnabled}
                aria-label={
                  alertsEnabled
                    ? 'Mute sound and desktop alerts'
                    : 'Enable sound and desktop alerts'
                }
                title={
                  alertsEnabled
                    ? 'Sound & Desktop Alerts: ON (click to mute)'
                    : 'Sound & Desktop Alerts: OFF (click to enable)'
                }
                className={`min-h-[36px] min-w-[36px] px-2 py-1.5 rounded-lg border transition-colors inline-flex items-center justify-center shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-600 ${
                  alertsEnabled
                    ? 'bg-amber-50 border-amber-300 text-amber-700 hover:bg-amber-100/80'
                    : 'bg-white border-slate-200 text-slate-400 hover:bg-slate-50 hover:text-slate-700'
                }`}
              >
                {alertsEnabled ? (
                  <Bell className="w-4 h-4 shrink-0" />
                ) : (
                  <BellOff className="w-4 h-4 shrink-0" />
                )}
              </button>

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

              <button
                type="button"
                onClick={onOpenSendToMobile}
                className="px-3 py-1.5 min-h-[36px] text-xs font-semibold rounded-lg border border-slate-200 bg-white text-slate-800 hover:bg-slate-50 hover:border-slate-300 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-600"
              >
                <Smartphone className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                <span>Send to Mobile</span>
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
