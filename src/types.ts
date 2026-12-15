import type { Timestamp } from 'firebase/firestore';

export const PRESET_SENDER_ROLES = [
  'CEO',
  'Manager',
  'Supervisor',
  'HSE',
  'CAPA',
  'Office Staff',
  'QC',
  'Surveyor',
  'Others',
] as const;

export type PresetSenderRole = (typeof PRESET_SENDER_ROLES)[number];
export type SenderRole = string;
export type OfficeReturnRecipient = string;
export type TaskTag = 'Print' | 'Email' | 'Save';
export const DEFAULT_OFFICE_PC_NAMES = ['Nisar Sahab', 'Subhan Ali', 'Waqar Ali'] as const;
export const OFFICE_PC_NAMES = DEFAULT_OFFICE_PC_NAMES;
export type OfficePcName = string;
export type TargetPc = string;
export type TransferMode = 'wifi' | 'cloud';
export type TransferStatus = 'pending' | 'done';
export type AppView = 'upload' | 'inbox';

export const SHARED_OFFICE_ID = 'main-site-office';
export const DEFAULT_OFFICE_NAME = 'Construction Office File Desk';

export interface Office {
  id: string;
  name: string;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface OfficePc {
  id: string;
  officeId: string;
  name: string;
  order: number;
  lanIp?: string;
  lanIps?: string[];
  lanPort?: number;
  lanUpdatedAt?: Timestamp | null;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface VoiceNoteAttachment {
  data: string; // Base64 audio payload
  mimeType: string;
  durationSec: number;
}

export type StorageAccessMode = 'private' | 'legacy-public';
export type MessageVisibility = 'private' | 'legacy-shared';
export type TransferIdentityState = 'verified' | 'pending' | 'legacy';

export interface OfficeOperator {
  uid: string;
  officeId: string;
  active: boolean;
  displayName?: string;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface StaffAccountMeta {
  uid: string;
  officeId: string;
  email: string;
  displayName: string;
  mobileActive: boolean;
  lastSeenAt: Timestamp | null;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export type PcAccessRequestStatus = 'pending' | 'approved' | 'rejected';

export interface PcAccessRequest {
  uid: string;
  officeId: string;
  name: string;
  email: string;
  role: SenderRole;
  avatar: string;
  note: string;
  status: PcAccessRequestStatus;
  reviewedByUid?: string;
  reviewedAt?: Timestamp | null;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface FileTransfer {
  id: string;
  officeId: string;
  senderUid?: string;
  identityVerificationState?: TransferIdentityState;
  recipientUid?: string;
  senderRole: SenderRole;
  senderName: string;
  senderAvatar?: string;
  senderDeviceId?: string;
  fileName: string;
  fileExt: string;
  mimeType: string;
  fileSize: number;
  chunkCount: number;
  fileUrl?: string; // Legacy public URL or local desktop file:// URL; omitted for private cloud files
  storagePath?: string; // Private storage object key for authenticated download & cleanup
  storageAccess?: StorageAccessMode;
  savedPath?: string;
  savedLocally?: boolean;
  isLanDirect?: boolean;
  taskTag: TaskTag;
  note: string;
  status: TransferStatus;
  targetPc: TargetPc;
  targetPcId?: string;
  conversationId?: string;
  transferMode: TransferMode;
  voiceNoteData?: string;
  voiceNoteMimeType?: string;
  voiceNoteDurationSec?: number;
  pcReply?: string;
  forwarded?: boolean;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface PcDirectMessage {
  id: string;
  officeId: string;
  pairKey: string;
  fromPc: OfficePcName;
  toPc: OfficePcName;
  senderUid?: string;
  fileName: string;
  fileExt: string;
  mimeType: string;
  fileSize: number;
  fileUrl?: string; // Legacy public URL or local desktop file:// URL; omitted for private cloud files
  storagePath?: string;
  storageAccess?: StorageAccessMode;
  savedPath?: string;
  note: string;
  transferMode: TransferMode;
  voiceNoteData?: string;
  voiceNoteMimeType?: string;
  voiceNoteDurationSec?: number;
  forwarded?: boolean;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface StaffProfile {
  id: string;
  uid: string;
  officeId?: string;
  name: string;
  normalizedName: string;
  role: SenderRole;
  avatar: string;
  avatarDataUrl?: string;
  avatarUrl?: string;
  createdAt?: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface UserProfile {
  uid?: string;
  role: SenderRole;
  name: string;
  avatar: string; // Crisp 400x400 data URL stored in localStorage & synced to Firestore
}

export interface LocalSentItem {
  id: string;
  senderUid?: string;
  fileName: string;
  fileExt: string;
  mimeType?: string;
  fileSize: number;
  note: string;
  taskTag: TaskTag;
  targetPc: TargetPc;
  targetPcId?: string;
  conversationId?: string;
  transferMode: TransferMode;
  isTextOnly?: boolean;
  isVoiceOnly?: boolean;
  forwarded?: boolean;
  fileUrl?: string;
  storagePath?: string;
  storageAccess?: StorageAccessMode;
  imageThumbDataUrl?: string;
  voiceNoteData?: string;
  voiceNoteMimeType?: string;
  voiceNoteDurationSec?: number;
  createdAtMs: number;
}

export interface SentReceipt {
  id: string; // same as transferId
  officeId: string;
  transferId: string;
  senderUid?: string;
  senderDeviceId: string;
  senderRole: SenderRole;
  fileName: string;
  taskTag: TaskTag;
  targetPc: TargetPc;
  transferMode: TransferMode;
  status: TransferStatus;
  pcReply: string;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface OfficeReturn {
  id: string;
  officeId: string;
  fromPc: TargetPc;
  fromPcId?: string;
  senderUid?: string;
  recipientUid?: string;
  recipientName?: string;
  recipientRole: OfficeReturnRecipient;
  visibility?: MessageVisibility;
  fileName: string;
  fileExt: string;
  mimeType: string;
  fileSize: number;
  chunkCount: number;
  fileUrl?: string; // Legacy public URL only; omitted for private cloud files
  storagePath?: string;
  storageAccess?: StorageAccessMode;
  note: string;
  voiceNoteData?: string;
  voiceNoteMimeType?: string;
  voiceNoteDurationSec?: number;
  forwarded?: boolean;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export const BLUEPRINT_LIMITS = {
  ID_PATTERN: /^[a-zA-Z0-9_-]+$/,
  ID_MAX_LENGTH: 128,
  UID_PATTERN: /^[a-zA-Z0-9_-]{6,128}$/,
  UID_MAX_LENGTH: 128,
  PAIR_KEY_PATTERN: /^[a-z0-9_-]+$/,
  PAIR_KEY_MAX_LENGTH: 80,
  OFFICE_NAME_MAX_LENGTH: 80,
  SENDER_ROLE_MAX_LENGTH: 40,
  SENDER_NAME_MAX_LENGTH: 60,
  SENDER_AVATAR_MAX_LENGTH: 200000,
  FILE_NAME_MAX_LENGTH: 180,
  FILE_EXT_MAX_LENGTH: 12,
  FILE_EXT_PATTERN: /^[a-z0-9]+$/,
  MIME_TYPE_MAX_LENGTH: 120,
  FILE_SIZE_MAX_BYTES: 52428800, // 50 MB (Cloud Supabase Storage)
  CLOUD_FILE_SIZE_MAX_BYTES: 52428800, // 50 MB (Cloud Supabase Storage)
  WIFI_FILE_SIZE_MAX_BYTES: 262144000, // 250 MB (Direct Wi-Fi WebRTC P2P)
  LAN_FILE_SIZE_MAX_BYTES: 10737418240, // 10 GB+ (Android APK <-> Windows Desktop Fast LAN)
  FILE_URL_MAX_LENGTH: 2048,
  STORAGE_PATH_MAX_LENGTH: 512,
  MAX_CHUNK_COUNT: 25,
  MAX_CHUNK_DATA_LENGTH: 700000,
  NOTE_MAX_LENGTH: 300,
  PC_ACCESS_NOTE_MAX_LENGTH: 200,
  EMAIL_MAX_LENGTH: 254,
  PC_REPLY_MAX_LENGTH: 160,
  VOICE_NOTE_MAX_BASE64_LENGTH: 250000,
  VOICE_NOTE_MIME_MAX_LENGTH: 64,
  VOICE_NOTE_MAX_DURATION_SEC: 30,
  TARGET_PC_MAX_LENGTH: 30,
  SIGNAL_SDP_MAX_LENGTH: 30000,
  ICE_CANDIDATE_MAX_LENGTH: 2048,
} as const;

export const SENDER_ROLES: readonly PresetSenderRole[] = PRESET_SENDER_ROLES;
export const OFFICE_RETURN_RECIPIENTS: readonly string[] = PRESET_SENDER_ROLES;
export const TASK_TAGS: readonly TaskTag[] = ['Print', 'Email', 'Save'] as const;
export const TARGET_PCS: readonly TargetPc[] = DEFAULT_OFFICE_PC_NAMES;
