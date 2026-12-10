/**
 * Lossless full-resolution Image Clipboard helper.
 * Draws any image (JPG, PNG, WebP, etc.) at its exact natural resolution onto an offscreen canvas,
 * converts to lossless image/png Blob, and writes to navigator.clipboard so it pastes cleanly
 * into WhatsApp, Microsoft Word, Outlook/Gmail, Paint, etc. in Electron, Chrome, and mobile browsers.
 */

async function blobToLosslessPngBlob(sourceBlob: Blob): Promise<Blob> {
  // Decode from local Blob so the offscreen canvas is never CORS-tainted
  let width = 0;
  let height = 0;
  let bitmap: ImageBitmap | null = null;
  let imgEl: HTMLImageElement | null = null;
  let objectUrl: string | null = null;

  try {
    if (typeof createImageBitmap === 'function') {
      bitmap = await createImageBitmap(sourceBlob);
      width = bitmap.width;
      height = bitmap.height;
    } else {
      objectUrl = URL.createObjectURL(sourceBlob);
      imgEl = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Could not decode image for copying.'));
        el.src = objectUrl!;
      });
      width = imgEl.naturalWidth || imgEl.width;
      height = imgEl.naturalHeight || imgEl.height;
    }

    if (width < 1 || height < 1) {
      throw new Error('Image dimensions are invalid.');
    }

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas unavailable.');
    }

    if (bitmap) {
      ctx.drawImage(bitmap, 0, 0, width, height);
    } else if (imgEl) {
      ctx.drawImage(imgEl, 0, 0, width, height);
    }

    const pngBlob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((b) => resolve(b), 'image/png');
    });

    if (!pngBlob) {
      throw new Error('Could not encode image as PNG.');
    }

    return pngBlob;
  } finally {
    if (bitmap) bitmap.close();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}

async function fetchImageBlob(url: string): Promise<Blob> {
  const response = await fetch(url, { mode: 'cors' });
  if (!response.ok) {
    throw new Error(`Could not load image (${response.status}).`);
  }
  return await response.blob();
}

async function writePngPromiseToClipboard(pngBlobPromise: Promise<Blob>): Promise<void> {
  if (
    typeof navigator === 'undefined' ||
    !navigator.clipboard ||
    typeof navigator.clipboard.write !== 'function' ||
    typeof ClipboardItem === 'undefined'
  ) {
    throw new Error('Image copy is not supported in this browser.');
  }

  // First try passing the Promise<Blob> directly so Safari/Chrome keep the active user gesture
  try {
    const item = new ClipboardItem({ 'image/png': pngBlobPromise });
    await navigator.clipboard.write([item]);
    return;
  } catch {
    // Fallback for browsers that require a resolved Blob inside ClipboardItem
    const resolvedPng = await pngBlobPromise;
    const item = new ClipboardItem({ 'image/png': resolvedPng });
    await navigator.clipboard.write([item]);
  }
}

/**
 * Copies a full-resolution image Blob to the system clipboard as lossless PNG.
 */
export async function copyImageBlobToClipboard(blob: Blob): Promise<void> {
  const pngPromise = blobToLosslessPngBlob(blob);
  await writePngPromiseToClipboard(pngPromise);
}

/**
 * Fetches an image URL (https://, blob:, or data:), converts at full resolution to lossless PNG,
 * and copies it to the system clipboard.
 */
export async function copyImageUrlToClipboard(url: string): Promise<void> {
  const pngPromise = fetchImageBlob(url).then((blob) => blobToLosslessPngBlob(blob));
  await writePngPromiseToClipboard(pngPromise);
}

/**
 * Copies an image produced by an async Blob loader (e.g. downloadTransferBlob / downloadOfficeReturnBlob)
 * while preserving the user gesture for Safari/Chrome/Electron clipboard write.
 */
export async function copyLoadedImageToClipboard(loadBlob: () => Promise<Blob>): Promise<void> {
  const pngPromise = loadBlob().then((blob) => blobToLosslessPngBlob(blob));
  await writePngPromiseToClipboard(pngPromise);
}

/**
 * Copies plain text or a direct file link to the system clipboard with a safe fallback.
 */
export async function copyTextToClipboard(text: string): Promise<void> {
  const clean = text.trim();
  if (!clean) {
    throw new Error('Nothing to copy.');
  }

  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(clean);
      return;
    } catch {
      // Fall through to execCommand fallback
    }
  }

  const textarea = document.createElement('textarea');
  textarea.value = clean;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  const ok = document.execCommand('copy');
  document.body.removeChild(textarea);
  if (!ok) {
    throw new Error('Could not copy to clipboard.');
  }
}
