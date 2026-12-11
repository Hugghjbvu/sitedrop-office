import type { FileTransfer } from '../types';
import { downloadTransferBlob } from './officeStore';
import { getFileCategory } from './validation';

/**
 * Triggers the browser's Print dialog directly in 1 click for PDFs and Images
 * using a hidden iframe and blob URL (no manual download required).
 */
export async function printTransferDirectly(transfer: FileTransfer): Promise<void> {
  const category = getFileCategory(transfer.fileExt, transfer.mimeType);
  const isPdf = category === 'PDF';
  const isImage = category === 'Image';

  if (!isPdf && !isImage) {
    throw new Error('Direct print is supported for PDF and image files.');
  }

  const isLanSingleCopy = Boolean(transfer.isLanDirect || transfer.savedPath);
  let objectUrl: string;
  let shouldRevokeUrl = false;

  if (isLanSingleCopy && transfer.fileUrl) {
    objectUrl = transfer.fileUrl;
  } else {
    const blob = await downloadTransferBlob(transfer);
    objectUrl = URL.createObjectURL(blob);
    shouldRevokeUrl = true;
  }

  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '1px';
  iframe.style.height = '1px';
  iframe.style.opacity = '0';
  iframe.style.pointerEvents = 'none';
  iframe.style.border = '0';
  iframe.setAttribute('aria-hidden', 'true');

  let cleanedUp = false;
  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    if (iframe.parentNode) {
      iframe.parentNode.removeChild(iframe);
    }
    if (shouldRevokeUrl) {
      URL.revokeObjectURL(objectUrl);
    }
  };

  // Fallback cleanup after 2 minutes so the print preview dialog never loses its blob URL
  const fallbackTimer = window.setTimeout(cleanup, 120_000);

  const triggerIframePrint = () => {
    const win = iframe.contentWindow;
    if (!win) {
      window.clearTimeout(fallbackTimer);
      cleanup();
      return;
    }

    const onAfterPrint = () => {
      window.clearTimeout(fallbackTimer);
      window.setTimeout(cleanup, 1000);
    };

    try {
      win.addEventListener('afterprint', onAfterPrint, { once: true });
    } catch {
      // Ignore if cross-document listener is restricted
    }

    try {
      win.focus();
      win.print();
    } catch {
      // Fallback: open blob directly in a same-tab print attempt failed; cleanup safely
      window.clearTimeout(fallbackTimer);
      cleanup();
    }
  };

  if (isPdf) {
    await new Promise<void>((resolve) => {
      let resolved = false;
      const done = () => {
        if (resolved) return;
        resolved = true;
        resolve();
      };

      iframe.onload = () => {
        // Give the browser's embedded PDF viewer a brief beat to render before printing
        window.setTimeout(() => {
          triggerIframePrint();
          done();
        }, 300);
      };

      iframe.onerror = () => {
        window.clearTimeout(fallbackTimer);
        cleanup();
        done();
      };

      iframe.src = objectUrl;
      document.body.appendChild(iframe);

      // Safety resolve if onload does not fire in an exotic PDF viewer
      window.setTimeout(done, 4_000);
    });
    return;
  }

  // Printable Image via clean hidden iframe document
  await new Promise<void>((resolve, reject) => {
    document.body.appendChild(iframe);
    const frameDoc = iframe.contentDocument;
    if (!frameDoc) {
      window.clearTimeout(fallbackTimer);
      cleanup();
      reject(new Error('Could not initialize print preview.'));
      return;
    }

    const styleEl = frameDoc.createElement('style');
    styleEl.textContent =
      '@page { margin: 10mm; } html, body { margin: 0; padding: 0; width: 100%; height: 100%; display: flex; justify-content: center; align-items: center; background: #fff; } img { max-width: 100%; max-height: 100vh; object-fit: contain; }';
    frameDoc.head.appendChild(styleEl);

    const imgEl = frameDoc.createElement('img');
    imgEl.alt = transfer.fileName;
    imgEl.onload = () => {
      triggerIframePrint();
      resolve();
    };
    imgEl.onerror = () => {
      window.clearTimeout(fallbackTimer);
      cleanup();
      reject(new Error('Could not render image for printing.'));
    };
    imgEl.src = objectUrl;
    frameDoc.body.appendChild(imgEl);
  });
}

/**
 * Triggers a direct browser file download for Excel/Word/non-printable files.
 */
export async function downloadTransferDirectly(transfer: FileTransfer): Promise<void> {
  // Strict Single-Copy Rule: never fetch() Fast LAN files into a Blob/ArrayBuffer
  if (transfer.isLanDirect || transfer.savedPath) {
    if (!transfer.fileUrl) return;
    const link = document.createElement('a');
    link.href = transfer.fileUrl;
    link.download = transfer.fileName;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    return;
  }

  const blob = await downloadTransferBlob(transfer);
  const objectUrl = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = transfer.fileName;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 10_000);
  }
}
