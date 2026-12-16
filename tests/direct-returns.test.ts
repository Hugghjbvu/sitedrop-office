import { getFriendlyErrorMessage } from '../src/lib/friendlyErrors.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wifiIdPrefix, wifiReceipt, returnDimensions, listenForReturnPeer, receiveDirectReturns, tryDirectReturn, isDirectReturn } from '../src/lib/directReturns.ts';

class Endpoint extends EventTarget {
  bufferedAmount = 0;
  readyState = 'open';
  peer!: Endpoint;
  corrupt = false;
  send(data: string | ArrayBuffer) {
    if (this.corrupt && data instanceof ArrayBuffer) new Uint8Array(data)[0] ^= 1;
    queueMicrotask(() => this.peer.dispatchEvent(new MessageEvent('message', { data })));
  }
}

test('PC returns use a verified LAN channel, with ordered concurrent saves and cloud fallback', async () => {
  const pc = new Endpoint();
  const phone = new Endpoint();
  pc.peer = phone;
  phone.peer = pc;
  const stats = new Map<string, object>([
    ['transport', {type:'transport',selectedCandidatePairId:'pair'}],
    ['pair', {type:'candidate-pair',localCandidateId:'here',remoteCandidateId:'there'}],
    ['here', {candidateType:'host'}], ['there', {candidateType:'host'}],
  ]);
  const disconnect = listenForReturnPeer(pc as unknown as RTCDataChannel,
    { getStats: async () => stats } as unknown as RTCPeerConnection, 'person', 'operator');
  const copies = new Map<string, Blob>();
  const save = async (uid:string, id:string, value?:Blob | null) => {
    if (value) copies.set(uid+id, value);
    else copies.delete(uid+id);
    return copies.get(uid+id);
  };
  const bytes = Buffer.alloc(4194381);
  for (let i = 0; i < bytes.length; i++) bytes[i] = i % 239;
  const input = {uid:'operator',recipient:'person',id:'a',file:new Blob([bytes]),active:()=>true};
  assert.equal(await tryDirectReturn(input, save), null);
  const abort = new AbortController();
  const aborted = tryDirectReturn({...input,signal:abort.signal,waitMs:10000}, save);
  abort.abort();
  assert.equal(await aborted, null);
  let reason = '';
  assert.equal(await tryDirectReturn({...input,onIssue: msg => { reason = msg; }},save),null);
  assert.match(reason,/Phone link/);
  assert.match(getFriendlyErrorMessage(new Error('Direct Wi-Fi unavailable. Cloud limit is 50 MB.')), /Direct Wi-Fi/);
  assert.equal(getFriendlyErrorMessage('Direct Wi-Fi: '+reason),'Direct Wi-Fi: '+reason);
  let refreshes = 0;
  const waiting = tryDirectReturn({...input,onWaiting: () => refreshes++,id:'waiting',waitMs:1500,file:new Blob(['test'])}, save);
  let writable = true;
  receiveDirectReturns(phone as unknown as RTCDataChannel, 'person', () => true, async (...args) => {
    if (!writable) throw Error('quota exceeded');
    return save(...args);
  });
  const lateId = await waiting;
  assert.ok(lateId);
  assert.equal(refreshes, 1);
  copies.clear();
  assert.equal(await tryDirectReturn({...input,recipient:'other'},save), null);
  assert.equal(await tryDirectReturn({...input,uid:'other'},save), null);
  const ids = await Promise.all(['a','b'].map(id => tryDirectReturn({...input,id}, save)));
  for (const id of ids) {
    assert.ok(id && isDirectReturn(id));
    for (const uid of ['operator','person']) {
      assert.deepEqual(Buffer.from(await copies.get(uid+id)!.arrayBuffer()), bytes);
    }
  }
  const small = {...input, id:'fail',file:new Blob(['hello'])};
  pc.corrupt = true;
  assert.equal(await tryDirectReturn(small,save), null);
  pc.corrupt = false;
  writable = false;
  assert.equal(await tryDirectReturn(small,save), null);
  assert.equal(copies.size,4);
  writable = true;
  const size = Math.round(78.2 * 1048576);
  const file = new File([new Uint8Array(size - 3), 'end'], 'SiteDrop-Setup (1).exe');
  const id = await tryDirectReturn({...input,id:'large',file},save);
  assert.ok(id);
  assert.deepEqual(returnDimensions(id, wifiReceipt(size)), {fileSize:size,chunkCount:0});
  assert.equal(copies.get('person'+id)!.size, size);
  assert.equal(await copies.get('person'+id)!.slice(-3).text(), 'end');
  for (const n of [52428800,52428801,262144000]) {
    assert.equal(returnDimensions(id,wifiReceipt(n)).fileSize,n);
  }
  for (const n of [262144001, 400*1048576, 400*1048576+1, 5*1024**3+7]) {
    const key = wifiIdPrefix('large', n) + '_wifi_' + '0'.repeat(64);
    const receipt = wifiReceipt(n);
    assert.ok(receipt.chunkCount <= 25);
    assert.equal(returnDimensions(key,receipt).fileSize,n);
  }
  assert.throws(() => wifiReceipt(Number.NaN));
  stats.set('there',{candidateType:'prflx', address:'192.168.1.23'});
  assert.ok(await tryDirectReturn(small,save));
  stats.set('there',{candidateType:'prflx', address:'203.0.113.12'});
  assert.equal(await tryDirectReturn(small,save),null);
  stats.set('there',{candidateType:'relay'});
  assert.equal(await tryDirectReturn({...input,file},save),null);
  assert.equal(await tryDirectReturn(small,save),null);
  stats.set('there',{candidateType:'host'});
  disconnect();
  assert.equal(await tryDirectReturn(small,save),null);
});

test('failed signaling subscriptions recover once and stop on teardown', async () => {
  const { resilientListener } = await import('../src/lib/webrtcP2P.ts');
  const prior = (globalThis as any).window;
  let next: (() => void) | undefined;
  let fail!: () => void;
  let starts = 0, stops = 0;
  (globalThis as any).window = {
    setTimeout(cb: () => void) { next = cb; return 1; },
    clearTimeout() { next = undefined; }
  };
  try {
    const stop = resilientListener(retry => {
      fail = retry;
      starts++;
      return () => { stops++; };
    });
    fail();
    fail();
    assert.equal(starts, 1);
    next!();
    assert.equal(starts, 2);
    assert.equal(stops, 1);
    fail();
    stop();
    assert.equal(next, undefined);
    assert.equal(stops, 2);
  } finally {
    (globalThis as any).window = prior;
  }
});
