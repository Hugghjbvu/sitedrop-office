import type { Timestamp } from 'firebase/firestore';

export type SenderRole = 'CEO' | 'Manager' | 'Staff';
export type OfficeReturnRecipient = 'All' | SenderRole;
export type TaskTag = 'Print' | 'Email' | 'Save';
export type TargetPc = 'All PCs' | 'Waqas' | 'NAC' | 'Laptop';
export type TransferMode = 'wifi' | 'cloud';
export type TransferStatus = 'pending' | 'done';
export type AppView = 'upload' | 'inbox';

export const SHARED_OFFICE_ID = 'main-site-office';
export const DEFAULT_OFFICE_NAME = 'Main Site Office';

export interface Office {
  id: string;
  name: string;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface VoiceNoteAttachment {
  data: string; // Base64 audio payload
  mimeType: string;
  durationSec: number;
}

export interface FileTransfer {
  id: string;
  officeId: string;
  senderRole: SenderRole;
  senderName: string;
  senderAvatar?: string;
  senderDeviceId?: string;
  fileName: string;
  fileExt: string;
  mimeType: string;
  fileSize: number;
  chunkCount: number;
  taskTag: TaskTag;
  note: string;
  status: TransferStatus;
  targetPc: TargetPc;
  transferMode: TransferMode;
  voiceNoteData?: string;
  voiceNoteMimeType?: string;
  voiceNoteDurationSec?: number;
  pcReply?: string;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface UserProfile {
  role: SenderRole;
  name: string;
  avatar: string; // Small 96x96 data URL stored in localStorage
}

export interface LocalSentItem {
  id: string;
  fileName: string;
  fileExt: string;
  fileSize: number;
  note: string;
  taskTag: TaskTag;
  targetPc: TargetPc;
  transferMode: TransferMode;
  isTextOnly?: boolean;
  isVoiceOnly?: boolean;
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
  recipientRole: OfficeReturnRecipient;
  fileName: string;
  fileExt: string;
  mimeType: string;
  fileSize: number;
  chunkCount: number;
  note: string;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export const BLUEPRINT_LIMITS = {
  ID_PATTERN: /^[a-zA-Z0-9_-]+$/,
  ID_MAX_LENGTH: 128,
  OFFICE_NAME_MAX_LENGTH: 80,
  SENDER_NAME_MAX_LENGTH: 60,
  SENDER_AVATAR_MAX_LENGTH: 25000,
  FILE_NAME_MAX_LENGTH: 180,
  FILE_EXT_MAX_LENGTH: 12,
  FILE_EXT_PATTERN: /^[a-z0-9]+$/,
  MIME_TYPE_MAX_LENGTH: 120,
  FILE_SIZE_MAX_BYTES: 10485760, // 10 MB (Cloud Firestore fallback)
  CLOUD_FILE_SIZE_MAX_BYTES: 10485760, // 10 MB (Cloud Firestore fallback)
  WIFI_FILE_SIZE_MAX_BYTES: 104857600, // 100 MB (Direct Wi-Fi P2P)
  MAX_CHUNK_COUNT: 25,
  MAX_CHUNK_DATA_LENGTH: 700000,
  NOTE_MAX_LENGTH: 300,
  PC_REPLY_MAX_LENGTH: 160,
  VOICE_NOTE_MAX_BASE64_LENGTH: 250000,
  VOICE_NOTE_MIME_MAX_LENGTH: 64,
  VOICE_NOTE_MAX_DURATION_SEC: 30,
  TARGET_PC_MAX_LENGTH: 30,
  SIGNAL_SDP_MAX_LENGTH: 30000,
  ICE_CANDIDATE_MAX_LENGTH: 2048,
} as const;

export const SENDER_ROLES: readonly SenderRole[] = ['CEO', 'Manager', 'Staff'] as const;
export const OFFICE_RETURN_RECIPIENTS: readonly OfficeReturnRecipient[] = [
  'Staff',
  'Manager',
  'CEO',
  'All',
] as const;
export const TASK_TAGS: readonly TaskTag[] = ['Print', 'Email', 'Save'] as const;
export const TARGET_PCS: readonly TargetPc[] = ['All PCs', 'Waqas', 'NAC', 'Laptop'] as const;
