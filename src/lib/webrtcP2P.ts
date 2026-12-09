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
  writeBatch,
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
export const PRESENCE_STALE_MS = 45_000; // Online if heartbeat observed within 45s
export const WEBRTC_CONNECT_TIMEOUT_MS = 10_000; // 10-second connection timeout before Cloud fallback

const DC_CHUNK_BYTES = 64 * 1024; // 64 KiB binary slices (100% original uncompressed bytes)
const DC_HIGH_WATERMARK = 1024 * 1024; // 1 MiB
const DC_LOW_WATERMARK = 256 * 1024; // 256 KiB
const PC_SESSION_STORAGE_KEY = 'sitedrop_pc_session_id';

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ],
  iceCandidatePoolSize: 4,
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
 * Matches online Office PCs for a given Staff "Send To" target:
 * - "All PCs": connects to ANY online PC (regardless of its Receiving PC setting).
 * - Specific PC (Waqas / NAC / Laptop): connects to that PC (or any PC listening to "All PCs"),
 *   prioritizing exact matches first.
 */
export function filterMatchingPeers(
  peers: OnlineOfficePeer[],
  targetPc: TargetPc
): OnlineOfficePeer[] {
  if (peers.length === 0) return [];

  if (targetPc === 'All PCs') {
    return [...peers].sort((a, b) => b.lastSeenAtMs - a.lastSeenAtMs);
  }

  return peers
    .filter((peer) => peer.receivingPc === targetPc || peer.receivingPc === 'All PCs')
    .sort((a, b) => {
      const exactA = a.receivingPc === targetPc ? 1 : 0;
      const exactB = b.receivingPc === targetPc ? 1 : 0;
      if (exactB !== exactA) return exactB - exactA;
      return b.lastSeenAtMs - a.lastSeenAtMs;
    });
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
 * Live subscriber for Mobile / Staff Upload to track online Office PCs in real time.
 * Tracks local observation timestamps when heartbeats refresh so minor clock skew
 * between phones and Windows PCs never falsely marks an online PC as offline.
 */
export function subscribeOnlineOfficePeers(
  onPeersChange: (peers: OnlineOfficePeer[]) => void
): () => void {
  if (typeof RTCPeerConnection === 'undefined') {
    onPeersChange([]);
    return () => {};
  }

  interface TrackedPeer {
    sessionId: string;
    receivingPc: TargetPc;
    serverLastSeenMs: number;
    localObservedMs: number;
  }

  const tracked = new Map<string, TrackedPeer>();

  const emitFresh = () => {
    const now = Date.now();
    const fresh: OnlineOfficePeer[] = [];
    for (const peer of tracked.values()) {
      const ageByLocal = now - peer.localObservedMs;
      const ageByServer = peer.serverLastSeenMs > 0 ? Math.abs(now - peer.serverLastSeenMs) : 0;
      // Online if either heartbeat was observed recently locally OR server timestamp is fresh
      if (ageByLocal <= PRESENCE_STALE_MS || ageByServer <= PRESENCE_STALE_MS) {
        fresh.push({
          sessionId: peer.sessionId,
          receivingPc: peer.receivingPc,
          lastSeenAtMs: peer.localObservedMs,
        });
      }
    }
    onPeersChange(fresh);
  };

  const presenceQuery = query(
    collection(db, 'offices', SHARED_OFFICE_ID, 'presence'),
    where('officeId', '==', SHARED_OFFICE_ID),
    limit(20)
  );

  let isFirstSnapshot = true;

  const unsubscribe = onSnapshot(
    presenceQuery,
    (snapshot) => {
      const now = Date.now();
      const seenIds = new Set<string>();

      for (const docSnap of snapshot.docs) {
        const data = docSnap.data();
        const sessionId = typeof data.sessionId === 'string' ? data.sessionId : docSnap.id;
        if (!BLUEPRINT_LIMITS.ID_PATTERN.test(sessionId)) continue;
        seenIds.add(sessionId);

        const lastSeen = data.lastSeenAt as Timestamp | null | undefined;
        const serverLastSeenMs = lastSeen ? lastSeen.toMillis() : now;
        const prev = tracked.get(sessionId);

        let localObservedMs: number;
        if (isFirstSnapshot) {
          // On initial load, trust server timestamp (forgiving up to PRESENCE_STALE_MS)
          localObservedMs = serverLastSeenMs;
        } else if (!prev || prev.serverLastSeenMs !== serverLastSeenMs) {
          // Live heartbeat refresh arrived right now!
          localObservedMs = now;
        } else {
          localObservedMs = prev.localObservedMs;
        }

        tracked.set(sessionId, {
          sessionId,
          receivingPc: sanitizeTargetPc(data.receivingPc),
          serverLastSeenMs,
          localObservedMs,
        });
      }

      for (const existingId of Array.from(tracked.keys())) {
        if (!seenIds.has(existingId)) {
          tracked.delete(existingId);
        }
      }

      isFirstSnapshot = false;
      emitFresh();
    },
    () => {
      onPeersChange([]);
    }
  );

  // Re-evaluate staleness every 10 seconds in case a PC closed without deleting its presence doc
  const pruneTimer = window.setInterval(emitFresh, 10_000);

  return () => {
    unsubscribe();
    window.clearInterval(pruneTimer);
  };
}

/**
 * One-shot fallback lookup for online Office PCs matching targetPc.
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
      const lastSeen = data.lastSeenAt as Timestamp | null | undefined;
      const lastSeenAtMs = lastSeen ? lastSeen.toMillis() : now;
      if (Math.abs(now - lastSeenAtMs) <= PRESENCE_STALE_MS) {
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

    return filterMatchingPeers(freshPeers, targetPc);
  } catch {
    return [];
  }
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
 * Best-effort cleanup of a signal document and its Trickle ICE candidate subcollections.
 */
async function deleteSignalWithCandidates(signalId: string): Promise<void> {
  try {
    const offerCol = collection(
      db,
      'offices',
      SHARED_OFFICE_ID,
      'signals',
      signalId,
      'offerCandidates'
    );
    const answerCol = collection(
      db,
      'offices',
      SHARED_OFFICE_ID,
      'signals',
      signalId,
      'answerCandidates'
    );

    const [offerSnap, answerSnap] = await Promise.all([
      getDocs(query(offerCol, where('signalId', '==', signalId), limit(50))).catch(() => null),
      getDocs(query(answerCol, where('signalId', '==', signalId), limit(50))).catch(() => null),
    ]);

    const batch = writeBatch(db);
    offerSnap?.docs.forEach((d) => batch.delete(d.ref));
    answerSnap?.docs.forEach((d) => batch.delete(d.ref));
    batch.delete(doc(db, 'offices', SHARED_OFFICE_ID, 'signals', signalId));
    await batch.commit();
  } catch {
    try {
      await deleteDoc(doc(db, 'offices', SHARED_OFFICE_ID, 'signals', signalId));
    } catch {
      // Best-effort cleanup
    }
  }
}

/**
 * Writes a single Trickle ICE candidate to Firestore under the signal's candidate subcollection.
 */
async function writeIceCandidate(
  signalId: string,
  subcollection: 'offerCandidates' | 'answerCandidates',
  candidate: RTCIceCandidate
): Promise<void> {
  const candidateStr = candidate.candidate?.trim();
  if (!candidateStr || candidateStr.length > BLUEPRINT_LIMITS.ICE_CANDIDATE_MAX_LENGTH) {
    return;
  }

  const candId = generateShortId('ice');
  const candRef = doc(
    db,
    'offices',
    SHARED_OFFICE_ID,
    'signals',
    signalId,
    subcollection,
    candId
  );

  const sdpMid = (candidate.sdpMid ?? '').slice(0, 64);
  const rawLineIndex = typeof candidate.sdpMLineIndex === 'number' ? candidate.sdpMLineIndex : 0;
  const sdpMLineIndex = Math.max(0, Math.min(16, rawLineIndex));

  try {
    await setDoc(candRef, {
      officeId: SHARED_OFFICE_ID,
      signalId,
      candidate: candidateStr,
      sdpMid,
      sdpMLineIndex,
      createdAt: serverTimestamp(),
    });
  } catch {
    // Non-fatal if signal was already torn down
  }
}

/**
 * Listens for incoming WebRTC offers addressed to this Office PC session,
 * exchanges Trickle ICE candidates cleanly via Firestore, receives 100% uncompressed
 * original files over DataChannel, saves them locally, and invokes onFileReceived immediately.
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
  const activeCleanups = new Set<() => void>();
  let stopped = false;

  const handleOfferSignal = async (signalId: string, offerSdp: string) => {
    const signalRef = doc(db, 'offices', SHARED_OFFICE_ID, 'signals', signalId);
    const pc = new RTCPeerConnection(RTC_CONFIG);

    let unsubOfferCandidates: (() => void) | null = null;
    let idleTimer: number | null = null;
    let cleanedUp = false;
    let remoteDescriptionReady = false;
    const pendingRemoteCandidates: RTCIceCandidateInit[] = [];
    const seenCandidateIds = new Set<string>();

    const cleanup = () => {
      if (cleanedUp) return;
      cleanedUp = true;
      if (idleTimer !== null) {
        window.clearTimeout(idleTimer);
        idleTimer = null;
      }
      if (unsubOfferCandidates) {
        unsubOfferCandidates();
        unsubOfferCandidates = null;
      }
      activeCleanups.delete(cleanup);
      try {
        pc.close();
      } catch {
        // Ignore close errors
      }
    };

    activeCleanups.add(cleanup);

    const resetIdleTimer = (ms: number) => {
      if (idleTimer !== null) window.clearTimeout(idleTimer);
      idleTimer = window.setTimeout(cleanup, ms);
    };
    resetIdleTimer(25_000);

    // Trickle local PC ICE candidates (LAN host + STUN srflx) to Firestore immediately
    pc.onicecandidate = (event) => {
      if (!cleanedUp && event.candidate) {
        void writeIceCandidate(signalId, 'answerCandidates', event.candidate);
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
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
        resetIdleTimer(45_000);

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

              // Allow ACK to flush before closing and removing signaling docs
              window.setTimeout(() => {
                cleanup();
                void deleteSignalWithCandidates(signalId);
              }, 800);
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
        window.setTimeout(cleanup, 400);
      };
    };

    try {
      // Subscribe to sender's Trickle ICE candidates right away
      const offerCandidatesQuery = query(
        collection(
          db,
          'offices',
          SHARED_OFFICE_ID,
          'signals',
          signalId,
          'offerCandidates'
        ),
        where('signalId', '==', signalId),
        limit(50)
      );

      unsubOfferCandidates = onSnapshot(offerCandidatesQuery, (candSnap) => {
        if (cleanedUp) return;
        for (const candDoc of candSnap.docs) {
          if (seenCandidateIds.has(candDoc.id)) continue;
          seenCandidateIds.add(candDoc.id);
          const c = candDoc.data();
          if (typeof c.candidate !== 'string' || !c.candidate) continue;

          const init: RTCIceCandidateInit = {
            candidate: c.candidate,
            sdpMid: typeof c.sdpMid === 'string' && c.sdpMid.length > 0 ? c.sdpMid : null,
            sdpMLineIndex: typeof c.sdpMLineIndex === 'number' ? c.sdpMLineIndex : 0,
          };

          if (remoteDescriptionReady) {
            void pc.addIceCandidate(init).catch(() => {});
          } else {
            pendingRemoteCandidates.push(init);
          }
        }
      });

      await pc.setRemoteDescription({ type: 'offer', sdp: offerSdp });
      remoteDescriptionReady = true;

      for (const queued of pendingRemoteCandidates) {
        await pc.addIceCandidate(queued).catch(() => {});
      }
      pendingRemoteCandidates.length = 0;

      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);

      const finalAnswerSdp = pc.localDescription?.sdp || answer.sdp || '';
      if (!finalAnswerSdp || finalAnswerSdp.length > BLUEPRINT_LIMITS.SIGNAL_SDP_MAX_LENGTH) {
        cleanup();
        return;
      }

      // Publish answer SDP immediately; local ICE candidates trickle cleanly via answerCandidates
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

  let isFirstSnapshot = true;

  const unsubscribe = onSnapshot(
    signalsQuery,
    (snapshot) => {
      if (stopped) return;
      const now = Date.now();

      for (const change of snapshot.docChanges()) {
        if (change.type !== 'added' && change.type !== 'modified') continue;

        const docSnap = change.doc;
        const signalId = docSnap.id;
        if (handledSignalIds.has(signalId)) continue;

        const data = docSnap.data();
        if (data.targetSessionId !== sessionId) continue;
        if (data.status !== 'offer') continue;
        if (typeof data.offerSdp !== 'string' || data.offerSdp.length === 0) continue;

        // Only skip very old offers present on initial snapshot (> 2 min old) so
        // Windows <-> server clock skew NEVER causes fresh live offers to be ignored!
        if (isFirstSnapshot) {
          const createdAt = data.createdAt as Timestamp | null | undefined;
          if (createdAt && now - createdAt.toMillis() > 120_000) {
            handledSignalIds.add(signalId);
            void deleteSignalWithCandidates(signalId);
            continue;
          }
        }

        handledSignalIds.add(signalId);
        void handleOfferSignal(signalId, data.offerSdp);
      }

      isFirstSnapshot = false;
    },
    () => {
      // Signaling listener errors are non-fatal; Cloud transfers continue normally
    }
  );

  return () => {
    stopped = true;
    unsubscribe();
    for (const stopPeer of Array.from(activeCleanups)) {
      stopPeer();
    }
    activeCleanups.clear();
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
  let unsubscribeAnswerCandidates: (() => void) | null = null;
  let signalDocReady = false;
  let remoteDescriptionReady = false;
  let cleanedUp = false;

  const queuedLocalCandidates: RTCIceCandidate[] = [];
  const queuedRemoteCandidates: RTCIceCandidateInit[] = [];
  const seenAnswerCandIds = new Set<string>();

  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    if (unsubscribeSignal) {
      unsubscribeSignal();
      unsubscribeSignal = null;
    }
    if (unsubscribeAnswerCandidates) {
      unsubscribeAnswerCandidates();
      unsubscribeAnswerCandidates = null;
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
    void deleteSignalWithCandidates(signalId);
  };

  try {
    // Buffer any early local ICE candidates until signal doc exists, then trickle every candidate
    pc.onicecandidate = (event) => {
      if (cleanedUp || !event.candidate) return;
      if (signalDocReady) {
        void writeIceCandidate(signalId, 'offerCandidates', event.candidate);
      } else {
        queuedLocalCandidates.push(event.candidate);
      }
    };

    // 1. Strict 10-second connection timeout before auto-falling back to Cloud
    const openPromise = new Promise<void>((resolve, reject) => {
      const timeoutId = window.setTimeout(() => {
        reject(new Error('Direct Wi-Fi connection timed out after 10s.'));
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
      pc.oniceconnectionstatechange = () => {
        if (pc.iceConnectionState === 'failed') {
          done(new Error('Direct Wi-Fi ICE connection failed.'));
        }
      };
    });

    // 2. Create offer and write signal doc immediately (no artificial ICE cut-off!)
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);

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

    signalDocReady = true;
    for (const earlyCand of queuedLocalCandidates) {
      void writeIceCandidate(signalId, 'offerCandidates', earlyCand);
    }
    queuedLocalCandidates.length = 0;

    // 3. Subscribe to PC's Trickle ICE answer candidates
    const answerCandidatesQuery = query(
      collection(
        db,
        'offices',
        SHARED_OFFICE_ID,
        'signals',
        signalId,
        'answerCandidates'
      ),
      where('signalId', '==', signalId),
      limit(50)
    );

    unsubscribeAnswerCandidates = onSnapshot(answerCandidatesQuery, (candSnap) => {
      if (cleanedUp) return;
      for (const candDoc of candSnap.docs) {
        if (seenAnswerCandIds.has(candDoc.id)) continue;
        seenAnswerCandIds.add(candDoc.id);
        const c = candDoc.data();
        if (typeof c.candidate !== 'string' || !c.candidate) continue;

        const init: RTCIceCandidateInit = {
          candidate: c.candidate,
          sdpMid: typeof c.sdpMid === 'string' && c.sdpMid.length > 0 ? c.sdpMid : null,
          sdpMLineIndex: typeof c.sdpMLineIndex === 'number' ? c.sdpMLineIndex : 0,
        };

        if (remoteDescriptionReady) {
          void pc.addIceCandidate(init).catch(() => {});
        } else {
          queuedRemoteCandidates.push(init);
        }
      }
    });

    // 4. Listen for PC's answer SDP
    let remoteSetStarted = false;
    unsubscribeSignal = onSnapshot(signalRef, (snap) => {
      if (cleanedUp || remoteSetStarted || !snap.exists()) return;
      const data = snap.data();
      if (
        data.status === 'answer' &&
        typeof data.answerSdp === 'string' &&
        data.answerSdp.length > 0
      ) {
        remoteSetStarted = true;
        void pc
          .setRemoteDescription({ type: 'answer', sdp: data.answerSdp })
          .then(async () => {
            remoteDescriptionReady = true;
            for (const queued of queuedRemoteCandidates) {
              await pc.addIceCandidate(queued).catch(() => {});
            }
            queuedRemoteCandidates.length = 0;
          })
          .catch(() => {
            // Failure will trip openPromise timeout or connectionState failure
          });
      }
    });

    // Wait for Direct Wi-Fi channel to open (within 10-second timeout)
    await openPromise;

    // Connected! Stop signaling listeners immediately
    if (unsubscribeSignal) {
      unsubscribeSignal();
      unsubscribeSignal = null;
    }
    if (unsubscribeAnswerCandidates) {
      unsubscribeAnswerCandidates();
      unsubscribeAnswerCandidates = null;
    }

    // 5. Stream 100% original uncompressed file bytes over DataChannel
    const cleanFileName = sanitizeFileName(input.file.name);
    const cleanFileExt = extractSafeExtension(cleanFileName) || 'bin';
    const cleanMimeType = resolveSafeMimeType(cleanFileExt);

    const ackPromise = new Promise<void>((resolve, reject) => {
      const ackTimeout = window.setTimeout(() => {
        reject(new Error('Timed out waiting for PC confirmation.'));
      }, 20_000);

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
