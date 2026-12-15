// Android supplies this channel only to the top-level SiteDrop page.
declare global {
  interface Window { siteDropSavePort?: MessagePort }
}

let saving = false;

export async function saveAndroidDocument(port: MessagePort, blob: Blob, name: string, remember?: (handle: string) => void) {
  if (saving) throw new Error('Finish the current save first.');
  saving = true;
  const send = (data: string, expected: string, timeout = 30000) =>
    new Promise<boolean>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Save timed out. Please retry.')), timeout);
      port.onmessage = ({ data: reply }) => {
        clearTimeout(timer);
        if (reply === 'cancel') resolve(false);
        else if (expected === 'saved' && remember && typeof reply === 'string' && /^saved:[a-f0-9-]{36}$/.test(reply)) {
          remember(reply.slice(6));
          resolve(true);
        }
        else if (reply === expected) resolve(true);
        else reject(new Error('Could not save file. Check available space and retry.'));
      };
      port.postMessage(data);
    });
  try {
    if (!await send(JSON.stringify({ name, type: blob.type, size: blob.size, remember: remember ? true : undefined }), 'next', 300000)) return false;
    // One bounded chunk in flight. The native writer acknowledges each write.
    const size = 128 * 1024;
    for (let i = 0; i < blob.size; i += size) {
      const bytes = new Uint8Array(await blob.slice(i, i + size).arrayBuffer());
      let binary = '';
      for (let j = 0; j < bytes.length; j += 8192) {
        binary += String.fromCharCode(...bytes.subarray(j, j + 8192));
      }
      if (!await send(btoa(binary), 'next')) return false;
    }
    return await send('done!', 'saved');
  } catch (error) {
    port.postMessage('abort!');
    throw error;
  } finally {
    port.onmessage = null;
    saving = false;
  }
}

export async function openAndroidDocument(port: MessagePort, handle: string) {
  if (saving) throw new Error('Finish the current save first.');
  saving = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<'opened' | 'missing' | 'unsupported'>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Open timed out.')), 30000);
      port.onmessage = ({data}) => {
        if (data === 'opened' || data === 'missing' || data === 'unsupported') resolve(data);
        else reject(new Error('Could not open saved file.'));
      };
      port.postMessage(JSON.stringify({ open: handle }));
    });
  } finally {
    clearTimeout(timer);
    port.onmessage = null;
    saving = false;
  }
}
