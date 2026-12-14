import { useEffect, useRef, useState } from 'react';
import { Camera, FileText, Image as ImageIcon, Paperclip } from 'lucide-react';
import { useAnimatedMount } from '../hooks/useAnimatedMount';

interface AttachPopupMenuProps {
  disabled?: boolean;
  onSelectCamera: () => void;
  onSelectGallery: () => void;
  onSelectDocument: () => void;
  variant?: 'pill' | 'standalone';
}

/**
 * Unified WhatsApp-style Attach button with spring-animated floating popup menu
 * above the composer offering Camera, Gallery, and Files / Documents actions.
 */
export function AttachPopupMenu({
  disabled = false,
  onSelectCamera,
  onSelectGallery,
  onSelectDocument,
  variant = 'pill',
}: AttachPopupMenuProps) {
  const [open, setOpen] = useState(false);
  const { mounted, closing } = useAnimatedMount(open, 155);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (e: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };

    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  useEffect(() => {
    if (disabled && open) {
      setOpen(false);
    }
  }, [disabled, open]);

  const handleAction = (cb: () => void) => {
    setOpen(false);
    cb();
  };

  return (
    <div ref={containerRef} className="relative shrink-0">
      <button
        type="button"
        disabled={disabled}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label="Attach photo, camera, or files and documents"
        title="Attach"
        onClick={() => setOpen((v) => !v)}
        className={`w-11 h-11 rounded-full flex items-center justify-center shrink-0 transition-all duration-150 active:scale-95 cursor-pointer disabled:opacity-40 ${
          variant === 'standalone'
            ? open
              ? 'bg-slate-900 text-white'
              : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
            : open
              ? 'bg-slate-900 text-white'
              : 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/70'
        }`}
      >
        <Paperclip
          className={`w-[22px] h-[22px] transition-transform duration-200 ${
            open ? 'rotate-45' : ''
          }`}
        />
      </button>

      {mounted && (
        <div
          role="menu"
          aria-label="Attach options"
          className={`absolute left-0 bottom-full mb-2.5 w-56 bg-white border border-slate-200/90 rounded-2xl shadow-xl p-1.5 z-40 origin-bottom-left ${
            closing ? 'animate-attach-out' : 'animate-attach-in'
          }`}
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => handleAction(onSelectCamera)}
            className={`w-full min-h-[44px] px-2.5 py-2 rounded-xl hover:bg-slate-50 active:bg-slate-100 flex items-center gap-3 text-left transition-all duration-150 active:scale-[0.97] cursor-pointer ${
              closing ? '' : 'animate-attach-item-1'
            }`}
          >
            <span className="w-9 h-9 rounded-full bg-rose-50 text-rose-600 flex items-center justify-center shrink-0">
              <Camera className="w-[18px] h-[18px]" />
            </span>
            <span className="text-sm font-semibold text-slate-800">Camera</span>
          </button>

          <button
            type="button"
            role="menuitem"
            onClick={() => handleAction(onSelectGallery)}
            className={`w-full min-h-[44px] px-2.5 py-2 rounded-xl hover:bg-slate-50 active:bg-slate-100 flex items-center gap-3 text-left transition-all duration-150 active:scale-[0.97] cursor-pointer ${
              closing ? '' : 'animate-attach-item-2'
            }`}
          >
            <span className="w-9 h-9 rounded-full bg-violet-50 text-violet-600 flex items-center justify-center shrink-0">
              <ImageIcon className="w-[18px] h-[18px]" />
            </span>
            <span className="text-sm font-semibold text-slate-800">Gallery</span>
          </button>

          <button
            type="button"
            role="menuitem"
            onClick={() => handleAction(onSelectDocument)}
            className={`w-full min-h-[44px] px-2.5 py-2 rounded-xl hover:bg-slate-50 active:bg-slate-100 flex items-center gap-3 text-left transition-all duration-150 active:scale-[0.97] cursor-pointer ${
              closing ? '' : 'animate-attach-item-3'
            }`}
          >
            <span className="w-9 h-9 rounded-full bg-sky-50 text-sky-600 flex items-center justify-center shrink-0">
              <FileText className="w-[18px] h-[18px]" />
            </span>
            <span className="text-sm font-semibold text-slate-800 whitespace-nowrap">
              Files / Documents
            </span>
          </button>
        </div>
      )}
    </div>
  );
}
