import { memo, useEffect, useRef, useState } from 'react';
import { Image as ImageIcon } from 'lucide-react';
import { downloadOfficeReturnBlob, downloadTransferBlob } from '../lib/officeStore';
import type { FileTransfer, OfficeReturn } from '../types';

const thumbCache = new Map<string, string>();
const inFlight = new Map<string, Promise<string | null>>();

function loadCachedUrl(key: string, fetcher: () => Promise<Blob>): Promise<string | null> {
  const existing = thumbCache.get(key);
  if (existing) return Promise.resolve(existing);

  const running = inFlight.get(key);
  if (running) return running;

  const task = fetcher()
    .then((blob) => {
      const url = URL.createObjectURL(blob);
      thumbCache.set(key, url);
      return url;
    })
    .catch(() => null)
    .finally(() => {
      inFlight.delete(key);
    });

  inFlight.set(key, task);
  return task;
}

interface TransferImageThumbProps {
  transfer?: FileTransfer;
  officeReturn?: OfficeReturn;
  onClick?: () => void;
}

const LARGE_MEDIA_SKIP_PRELOAD_BYTES = 20 * 1024 * 1024; // 20 MB

export const TransferImageThumb = memo(function TransferImageThumb({
  transfer,
  officeReturn,
  onClick,
}: TransferImageThumbProps) {
  const isLanDirect = Boolean(transfer?.isLanDirect || transfer?.savedPath);
  const fileSize = transfer?.fileSize ?? officeReturn?.fileSize ?? 0;
  const skipPreloadLargeFile = fileSize > LARGE_MEDIA_SKIP_PRELOAD_BYTES;
  const directUrl = transfer?.fileUrl || officeReturn?.fileUrl || null;
  const itemKey = transfer ? `t_${transfer.id}` : officeReturn ? `r_${officeReturn.id}` : '';
  const fileName = transfer?.fileName ?? officeReturn?.fileName ?? 'Image';

  const containerRef = useRef<HTMLDivElement | null>(null);
  const [inView, setInView] = useState<boolean>(
    () => typeof IntersectionObserver === 'undefined' || Boolean(directUrl) || Boolean(itemKey && thumbCache.has(itemKey))
  );
  const [url, setUrl] = useState<string | null>(() =>
    skipPreloadLargeFile
      ? null
      : directUrl ?? (itemKey ? thumbCache.get(itemKey) ?? null : null)
  );
  const [failed, setFailed] = useState(false);

  // Lazy-observe private blob thumbnails so large histories never fetch dozens of images at once
  useEffect(() => {
    if (inView || skipPreloadLargeFile || isLanDirect || directUrl) return;
    const node = containerRef.current;
    if (!node || typeof IntersectionObserver === 'undefined') {
      setInView(true);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setInView(true);
          observer.disconnect();
        }
      },
      { rootMargin: '280px 0px' }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [inView, skipPreloadLargeFile, isLanDirect, directUrl]);

  useEffect(() => {
    setFailed(false);
    if (skipPreloadLargeFile) {
      setUrl(null);
      return;
    }
    if (directUrl) {
      setUrl(directUrl);
      return;
    }
    // Strict Single-Copy Rule: never fetch() or read Fast LAN bytes into Blob/RAM
    if (isLanDirect) {
      setFailed(true);
      return;
    }
    if (!itemKey) return;
    if (thumbCache.has(itemKey)) {
      setUrl(thumbCache.get(itemKey) ?? null);
      return;
    }
    if (!inView) return;

    let cancelled = false;
    const fetcher = transfer
      ? () => downloadTransferBlob(transfer)
      : () => downloadOfficeReturnBlob(officeReturn!);

    void loadCachedUrl(itemKey, fetcher).then((resolved) => {
      if (cancelled) return;
      if (resolved) {
        setUrl(resolved);
      } else {
        setFailed(true);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [directUrl, inView, isLanDirect, itemKey, skipPreloadLargeFile, transfer, officeReturn]);

  if (failed || skipPreloadLargeFile) {
    const ext = transfer?.fileExt ?? officeReturn?.fileExt ?? 'jpg';
    const size = transfer?.fileSize ?? officeReturn?.fileSize ?? 0;
    return (
      <button
        type="button"
        onClick={onClick}
        title={`Open ${fileName}`}
        className="w-full flex items-center gap-2.5 bg-[#F8FAFC] hover:bg-slate-100 rounded-xl px-2.5 py-2 text-left transition-colors duration-150 cursor-pointer"
      >
        <div className="w-8 h-8 rounded-lg bg-emerald-50 text-emerald-700 flex items-center justify-center shrink-0">
          <ImageIcon className="w-4 h-4" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-[12.5px] font-semibold text-[#0F172A] truncate">{fileName}</p>
          <p className="text-[11px] text-slate-500 font-mono tabular-nums">
            {ext.toUpperCase()}
            {size > 0
              ? ` · ${
                  size < 1024 * 1024
                    ? `${(size / 1024).toFixed(1)} KB`
                    : `${(size / (1024 * 1024)).toFixed(1)} MB`
                }`
              : ''}
          </p>
        </div>
      </button>
    );
  }

  if (!url) {
    return (
      <div
        ref={containerRef}
        className="w-full h-36 rounded-xl bg-slate-100/80 flex items-center justify-center text-slate-400"
        aria-label={`Loading ${fileName}`}
      >
        <ImageIcon className="w-5 h-5" />
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={onClick}
      className="block w-full overflow-hidden rounded-xl bg-[#F8FAFC] cursor-pointer group focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#F97316]"
      title={`Open ${fileName}`}
    >
      <img
        src={url}
        alt={fileName}
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className="w-full max-h-[300px] object-contain mx-auto block group-hover:scale-[1.01] transition-transform duration-150"
      />
    </button>
  );
});
