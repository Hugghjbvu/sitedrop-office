import { useEffect, useState } from 'react';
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

export function TransferImageThumb({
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
  const [url, setUrl] = useState<string | null>(() =>
    skipPreloadLargeFile
      ? null
      : directUrl ?? (itemKey ? thumbCache.get(itemKey) ?? null : null)
  );
  const [failed, setFailed] = useState(false);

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
  }, [directUrl, isLanDirect, itemKey, skipPreloadLargeFile, transfer, officeReturn]);

  if (failed || skipPreloadLargeFile) {
    const ext = transfer?.fileExt ?? officeReturn?.fileExt ?? 'jpg';
    const size = transfer?.fileSize ?? officeReturn?.fileSize ?? 0;
    return (
      <button
        type="button"
        onClick={onClick}
        title={`Open ${fileName}`}
        className="w-full flex items-center gap-2.5 bg-slate-50/90 hover:bg-slate-100/90 border border-slate-200/70 rounded-xl p-2.5 text-left transition-colors cursor-pointer"
      >
        <div className="w-9 h-9 rounded-lg bg-emerald-50 border border-emerald-200/80 text-emerald-700 flex items-center justify-center shrink-0">
          <ImageIcon className="w-4 h-4" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-semibold text-slate-900 truncate">{fileName}</p>
          <p className="text-[11px] text-slate-500 font-mono tabular-nums">
            Image ({ext.toUpperCase()})
            {size > 0 ? ` · ${size < 1024 * 1024 ? `${(size / 1024).toFixed(1)} KB` : `${(size / (1024 * 1024)).toFixed(1)} MB`}` : ''}
          </p>
        </div>
      </button>
    );
  }

  if (!url) {
    return (
      <div className="w-full h-36 rounded-xl bg-slate-100 flex flex-col items-center justify-center gap-1.5 text-slate-400">
        <ImageIcon className="w-5 h-5" />
        <span className="text-[11px]">Loading preview...</span>
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={onClick}
      className="block w-full overflow-hidden rounded-xl border border-slate-200/80 bg-slate-100 cursor-pointer group focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-600"
      title={`Open ${fileName}`}
    >
      <img
        src={url}
        alt={fileName}
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className="w-full max-h-[240px] object-cover group-hover:scale-[1.01] transition-transform duration-150"
      />
    </button>
  );
}
