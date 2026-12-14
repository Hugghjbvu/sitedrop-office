import {
  Timestamp,
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  where,
  writeBatch,
  type DocumentReference,
} from 'firebase/firestore';
import {
  BLUEPRINT_LIMITS,
  DEFAULT_OFFICE_PC_NAMES,
  SHARED_OFFICE_ID,
  type FileTransfer,
  type OfficePc,
  type OfficePcName,
  type PcDirectMessage,
  type TransferMode,
  type VoiceNoteAttachment,
} from '../types';
import { db, handleFirestoreError, OperationType } from './firebase';
import {
  TransferCanceledError,
  extractNonLoopbackIpv4s,
  isValidNonLoopbackIpv4,
  normalizeLanPort,
} from './lanTransfer';
import {
  deleteLocalPcWifiMessage,
  getLocalPcWifiBlob,
  saveLocalPcWifiMessage,
} from './localPcWifiStore';
import { isDirectWifiBlockedByNetwork } from './networkMode';
import { ensureSharedOffice } from './officeStore';
import {
  buildStoragePath,
  collectDeletableSupabasePaths,
  deleteFileFromSupabaseStorage,
  deleteFilesFromSupabaseStorage,
  fetchFileBlobFromUrl,
  isValidStorageFileUrl,
  sanitizeStoragePath,
  uploadFileToSupabaseStorage,
} from './supabaseStorage';
import {
  generateTransferDocId,
  resolveSchemaSafeFileMeta,
  sanitizeFileName,
  sanitizeNote,
  sanitizeTransferMode,
  validateCloudFileSize,
  validateSelectedFile,
} from './validation';
import { getAudioExtForMime } from './voiceNote';
import {
  DirectWifiPreconnector,
  filterExactPcPeers,
  type OnlineOfficePeer,
} from './webrtcP2P';

const PC_READ_TIMESTAMPS_KEY = 'sitedrop_pc_read_ts_v1';
const DESKTOP_LAN_CACHE_TTL_MS = 30_000;

export interface DesktopLanPcEndpoint {
  pcName: string;
  ip: string;
  port: number;
  url: string;
}

interface CachedDesktopPing {
  ok: boolean;
  checkedAt: number;
}

interface CachedDesktopEndpoint {
  endpoint: DesktopLanPcEndpoint;
  verifiedAt: number;
}

const desktopLanPingCache = new Map<string, CachedDesktopPing>();
const desktopLanEndpointCache = new Map<string, CachedDesktopEndpoint>();

function normalizeDesktopPcKey(pcName: string): string {
  return pcName.trim().toLowerCase();
}

export function isDesktopPcLanAvailable(): boolean {
  if (typeof window === 'undefined') return false;
  const bridge = window.siteDropDesktop;
  if (!bridge) return false;
  return Boolean(
    typeof bridge.discoverLanPcs === 'function' ||
      typeof bridge.sendPcLanFile === 'function' ||
      typeof bridge.sendPcLanMessage === 'function'
  );
}

export function clearCachedDesktopLanPc(pcName?: string): void {
  if (!pcName) {
    desktopLanEndpointCache.clear();
    desktopLanPingCache.clear();
    return;
  }
  const key = normalizeDesktopPcKey(pcName);
  if (!key) return;
  const prev = desktopLanEndpointCache.get(key);
  if (prev?.endpoint.ip) {
    desktopLanPingCache.delete(`${prev.endpoint.ip}:${prev.endpoint.port}`);
  }
  desktopLanEndpointCache.delete(key);
}

function getFreshCachedDesktopLanEndpoint(pcName: string): DesktopLanPcEndpoint | null {
  const key = normalizeDesktopPcKey(pcName);
  if (!key) return null;
  const entry = desktopLanEndpointCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.verifiedAt > DESKTOP_LAN_CACHE_TTL_MS) {
    desktopLanEndpointCache.delete(key);
    return null;
  }
  return entry.endpoint;
}

function setCachedDesktopLanEndpoint(pcName: string, endpoint: DesktopLanPcEndpoint): void {
  const key = normalizeDesktopPcKey(pcName);
  if (!key) return;
  desktopLanEndpointCache.set(key, { endpoint, verifiedAt: Date.now() });
}

export async function discoverDesktopLanPcs(): Promise<DesktopLanPcEndpoint[]> {
  if (typeof window === 'undefined') return [];
  const fn = window.siteDropDesktop?.discoverLanPcs;
  if (typeof fn !== 'function') return [];

  try {
    const raw = await fn();
    if (!Array.isArray(raw)) return [];
    const results: DesktopLanPcEndpoint[] = [];
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const pcName = typeof item.pcName === 'string' ? item.pcName.trim() : '';
      const rawIp = typeof item.ip === 'string' ? item.ip.trim() : '';
      const ip = isValidNonLoopbackIpv4(rawIp) ? rawIp : '';
      const port = normalizeLanPort(item.port);
      const url =
        typeof item.url === 'string' && /^https?:\/\//i.test(item.url.trim())
          ? item.url.trim().replace(/\/+$/, '')
          : ip
            ? `http://${ip}:${port}`
            : '';
      if (!pcName || !ip || !url) continue;
      results.push({ pcName, ip, port, url });
    }
    return results;
  } catch {
    return [];
  }
}

export async function pingDesktopLanPc(
  ip: string,
  port: number,
  options?: { forceFresh?: boolean }
): Promise<boolean> {
  if (typeof window === 'undefined' || !isValidNonLoopbackIpv4(ip)) return false;
  const fn = window.siteDropDesktop?.pingLanPc;
  if (typeof fn !== 'function') return false;

  const cleanIp = ip.trim();
  const safePort = normalizeLanPort(port);
  const cacheKey = `${cleanIp}:${safePort}`;
  const now = Date.now();

  if (!options?.forceFresh) {
    const cached = desktopLanPingCache.get(cacheKey);
    if (cached && now - cached.checkedAt <= DESKTOP_LAN_CACHE_TTL_MS) {
      return cached.ok;
    }
  }

  try {
    const ok = Boolean(await fn(cleanIp, safePort));
    desktopLanPingCache.set(cacheKey, { ok, checkedAt: Date.now() });
    return ok;
  } catch {
    desktopLanPingCache.set(cacheKey, { ok: false, checkedAt: Date.now() });
    return false;
  }
}

export function findCachedOrDiscoveredDesktopLanEndpoint(
  peerPc: OfficePcName,
  discoveredPcs: readonly DesktopLanPcEndpoint[]
): DesktopLanPcEndpoint | null {
  const key = normalizeDesktopPcKey(peerPc);
  if (!key || key === 'all pcs') return null;
  const cached = getFreshCachedDesktopLanEndpoint(key);
  if (cached) return cached;
  return discoveredPcs.find((p) => normalizeDesktopPcKey(p.pcName) === key) ?? null;
}

/**
 * Resolves a verified reachable Fast LAN endpoint for a peer Office PC inside Windows Desktop:
 * 1. Returns valid 30s cached endpoint immediately.
 * 2. Matches live UDP discovered LAN PCs (verified via async pingLanPc if available).
 * 3. Falls back to Firestore office_pcs lanIp/lanIps/lanPort verified asynchronously via pingLanPc.
 */
export async function resolveDesktopPeerLanEndpoint(
  peerPc: OfficePcName,
  officePcs: readonly OfficePc[],
  options?: {
    forceFresh?: boolean;
    discoveredOverride?: readonly DesktopLanPcEndpoint[];
  }
): Promise<DesktopLanPcEndpoint | null> {
  if (typeof window === 'undefined' || !window.siteDropDesktop) return null;
  const key = normalizeDesktopPcKey(peerPc);
  if (!key || key === 'all pcs') return null;

  if (!options?.forceFresh) {
    const cached = getFreshCachedDesktopLanEndpoint(key);
    if (cached) return cached;
  }

  const canPing = typeof window.siteDropDesktop.pingLanPc === 'function';
  const discovered = options?.discoveredOverride ?? (await discoverDesktopLanPcs());
  const pcDoc = officePcs.find((pc) => normalizeDesktopPcKey(pc.name) === key);

  for (const item of discovered) {
    if (normalizeDesktopPcKey(item.pcName) !== key) continue;
    const port = normalizeLanPort(item.port);
    if (!canPing || (await pingDesktopLanPc(item.ip, port, { forceFresh: options?.forceFresh }))) {
      const endpoint: DesktopLanPcEndpoint = {
        pcName: pcDoc?.name ?? item.pcName,
        ip: item.ip,
        port,
        url: item.url || `http://${item.ip}:${port}`,
      };
      setCachedDesktopLanEndpoint(key, endpoint);
      return endpoint;
    }
  }

  if (pcDoc && canPing) {
    const candidateIps = extractNonLoopbackIpv4s([pcDoc.lanIp, pcDoc.lanIps]);
    const port = normalizeLanPort(pcDoc.lanPort);
    for (const ip of candidateIps) {
      if (await pingDesktopLanPc(ip, port, { forceFresh: options?.forceFresh })) {
        const endpoint: DesktopLanPcEndpoint = {
          pcName: pcDoc.name,
          ip,
          port,
          url: `http://${ip}:${port}`,
        };
        setCachedDesktopLanEndpoint(key, endpoint);
        return endpoint;
      }
    }
  }

  return null;
}

function slugifyPcName(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 34);
  if (slug.length > 0) return slug;
  // Deterministic ASCII fallback for non-Latin PC names
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  }
  return `pc-${hash.toString(36)}`;
}

export function buildPcPairKey(a: OfficePcName, b: OfficePcName): string {
  return [slugifyPcName(a), slugifyPcName(b)]
    .sort()
    .join('__')
    .slice(0, BLUEPRINT_LIMITS.PAIR_KEY_MAX_LENGTH);
}

export function getOtherOfficePcs(
  myPc: OfficePcName,
  allPcNames: readonly string[] = DEFAULT_OFFICE_PC_NAMES
): OfficePcName[] {
  return allPcNames.filter((pc) => pc !== myPc);
}

export function isPcVoiceOnlyMessage(
  msg: Pick<PcDirectMessage, 'fileName' | 'voiceNoteData' | 'mimeType'>
): boolean {
  return (
    Boolean(msg.voiceNoteData && msg.voiceNoteData.length > 0) &&
    (msg.fileName.startsWith('Voice_Note_') || msg.mimeType.startsWith('audio/'))
  );
}

export function isPcTextOnlyMessage(
  msg: Pick<
    PcDirectMessage,
    'fileName' | 'fileExt' | 'mimeType' | 'note' | 'fileUrl' | 'storagePath' | 'savedPath' | 'voiceNoteData'
  >
): boolean {
  if (isPcVoiceOnlyMessage(msg)) return false;
  return (
    !msg.fileUrl &&
    !msg.storagePath &&
    !msg.savedPath &&
    (msg.fileName === 'PC_Message.txt' || msg.fileName === 'Quick Message.txt') &&
    (msg.fileExt === 'txt' || msg.mimeType === 'text/plain') &&
    msg.note.trim().length > 0
  );
}

/**
 * Adapts a PcDirectMessage into a FileTransfer shape so FilePreviewModal,
 * TransferImageThumb, Direct Print, Download, and Auto-Save ("<SenderPCName> PC")
 * work seamlessly with zero code duplication.
 */
export function pcMessageToTransferAdapter(msg: PcDirectMessage): FileTransfer {
  const hasSavedPath = Boolean(msg.savedPath);
  return {
    id: msg.id,
    officeId: msg.officeId,
    senderRole: 'Office PC',
    senderName: msg.fromPc,
    fileName: msg.fileName,
    fileExt: msg.fileExt,
    mimeType: msg.mimeType,
    fileSize: msg.fileSize,
    chunkCount: 0,
    fileUrl: msg.fileUrl,
    storagePath: msg.storagePath,
    savedPath: msg.savedPath,
    savedLocally: hasSavedPath,
    isLanDirect: Boolean(hasSavedPath && msg.transferMode === 'wifi'),
    taskTag: 'Save',
    note: msg.note,
    status: 'pending',
    targetPc: msg.toPc,
    transferMode: msg.transferMode,
    voiceNoteData: msg.voiceNoteData,
    voiceNoteMimeType: msg.voiceNoteMimeType,
    voiceNoteDurationSec: msg.voiceNoteDurationSec,
    createdAt: msg.createdAt,
    updatedAt: msg.updatedAt,
  };
}

export function loadPcReadTimestamps(): Record<string, number> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = localStorage.getItem(PC_READ_TIMESTAMPS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const clean: Record<string, number> = {};
    for (const [key, val] of Object.entries(parsed)) {
      if (typeof val === 'number' && Number.isFinite(val)) {
        clean[key] = val;
      }
    }
    return clean;
  } catch {
    return {};
  }
}

export function savePcReadTimestamps(map: Record<string, number>): void {
  try {
    localStorage.setItem(PC_READ_TIMESTAMPS_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors
  }
}

function isValidOfficePc(raw: unknown): raw is OfficePcName {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  return (
    trimmed.length >= 1 &&
    trimmed.length <= BLUEPRINT_LIMITS.TARGET_PC_MAX_LENGTH &&
    trimmed.toLowerCase() !== 'all pcs'
  );
}

export function subscribePcDirectMessages(
  myPc: OfficePcName,
  onChange: (messages: PcDirectMessage[]) => void,
  onIncomingAdded?: (message: PcDirectMessage) => void
): () => void {
  const messagesQuery = query(
    collection(db, 'offices', SHARED_OFFICE_ID, 'pcMessages'),
    where('officeId', '==', SHARED_OFFICE_ID),
    limit(150)
  );

  let initialized = false;
  const knownIds = new Set<string>();
  const subscriptionStartedAtMs = Date.now();

  return onSnapshot(
    messagesQuery,
    (snapshot) => {
      const list: PcDirectMessage[] = [];
      for (const docSnap of snapshot.docs) {
        const data = docSnap.data();
        if (!isValidOfficePc(data.fromPc) || !isValidOfficePc(data.toPc)) continue;
        if (data.fromPc === data.toPc) continue;
        if (data.fromPc !== myPc && data.toPc !== myPc) continue;

        list.push({
          id: docSnap.id,
          officeId: String(data.officeId || SHARED_OFFICE_ID),
          pairKey: String(data.pairKey || buildPcPairKey(data.fromPc, data.toPc)),
          fromPc: data.fromPc,
          toPc: data.toPc,
          fileName: String(data.fileName || 'File'),
          fileExt: String(data.fileExt || 'bin'),
          mimeType: String(data.mimeType || 'application/octet-stream'),
          fileSize: typeof data.fileSize === 'number' ? data.fileSize : 1,
          fileUrl: isValidStorageFileUrl(data.fileUrl) ? data.fileUrl : undefined,
          storagePath: sanitizeStoragePath(data.storagePath),
          note: String(data.note || ''),
          transferMode: sanitizeTransferMode(data.transferMode),
          voiceNoteData:
            typeof data.voiceNoteData === 'string' && data.voiceNoteData.length > 0
              ? data.voiceNoteData
              : undefined,
          voiceNoteMimeType:
            typeof data.voiceNoteMimeType === 'string' && data.voiceNoteMimeType.length > 0
              ? data.voiceNoteMimeType
              : undefined,
          voiceNoteDurationSec:
            typeof data.voiceNoteDurationSec === 'number'
              ? data.voiceNoteDurationSec
              : undefined,
          createdAt: data.createdAt ?? null,
          updatedAt: data.updatedAt ?? null,
        });
      }

      if (!initialized) {
        for (const msg of list) knownIds.add(msg.id);
        initialized = true;
      } else {
        const byId = new Map(list.map((m) => [m.id, m]));
        for (const change of snapshot.docChanges()) {
          if (change.type !== 'added') continue;
          const id = change.doc.id;
          if (knownIds.has(id)) continue;
          knownIds.add(id);

          const added = byId.get(id);
          if (!added) continue;
          // Ignore messages sent by this same PC or historical messages sliding into the query window
          if (added.fromPc === myPc || added.toPc !== myPc) continue;
          const createdAtMs = added.createdAt ? added.createdAt.toMillis() : null;
          if (createdAtMs !== null && createdAtMs < subscriptionStartedAtMs - 60_000) continue;

          if (onIncomingAdded) {
            onIncomingAdded(added);
          }
        }
      }

      list.sort((a, b) => {
        const msA = a.createdAt ? a.createdAt.toMillis() : Number.MAX_SAFE_INTEGER;
        const msB = b.createdAt ? b.createdAt.toMillis() : Number.MAX_SAFE_INTEGER;
        if (msA !== msB) return msA - msB;
        return a.id.localeCompare(b.id);
      });

      onChange(list);
    },
    () => {
      // Keep UI responsive even on transient listener error
    }
  );
}

export interface SendPcFileResult {
  messageId: string;
  mode: TransferMode;
  localWifiMessage?: PcDirectMessage;
}

export async function sendPcDirectTextMessage(input: {
  fromPc: OfficePcName;
  toPc: OfficePcName;
  note: string;
  officePcs?: readonly OfficePc[];
  discoveredLanPcs?: readonly DesktopLanPcEndpoint[];
}): Promise<SendPcFileResult> {
  const cleanNote = sanitizeNote(input.note);
  if (!cleanNote) {
    throw new Error('Type a message first.');
  }
  if (input.fromPc === input.toPc) {
    throw new Error('Cannot send a direct message to the same PC.');
  }

  const messageId = generateTransferDocId();
  const pairKey = buildPcPairKey(input.fromPc, input.toPc);
  const byteSize = Math.max(1, new TextEncoder().encode(cleanNote).length);

  // 1. Try Desktop PC-to-PC Fast LAN first (zero cloud write, works completely offline)
  const sendLanMessage =
    typeof window !== 'undefined' ? window.siteDropDesktop?.sendPcLanMessage : undefined;
  if (typeof sendLanMessage === 'function') {
    const endpoint = await resolveDesktopPeerLanEndpoint(input.toPc, input.officePcs ?? [], {
      discoveredOverride: input.discoveredLanPcs,
    });
    if (endpoint) {
      try {
        const res = await sendLanMessage({
          ip: endpoint.ip,
          port: endpoint.port,
          fromPc: input.fromPc,
          toPc: input.toPc,
          note: cleanNote,
          messageId,
        });
        if (res?.ok) {
          const nowTs = Timestamp.now();
          const localLanMessage: PcDirectMessage = {
            id: res.messageId || messageId,
            officeId: SHARED_OFFICE_ID,
            pairKey,
            fromPc: input.fromPc,
            toPc: input.toPc,
            fileName: 'PC_Message.txt',
            fileExt: 'txt',
            mimeType: 'text/plain',
            fileSize: byteSize,
            note: cleanNote,
            transferMode: 'wifi',
            createdAt: nowTs,
            updatedAt: nowTs,
          };
          return { messageId: localLanMessage.id, mode: 'wifi', localWifiMessage: localLanMessage };
        }
      } catch {
        // Fall through to Cloud Relay
      }
      clearCachedDesktopLanPc(input.toPc);
    }
  }

  // 2. Fallback to Firebase Cloud Relay (delivers when peer PC is online or turns back on)
  await ensureSharedOffice();
  const path = `offices/${SHARED_OFFICE_ID}/pcMessages/${messageId}`;
  const ref = doc(db, 'offices', SHARED_OFFICE_ID, 'pcMessages', messageId);

  try {
    await setDoc(ref, {
      officeId: SHARED_OFFICE_ID,
      pairKey,
      fromPc: input.fromPc,
      toPc: input.toPc,
      fileName: 'PC_Message.txt',
      fileExt: 'txt',
      mimeType: 'text/plain',
      fileSize: byteSize,
      note: cleanNote,
      transferMode: 'cloud',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }

  return { messageId, mode: 'cloud' };
}

export async function sendPcDirectVoiceMessage(input: {
  fromPc: OfficePcName;
  toPc: OfficePcName;
  voiceNote: VoiceNoteAttachment;
  note?: string;
  officePcs?: readonly OfficePc[];
  discoveredLanPcs?: readonly DesktopLanPcEndpoint[];
}): Promise<SendPcFileResult> {
  if (input.fromPc === input.toPc) {
    throw new Error('Cannot send a voice note to the same PC.');
  }

  const voiceData = input.voiceNote.data;
  if (!voiceData || voiceData.length > BLUEPRINT_LIMITS.VOICE_NOTE_MAX_BASE64_LENGTH) {
    throw new Error('Voice note is too long. Please record a shorter message.');
  }

  const messageId = generateTransferDocId();
  const pairKey = buildPcPairKey(input.fromPc, input.toPc);
  const ext = getAudioExtForMime(input.voiceNote.mimeType);
  const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, '');
  const cleanFileName = sanitizeFileName(`Voice_Note_${stamp}.${ext}`);
  const cleanMime = input.voiceNote.mimeType.slice(0, BLUEPRINT_LIMITS.VOICE_NOTE_MIME_MAX_LENGTH);
  const durationSec = Math.max(1, Math.min(35, Math.round(input.voiceNote.durationSec)));
  const cleanNote = sanitizeNote(input.note || '');
  const approxBytes = Math.max(1, Math.round((voiceData.length * 3) / 4));

  // 1. Try Desktop PC-to-PC Fast LAN first (zero cloud write, works completely offline)
  const sendLanMessage =
    typeof window !== 'undefined' ? window.siteDropDesktop?.sendPcLanMessage : undefined;
  if (typeof sendLanMessage === 'function') {
    const endpoint = await resolveDesktopPeerLanEndpoint(input.toPc, input.officePcs ?? [], {
      discoveredOverride: input.discoveredLanPcs,
    });
    if (endpoint) {
      try {
        const res = await sendLanMessage({
          ip: endpoint.ip,
          port: endpoint.port,
          fromPc: input.fromPc,
          toPc: input.toPc,
          note: cleanNote,
          messageId,
          voiceNoteData: voiceData,
          voiceNoteMimeType: cleanMime || 'audio/webm',
          voiceNoteDurationSec: durationSec,
        });
        if (res?.ok) {
          const nowTs = Timestamp.now();
          const localLanMessage: PcDirectMessage = {
            id: res.messageId || messageId,
            officeId: SHARED_OFFICE_ID,
            pairKey,
            fromPc: input.fromPc,
            toPc: input.toPc,
            fileName: cleanFileName,
            fileExt: ext,
            mimeType: cleanMime || 'audio/webm',
            fileSize: approxBytes,
            note: cleanNote,
            transferMode: 'wifi',
            voiceNoteData: voiceData,
            voiceNoteMimeType: cleanMime || 'audio/webm',
            voiceNoteDurationSec: durationSec,
            createdAt: nowTs,
            updatedAt: nowTs,
          };
          return { messageId: localLanMessage.id, mode: 'wifi', localWifiMessage: localLanMessage };
        }
      } catch {
        // Fall through to Cloud Relay
      }
      clearCachedDesktopLanPc(input.toPc);
    }
  }

  // 2. Fallback to Firebase Cloud Relay
  await ensureSharedOffice();
  const path = `offices/${SHARED_OFFICE_ID}/pcMessages/${messageId}`;
  const ref = doc(db, 'offices', SHARED_OFFICE_ID, 'pcMessages', messageId);

  try {
    await setDoc(ref, {
      officeId: SHARED_OFFICE_ID,
      pairKey,
      fromPc: input.fromPc,
      toPc: input.toPc,
      fileName: cleanFileName,
      fileExt: ext,
      mimeType: cleanMime || 'audio/webm',
      fileSize: approxBytes,
      note: cleanNote,
      transferMode: 'cloud',
      voiceNoteData: voiceData,
      voiceNoteMimeType: cleanMime || 'audio/webm',
      voiceNoteDurationSec: durationSec,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }

  return { messageId, mode: 'cloud' };
}

export async function sendPcDirectFileMessage(input: {
  fromPc: OfficePcName;
  toPc: OfficePcName;
  file: File;
  note?: string;
  onlinePeers?: OnlineOfficePeer[];
  mySessionId?: string;
  officePcs?: readonly OfficePc[];
  discoveredLanPcs?: readonly DesktopLanPcEndpoint[];
  signal?: AbortSignal;
  onProgress?: (percent: number, mode: TransferMode) => void;
}): Promise<SendPcFileResult> {
  if (input.signal?.aborted) {
    throw new TransferCanceledError();
  }
  if (input.fromPc === input.toPc) {
    throw new Error('Cannot send a file to the same PC.');
  }

  const allowLargeLan = isDesktopPcLanAvailable();
  const validationError = validateSelectedFile(input.file, {
    allowAnyDesktopFile: true,
    allowLargeLan,
  });
  if (validationError) {
    throw new Error(validationError);
  }

  const {
    fileName: cleanFileName,
    fileExt: cleanFileExt,
    mimeType: cleanMimeType,
  } = resolveSchemaSafeFileMeta(input.file);
  const cleanNote = sanitizeNote(input.note || '');
  const pairKey = buildPcPairKey(input.fromPc, input.toPc);
  const messageId = generateTransferDocId();

  // 1. Priority 1: Desktop PC-to-PC Fast LAN (unlimited file size, zero compression, zero-RAM disk streaming)
  const sendLanFile =
    typeof window !== 'undefined' ? window.siteDropDesktop?.sendPcLanFile : undefined;
  if (typeof sendLanFile === 'function') {
    const endpoint = await resolveDesktopPeerLanEndpoint(input.toPc, input.officePcs ?? [], {
      discoveredOverride: input.discoveredLanPcs,
    });
    if (input.signal?.aborted) {
      throw new TransferCanceledError();
    }
    if (endpoint) {
      let unsubscribeProgress: (() => void) | undefined;
      try {
        input.onProgress?.(2, 'wifi');
        const subProgress = window.siteDropDesktop?.onLanPcUploadProgress;
        if (typeof subProgress === 'function') {
          unsubscribeProgress = subProgress((progress) => {
            if (progress && progress.messageId === messageId) {
              const pct = Number.isFinite(progress.percent)
                ? Math.max(0, Math.min(99, Math.round(progress.percent)))
                : 0;
              input.onProgress?.(pct, 'wifi');
            }
          });
        }

        let filePath = '';
        try {
          filePath = window.siteDropDesktop?.getFilePath?.(input.file) || '';
        } catch {
          filePath = '';
        }

        // Zero-RAM disk streaming when filePath is available; only read bytes if filePath is empty
        const bytes = filePath ? undefined : new Uint8Array(await input.file.arrayBuffer());

        const res = await sendLanFile({
          ip: endpoint.ip,
          port: endpoint.port,
          fromPc: input.fromPc,
          toPc: input.toPc,
          fileName: cleanFileName,
          mimeType: cleanMimeType,
          note: cleanNote,
          messageId,
          ...(filePath ? { filePath } : { bytes }),
        });

        if (res?.ok) {
          input.onProgress?.(100, 'wifi');
          const nowTs = Timestamp.now();
          const finalId = res.messageId || messageId;
          const localLanMessage: PcDirectMessage = {
            id: finalId,
            officeId: SHARED_OFFICE_ID,
            pairKey,
            fromPc: input.fromPc,
            toPc: input.toPc,
            fileName: cleanFileName,
            fileExt: cleanFileExt,
            mimeType: cleanMimeType,
            fileSize: typeof res.fileSize === 'number' && res.fileSize > 0 ? res.fileSize : input.file.size,
            savedPath: filePath || undefined,
            note: cleanNote,
            transferMode: 'wifi',
            createdAt: nowTs,
            updatedAt: nowTs,
          };
          return { messageId: finalId, mode: 'wifi', localWifiMessage: localLanMessage };
        }
      } catch {
        // Fall through to Direct Wi-Fi / Cloud Relay
      } finally {
        if (typeof unsubscribeProgress === 'function') {
          unsubscribeProgress();
        }
      }
      clearCachedDesktopLanPc(input.toPc);
    }
  }

  // 2. Priority 2: Direct Wi-Fi WebRTC P2P when target PC is online (cap 250 MB)
  const matchingPeers = filterExactPcPeers(
    input.onlinePeers || [],
    input.toPc,
    input.mySessionId
  );

  if (
    matchingPeers.length > 0 &&
    !isDirectWifiBlockedByNetwork() &&
    input.file.size <= BLUEPRINT_LIMITS.WIFI_FILE_SIZE_MAX_BYTES
  ) {
    await ensureSharedOffice();
    const tempPool = new DirectWifiPreconnector(() => {});
    try {
      tempPool.syncTargetPeers(matchingPeers, true);
      input.onProgress?.(5, 'wifi');
      const deliveredViaWifi = await tempPool.sendFile({
        file: input.file,
        transferId: messageId,
        channelKind: 'pc',
        fromPc: input.fromPc,
        pairKey,
        senderRole: 'Office PC',
        senderName: input.fromPc,
        targetPc: input.toPc,
        taskTag: 'Save',
        note: cleanNote,
        signal: input.signal,
        onProgress: (pct) => input.onProgress?.(pct, 'wifi'),
      });

      if (input.signal?.aborted) {
        throw new TransferCanceledError();
      }

      if (deliveredViaWifi) {
        const localCopy = await saveLocalPcWifiMessage({
          id: messageId,
          pairKey,
          fromPc: input.fromPc,
          toPc: input.toPc,
          fileName: cleanFileName,
          fileExt: cleanFileExt,
          mimeType: cleanMimeType,
          fileSize: input.file.size,
          note: cleanNote,
          blob: input.file,
        });
        input.onProgress?.(100, 'wifi');
        return { messageId, mode: 'wifi', localWifiMessage: localCopy };
      }
    } finally {
      tempPool.destroy();
    }
  }

  if (input.signal?.aborted) {
    throw new TransferCanceledError();
  }

  // 3. Priority 3: Cloud Relay — Direct binary upload to Supabase Storage (up to 50 MB, ZERO compression)
  const cloudSizeError = validateCloudFileSize(input.file);
  if (cloudSizeError) {
    throw new Error(cloudSizeError);
  }

  await ensureSharedOffice();
  if (input.signal?.aborted) {
    throw new TransferCanceledError();
  }
  input.onProgress?.(2, 'cloud');

  const targetStoragePath = buildStoragePath('pc-messages', messageId, cleanFileName);
  const uploaded = await uploadFileToSupabaseStorage(
    input.file,
    targetStoragePath,
    cleanMimeType,
    (pct) => {
      input.onProgress?.(Math.min(96, Math.max(2, Math.round(pct * 0.96))), 'cloud');
    },
    input.signal
  );
  if (input.signal?.aborted) {
    void deleteFileFromSupabaseStorage(uploaded.storagePath);
    throw new TransferCanceledError();
  }

  const path = `offices/${SHARED_OFFICE_ID}/pcMessages/${messageId}`;
  const ref = doc(db, 'offices', SHARED_OFFICE_ID, 'pcMessages', messageId);

  try {
    await setDoc(ref, {
      officeId: SHARED_OFFICE_ID,
      pairKey,
      fromPc: input.fromPc,
      toPc: input.toPc,
      fileName: cleanFileName,
      fileExt: cleanFileExt,
      mimeType: cleanMimeType,
      fileSize: input.file.size,
      fileUrl: uploaded.fileUrl,
      storagePath: uploaded.storagePath,
      note: cleanNote,
      transferMode: 'cloud',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    if (uploaded.storagePath) {
      void deleteFileFromSupabaseStorage(uploaded.storagePath);
    }
    handleFirestoreError(error, OperationType.CREATE, path);
  }

  input.onProgress?.(100, 'cloud');
  return { messageId, mode: 'cloud' };
}

export async function downloadPcMessageBlob(msg: PcDirectMessage): Promise<Blob> {
  if (msg.transferMode === 'wifi') {
    const localBlob = await getLocalPcWifiBlob(msg.id);
    if (localBlob) {
      return localBlob;
    }
    if (msg.fileUrl && /^(https?:\/\/|file:\/\/)/i.test(msg.fileUrl)) {
      return fetchFileBlobFromUrl(msg.fileUrl, msg.mimeType);
    }
    throw new Error('This Direct Wi-Fi file is no longer in local browser storage.');
  }

  if (msg.fileUrl && isValidStorageFileUrl(msg.fileUrl)) {
    return fetchFileBlobFromUrl(msg.fileUrl, msg.mimeType);
  }

  if (msg.fileExt === 'txt' || msg.mimeType === 'text/plain') {
    return new Blob([msg.note || msg.fileName], { type: 'text/plain' });
  }

  throw new Error('File content is no longer available.');
}

const SAFE_PC_MSG_DOC_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;
const PC_DELETE_BATCH_CHUNK_SIZE = 400;

export interface ClearPcChatScope {
  myPc: OfficePcName;
  peerPc: OfficePcName;
  maybeTruncated?: boolean;
}

/**
 * Permanently deletes one or more PC-to-PC messages from Firestore (using deleteDoc / writeBatch
 * in chunks of up to 400), removes associated Cloud files from Supabase Storage bucket "files"
 * (skipping "avatars/"), and cleans browser IndexedDB for Direct Wi-Fi PC messages.
 * Never touches files saved in the PC's local Auto-Save folder (D:\Site Drop).
 */
export async function permanentlyDeletePcMessages(
  messages: readonly PcDirectMessage[],
  clearScope?: ClearPcChatScope
): Promise<void> {
  const byId = new Map<string, PcDirectMessage>();
  for (const msg of messages) {
    if (msg?.id) byId.set(msg.id, msg);
  }

  if (clearScope?.maybeTruncated) {
    const targetPairKey = buildPcPairKey(clearScope.myPc, clearScope.peerPc);
    try {
      const snap = await getDocs(
        query(
          collection(db, 'offices', SHARED_OFFICE_ID, 'pcMessages'),
          where('officeId', '==', SHARED_OFFICE_ID),
          limit(500)
        )
      );
      for (const docSnap of snap.docs) {
        if (byId.has(docSnap.id)) continue;
        const data = docSnap.data();
        if (!isValidOfficePc(data.fromPc) || !isValidOfficePc(data.toPc)) continue;
        const pairKey = String(data.pairKey || buildPcPairKey(data.fromPc, data.toPc));
        if (pairKey !== targetPairKey) continue;
        byId.set(docSnap.id, {
          id: docSnap.id,
          officeId: SHARED_OFFICE_ID,
          pairKey,
          fromPc: data.fromPc,
          toPc: data.toPc,
          fileName: String(data.fileName || 'File'),
          fileExt: String(data.fileExt || 'bin'),
          mimeType: String(data.mimeType || 'application/octet-stream'),
          fileSize: typeof data.fileSize === 'number' ? data.fileSize : 1,
          fileUrl: isValidStorageFileUrl(data.fileUrl) ? data.fileUrl : undefined,
          storagePath: sanitizeStoragePath(data.storagePath),
          note: String(data.note || ''),
          transferMode: sanitizeTransferMode(data.transferMode),
          createdAt: data.createdAt ?? null,
          updatedAt: data.updatedAt ?? null,
        });
      }
    } catch {
      // Proceed with messages already loaded in memory
    }
  }

  const allMessages = Array.from(byId.values());
  if (allMessages.length === 0) return;

  const supabasePaths = collectDeletableSupabasePaths(allMessages);
  const wifiDeletes: Promise<void>[] = [];
  const refsToDelete: DocumentReference[] = [];

  for (const msg of allMessages) {
    if (msg.transferMode === 'wifi') {
      wifiDeletes.push(deleteLocalPcWifiMessage(msg.id));
      continue;
    }
    if (SAFE_PC_MSG_DOC_ID_RE.test(msg.id)) {
      refsToDelete.push(doc(db, 'offices', SHARED_OFFICE_ID, 'pcMessages', msg.id));
    }
  }

  const storagePromise =
    supabasePaths.length > 0
      ? deleteFilesFromSupabaseStorage(supabasePaths)
      : Promise.resolve();
  const wifiPromise =
    wifiDeletes.length > 0 ? Promise.allSettled(wifiDeletes) : Promise.resolve();

  try {
    if (refsToDelete.length === 1) {
      try {
        await deleteDoc(refsToDelete[0]);
      } catch (error) {
        handleFirestoreError(error, OperationType.DELETE, refsToDelete[0].path);
      }
    } else if (refsToDelete.length > 1) {
      for (let i = 0; i < refsToDelete.length; i += PC_DELETE_BATCH_CHUNK_SIZE) {
        const chunk = refsToDelete.slice(i, i + PC_DELETE_BATCH_CHUNK_SIZE);
        const batch = writeBatch(db);
        for (const ref of chunk) {
          batch.delete(ref);
        }
        try {
          await batch.commit();
        } catch (error) {
          handleFirestoreError(
            error,
            OperationType.DELETE,
            `offices/${SHARED_OFFICE_ID}/pcMessages`
          );
        }
      }
    }
  } finally {
    await Promise.allSettled([storagePromise, wifiPromise]);
  }
}

/**
 * Zero-storage relay cleanup for received PC-to-PC Cloud messages:
 * called ONLY AFTER the recipient PC has saved the file to disk (if any) and persisted
 * the message into its localStorage chat history.
 */
export async function relayDeleteDeliveredPcMessage(msg: PcDirectMessage): Promise<void> {
  if (!msg?.id || !SAFE_PC_MSG_DOC_ID_RE.test(msg.id)) return;
  if (msg.transferMode !== 'cloud') return;

  const ref = doc(db, 'offices', SHARED_OFFICE_ID, 'pcMessages', msg.id);
  try {
    await deleteDoc(ref);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, ref.path);
  }

  const supabasePaths = collectDeletableSupabasePaths([msg]);
  if (supabasePaths.length > 0) {
    await deleteFilesFromSupabaseStorage(supabasePaths);
  }
}
