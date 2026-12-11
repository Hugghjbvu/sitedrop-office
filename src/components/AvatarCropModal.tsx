import { useCallback, useEffect, useRef, useState, type PointerEvent, type WheelEvent } from 'react';
import { Loader2, X, ZoomIn, ZoomOut } from 'lucide-react';
import { useAnimatedValue } from '../hooks/useAnimatedMount';
import { sanitizeSenderAvatar } from '../lib/validation';
import { BLUEPRINT_LIMITS } from '../types';

interface AvatarCropModalProps {
  open: boolean;
  imageSrc: string | null;
  onCancel: () => void;
  onSave: (croppedDataUrl: string) => void;
}

const VIEWPORT_SIZE = 300;
const CROP_DIAMETER = 248;
const EXPORT_SIZE = 400;
const MIN_ZOOM = 1;
const MAX_ZOOM = 3;

function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

export function AvatarCropModal({
  open,
  imageSrc,
  onCancel,
  onSave,
}: AvatarCropModalProps) {
  const { renderedValue: activeSrc, closing } = useAnimatedValue(
    open && imageSrc ? imageSrc : null,
    180
  );
  const [imgEl, setImgEl] = useState<HTMLImageElement | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [saving, setSaving] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const draggingRef = useRef(false);
  const dragPointerIdRef = useRef<number | null>(null);
  const dragLastRef = useRef({ x: 0, y: 0 });

  // Load selected image whenever modal opens with a new imageSrc
  useEffect(() => {
    if (!open || !imageSrc) {
      setImgEl(null);
      setLoadError(null);
      setZoom(1);
      setOffset({ x: 0, y: 0 });
      return;
    }

    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    setZoom(1);
    setOffset({ x: 0, y: 0 });

    const img = new Image();
    img.onload = () => {
      if (cancelled) return;
      setImgEl(img);
      setLoading(false);
    };
    img.onerror = () => {
      if (cancelled) return;
      setImgEl(null);
      setLoadError('Could not load that photo. Please try a JPG, PNG, or WebP image.');
      setLoading(false);
    };
    img.src = imageSrc;

    return () => {
      cancelled = true;
    };
  }, [open, imageSrc]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) onCancel();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, saving, onCancel]);

  const computeMetrics = useCallback(
    (targetZoom: number) => {
      if (!imgEl) {
        return { drawW: 0, drawH: 0, maxOffsetX: 0, maxOffsetY: 0 };
      }
      const natW = imgEl.naturalWidth || imgEl.width || 1;
      const natH = imgEl.naturalHeight || imgEl.height || 1;
      const baseScale = Math.max(CROP_DIAMETER / natW, CROP_DIAMETER / natH);
      const effectiveScale = baseScale * targetZoom;
      const drawW = natW * effectiveScale;
      const drawH = natH * effectiveScale;
      const maxOffsetX = Math.max(0, (drawW - CROP_DIAMETER) / 2);
      const maxOffsetY = Math.max(0, (drawH - CROP_DIAMETER) / 2);
      return { drawW, drawH, maxOffsetX, maxOffsetY };
    },
    [imgEl]
  );

  // Redraw high-DPI live circular crop preview whenever image, zoom, or pan offset changes
  useEffect(() => {
    if (!open || !imgEl || !canvasRef.current) return;
    const canvas = canvasRef.current;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const backing = Math.round(VIEWPORT_SIZE * dpr);

    if (canvas.width !== backing || canvas.height !== backing) {
      canvas.width = backing;
      canvas.height = backing;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const { drawW, drawH, maxOffsetX, maxOffsetY } = computeMetrics(zoom);
    const cx = VIEWPORT_SIZE / 2;
    const cy = VIEWPORT_SIZE / 2;
    const ox = clamp(offset.x, -maxOffsetX, maxOffsetX);
    const oy = clamp(offset.y, -maxOffsetY, maxOffsetY);

    ctx.save();
    ctx.scale(dpr, dpr);

    // Dark backdrop behind image
    ctx.fillStyle = '#020617';
    ctx.fillRect(0, 0, VIEWPORT_SIZE, VIEWPORT_SIZE);

    // High-quality image render
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(imgEl, cx + ox - drawW / 2, cy + oy - drawH / 2, drawW, drawH);

    // Dark circular mask cutout (WhatsApp style)
    ctx.beginPath();
    ctx.rect(0, 0, VIEWPORT_SIZE, VIEWPORT_SIZE);
    ctx.arc(cx, cy, CROP_DIAMETER / 2, 0, Math.PI * 2, true);
    ctx.fillStyle = 'rgba(2, 6, 23, 0.68)';
    ctx.fill('evenodd');

    // Crisp circular crop ring
    ctx.beginPath();
    ctx.arc(cx, cy, CROP_DIAMETER / 2, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.restore();
  }, [open, imgEl, zoom, offset, computeMetrics]);

  if (!activeSrc) return null;

  const handleZoomChange = (nextZoomRaw: number) => {
    const nextZoom = clamp(nextZoomRaw, MIN_ZOOM, MAX_ZOOM);
    const { maxOffsetX, maxOffsetY } = computeMetrics(nextZoom);
    setZoom(nextZoom);
    setOffset((prev) => ({
      x: clamp(prev.x, -maxOffsetX, maxOffsetX),
      y: clamp(prev.y, -maxOffsetY, maxOffsetY),
    }));
  };

  const handlePointerDown = (e: PointerEvent<HTMLCanvasElement>) => {
    if (!imgEl || saving) return;
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore if pointer capture is unavailable
    }
    draggingRef.current = true;
    dragPointerIdRef.current = e.pointerId;
    dragLastRef.current = { x: e.clientX, y: e.clientY };
  };

  const handlePointerMove = (e: PointerEvent<HTMLCanvasElement>) => {
    if (!draggingRef.current || !imgEl) return;
    if (dragPointerIdRef.current !== null && dragPointerIdRef.current !== e.pointerId) return;

    const dx = e.clientX - dragLastRef.current.x;
    const dy = e.clientY - dragLastRef.current.y;
    dragLastRef.current = { x: e.clientX, y: e.clientY };

    const { maxOffsetX, maxOffsetY } = computeMetrics(zoom);
    setOffset((prev) => ({
      x: clamp(prev.x + dx, -maxOffsetX, maxOffsetX),
      y: clamp(prev.y + dy, -maxOffsetY, maxOffsetY),
    }));
  };

  const handlePointerEnd = (e: PointerEvent<HTMLCanvasElement>) => {
    if (!draggingRef.current) return;
    if (dragPointerIdRef.current !== null && dragPointerIdRef.current !== e.pointerId) return;
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore release errors
    }
    draggingRef.current = false;
    dragPointerIdRef.current = null;
  };

  const handleWheel = (e: WheelEvent<HTMLCanvasElement>) => {
    if (!imgEl || saving) return;
    const step = e.deltaY < 0 ? 0.12 : -0.12;
    handleZoomChange(zoom + step);
  };

  const handleSave = () => {
    if (!imgEl || saving) return;
    setSaving(true);
    try {
      const { drawW, drawH, maxOffsetX, maxOffsetY } = computeMetrics(zoom);
      const ox = clamp(offset.x, -maxOffsetX, maxOffsetX);
      const oy = clamp(offset.y, -maxOffsetY, maxOffsetY);

      const outCanvas = document.createElement('canvas');
      outCanvas.width = EXPORT_SIZE;
      outCanvas.height = EXPORT_SIZE;
      const outCtx = outCanvas.getContext('2d');
      if (!outCtx) throw new Error('Canvas unavailable.');

      const ratio = EXPORT_SIZE / CROP_DIAMETER;
      const outW = drawW * ratio;
      const outH = drawH * ratio;
      const outCx = EXPORT_SIZE / 2 + ox * ratio;
      const outCy = EXPORT_SIZE / 2 + oy * ratio;

      outCtx.fillStyle = '#ffffff';
      outCtx.fillRect(0, 0, EXPORT_SIZE, EXPORT_SIZE);
      outCtx.imageSmoothingEnabled = true;
      outCtx.imageSmoothingQuality = 'high';
      outCtx.drawImage(imgEl, outCx - outW / 2, outCy - outH / 2, outW, outH);

      // Export crisp 400x400 JPEG at 0.92 quality (graceful fallback only if extremely noisy)
      let dataUrl = outCanvas.toDataURL('image/jpeg', 0.92);
      if (dataUrl.length > BLUEPRINT_LIMITS.SENDER_AVATAR_MAX_LENGTH) {
        dataUrl = outCanvas.toDataURL('image/jpeg', 0.85);
      }
      if (dataUrl.length > BLUEPRINT_LIMITS.SENDER_AVATAR_MAX_LENGTH) {
        dataUrl = outCanvas.toDataURL('image/jpeg', 0.78);
      }

      const clean = sanitizeSenderAvatar(dataUrl);
      if (!clean) {
        setLoadError('Could not save cropped photo. Please try a different image.');
        return;
      }
      onSave(clean);
    } catch {
      setLoadError('Could not process this photo. Please try another image.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="sitedrop-crop-photo-title"
      className={`fixed inset-0 z-[60] bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4 ${
        closing ? 'animate-backdrop-out' : 'animate-backdrop-in'
      }`}
      onClick={(e) => {
        if (e.target === e.currentTarget && !saving && !closing) onCancel();
      }}
    >
      <div
        className={`w-full max-w-[360px] bg-slate-900 text-white border border-white/10 rounded-2xl shadow-2xl overflow-hidden flex flex-col ${
          closing ? 'animate-modal-out' : 'animate-modal-in'
        }`}
      >
        {/* Header */}
        <div className="px-4 py-3.5 border-b border-white/10 flex items-center justify-between gap-2">
          <h2
            id="sitedrop-crop-photo-title"
            className="font-display text-[15px] font-bold text-white"
          >
            Crop Photo
          </h2>
          <button
            type="button"
            disabled={saving}
            onClick={onCancel}
            aria-label="Cancel crop"
            className="w-8 h-8 rounded-full text-slate-400 hover:text-white hover:bg-white/10 flex items-center justify-center transition-all duration-150 active:scale-95 cursor-pointer disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Circular Crop Canvas */}
        <div className="px-5 pt-5 pb-3 flex flex-col items-center">
          <div className="relative w-[300px] h-[300px] rounded-2xl overflow-hidden bg-slate-950 border border-white/10 flex items-center justify-center">
            {loading ? (
              <Loader2 className="w-6 h-6 animate-spin text-orange-500" />
            ) : loadError ? (
              <p className="px-6 text-center text-xs text-red-300 leading-relaxed">{loadError}</p>
            ) : (
              <canvas
                ref={canvasRef}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerEnd}
                onPointerCancel={handlePointerEnd}
                onWheel={handleWheel}
                aria-label="Drag to reposition profile photo"
                className="w-[300px] h-[300px] touch-none select-none cursor-grab active:cursor-grabbing block"
              />
            )}
          </div>
          <p className="text-[11px] text-slate-400 mt-2.5 select-none">
            Drag to reposition · Pinch or slide to zoom
          </p>
        </div>

        {/* Zoom Slider */}
        <div className="px-5 pb-4 flex items-center gap-3">
          <button
            type="button"
            disabled={!imgEl || saving || zoom <= MIN_ZOOM}
            onClick={() => handleZoomChange(zoom - 0.2)}
            aria-label="Zoom out"
            className="w-8 h-8 rounded-full text-slate-300 hover:text-white hover:bg-white/10 flex items-center justify-center shrink-0 transition-all duration-150 active:scale-95 cursor-pointer disabled:opacity-30"
          >
            <ZoomOut className="w-4 h-4" />
          </button>

          <input
            type="range"
            min={MIN_ZOOM}
            max={MAX_ZOOM}
            step={0.01}
            value={zoom}
            disabled={!imgEl || saving}
            onChange={(e) => handleZoomChange(parseFloat(e.target.value))}
            aria-label="Zoom photo"
            className="flex-1 accent-orange-500 h-1.5 rounded-full cursor-pointer disabled:opacity-40"
          />

          <button
            type="button"
            disabled={!imgEl || saving || zoom >= MAX_ZOOM}
            onClick={() => handleZoomChange(zoom + 0.2)}
            aria-label="Zoom in"
            className="w-8 h-8 rounded-full text-slate-300 hover:text-white hover:bg-white/10 flex items-center justify-center shrink-0 transition-all duration-150 active:scale-95 cursor-pointer disabled:opacity-30"
          >
            <ZoomIn className="w-4 h-4" />
          </button>
        </div>

        {/* Footer Actions */}
        <div className="px-4 py-3.5 border-t border-white/10 bg-slate-950/50 flex items-center justify-end gap-2.5">
          <button
            type="button"
            disabled={saving}
            onClick={onCancel}
            className="h-10 px-4 rounded-xl bg-white/10 hover:bg-white/15 text-slate-200 text-xs font-semibold transition-all duration-150 active:scale-95 cursor-pointer disabled:opacity-40"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!imgEl || saving}
            onClick={handleSave}
            className="h-10 px-5 rounded-xl bg-orange-600 hover:bg-orange-500 disabled:bg-slate-700 disabled:text-slate-400 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-all duration-150 active:scale-95 cursor-pointer disabled:cursor-not-allowed shadow-xs"
          >
            {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            <span>Save Photo</span>
          </button>
        </div>
      </div>
    </div>
  );
}
