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

export function TransferImageThumb({
  transfer,
  officeReturn,
  onClick,
}: TransferImageThumbProps) {
  const directUrl = transfer?.fileUrl || officeReturn?.fileUrl || null;
  const itemKey = transfer ? `t_${transfer.id}` : officeReturn ? `r_${officeReturn.id}` : '';
  const fileName = transfer?.fileName ?? officeReturn?.fileName ?? 'Image';
  const [url, setUrl] = useState<string | null>(
    () => directUrl ?? (itemKey ? thumbCache.get(itemKey) ?? null : null)
  );
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
    if (directUrl) {
      setUrl(directUrl);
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
  }, [directUrl, itemKey, transfer, officeReturn]);

  if (failed) {
    return null;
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
