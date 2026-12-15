import { memo, useEffect, useRef, useState } from 'react';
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
 * Clean Attach trigger with compact floating menu above the composer
 * offering Camera, Gallery, and Document actions.
 */
export const AttachPopupMenu = memo(function AttachPopupMenu({
  disabled = false,
  onSelectCamera,
  onSelectGallery,
  onSelectDocument,
  variant = 'pill',
}: AttachPopupMenuProps) {
  const [open, setOpen] = useState(false);
  const { mounted, closing } = useAnimatedMount(open, 140);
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
        aria-label="Attach photo, camera, or document"
        title="Attach"
        onClick={() => setOpen((v) => !v)}
        className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 transition-colors duration-150 active:scale-95 cursor-pointer disabled:opacity-40 ${
          variant === 'standalone'
            ? open
              ? 'bg-[#0F172A] text-white'
              : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
            : open
              ? 'bg-[#0F172A] text-white'
              : 'text-slate-500 hover:text-[#0F172A] hover:bg-slate-100'
        }`}
      >
        <Paperclip
          className={`w-5 h-5 transition-transform duration-150 ${
            open ? 'rotate-45' : ''
          }`}
        />
      </button>

      {mounted && (
        <div
          role="menu"
          aria-label="Attach options"
          className={`absolute left-0 bottom-full mb-2 w-48 bg-white border border-slate-200 rounded-2xl shadow-lg p-1.5 z-40 origin-bottom-left ${
            closing ? 'animate-attach-out' : 'animate-attach-in'
          }`}
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => handleAction(onSelectCamera)}
            className="w-full min-h-[44px] px-2.5 py-2 rounded-xl hover:bg-slate-50 active:bg-slate-100 flex items-center gap-3 text-left transition-colors duration-150 cursor-pointer"
          >
            <span className="w-8 h-8 rounded-lg bg-slate-100 text-[#0F172A] flex items-center justify-center shrink-0">
              <Camera className="w-4 h-4" />
            </span>
            <span className="text-sm font-medium text-[#0F172A]">Camera</span>
          </button>

          <button
            type="button"
            role="menuitem"
            onClick={() => handleAction(onSelectGallery)}
            className="w-full min-h-[44px] px-2.5 py-2 rounded-xl hover:bg-slate-50 active:bg-slate-100 flex items-center gap-3 text-left transition-colors duration-150 cursor-pointer"
          >
            <span className="w-8 h-8 rounded-lg bg-slate-100 text-[#0F172A] flex items-center justify-center shrink-0">
              <ImageIcon className="w-4 h-4" />
            </span>
            <span className="text-sm font-medium text-[#0F172A]">Gallery</span>
          </button>

          <button
            type="button"
            role="menuitem"
            onClick={() => handleAction(onSelectDocument)}
            className="w-full min-h-[44px] px-2.5 py-2 rounded-xl hover:bg-slate-50 active:bg-slate-100 flex items-center gap-3 text-left transition-colors duration-150 cursor-pointer"
          >
            <span className="w-8 h-8 rounded-lg bg-slate-100 text-[#0F172A] flex items-center justify-center shrink-0">
              <FileText className="w-4 h-4" />
            </span>
            <span className="text-sm font-medium text-[#0F172A] whitespace-nowrap">
              Document
            </span>
          </button>
        </div>
      )}
    </div>
  );
});
