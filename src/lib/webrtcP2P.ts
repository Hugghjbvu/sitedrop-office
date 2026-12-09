import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Timestamp,
} from 'firebase/firestore';
import {
  BLUEPRINT_LIMITS,
  SHARED_OFFICE_ID,
  type FileTransfer,
  type SenderRole,
  type TargetPc,
  type TaskTag,
} from '../types';
import { db } from './firebase';
import { saveLocalWifiTransfer } from './localWifiStore';
import {
  extractSafeExtension,
  resolveSafeMimeType,
  sanitizeFileName,
  sanitizeNote,
  sanitizeSenderName,
  sanitizeTargetPc,
} from './validation';

export const PRESENCE_HEARTBEAT_MS = 15_000; // 15 seconds
export const PRESENCE_STALE_MS = 40_000; // Consider online if heartbeat within 40s
export const WEBRTC_CONNECT_TIMEOUT_MS = 4_000; // 4-second connection timeout before Cloud fallback

const DC_CHUNK_BYTES = 64 * 1024; // 64 KiB binary slices (zero compression, optimal for WebRTC SCTP)
const DC_HIGH_WATERMARK = 1024 * 1024; // 1 MiB
const DC_LOW_WATERMARK = 256 * 1024; // 256 KiB
const PC_SESSION_STORAGE_KEY = 'sitedrop_pc_session_id';

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
  ],
};

function generateShortId(prefix: string): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${prefix}_${hex}`;
}

export function getOrCreatePcSessionId(): string {
  try {
    const existing = sessionStorage.getItem(PC_SESSION_STORAGE_KEY);
    if (existing && BLUEPRINT_LIMITS.ID_PATTERN.test(existing)) {
      return existing;
    }
    const fresh = generateShortId('pc');
    sessionStorage.setItem(PC_SESSION_STORAGE_KEY, fresh);
    return fresh;
  } catch {
    return generateShortId('pc');
  }
}

export interface OnlineOfficePeer {
  sessionId: string;
  receivingPc: TargetPc;
  lastSeenAtMs: number;
}

/**
 * Publishes a live online presence heartbeat in Firestore every 15 seconds
 * while the Office PC Inbox is open.
 */
export function startOfficePresenceHeartbeat(
  sessionId: string,
  initialReceivingPc: TargetPc,
  ensureOfficeReady: () => Promise<unknown>
): { updateReceivingPc: (pc: TargetPc) => void; stop: () => void } {
  let currentPc: TargetPc = initialReceivingPc;
  let stopped = false;

  const presenceRef = doc(db, 'offices', SHARED_OFFICE_ID, 'presence', sessionId);

  const publish = async () => {
    if (stopped) return;
    try {
      await ensureOfficeReady();
      if (stopped) return;
      await setDoc(presenceRef, {
        officeId: SHARED_OFFICE_ID,
        sessionId,
        receivingPc: currentPc,
        lastSeenAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch {
      // Non-fatal: retry on next 15s heartbeat tick
    }
  };

  void publish();
  const timerId = window.setInterval(() => {
    void publish();
  }, PRESENCE_HEARTBEAT_MS);

  const onVisibilityChange = () => {
    if (document.visibilityState === 'visible') {
      void publish();
    }
  };
  document.addEventListener('visibilitychange', onVisibilityChange);

  return {
    updateReceivingPc(nextPc: TargetPc) {
      if (currentPc !== nextPc) {
        currentPc = nextPc;
        void publish();
      }
    },
    stop() {
      if (stopped) return;
      stopped = true;
      window.clearInterval(timerId);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      void deleteDoc(presenceRef).catch(() => {
        // Best-effort presence cleanup
      });
    },
  };
}

/**
 * Checks Firestore presence to find online Office PCs matching the selected targetPc.
 */
export async function findOnlineTargetPeers(targetPc: TargetPc): Promise<OnlineOfficePeer[]> {
  if (typeof RTCPeerConnection === 'undefined') return [];

  try {
    const q = query(
      collection(db, 'offices', SHARED_OFFICE_ID, 'presence'),
      where('officeId', '==', SHARED_OFFICE_ID),
      limit(20)
    );
    const snap = await getDocs(q);
    const now = Date.now();

    const freshPeers: OnlineOfficePeer[] = [];
    for (const docSnap of snap.docs) {
      const data = docSnap.data();
      const lastSeen = data.lastSeenAt as Timestamp | undefined;
      const lastSeenAtMs = lastSeen ? lastSeen.toMillis() : 0;
      if (lastSeenAtMs > 0 && now - lastSeenAtMs <= PRESENCE_STALE_MS) {
        const sessionId = typeof data.sessionId === 'string' ? data.sessionId : docSnap.id;
        if (BLUEPRINT_LIMITS.ID_PATTERN.test(sessionId)) {
          freshPeers.push({
            sessionId,
            receivingPc: sanitizeTargetPc(data.receivingPc),
            lastSeenAtMs,
          });
        }
      }
    }

    if (targetPc === 'All PCs') {
      return freshPeers.sort((a, b) => b.lastSeenAtMs - a.lastSeenAtMs);
    }

    // Specific PC requested: match exact PC first, plus any PC monitoring 'All PCs'
    return freshPeers
      .filter((peer) => peer.receivingPc === targetPc || peer.receivingPc === 'All PCs')
      .sort((a, b) => {
        const exactA = a.receivingPc === targetPc ? 1 : 0;
        const exactB = b.receivingPc === targetPc ? 1 : 0;
        if (exactB !== exactA) return exactB - exactA;
        return b.lastSeenAtMs - a.lastSeenAtMs;
      });
  } catch {
    return [];
  }
}

/**
 * Waits briefly for LAN host ICE candidates to be bundled into localDescription.sdp
 * without stalling on slow STUN timeouts.
 */
function waitForIceGathering(
  pc: RTCPeerConnection,
  maxWaitMs: number,
  settleAfterCandidateMs: number
): Promise<void> {
  if (pc.iceGatheringState === 'complete') {
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    let settled = false;
    let settleTimer: number | null = null;

    const finish = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(hardTimer);
      if (settleTimer !== null) window.clearTimeout(settleTimer);
      pc.removeEventListener('icegatheringstatechange', onStateChange);
      pc.removeEventListener('icecandidate', onCandidate);
      resolve();
    };

    const onStateChange = () => {
      if (pc.iceGatheringState === 'complete') finish();
    };

    const onCandidate = (event: RTCPeerConnectionIceEvent) => {
      if (!event.candidate) {
        finish();
        return;
      }
      // Once we have a local/host or reflexive candidate, allow a short settle window
      // so remaining LAN candidates bundle in, then proceed immediately.
      if (settleTimer === null && event.candidate.candidate) {
        settleTimer = window.setTimeout(finish, settleAfterCandidateMs);
      }
    };

    const hardTimer = window.setTimeout(finish, maxWaitMs);
    pc.addEventListener('icegatheringstatechange', onStateChange);
    pc.addEventListener('icecandidate', onCandidate);
  });
}

interface WireMetaMessage {
  type: 'meta';
  transferId: string;
  senderRole: SenderRole;
  senderName: string;
  targetPc: TargetPc;
  taskTag: TaskTag;
  note: string;
  fileName: string;
  fileExt: string;
  mimeType: string;
  fileSize: number;
}

interface WireControlMessage {
  type: 'eof' | 'ack' | 'error';
  message?: string;
}

function isWireMeta(value: unknown): value is WireMetaMessage {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { type?: string }).type === 'meta' &&
    typeof (value as { transferId?: unknown }).transferId === 'string' &&
    typeof (value as { fileName?: unknown }).fileName === 'string' &&
    typeof (value as { fileSize?: unknown }).fileSize === 'number'
  );
}

/**
 * Listens for incoming WebRTC offers addressed to this Office PC session,
 * receives 100% uncompressed original files over DataChannel, saves them
 * locally, and invokes onFileReceived immediately.
 */
export function startWebRtcReceiver(options: {
  sessionId: string;
  onFileReceived: (transfer: FileTransfer) => void;
}): () => void {
  const { sessionId, onFileReceived } = options;
  if (typeof RTCPeerConnection === 'undefined') {
    return () => {};
  }

  const handledSignalIds = new Set<string>();
  const activePeers = new Set<RTCPeerConnection>();
  let stopped = false;

  const handleOfferSignal = async (signalId: string, offerSdp: string) => {
    const signalRef = doc(db, 'offices', SHARED_OFFICE_ID, 'signals', signalId);
    const pc = new RTCPeerConnection(RTC_CONFIG);
    activePeers.add(pc);

    let idleTimer: number | null = null;
    const cleanup = () => {
      if (idleTimer !== null) {
        window.clearTimeout(idleTimer);
        idleTimer = null;
      }
      activePeers.delete(pc);
      try {
        pc.close();
      } catch {
        // Ignore close errors
      }
    };

    // Safety guard so abandoned connections never leak
    const resetIdleTimer = (ms: number) => {
      if (idleTimer !== null) window.clearTimeout(idleTimer);
      idleTimer = window.setTimeout(cleanup, ms);
    };
    resetIdleTimer(15_000);

    pc.onconnectionstatechange = () => {
      if (
        pc.connectionState === 'failed' ||
        pc.connectionState === 'closed' ||
        pc.connectionState === 'disconnected'
      ) {
        cleanup();
      }
    };

    pc.ondatachannel = (event) => {
      const channel = event.channel;
      channel.binaryType = 'arraybuffer';

      let meta: WireMetaMessage | null = null;
      const binaryChunks: BlobPart[] = [];
      let receivedBytes = 0;
      let chain: Promise<void> = Promise.resolve();

      channel.onmessage = (msgEvent) => {
        resetIdleTimer(30_000);

        // Serialize async Blob->ArrayBuffer & finalize steps in strict order
        chain = chain.then(async () => {
          const payload = msgEvent.data;

          if (typeof payload === 'string') {
            let parsed: unknown;
            try {
              parsed = JSON.parse(payload);
            } catch {
              return;
            }

            if (isWireMeta(parsed)) {
              meta = parsed;
              binaryChunks.length = 0;
              receivedBytes = 0;
              return;
            }

            const ctrl = parsed as WireControlMessage;
            if (ctrl.type === 'eof' && meta) {
              if (receivedBytes !== meta.fileSize) {
                try {
                  channel.send(
                    JSON.stringify({
                      type: 'error',
                      message: 'Incomplete file transfer received.',
                    })
                  );
                } catch {
                  // Ignore
                }
                cleanup();
                return;
              }

              // Reassemble 100% original uncompressed bytes into a Blob
              const safeName = sanitizeFileName(meta.fileName);
              const safeExt = extractSafeExtension(safeName) || meta.fileExt || 'bin';
              const safeMime =
                meta.mimeType || resolveSafeMimeType(safeExt) || 'application/octet-stream';
              const blob = new Blob(binaryChunks, { type: safeMime });

              const senderRole: SenderRole =
                meta.senderRole === 'CEO' || meta.senderRole === 'Manager'
                  ? meta.senderRole
                  : 'Staff';
              const taskTag: TaskTag =
                meta.taskTag === 'Print' || meta.taskTag === 'Email'
                  ? meta.taskTag
                  : 'Save';

              const transfer = await saveLocalWifiTransfer({
                id: meta.transferId,
                senderRole,
                senderName: sanitizeSenderName(meta.senderName || ''),
                fileName: safeName,
                fileExt: safeExt,
                mimeType: safeMime,
                fileSize: blob.size,
                taskTag,
                note: sanitizeNote(meta.note || ''),
                targetPc: sanitizeTargetPc(meta.targetPc),
                blob,
              });

              if (!stopped) {
                onFileReceived(transfer);
              }

              try {
                channel.send(JSON.stringify({ type: 'ack' }));
              } catch {
                // Ignore
              }

              // Give the ACK a brief moment to flush before closing
              window.setTimeout(() => {
                cleanup();
                void deleteDoc(signalRef).catch(() => {});
              }, 600);
            }
            return;
          }

          if (payload instanceof ArrayBuffer) {
            binaryChunks.push(payload);
            receivedBytes += payload.byteLength;
          } else if (payload instanceof Blob) {
            const ab = await payload.arrayBuffer();
            binaryChunks.push(ab);
            receivedBytes += ab.byteLength;
          }
        });
      };

      channel.onerror = () => cleanup();
      channel.onclose = () => {
        window.setTimeout(cleanup, 300);
      };
    };

    try {
      await pc.setRemoteDescription({ type: 'offer', sdp: offerSdp });
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      await waitForIceGathering(pc, 700, 220);

      const finalAnswerSdp = pc.localDescription?.sdp || answer.sdp || '';
      if (!finalAnswerSdp || finalAnswerSdp.length > BLUEPRINT_LIMITS.SIGNAL_SDP_MAX_LENGTH) {
        cleanup();
        return;
      }

      await updateDoc(signalRef, {
        status: 'answer',
        answerSdp: finalAnswerSdp,
        updatedAt: serverTimestamp(),
      });
    } catch {
      cleanup();
    }
  };

  const signalsQuery = query(
    collection(db, 'offices', SHARED_OFFICE_ID, 'signals'),
    where('officeId', '==', SHARED_OFFICE_ID),
    limit(25)
  );

  const unsubscribe = onSnapshot(
    signalsQuery,
    (snapshot) => {
      if (stopped) return;
      const now = Date.now();

      for (const docSnap of snapshot.docs) {
        const signalId = docSnap.id;
        if (handledSignalIds.has(signalId)) continue;

        const data = docSnap.data();
        if (data.targetSessionId !== sessionId) continue;
        if (data.status !== 'offer') continue;
        if (typeof data.offerSdp !== 'string' || data.offerSdp.length === 0) continue;

        // Ignore stale offers older than 30 seconds
        const createdAt = data.createdAt as Timestamp | undefined;
        if (createdAt && now - createdAt.toMillis() > 30_000) {
          handledSignalIds.add(signalId);
          void deleteDoc(docSnap.ref).catch(() => {});
          continue;
        }

        handledSignalIds.add(signalId);
        void handleOfferSignal(signalId, data.offerSdp);
      }
    },
    () => {
      // Signaling listener errors are non-fatal; Cloud transfers continue normally
    }
  );

  return () => {
    stopped = true;
    unsubscribe();
    for (const pc of activePeers) {
      try {
        pc.close();
      } catch {
        // Ignore
      }
    }
    activePeers.clear();
  };
}

export interface DirectWifiSendInput {
  file: File;
  transferId: string;
  senderRole: SenderRole;
  senderName: string;
  targetPc: TargetPc;
  taskTag: TaskTag;
  note: string;
  peers: OnlineOfficePeer[];
  onProgress?: (percent: number) => void;
}

function waitForBufferedAmountLow(channel: RTCDataChannel): Promise<void> {
  if (channel.bufferedAmount <= DC_LOW_WATERMARK) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const onLow = () => {
      cleanup();
      resolve();
    };
    const onAbort = () => {
      cleanup();
      reject(new Error('Direct Wi-Fi channel closed during transfer.'));
    };
    const cleanup = () => {
      channel.removeEventListener('bufferedamountlow', onLow);
      channel.removeEventListener('close', onAbort);
      channel.removeEventListener('error', onAbort);
    };
    channel.addEventListener('bufferedamountlow', onLow);
    channel.addEventListener('close', onAbort);
    channel.addEventListener('error', onAbort);
  });
}

async function sendToSinglePeer(
  peer: OnlineOfficePeer,
  input: DirectWifiSendInput,
  onPeerProgress?: (percent: number) => void
): Promise<boolean> {
  const signalId = generateShortId('sig');
  const signalRef = doc(db, 'offices', SHARED_OFFICE_ID, 'signals', signalId);
  const pc = new RTCPeerConnection(RTC_CONFIG);
  const channel = pc.createDataChannel('sitedrop', { ordered: true });
  channel.binaryType = 'arraybuffer';
  channel.bufferedAmountLowThreshold = DC_LOW_WATERMARK;

  let unsubscribeSignal: (() => void) | null = null;

  const cleanup = () => {
    if (unsubscribeSignal) {
      unsubscribeSignal();
      unsubscribeSignal = null;
    }
    try {
      channel.close();
    } catch {
      // Ignore
    }
    try {
      pc.close();
    } catch {
      // Ignore
    }
    void deleteDoc(signalRef).catch(() => {
      // Best-effort cleanup
    });
  };

  try {
    // 1. Wait for DataChannel to open within strict 4-second connection timeout
    const openPromise = new Promise<void>((resolve, reject) => {
      const timeoutId = window.setTimeout(() => {
        reject(new Error('Direct Wi-Fi connection timed out after 4s.'));
      }, WEBRTC_CONNECT_TIMEOUT_MS);

      const done = (err?: Error) => {
        window.clearTimeout(timeoutId);
        if (err) reject(err);
        else resolve();
      };

      channel.onopen = () => done();
      channel.onerror = () => done(new Error('Direct Wi-Fi DataChannel error.'));
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
          done(new Error('Direct Wi-Fi peer connection failed.'));
        }
      };
    });

    // 2. Create offer + bundle LAN ICE candidates (fast cap <= 700ms so total budget stays <= 4s)
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await waitForIceGathering(pc, 700, 220);

    const finalOfferSdp = pc.localDescription?.sdp || offer.sdp || '';
    if (!finalOfferSdp || finalOfferSdp.length > BLUEPRINT_LIMITS.SIGNAL_SDP_MAX_LENGTH) {
      cleanup();
      return false;
    }

    await setDoc(signalRef, {
      officeId: SHARED_OFFICE_ID,
      targetSessionId: peer.sessionId,
      transferId: input.transferId,
      status: 'offer',
      offerSdp: finalOfferSdp,
      answerSdp: '',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    // 3. Listen for the Office PC's answer SDP
    let remoteSet = false;
    unsubscribeSignal = onSnapshot(signalRef, (snap) => {
      if (remoteSet || !snap.exists()) return;
      const data = snap.data();
      if (
        data.status === 'answer' &&
        typeof data.answerSdp === 'string' &&
        data.answerSdp.length > 0
      ) {
        remoteSet = true;
        void pc
          .setRemoteDescription({ type: 'answer', sdp: data.answerSdp })
          .catch(() => {
            // Failure will trip openPromise timeout or connectionState failure
          });
      }
    });

    // Wait for Direct Wi-Fi channel to open (strictly bounded to 4 seconds)
    await openPromise;

    // Connected! Clean up Firestore signal listener immediately
    if (unsubscribeSignal) {
      unsubscribeSignal();
      unsubscribeSignal = null;
    }

    // 4. Stream 100% uncompressed original file over DataChannel
    const cleanFileName = sanitizeFileName(input.file.name);
    const cleanFileExt = extractSafeExtension(cleanFileName) || 'bin';
    const cleanMimeType = resolveSafeMimeType(cleanFileExt);

    const ackPromise = new Promise<void>((resolve, reject) => {
      const ackTimeout = window.setTimeout(() => {
        reject(new Error('Timed out waiting for PC confirmation.'));
      }, 15_000);

      channel.onmessage = (evt) => {
        if (typeof evt.data !== 'string') return;
        try {
          const parsed = JSON.parse(evt.data) as WireControlMessage;
          if (parsed.type === 'ack') {
            window.clearTimeout(ackTimeout);
            resolve();
          } else if (parsed.type === 'error') {
            window.clearTimeout(ackTimeout);
            reject(new Error(parsed.message || 'PC rejected transfer.'));
          }
        } catch {
          // Ignore malformed control frames
        }
      };

      channel.onclose = () => {
        window.clearTimeout(ackTimeout);
        reject(new Error('Connection closed before confirmation.'));
      };
    });

    const metaMsg: WireMetaMessage = {
      type: 'meta',
      transferId: input.transferId,
      senderRole: input.senderRole,
      senderName: sanitizeSenderName(input.senderName),
      targetPc: input.targetPc,
      taskTag: input.taskTag,
      note: sanitizeNote(input.note),
      fileName: cleanFileName,
      fileExt: cleanFileExt,
      mimeType: cleanMimeType,
      fileSize: input.file.size,
    };

    channel.send(JSON.stringify(metaMsg));

    let offset = 0;
    const totalBytes = input.file.size;
    let lastReportedPct = 0;

    while (offset < totalBytes) {
      if (channel.readyState !== 'open') {
        throw new Error('Direct Wi-Fi channel closed mid-transfer.');
      }

      if (channel.bufferedAmount > DC_HIGH_WATERMARK) {
        await waitForBufferedAmountLow(channel);
      }

      const end = Math.min(offset + DC_CHUNK_BYTES, totalBytes);
      const sliceBuffer = await input.file.slice(offset, end).arrayBuffer();
      channel.send(sliceBuffer);

      offset = end;
      const pct = Math.min(99, Math.round((offset / totalBytes) * 98) + 1);
      if (pct !== lastReportedPct) {
        lastReportedPct = pct;
        onPeerProgress?.(pct);
      }
    }

    channel.send(JSON.stringify({ type: 'eof' }));
    await ackPromise;
    onPeerProgress?.(100);
    cleanup();
    return true;
  } catch {
    cleanup();
    return false;
  }
}

/**
 * Attempts Direct Wi-Fi P2P WebRTC transfer to all matching online Office PCs.
 * Returns true if at least one matching PC received the complete original file.
 */
export async function sendFileViaDirectWifi(
  input: DirectWifiSendInput
): Promise<boolean> {
  if (input.peers.length === 0) return false;

  // Limit fan-out to 5 concurrent LAN PCs max
  const targets = input.peers.slice(0, 5);
  const progressByPeer = new Map<string, number>();

  const reportCombinedProgress = () => {
    if (!input.onProgress) return;
    let maxPct = 0;
    for (const val of progressByPeer.values()) {
      if (val > maxPct) maxPct = val;
    }
    input.onProgress(maxPct);
  };

  const results = await Promise.all(
    targets.map((peer) =>
      sendToSinglePeer(peer, input, (pct) => {
        progressByPeer.set(peer.sessionId, pct);
        reportCombinedProgress();
      })
    )
  );

  return results.some(Boolean);
}
