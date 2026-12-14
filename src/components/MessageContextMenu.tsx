import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { CheckSquare, Forward, Trash2 } from 'lucide-react';

export interface MessageContextMenuAnchor {
  x: number;
  y: number;
}

interface MessageContextMenuProps {
  anchor: MessageContextMenuAnchor | null;
  onClose: () => void;
  onForward: () => void;
  onSelectMultiple?: () => void;
  onDelete?: () => void;
  deleteLabel?: string;
}

/**
 * Lightweight viewport-clamped context menu for message actions
 * (Desktop right-click, Desktop three-dot menu, and Mobile long-press).
 */
export function MessageContextMenu({
  anchor,
  onClose,
  onForward,
  onSelectMultiple,
  onDelete,
  deleteLabel = 'Delete',
}: MessageContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [coords, setCoords] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (!anchor) {
      setCoords(null);
      return;
    }
    const pad = 10;
    const menuEl = menuRef.current;
    const width = menuEl?.offsetWidth || 184;
    const height = menuEl?.offsetHeight || 132;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1024;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 768;

    let left = anchor.x;
    let top = anchor.y;
    if (left + width + pad > vw) {
      left = Math.max(pad, vw - width - pad);
    }
    if (top + height + pad > vh) {
      top = Math.max(pad, anchor.y - height);
    }
    if (left < pad) left = pad;
    if (top < pad) top = pad;
    setCoords({ left, top });
  }, [anchor]);

  useEffect(() => {
    if (!anchor) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    const handleScrollOrResize = () => onClose();

    window.addEventListener('pointerdown', handlePointerDown, true);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleScrollOrResize);
    window.addEventListener('scroll', handleScrollOrResize, true);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown, true);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', handleScrollOrResize);
      window.removeEventListener('scroll', handleScrollOrResize, true);
    };
  }, [anchor, onClose]);

  if (!anchor) return null;

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label="Message actions"
      style={{
        position: 'fixed',
        left: coords ? coords.left : anchor.x,
        top: coords ? coords.top : anchor.y,
        visibility: coords ? 'visible' : 'hidden',
      }}
      onContextMenu={(e) => e.preventDefault()}
      className="z-[90] w-48 bg-white border border-slate-200 rounded-xl shadow-xl p-1.5 space-y-0.5 select-none"
    >
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onClose();
          onForward();
        }}
        className="w-full px-3 py-2 rounded-lg text-left text-xs font-semibold text-slate-800 hover:bg-orange-50 hover:text-orange-700 flex items-center gap-2.5 transition-colors cursor-pointer"
      >
        <Forward className="w-3.5 h-3.5 text-orange-600 shrink-0" />
        <span>Forward</span>
      </button>

      {onSelectMultiple && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onClose();
            onSelectMultiple();
          }}
          className="w-full px-3 py-2 rounded-lg text-left text-xs font-semibold text-slate-700 hover:bg-slate-100 flex items-center gap-2.5 transition-colors cursor-pointer"
        >
          <CheckSquare className="w-3.5 h-3.5 text-slate-500 shrink-0" />
          <span>Select messages</span>
        </button>
      )}

      {onDelete && (
        <>
          <div className="my-1 border-t border-slate-100" />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onClose();
              onDelete();
            }}
            className="w-full px-3 py-2 rounded-lg text-left text-xs font-semibold text-red-600 hover:bg-red-50 flex items-center gap-2.5 transition-colors cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5 shrink-0" />
            <span>{deleteLabel}</span>
          </button>
        </>
      )}
    </div>
  );
}
