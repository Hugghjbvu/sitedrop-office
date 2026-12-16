// Reverse traffic on the existing ordered, encrypted staff WebRTC connection.
// Only Firestore-confirmed return documents are displayed. A channel alone
// cannot create chat history. File bytes stay in each endpoint's IndexedDB.
// For more than 25 local parts the receipt ID carries the full part count.
// The legacy chunkCount field stays zero because no cloud chunks exist.
export function wifiIdPrefix(id: string, size: number) {
  const count = Math.ceil(size / PART);
  return count > 25 ? id + '_parts' + count : id;
}
const SINGLE = 50 * 1024 * 1024;
const PART = 16 * 1024 * 1024;

// Multipart Wi-Fi receipts store the part count and final part length.
// Full parts are 16 MiB. No parts are written to Firestore or cloud storage.
export function wifiReceipt(size: number) {
  if (!Number.isSafeInteger(size) || size < 1) throw Error('Invalid Wi-Fi size');
  const chunkCount = size > SINGLE ? Math.ceil(size / PART) : 0;
  return {chunkCount: chunkCount > 25 ? 0 : chunkCount, fileSize: chunkCount ? size - (chunkCount - 1) * PART : size};
}

export function returnDimensions(id: string, data: Record<string, unknown>) {
  const fileSize = typeof data.fileSize === 'number' ? data.fileSize : 0;
  let chunkCount = typeof data.chunkCount === 'number' ? data.chunkCount : 0;
  if (!isDirectReturn(id) || data.storagePath || data.fileUrl) return {fileSize, chunkCount};
  const parts = /_parts([0-9]+)_wifi_/.exec(id);
  if (parts && !chunkCount) chunkCount = Number(parts[1]);
  if (!chunkCount) return {fileSize, chunkCount};
  const total = (chunkCount - 1) * PART + fileSize;
  const valid = Number.isInteger(chunkCount) && Number.isInteger(fileSize) && fileSize > 0 &&
    fileSize <= PART && total > SINGLE && Number.isSafeInteger(total);
  return {fileSize: valid ? total : 0, chunkCount: 0};
}

async function fingerprint(blob: Blob) {
  if (blob.size <= SINGLE) return digest(await blob.arrayBuffer());
  const hashes: string[] = [];
  for (let i = 0; i < blob.size; i += PART) {
    hashes.push(await digest(await blob.slice(i, i + PART).arrayBuffer()));
  }
  return digest(new TextEncoder().encode(hashes.join('')).buffer);
}
const directId = /_wifi_([a-f0-9]{64})$/;
export const isDirectReturn = (id: string) => directId.test(id);

type Cache = (uid: string, id: string, value?: Blob | null) => Promise<Blob | undefined>;
const cache: Cache = async (uid, id, value) => {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open('sitedrop-office-replies', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('files');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  try {
    return await new Promise<Blob | undefined>((resolve, reject) => {
      const tx = db.transaction('files', value === undefined ? 'readonly' : 'readwrite');
      const store = tx.objectStore('files');
      const key = [uid, id];
      const read = value === undefined ? store.get(key) : undefined;
      if (value === null) store.delete(key);
      else if (value) store.put(value, key);
      tx.oncomplete = () => resolve(read?.result);
      tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
};

export async function removeDirectReturn(uid: string, id: string) {
  if (uid && isDirectReturn(id)) await cache(uid, id, null);
}

export async function localReturn(uid: string, id: string, size: number, type: string) {
  const blob = uid && await cache(uid, id);
  if (!blob || blob.size !== size) throw new Error('This Wi-Fi file is on the original device. Ask the sender to resend it.');
  return blob.slice(0, size, type);
}

async function digest(bytes: ArrayBuffer) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(hash, b => b.toString(16).padStart(2, '0')).join('');
}

type Link = { channel: RTCDataChannel; pc: RTCPeerConnection; recipient: string; owner: string; tail: Promise<void> };
const links = new Set<Link>();
const onPeerReady = new Set<() => void>();
const isConnected = (link: Link) =>
  link.channel.readyState === 'open' &&
  !['failed', 'closed', 'disconnected'].includes(link.pc.connectionState) &&
  !['failed', 'closed', 'disconnected'].includes(link.pc.iceConnectionState);

// This UID comes from the signed-in offer, never a display name or packet.
export function listenForReturnPeer(channel: RTCDataChannel, pc: RTCPeerConnection, recipient: string, owner: string) {
  const link: Link = {channel, pc, recipient, owner, tail: Promise.resolve()};
  const ready = (e: MessageEvent) => {
    if (e.data === 'return-ready-v1' && owner && recipient) {
      links.add(link);
      for (const notify of onPeerReady) notify();
    }
  };
  const cleanup = () => {
    links.delete(link);
    channel.removeEventListener('message', ready);
  };
  channel.addEventListener('message', ready);
  channel.addEventListener('close', cleanup, {once:true});
  return cleanup;
}

async function localPair(pc: RTCPeerConnection) {
  // Chromium can report the phone as peer-reflexive when mDNS hides
  // its host address. Accept only local addresses for those candidates.
  const local = (kind?: string, address = '') => kind === 'host' ||
    (kind === 'prflx' && /^(?:10[.]|192[.]168[.]|172[.](?:1[6-9]|2[0-9]|3[01])[.]|f[cd][a-f0-9]{2}:|fe80:)/i.test(address));
  const ice = pc.sctp?.transport?.iceTransport;
  const direct = ice?.getSelectedCandidatePair?.();
  if (direct?.local && direct.remote && local(direct.local.type, direct.local.address || '') &&
      local(direct.remote.type, direct.remote.address || '')) return true;
  const stats = await pc.getStats();
  const reports: Array<RTCStats & {selectedCandidatePairId?:string; nominated?:boolean; state?:string; localCandidateId?:string; remoteCandidateId?:string}> = [];
  stats.forEach(report => reports.push(report));
  const selected = reports.find(s => s.type === 'transport' && s.selectedCandidatePairId);
  const pair = selected ? stats.get(selected.selectedCandidatePairId)
    : reports.find(s => s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded');
  if (!pair?.localCandidateId || !pair.remoteCandidateId) return false;
  const here = stats.get(pair.localCandidateId);
  const there = stats.get(pair.remoteCandidateId);
  return local(here?.candidateType, here?.address ?? here?.ip) &&
    local(there?.candidateType, there?.address ?? there?.ip);
}

export function receiveDirectReturns(channel: RTCDataChannel, uid: string, allowed: () => boolean, save: Cache = cache) {
  let current: {id:string; size:number; bytes:number; parts:BlobPart[]; pending:number} | undefined;
  const ack = (id: string, ok: boolean) => {
    if (channel.readyState === 'open') channel.send(JSON.stringify({type:'return-ack', id, ok}));
  };
  channel.addEventListener('close', () => { current = undefined; }, {once:true});
  channel.addEventListener('message', async e => {
    if (e.data instanceof ArrayBuffer) {
      if (!current) return;
      if (!allowed() || !e.data.byteLength || (current.bytes += e.data.byteLength) > current.size) {
        ack(current.id, false);
        current = undefined;
      } else {
        current.parts.push(e.data);
        current.pending++;
        if (current.pending >= 256) {
          const group = current.parts.splice(-current.pending);
          current.parts.push(new Blob(group));
          current.pending = 0;
        }
      }
      return;
    }
    if (typeof e.data !== 'string') return;
    let frame;
    try { frame = JSON.parse(e.data); } catch { return; }
    if (frame?.type === 'return-start') {
      current = undefined;
      if (typeof frame.id !== 'string' || frame.id.length > 128 || !isDirectReturn(frame.id)) return;
      if (!allowed() || !Number.isSafeInteger(frame.size) || frame.size < 1) {
        ack(frame.id, false);
        return;
      }
      current = {id:frame.id, size:frame.size, bytes:0, parts:[], pending:0};
    } else if (current && frame?.id === current.id && frame.type === 'return-end') {
      const {id, size, bytes, parts} = current;
      current = undefined;
      try {
        const blob = new Blob(parts);
        if (bytes !== size || !id.endsWith('_wifi_' + await fingerprint(blob)) || !allowed()) {
          ack(id, false);
          return;
        }
        await save(uid, id, blob);
        ack(id, allowed());
      } catch { ack(id, false); }
    }
  });
  if (allowed()) channel.send('return-ready-v1');
}

export async function tryDirectReturn(input: {
  uid: string; recipient: string; id: string; file: Blob; signal?: AbortSignal;
  waitMs?: number; onWaiting?: () => void; onIssue?: (reason:string) => void;
  active: () => boolean; progress?: (n:number) => void;
}, save: Cache = cache): Promise<string | null> {
  const {uid, recipient, file, signal, active, progress} = input;
  const findPeers = () => Array.from(links).filter(l => l.recipient === recipient && l.owner === uid && isConnected(l));
  let matches = findPeers();
  // Small files can fall back to cloud immediately. Give LAN-only sends
  // time for a fresh presence heartbeat and the phone's handshake.
  if (!matches.length && input.waitMs && active() && !signal?.aborted) {
    await new Promise<void>(resolve => {
      const finish = () => {
        clearTimeout(timer);
        onPeerReady.delete(check);
        signal?.removeEventListener('abort', finish);
        resolve();
      };
      const check = () => { if (!active() || findPeers().length) finish(); };
      const timer = setTimeout(finish, input.waitMs);
      signal?.addEventListener('abort', finish, {once:true});
      onPeerReady.add(check);
      input.onWaiting?.();
      check();
    });
    matches = findPeers();
  }
  if (!matches.length) input.onIssue?.('Phone link not ready. Keep SiteDrop open on the same Wi-Fi and select this office PC, then retry.');
  if (matches.length > 1) input.onIssue?.('Multiple phones connected. Keep SiteDrop open on just the receiving phone and retry.');
  // More than one device for this account needs a shared cloud copy.
  if (matches.length !== 1 || !file.size || !Number.isSafeInteger(file.size)) return null;
  const [link] = matches;
  const {channel, pc} = link;
  // Serialize only the reverse file stream. Upload ACKs and pings can interleave.
  const send = async () => {
    const live = () => !signal?.aborted && active() && links.has(link) && isConnected(link);
    if (!live()) return null;
    // ICE stats can lag behind the DataChannel open event.
    let local = await localPair(pc);
    for (let i = 0; !local && live() && input.waitMs && i < 3; i++) {
      await new Promise(resolve => setTimeout(resolve, 100));
      local = await localPair(pc);
    }
    if (!local) {
      input.onIssue?.('No direct local route. Connect both devices to the same Wi-Fi without guest isolation or VPN.');
      return null;
    }

    const id = wifiIdPrefix(input.id, file.size) + '_wifi_' + await fingerprint(file);
    if (!live() || id.length > 128) return null;
    let finish: (ok:boolean) => void;
    const result = new Promise<boolean>(resolve => { finish = resolve; });
    let settled = false;
    const stop = (ok:boolean) => { settled = true; finish(ok); };
    const fail = () => stop(false);
    const ack = (event: MessageEvent) => {
      if (typeof event.data !== 'string') return;
      try {
        const msg = JSON.parse(event.data);
        if (!settled && msg.type === 'return-ack' && msg.id === id) {
          if (!msg.ok) input.onIssue?.('Phone could not save the transfer. Check free space and reopen SiteDrop on the phone.');
          stop(msg.ok === true);
        }
      } catch { /* unrelated control */ }
    };
    let timer = setTimeout(fail, 120000);
    const touch = () => {
      clearTimeout(timer);
      timer = setTimeout(fail, 120000);
    };
    channel.addEventListener('message', ack);
    channel.addEventListener('close', fail);
    signal?.addEventListener('abort', fail);
    let delivered = false;
    try {
      await save(uid, id, file.slice(0, file.size, file.type));
      if (!live() || settled) return null;
      channel.send(JSON.stringify({type:'return-start',id,size:file.size}));
      for (let start = 0; start < file.size; start += PART) {
        touch();
        const bytes = await file.slice(start, start + PART).arrayBuffer();
        for (let pos = 0; pos < bytes.byteLength; pos += 16384) {
          while (live() && !settled && channel.bufferedAmount > 1024 * 1024) {
            await new Promise(resolve => setTimeout(resolve, 8));
          }
          if (!live() || settled) return null;
          channel.send(bytes.slice(pos, pos + 16384));
          if (pos % 262144 === 0) progress?.(Math.floor(Math.min(start + pos + 16384, file.size) / file.size * 92));
        }
      }
      clearTimeout(timer);
      timer = setTimeout(fail, Math.min(2147483647, 120000 + Math.ceil(file.size / 1048576) * 250));
      channel.send(JSON.stringify({type:'return-end',id}));
      delivered = await result && active() && !signal?.aborted;
      return delivered ? id : null;
    } finally {
      clearTimeout(timer);
      channel.removeEventListener('message', ack);
      channel.removeEventListener('close', fail);
      signal?.removeEventListener('abort', fail);
      if (!delivered) await save(uid, id, null).catch(() => {});
    }
  };
  const task = link.tail.then(send).catch((err) => {
    input.onIssue?.(err?.name === 'QuotaExceededError' ? 'PC storage is full. Free space and retry.' :
      'PC could not read or send the file. Reattach it and retry.');
    return null;
  });
  link.tail = task.then(() => {});
  return task;
}
