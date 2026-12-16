import { listenForReturnPeer, receiveDirectReturns } from './directReturns';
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
  type OfficePcName,
  type PcDirectMessage,
  type SenderRole,
  type TargetPc,
  type TaskTag,
} from '../types';
import { auth, db } from './firebase';
import { saveLocalPcWifiMessage } from './localPcWifiStore';
import { saveLocalWifiTransfer } from './localWifiStore';
import {
  getInitialDisplayWifiStatus,
  isDirectWifiBlockedByNetwork,
  loadLastKnownLinkStatus,
  saveLastKnownLinkStatus,
  subscribeNetworkChanges,
  type DetectedNetworkKind,
} from './networkMode';
import {
  extractSafeExtension,
  inferExtensionFromMimeType,
  inferMimeTypeFromFile,
  resolveSafeMimeType,
  sanitizeFileName,
  sanitizeNote,
  sanitizeOfficePcName,
  sanitizeSenderAvatar,
  sanitizeSenderName,
  sanitizeSenderRole,
  sanitizeTargetPc,
  sanitizeUid,
} from './validation';
import { TransferCanceledError } from './lanTransfer';

export const PRESENCE_HEARTBEAT_MS = 15_000; // 15 seconds
export const PRESENCE_STALE_MS = 45_000; // Online if heartbeat observed within 45s
export const WEBRTC_CONNECT_TIMEOUT_MS = 10_000; // 10-second handshake timeout

const DC_CHUNK_BYTES = 64 * 1024; // 64 KiB binary slices (100% original uncompressed bytes)
const DC_HIGH_WATERMARK = 2 * 1024 * 1024; // 2 MiB max buffer for full LAN Wi-Fi throughput
const DC_LOW_WATERMARK = 512 * 1024; // 512 KiB bufferedAmountLowThreshold flow control
const DC_KEEPALIVE_MS = 5_000; // Keep pre-connected channel alive & detect drops
const DC_RECEIVER_IDLE_MS = 65_000; // Reap dead receiver channels after 65s with no ping/data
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
  operatorUid?: string;
  lastSeenAtMs: number;
}

export type WifiLinkStatus = 'checking' | 'connected' | 'cloud';

/**
 * Matches online Office PCs for a specific Staff "Send To" Office PC.
 */
export function filterMatchingPeers(
  peers: OnlineOfficePeer[],
  targetPc: TargetPc
): OnlineOfficePeer[] {
  if (peers.length === 0) return [];
  const normalizedTarget = typeof targetPc === 'string' ? targetPc.trim().toLowerCase() : '';
  if (!normalizedTarget || normalizedTarget === 'all pcs') return [];

  return peers
    .filter((peer) => peer.receivingPc.trim().toLowerCase() === normalizedTarget)
    .sort((a, b) => b.lastSeenAtMs - a.lastSeenAtMs);
}

/**
 * Matches ONLY online Office PCs actively logged in as the exact peer PC name
 * (used for private 1-on-1 PC-to-PC Direct Wi-Fi delivery).
 */
export function filterExactPcPeers(
  peers: OnlineOfficePeer[],
  targetPc: OfficePcName,
  excludeSessionId?: string
): OnlineOfficePeer[] {
  return peers
    .filter(
      (peer) =>
        peer.receivingPc === targetPc &&
        (!excludeSessionId || peer.sessionId !== excludeSessionId)
    )
    .sort((a, b) => b.lastSeenAtMs - a.lastSeenAtMs);
}

// Re-advertise this PC on demand when a return has no ready peer.
const presenceRefreshers = new Set<() => void>();
export function refreshReturnPresence() {
  for (const refresh of presenceRefreshers) refresh();
}

// A Firestore error terminates the subscription. Restart without disturbing
// channels that are already connected.
export function resilientListener(start: (failed: () => void) => () => void) {
  let stopped = false;
  let timer: number | undefined;
  let stop = () => {};
  let delay = 1000;
  const run = () => {
    if (stopped) return;
    const since = Date.now();
    stop = start(() => {
      if (stopped || timer !== undefined) return;
      if (Date.now() - since > 30000) delay = 1000;
      timer = window.setTimeout(() => {
        timer = undefined;
        stop();
        run();
      }, delay);
      delay = Math.min(30000, delay * 2);
    });
  };
  run();
  return () => {
    stopped = true;
    if (timer !== undefined) window.clearTimeout(timer);
    stop();
  };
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
    const operatorUid = sanitizeUid(auth.currentUser?.uid);
    if (!operatorUid) return;
    try {
      await ensureOfficeReady();
      if (stopped) return;
      await setDoc(presenceRef, {
        officeId: SHARED_OFFICE_ID,
        sessionId,
        operatorUid,
        receivingPc: currentPc,
        lastSeenAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch {
      // Non-fatal: retry on next 15s heartbeat tick
    }
  };

  let lastRefresh = 0;
  const refresh = () => {
    if (Date.now() - lastRefresh < 2000) return;
    lastRefresh = Date.now();
    void publish();
  };
  presenceRefreshers.add(refresh);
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
      presenceRefreshers.delete(refresh);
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
 * Signals `loaded = true` once the first Firestore presence snapshot arrives so the UI
 * stays in a neutral "Checking..." state on initial load instead of flashing "Cloud Mode".
 */
export function subscribeOnlineOfficePeers(
  onPeersChange: (peers: OnlineOfficePeer[], loaded: boolean) => void
): () => void {
  if (typeof RTCPeerConnection === 'undefined') {
    onPeersChange([], true);
    return () => {};
  }

  interface TrackedPeer {
    sessionId: string;
    receivingPc: TargetPc;
    operatorUid?: string;
    serverLastSeenMs: number;
    localObservedMs: number;
  }

  const tracked = new Map<string, TrackedPeer>();
  let hasLoadedOnce = false;

  const emitFresh = () => {
    if (!hasLoadedOnce) return;
    const now = Date.now();
    const fresh: OnlineOfficePeer[] = [];
    for (const peer of tracked.values()) {
      const ageByLocal = now - peer.localObservedMs;
      const ageByServer = peer.serverLastSeenMs > 0 ? Math.abs(now - peer.serverLastSeenMs) : 0;
      if (ageByLocal <= PRESENCE_STALE_MS || ageByServer <= PRESENCE_STALE_MS) {
        fresh.push({
          sessionId: peer.sessionId,
          receivingPc: peer.receivingPc,
          operatorUid: peer.operatorUid,
          lastSeenAtMs: peer.localObservedMs,
        });
      }
    }
    onPeersChange(fresh, true);
  };

  const presenceQuery = query(
    collection(db, 'offices', SHARED_OFFICE_ID, 'presence'),
    where('officeId', '==', SHARED_OFFICE_ID)
  );

  let isFirstSnapshot = true;

  const unsubscribe = resilientListener(retry => onSnapshot(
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
          localObservedMs = serverLastSeenMs;
        } else if (!prev || prev.serverLastSeenMs !== serverLastSeenMs) {
          localObservedMs = now;
        } else {
          localObservedMs = prev.localObservedMs;
        }

        tracked.set(sessionId, {
          sessionId,
          receivingPc: sanitizeTargetPc(data.receivingPc),
          operatorUid: sanitizeUid(data.operatorUid) || undefined,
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
      hasLoadedOnce = true;
      emitFresh();
    },
    () => {
      hasLoadedOnce = true;
      emitFresh();
      retry();
    }
  ));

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
      where('officeId', '==', SHARED_OFFICE_ID)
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
            operatorUid: sanitizeUid(data.operatorUid) || undefined,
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
  channelKind?: 'staff' | 'pc';
  fromPc?: OfficePcName;
  pairKey?: string;
  senderUid?: string;
  senderRole: SenderRole;
  senderName: string;
  senderAvatar?: string;
  senderDeviceId?: string;
  targetPc: TargetPc;
  taskTag: TaskTag;
  note: string;
  fileName: string;
  fileExt: string;
  mimeType: string;
  fileSize: number;
  voiceNoteMimeType?: string;
  voiceNoteDurationSec?: number;
}

interface WireControlMessage {
  type: 'eof' | 'ack' | 'error' | 'ping' | 'pong' | 'voice_chunk';
  transferId?: string;
  message?: string;
  data?: string;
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
 * exchanges Trickle ICE candidates cleanly via Firestore, keeps pre-connected
 * DataChannels open across multiple file transfers, receives 100% uncompressed
 * original files, saves them locally, and invokes onFileReceived immediately.
 */
export function startWebRtcReceiver(options: {
  sessionId: string;
  onFileReceived: (transfer: FileTransfer) => void;
  onPcMessageReceived?: (message: PcDirectMessage) => void;
}): () => void {
  const { sessionId, onFileReceived, onPcMessageReceived } = options;
  if (typeof RTCPeerConnection === 'undefined') {
    return () => {};
  }

  const handledSignalIds = new Set<string>();
  const activeCleanups = new Set<() => void>();
  let stopped = false;

  const handleOfferSignal = async (
    signalId: string,
    offerSdp: string,
    authenticatedSignalSenderUid: string
  ) => {
    const signalRef = doc(db, 'offices', SHARED_OFFICE_ID, 'signals', signalId);
    const pc = new RTCPeerConnection(RTC_CONFIG);

    let unsubOfferCandidates: (() => void) | null = null;
    let watchdogTimer: number | null = null;
    let cleanedUp = false;
    let remoteDescriptionReady = false;
    const pendingRemoteCandidates: RTCIceCandidateInit[] = [];
    const seenCandidateIds = new Set<string>();

    let detachReturnPeer = () => {};
    const cleanup = () => {
      if (cleanedUp) return;
      detachReturnPeer();
      cleanedUp = true;
      if (watchdogTimer !== null) {
        window.clearTimeout(watchdogTimer);
        watchdogTimer = null;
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

    const resetWatchdog = (ms: number) => {
      if (watchdogTimer !== null) window.clearTimeout(watchdogTimer);
      watchdogTimer = window.setTimeout(cleanup, ms);
    };
    // Initial handshake guard: clean up if phone never finishes connecting within 20s
    resetWatchdog(20_000);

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
      if (channel.label === 'sitedrop') {
        detachReturnPeer = listenForReturnPeer(channel, pc, authenticatedSignalSenderUid, auth.currentUser?.uid || '');
      }

      let meta: WireMetaMessage | null = null;
      const binaryChunks: BlobPart[] = [];
      const voiceChunks: string[] = [];
      let receivedBytes = 0;
      let chain: Promise<void> = Promise.resolve();

      channel.onopen = () => {
        // Pre-connected channel is open! Switch to keepalive watchdog and clean up signaling docs.
        resetWatchdog(DC_RECEIVER_IDLE_MS);
        window.setTimeout(() => {
          if (unsubOfferCandidates) {
            unsubOfferCandidates();
            unsubOfferCandidates = null;
          }
          void deleteSignalWithCandidates(signalId);
        }, 1_500);
      };

      channel.onmessage = (msgEvent) => {
        resetWatchdog(DC_RECEIVER_IDLE_MS);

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
              voiceChunks.length = 0;
              receivedBytes = 0;
              return;
            }

            const ctrl = parsed as WireControlMessage;

            if (ctrl.type === 'voice_chunk' && meta && typeof ctrl.data === 'string') {
              voiceChunks.push(ctrl.data);
              return;
            }

            if (ctrl.type === 'ping') {
              try {
                if (channel.readyState === 'open') {
                  channel.send(JSON.stringify({ type: 'pong' }));
                }
              } catch {
                // Ignore
              }
              return;
            }

            if (ctrl.type === 'eof' && meta) {
              const currentMeta = meta;
              const chunksToSave = binaryChunks.slice();
              const voiceNoteData = voiceChunks.join('').slice(
                0,
                BLUEPRINT_LIMITS.VOICE_NOTE_MAX_BASE64_LENGTH
              );
              const bytesGot = receivedBytes;

              // Reset immediately so the same open channel is ready for the next file
              meta = null;
              binaryChunks.length = 0;
              voiceChunks.length = 0;
              receivedBytes = 0;

              if (bytesGot !== currentMeta.fileSize) {
                try {
                  channel.send(
                    JSON.stringify({
                      type: 'error',
                      transferId: currentMeta.transferId,
                      message: 'Incomplete file transfer received.',
                    })
                  );
                } catch {
                  // Ignore
                }
                return;
              }

              // Reassemble 100% original uncompressed bytes into a Blob
              const safeName = sanitizeFileName(currentMeta.fileName);
              const safeExt =
                extractSafeExtension(safeName) ||
                currentMeta.fileExt ||
                inferExtensionFromMimeType(currentMeta.mimeType) ||
                'bin';
              const safeMime =
                inferMimeTypeFromFile(safeName, currentMeta.mimeType) ||
                resolveSafeMimeType(safeExt) ||
                'application/octet-stream';
              const blob = new Blob(chunksToSave, { type: safeMime });

              const safeFromPc = sanitizeOfficePcName(currentMeta.fromPc);
              const safeToPc = sanitizeOfficePcName(currentMeta.targetPc);
              const isPcChannel =
                currentMeta.channelKind === 'pc' &&
                Boolean(safeFromPc) &&
                Boolean(safeToPc) &&
                safeFromPc !== safeToPc;

              // Bind WebRTC sender identity strictly to the authenticated Firestore signal UID
              const claimedSenderUid = sanitizeUid(currentMeta.senderUid);
              if (
                authenticatedSignalSenderUid &&
                claimedSenderUid &&
                claimedSenderUid !== authenticatedSignalSenderUid
              ) {
                try {
                  channel.send(
                    JSON.stringify({
                      type: 'error',
                      transferId: currentMeta.transferId,
                      message: 'Authenticated sender identity mismatch.',
                    })
                  );
                } catch {
                  // Ignore
                }
                return;
              }
              const verifiedSenderUid = authenticatedSignalSenderUid;

              if (isPcChannel) {
                const fromPc = safeFromPc;
                const toPc = safeToPc;
                const pairKey =
                  typeof currentMeta.pairKey === 'string' && currentMeta.pairKey.length > 0
                    ? currentMeta.pairKey
                    : [fromPc, toPc]
                        .map((name) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-'))
                        .sort()
                        .join('__');

                const pcMsg = await saveLocalPcWifiMessage({
                  id: currentMeta.transferId,
                  senderUid: verifiedSenderUid || undefined,
                  pairKey,
                  fromPc,
                  toPc,
                  fileName: safeName,
                  fileExt: safeExt,
                  mimeType: safeMime,
                  fileSize: blob.size,
                  note: sanitizeNote(currentMeta.note || ''),
                  voiceNoteData,
                  voiceNoteMimeType:
                    typeof currentMeta.voiceNoteMimeType === 'string'
                      ? currentMeta.voiceNoteMimeType.slice(
                          0,
                          BLUEPRINT_LIMITS.VOICE_NOTE_MIME_MAX_LENGTH
                        )
                      : '',
                  voiceNoteDurationSec:
                    typeof currentMeta.voiceNoteDurationSec === 'number'
                      ? currentMeta.voiceNoteDurationSec
                      : 0,
                  blob,
                });

                if (!stopped && onPcMessageReceived) {
                  onPcMessageReceived(pcMsg);
                }
              } else {
                const senderRole: SenderRole = sanitizeSenderRole(currentMeta.senderRole);
                const taskTag: TaskTag =
                  currentMeta.taskTag === 'Print' || currentMeta.taskTag === 'Email'
                    ? currentMeta.taskTag
                    : 'Save';

                const transfer = await saveLocalWifiTransfer({
                  id: currentMeta.transferId,
                  senderUid: verifiedSenderUid || undefined,
                  senderRole,
                  senderName: sanitizeSenderName(currentMeta.senderName || ''),
                  senderAvatar: sanitizeSenderAvatar(currentMeta.senderAvatar),
                  senderDeviceId:
                    typeof currentMeta.senderDeviceId === 'string'
                      ? currentMeta.senderDeviceId.slice(0, BLUEPRINT_LIMITS.ID_MAX_LENGTH)
                      : '',
                  fileName: safeName,
                  fileExt: safeExt,
                  mimeType: safeMime,
                  fileSize: blob.size,
                  taskTag,
                  note: sanitizeNote(currentMeta.note || ''),
                  targetPc: sanitizeTargetPc(currentMeta.targetPc),
                  voiceNoteData,
                  voiceNoteMimeType:
                    typeof currentMeta.voiceNoteMimeType === 'string'
                      ? currentMeta.voiceNoteMimeType.slice(
                          0,
                          BLUEPRINT_LIMITS.VOICE_NOTE_MIME_MAX_LENGTH
                        )
                      : '',
                  voiceNoteDurationSec:
                    typeof currentMeta.voiceNoteDurationSec === 'number'
                      ? currentMeta.voiceNoteDurationSec
                      : 0,
                  blob,
                });

                if (!stopped) {
                  onFileReceived(transfer);
                }
              }

              try {
                if (channel.readyState === 'open') {
                  channel.send(
                    JSON.stringify({
                      type: 'ack',
                      transferId: currentMeta.transferId,
                    })
                  );
                }
              } catch {
                // Ignore
              }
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
      channel.onclose = () => cleanup();
    };

    try {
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
    where('targetSessionId', '==', sessionId),
    limit(25)
  );

  let isFirstSnapshot = true;

  const unsubscribe = resilientListener(retry => onSnapshot(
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

        if (isFirstSnapshot) {
          const createdAt = data.createdAt as Timestamp | null | undefined;
          if (createdAt && now - createdAt.toMillis() > 120_000) {
            handledSignalIds.add(signalId);
            void deleteSignalWithCandidates(signalId);
            continue;
          }
        }

        const authenticatedSenderUid = sanitizeUid(data.senderUid);
        if (!authenticatedSenderUid) {
          handledSignalIds.add(signalId);
          void deleteSignalWithCandidates(signalId);
          continue;
        }

        handledSignalIds.add(signalId);
        void handleOfferSignal(signalId, data.offerSdp, authenticatedSenderUid);
      }

      isFirstSnapshot = false;
    },
    retry
  ));

  return () => {
    stopped = true;
    unsubscribe();
    for (const stopPeer of Array.from(activeCleanups)) {
      stopPeer();
    }
    activeCleanups.clear();
  };
}

export interface DirectWifiFilePayload {
  file: File;
  transferId: string;
  channelKind?: 'staff' | 'pc';
  fromPc?: OfficePcName;
  pairKey?: string;
  senderUid?: string;
  senderRole: SenderRole;
  senderName: string;
  senderAvatar?: string;
  senderDeviceId?: string;
  targetPc: TargetPc;
  taskTag: TaskTag;
  note: string;
  voiceNoteData?: string;
  voiceNoteMimeType?: string;
  voiceNoteDurationSec?: number;
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
}

export interface DirectWifiSendInput extends DirectWifiFilePayload {
  peers: OnlineOfficePeer[];
}

function waitForBufferedAmountLow(
  channel: RTCDataChannel,
  signal?: AbortSignal
): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new TransferCanceledError());
  }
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
    const onSignalAbort = () => {
      cleanup();
      reject(new TransferCanceledError());
    };
    const cleanup = () => {
      channel.removeEventListener('bufferedamountlow', onLow);
      channel.removeEventListener('close', onAbort);
      channel.removeEventListener('error', onAbort);
      signal?.removeEventListener('abort', onSignalAbort);
    };
    channel.addEventListener('bufferedamountlow', onLow);
    channel.addEventListener('close', onAbort);
    channel.addEventListener('error', onAbort);
    signal?.addEventListener('abort', onSignalAbort, { once: true });
  });
}

/**
 * Streams a 100% uncompressed original file immediately over an already-open DataChannel.
 */
async function streamFileOverOpenChannel(
  channel: RTCDataChannel,
  input: DirectWifiFilePayload,
  onPeerProgress?: (percent: number) => void
): Promise<boolean> {
  if (input.signal?.aborted) {
    throw new TransferCanceledError();
  }
  if (channel.readyState !== 'open') return false;

  const cleanFileName = sanitizeFileName(input.file.name);
  const cleanFileExt =
    extractSafeExtension(cleanFileName) || inferExtensionFromMimeType(input.file.type) || 'bin';
  const cleanMimeType =
    inferMimeTypeFromFile(cleanFileName, input.file.type) || resolveSafeMimeType(cleanFileExt);

  let cleanupAckListeners = () => {};
  const ackPromise = new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      cleanupAckListeners();
      resolve(ok);
    };

    const ackTimeout = window.setTimeout(() => {
      finish(false);
    }, 25_000);

    const onMessage = (evt: MessageEvent) => {
      if (typeof evt.data !== 'string') return;
      try {
        const parsed = JSON.parse(evt.data) as WireControlMessage;
        if (
          parsed.type === 'ack' &&
          (!parsed.transferId || parsed.transferId === input.transferId)
        ) {
          finish(true);
        } else if (
          parsed.type === 'error' &&
          (!parsed.transferId || parsed.transferId === input.transferId)
        ) {
          finish(false);
        }
      } catch {
        // Ignore non-JSON or unrelated control frames
      }
    };

    const onClose = () => {
      finish(false);
    };

    cleanupAckListeners = () => {
      window.clearTimeout(ackTimeout);
      channel.removeEventListener('message', onMessage);
      channel.removeEventListener('close', onClose);
      channel.removeEventListener('error', onClose);
      input.signal?.removeEventListener('abort', onClose);
    };

    channel.addEventListener('message', onMessage);
    channel.addEventListener('close', onClose);
    channel.addEventListener('error', onClose);
    input.signal?.addEventListener('abort', onClose, { once: true });
  });

  try {
    const metaMsg: WireMetaMessage = {
      type: 'meta',
      transferId: input.transferId,
      channelKind: input.channelKind || 'staff',
      fromPc: input.fromPc,
      pairKey: input.pairKey,
      senderUid: sanitizeUid(input.senderUid) || sanitizeUid(auth.currentUser?.uid),
      senderRole: input.senderRole,
      senderName: sanitizeSenderName(input.senderName),
      senderAvatar: sanitizeSenderAvatar(input.senderAvatar),
      senderDeviceId: input.senderDeviceId || '',
      targetPc: input.targetPc,
      taskTag: input.taskTag,
      note: sanitizeNote(input.note),
      fileName: cleanFileName,
      fileExt: cleanFileExt,
      mimeType: cleanMimeType,
      fileSize: input.file.size,
      voiceNoteMimeType: input.voiceNoteMimeType || '',
      voiceNoteDurationSec: input.voiceNoteDurationSec || 0,
    };

    channel.send(JSON.stringify(metaMsg));

    // Stream optional voice note Base64 in safe 32 KB string frames
    if (input.voiceNoteData && input.voiceNoteData.length > 0) {
      const voiceSliceSize = 32_000;
      for (let v = 0; v < input.voiceNoteData.length; v += voiceSliceSize) {
        if (channel.readyState !== 'open') {
          throw new Error('Direct Wi-Fi channel closed mid-transfer.');
        }
        channel.send(
          JSON.stringify({
            type: 'voice_chunk',
            transferId: input.transferId,
            data: input.voiceNoteData.slice(v, v + voiceSliceSize),
          })
        );
      }
    }

    let offset = 0;
    const totalBytes = input.file.size;
    let lastReportedPct = 0;

    while (offset < totalBytes) {
      if (input.signal?.aborted) {
        throw new TransferCanceledError();
      }
      if (channel.readyState !== 'open') {
        throw new Error('Direct Wi-Fi channel closed mid-transfer.');
      }

      if (channel.bufferedAmount > DC_HIGH_WATERMARK) {
        await waitForBufferedAmountLow(channel, input.signal);
      }

      if (input.signal?.aborted) {
        throw new TransferCanceledError();
      }

      const end = Math.min(offset + DC_CHUNK_BYTES, totalBytes);
      const sliceBuffer = await input.file.slice(offset, end).arrayBuffer();
      if (input.signal?.aborted) {
        throw new TransferCanceledError();
      }
      channel.send(sliceBuffer);

      offset = end;
      const pct = Math.min(99, Math.round((offset / totalBytes) * 98) + 1);
      if (pct !== lastReportedPct) {
        lastReportedPct = pct;
        onPeerProgress?.(pct);
      }
    }

    if (input.signal?.aborted) {
      throw new TransferCanceledError();
    }

    channel.send(JSON.stringify({ type: 'eof', transferId: input.transferId }));
    const acked = await ackPromise;
    if (input.signal?.aborted) {
      throw new TransferCanceledError();
    }
    if (!acked) return false;
    onPeerProgress?.(100);
    return true;
  } catch (err) {
    if (err instanceof TransferCanceledError || input.signal?.aborted) {
      throw new TransferCanceledError();
    }
    return false;
  } finally {
    cleanupAckListeners();
  }
}

interface ManagedPeerLink {
  sessionId: string;
  state: 'connecting' | 'open' | 'failed';
  wasEverOpen: boolean;
  pc: RTCPeerConnection | null;
  channel: RTCDataChannel | null;
  connectPromise: Promise<boolean>;
  close: () => void;
}

/**
 * Background WebRTC pre-connection pool for Staff Upload.
 * Automatically pre-connects DataChannels to matching online Office PCs while the user
 * picks a file or writes a note, keeps them warm with keepalive pings, auto-reconnects
 * if a connected channel drops, and streams files with ZERO handshake delay on Send.
 */
export class DirectWifiPreconnector {
  private links = new Map<string, ManagedPeerLink>();
  private currentTargetPeers: OnlineOfficePeer[] = [];
  private presenceLoaded = false;
  private status: WifiLinkStatus;
  private networkBlocked: boolean;
  private destroyed = false;
  private reconnectTimer: number | null = null;
  private unsubscribeNetwork: (() => void) | null = null;
  private openWaiters = new Set<() => void>();
  private onStatusChange: (status: WifiLinkStatus) => void;

  private readonly receiveOfficeReturns: boolean;

  constructor(onStatusChange: (status: WifiLinkStatus) => void, options?: { receiveOfficeReturns: boolean }) {
    this.receiveOfficeReturns = options?.receiveOfficeReturns === true;
    this.onStatusChange = onStatusChange;
    this.networkBlocked = isDirectWifiBlockedByNetwork();
    this.status = getInitialDisplayWifiStatus();

    this.unsubscribeNetwork = subscribeNetworkChanges(this.handleNetworkEvent);
  }

  private notifyChannelOpened() {
    if (this.openWaiters.size === 0) return;
    const waiters = Array.from(this.openWaiters);
    this.openWaiters.clear();
    for (const notify of waiters) {
      notify();
    }
  }

  private isLinkHealthyOpen(link: ManagedPeerLink | undefined): boolean {
    if (!link || link.state !== 'open' || link.channel?.readyState !== 'open') {
      return false;
    }
    const connState = link.pc?.connectionState;
    if (connState === 'failed' || connState === 'closed' || connState === 'disconnected') {
      return false;
    }
    const iceState = link.pc?.iceConnectionState;
    if (iceState === 'failed' || iceState === 'closed' || iceState === 'disconnected') {
      return false;
    }
    return true;
  }

  private handleNetworkEvent = (
    kind: DetectedNetworkKind,
    reason: 'connection' | 'online' | 'offline' | 'visible'
  ) => {
    if (this.destroyed) return;
    const shouldBlock = kind === 'cellular' || kind === 'offline';

    if (shouldBlock) {
      this.networkBlocked = true;
      this.closeAllLinks();
      if (this.status !== 'cloud') {
        this.status = 'cloud';
        this.onStatusChange('cloud');
      }
      return;
    }

    const wasBlocked = this.networkBlocked;
    this.networkBlocked = false;

    // Switching back from cellular/offline to Wi-Fi: restore last-known status immediately
    // while silently re-connecting WebRTC in the background (no "Checking..." flash).
    if (wasBlocked) {
      const restored = loadLastKnownLinkStatus();
      if (this.status !== restored) {
        this.status = restored;
        this.onStatusChange(restored);
      }
    }

    // Returning from mobile Gallery picker / background on Wi-Fi: probe existing DataChannels
    // immediately so any channel suspended by the OS is torn down and reconnected right away.
    if (reason === 'visible') {
      for (const [sessionId, link] of Array.from(this.links.entries())) {
        if (link.state === 'open') {
          if (!this.isLinkHealthyOpen(link)) {
            link.close();
            this.links.delete(sessionId);
            continue;
          }
          try {
            link.channel?.send(JSON.stringify({ type: 'ping' }));
          } catch {
            link.close();
            this.links.delete(sessionId);
          }
        }
      }
    }

    this.retryDisconnected();
  };

  private closeAllLinks() {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    for (const link of this.links.values()) {
      link.close();
    }
    this.links.clear();
  }

  isDisabledByNetwork(): boolean {
    return this.networkBlocked;
  }

  getStatus(): WifiLinkStatus {
    return this.status;
  }

  hasOpenChannel(): boolean {
    if (this.networkBlocked) return false;
    for (const peer of this.currentTargetPeers) {
      const link = this.links.get(peer.sessionId);
      if (this.isLinkHealthyOpen(link)) {
        return true;
      }
    }
    return false;
  }

  isConnecting(): boolean {
    if (this.networkBlocked) return false;
    for (const peer of this.currentTargetPeers) {
      const link = this.links.get(peer.sessionId);
      if (link && link.state === 'connecting') {
        return true;
      }
    }
    return false;
  }

  /**
   * Waits up to `timeoutMs` for a Direct Wi-Fi DataChannel to open:
   * - Already open -> resolves `true` immediately (0ms).
   * - Cellular SIM / offline or no online target peers -> resolves `false` immediately (0ms).
   * - Otherwise triggers a fresh connection attempt if not already connecting and resolves `true`
   *   the instant a channel opens, or `false` if all attempts fail or `timeoutMs` expires.
   */
  async waitForOpenChannel(timeoutMs = 2_500): Promise<boolean> {
    if (this.destroyed) return false;
    if (this.hasOpenChannel()) return true;

    if (this.networkBlocked || isDirectWifiBlockedByNetwork()) {
      return false;
    }
    if (this.currentTargetPeers.length === 0 || typeof RTCPeerConnection === 'undefined') {
      return false;
    }

    // Trigger immediate reconnect for any closed/failed/missing target peers
    this.retryDisconnected();
    if (this.hasOpenChannel()) return true;

    const connectingLinks = this.currentTargetPeers
      .map((peer) => this.links.get(peer.sessionId))
      .filter((link): link is ManagedPeerLink => Boolean(link && link.state === 'connecting'));

    if (connectingLinks.length === 0) {
      return this.hasOpenChannel();
    }

    return new Promise<boolean>((resolve) => {
      let settled = false;
      let timerId: number | null = null;

      const finish = (opened: boolean) => {
        if (settled) return;
        settled = true;
        this.openWaiters.delete(onChannelOpened);
        if (timerId !== null) {
          window.clearTimeout(timerId);
          timerId = null;
        }
        resolve(opened);
      };

      const onChannelOpened = () => {
        if (this.hasOpenChannel()) {
          finish(true);
        }
      };

      this.openWaiters.add(onChannelOpened);

      // Re-check in case a channel opened synchronously before listener registration
      if (this.hasOpenChannel()) {
        finish(true);
        return;
      }

      timerId = window.setTimeout(() => {
        finish(this.hasOpenChannel());
      }, timeoutMs);

      // If all connecting handshakes finish early (either succeeded or all failed), settle immediately
      void Promise.all(connectingLinks.map((link) => link.connectPromise)).then(() => {
        finish(this.hasOpenChannel());
      });
    });
  }

  private emitStatus() {
    if (this.networkBlocked) {
      if (this.status !== 'cloud') {
        this.status = 'cloud';
        this.onStatusChange('cloud');
      }
      return;
    }

    // While presence hasn't loaded yet, silently hold last-known status (zero "Checking..." flash)
    if (!this.presenceLoaded) {
      return;
    }

    let next: 'connected' | 'cloud' | null = null;
    if (this.currentTargetPeers.length === 0) {
      next = 'cloud';
    } else {
      let anyOpen = false;
      let anyConnecting = false;
      for (const peer of this.currentTargetPeers) {
        const link = this.links.get(peer.sessionId);
        if (link?.state === 'open' && link.channel?.readyState === 'open') {
          anyOpen = true;
          break;
        }
        if (link?.state === 'connecting') {
          anyConnecting = true;
        }
      }

      if (anyOpen) {
        next = 'connected';
      } else if (!anyConnecting) {
        next = 'cloud';
      }
      // If still connecting in the background, keep showing the last-known status without flashing "Checking..."
    }

    if (next) {
      saveLastKnownLinkStatus(next);
      if (next !== this.status) {
        this.status = next;
        this.onStatusChange(next);
      }
    }
  }

  /**
   * Synchronizes background pre-connected links with the currently matching online PCs.
   */
  syncTargetPeers(targetPeers: OnlineOfficePeer[], presenceLoaded: boolean) {
    if (this.destroyed) return;
    this.presenceLoaded = presenceLoaded;
    const capped = targetPeers.slice(0, 5);
    this.currentTargetPeers = capped;

    // On cellular SIM data or offline, skip all WebRTC signaling & peer connections immediately
    if (this.networkBlocked) {
      this.closeAllLinks();
      this.emitStatus();
      return;
    }

    const wantedIds = new Set(capped.map((p) => p.sessionId));

    // Close any link that is no longer targeted or went offline
    for (const [sessionId, link] of Array.from(this.links.entries())) {
      if (!wantedIds.has(sessionId)) {
        link.close();
        this.links.delete(sessionId);
      }
    }

    // Start background pre-connection for newly detected matching PCs
    if (presenceLoaded && typeof RTCPeerConnection !== 'undefined') {
      for (const peer of capped) {
        // The initial handshake may fail before the phone is ready.
        // Retry on the next presence update, even if it never opened.
        const previous = this.links.get(peer.sessionId);
        if (this.receiveOfficeReturns && previous && (previous.state === 'failed' ||
            (previous.state === 'open' && !this.isLinkHealthyOpen(previous)))) {
          previous.close();
          this.links.delete(peer.sessionId);
        }
        if (!this.links.has(peer.sessionId)) {
          this.startPeerConnection(peer);
        }
      }
    }

    this.emitStatus();
  }

  /**
   * Clears previously failed attempts (e.g. when device wakes up or rejoins Wi-Fi)
   * and re-attempts background pre-connection to online target PCs.
   */
  retryDisconnected() {
    if (this.destroyed || this.networkBlocked) return;
    if (!this.presenceLoaded && this.currentTargetPeers.length === 0) return;

    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    for (const [sessionId, link] of Array.from(this.links.entries())) {
      if (link.state === 'failed' || (link.state === 'open' && !this.isLinkHealthyOpen(link))) {
        link.close();
        this.links.delete(sessionId);
      }
    }
    this.syncTargetPeers(this.currentTargetPeers, this.presenceLoaded || this.currentTargetPeers.length > 0);
  }

  private scheduleReconnect(peer: OnlineOfficePeer) {
    if (this.destroyed || this.networkBlocked) return;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
    }
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      if (this.destroyed || this.networkBlocked) return;
      const stillWanted = this.currentTargetPeers.some((p) => p.sessionId === peer.sessionId);
      if (!stillWanted) return;
      const existing = this.links.get(peer.sessionId);
      if (existing?.state === 'connecting' || this.isLinkHealthyOpen(existing)) {
        return;
      }
      if (existing) {
        existing.close();
        this.links.delete(peer.sessionId);
      }
      this.startPeerConnection(peer, true);
      this.emitStatus();
    }, 750);
  }

  private startPeerConnection(peer: OnlineOfficePeer, recovery = false) {
    const signalId = generateShortId('sig');
    const signalRef = doc(db, 'offices', SHARED_OFFICE_ID, 'signals', signalId);
    const pc = new RTCPeerConnection(RTC_CONFIG);
    const channel = pc.createDataChannel('sitedrop', { ordered: true });
    channel.binaryType = 'arraybuffer';
    channel.bufferedAmountLowThreshold = DC_LOW_WATERMARK;

    let unsubscribeSignal: (() => void) | null = null;
    let unsubscribeAnswerCandidates: (() => void) | null = null;
    let pingTimer: number | null = null;
    let connectTimeoutId: number | null = null;
    let settleOpen: ((opened: boolean) => void) | null = null;
    let signalDocReady = false;
    let remoteDescriptionReady = false;
    let closed = false;

    const queuedLocalCandidates: RTCIceCandidate[] = [];
    const queuedRemoteCandidates: RTCIceCandidateInit[] = [];
    const seenAnswerCandIds = new Set<string>();

    const stopSignalingListeners = () => {
      if (unsubscribeSignal) {
        unsubscribeSignal();
        unsubscribeSignal = null;
      }
      if (unsubscribeAnswerCandidates) {
        unsubscribeAnswerCandidates();
        unsubscribeAnswerCandidates = null;
      }
    };

    const closeLink = () => {
      if (closed) return;
      closed = true;
      if (connectTimeoutId !== null) {
        window.clearTimeout(connectTimeoutId);
        connectTimeoutId = null;
      }
      if (settleOpen) {
        const resolveFn = settleOpen;
        settleOpen = null;
        resolveFn(false);
      }
      stopSignalingListeners();
      if (pingTimer !== null) {
        window.clearInterval(pingTimer);
        pingTimer = null;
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
      if (signalDocReady) {
        void deleteSignalWithCandidates(signalId);
      }
    };

    const managed: ManagedPeerLink = {
      sessionId: peer.sessionId,
      state: 'connecting',
      wasEverOpen: false,
      pc,
      channel,
      connectPromise: Promise.resolve(false),
      close: closeLink,
    };

    this.links.set(peer.sessionId, managed);

    pc.onicecandidate = (event) => {
      if (closed || !event.candidate) return;
      if (signalDocReady) {
        void writeIceCandidate(signalId, 'offerCandidates', event.candidate);
      } else {
        queuedLocalCandidates.push(event.candidate);
      }
    };

    const handleDropAfterOpen = () => {
      if (closed) return;
      const shouldReconnect = managed.wasEverOpen;
      managed.state = 'failed';
      closeLink();
      this.emitStatus();
      if (shouldReconnect && !this.destroyed) {
        this.scheduleReconnect(peer);
      }
    };

    const failHandshake = () => {
      if (closed) return;
      managed.state = 'failed';
      closeLink();
      this.emitStatus();
      if (this.receiveOfficeReturns && !recovery) this.scheduleReconnect(peer);
    };

    managed.connectPromise = (async (): Promise<boolean> => {
      try {
        const openPromise = new Promise<boolean>((resolve) => {
          let settled = false;
          const done = (opened: boolean) => {
            if (settled) return;
            settled = true;
            settleOpen = null;
            if (connectTimeoutId !== null) {
              window.clearTimeout(connectTimeoutId);
              connectTimeoutId = null;
            }
            resolve(opened);
          };

          settleOpen = done;
          connectTimeoutId = window.setTimeout(() => {
            done(false);
            // setDoc may still be awaiting a server ACK when offline.
            failHandshake();
          }, WEBRTC_CONNECT_TIMEOUT_MS);

          channel.onopen = () => done(true);
          channel.onerror = () => done(false);
          pc.onconnectionstatechange = () => {
            if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
              if (managed.state === 'connecting') {
                done(false);
              } else {
                handleDropAfterOpen();
              }
            }
          };
          pc.oniceconnectionstatechange = () => {
            if (pc.iceConnectionState === 'failed') {
              if (managed.state === 'connecting') {
                done(false);
              } else {
                handleDropAfterOpen();
              }
            }
          };
        });

        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);

        const finalOfferSdp = pc.localDescription?.sdp || offer.sdp || '';
        if (
          closed ||
          !finalOfferSdp ||
          finalOfferSdp.length > BLUEPRINT_LIMITS.SIGNAL_SDP_MAX_LENGTH
        ) {
          throw new Error('Invalid SDP offer');
        }

        const myUid = sanitizeUid(auth.currentUser?.uid);
        if (!myUid) {
          throw new Error('Authentication required for Direct Wi-Fi signaling.');
        }

        await setDoc(signalRef, {
          officeId: SHARED_OFFICE_ID,
          senderUid: myUid,
          recipientUid: sanitizeUid(peer.operatorUid),
          targetSessionId: peer.sessionId,
          transferId: generateShortId('pre'),
          status: 'offer',
          offerSdp: finalOfferSdp,
          answerSdp: '',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        if (closed) {
          void deleteSignalWithCandidates(signalId);
          return false;
        }

        signalDocReady = true;
        for (const earlyCand of queuedLocalCandidates) {
          void writeIceCandidate(signalId, 'offerCandidates', earlyCand);
        }
        queuedLocalCandidates.length = 0;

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
          if (closed) return;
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

        let remoteSetStarted = false;
        unsubscribeSignal = onSnapshot(signalRef, (snap) => {
          if (closed || remoteSetStarted || !snap.exists()) return;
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
              .catch(() => {});
          }
        });

        const opened = await openPromise;

        if (!opened || closed) {
          failHandshake();
          return false;
        }

        if (this.receiveOfficeReturns) {
          receiveDirectReturns(channel, myUid, () =>
            auth.currentUser?.uid === myUid && !isDirectWifiBlockedByNetwork() && !closed
          );
        }

        // Pre-connection succeeded! Keep channel open and tear down ephemeral signaling docs.
        managed.state = 'open';
        managed.wasEverOpen = true;
        stopSignalingListeners();
        window.setTimeout(() => {
          void deleteSignalWithCandidates(signalId);
        }, 1_000);

        channel.onclose = () => handleDropAfterOpen();
        channel.onerror = () => handleDropAfterOpen();

        // Send periodic lightweight ping so PC watchdog & NAT keep the pre-connected link alive
        pingTimer = window.setInterval(() => {
          if (closed || !this.isLinkHealthyOpen(managed)) {
            handleDropAfterOpen();
            return;
          }
          try {
            if (this.receiveOfficeReturns && auth.currentUser?.uid === myUid) channel.send('return-ready-v1');
            channel.send(JSON.stringify({ type: 'ping' }));
          } catch {
            handleDropAfterOpen();
          }
        }, DC_KEEPALIVE_MS);

        this.notifyChannelOpened();
        this.emitStatus();
        return true;
      } catch {
        failHandshake();
        return false;
      }
    })();
  }

  /**
   * Streams the file IMMEDIATELY over any already-open pre-connected DataChannel(s).
   * If a background pre-connect is currently mid-handshake, awaits that existing handshake
   * instead of starting a duplicate one.
   */
  async sendFile(
    input: DirectWifiFilePayload,
    options?: { retryIfFailed?: boolean }
  ): Promise<boolean> {
    if (this.destroyed || this.currentTargetPeers.length === 0) return false;

    const getOpenLinks = () =>
      this.currentTargetPeers
        .map((p) => this.links.get(p.sessionId))
        .filter(
          (link): link is ManagedPeerLink =>
            this.isLinkHealthyOpen(link)
        );

    if (this.destroyed || this.networkBlocked) return false;

    let openLinks = getOpenLinks();

    // The first usable link can send immediately, even if another session
    // for this PC is unreachable. Bound cold-start waits and reuse the pool.
    if (!openLinks.length && (this.isConnecting() || options?.retryIfFailed)) {
      await this.waitForOpenChannel(options?.retryIfFailed ? WEBRTC_CONNECT_TIMEOUT_MS : 750);
      openLinks = getOpenLinks();
    }

    if (openLinks.length === 0) return false;

    const progressByPeer = new Map<string, number>();
    const reportCombinedProgress = () => {
      if (!input.onProgress) return;
      let maxPct = 0;
      for (const val of progressByPeer.values()) {
        if (val > maxPct) maxPct = val;
      }
      input.onProgress(maxPct);
    };

    if (input.signal?.aborted) {
      throw new TransferCanceledError();
    }

    const results = await Promise.all(
      openLinks.map(async (link) => {
        if (!link.channel || link.channel.readyState !== 'open') return false;
        let ok = false;
        try {
          ok = await streamFileOverOpenChannel(link.channel, input, (pct) => {
            progressByPeer.set(link.sessionId, pct);
            reportCombinedProgress();
          });
        } catch (err) {
          // Tear down interrupted link cleanly so receiver does not get a corrupted partial file
          link.close();
          this.links.delete(link.sessionId);
          this.emitStatus();
          const peer = this.currentTargetPeers.find((p) => p.sessionId === link.sessionId);
          if (peer) this.scheduleReconnect(peer);
          if (err instanceof TransferCanceledError || input.signal?.aborted) {
            throw new TransferCanceledError();
          }
          return false;
        }
        if (!ok) {
          // If streaming failed on this link, tear it down and reconnect in background
          link.close();
          this.links.delete(link.sessionId);
          this.emitStatus();
          const peer = this.currentTargetPeers.find((p) => p.sessionId === link.sessionId);
          if (peer) this.scheduleReconnect(peer);
        }
        return ok;
      })
    );

    if (input.signal?.aborted) {
      throw new TransferCanceledError();
    }

    return results.some(Boolean);
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.notifyChannelOpened();
    if (this.unsubscribeNetwork) {
      this.unsubscribeNetwork();
      this.unsubscribeNetwork = null;
    }
    this.closeAllLinks();
  }
}
