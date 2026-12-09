import type { Timestamp } from 'firebase/firestore';

export type SenderRole = 'CEO' | 'Manager' | 'Staff';
export type TaskTag = 'Print' | 'Email' | 'Save';
export type TargetPc = 'All PCs' | 'Waqas' | 'NAC' | 'Laptop';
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

export interface FileTransfer {
  id: string;
  officeId: string;
  senderRole: SenderRole;
  senderName: string;
  fileName: string;
  fileExt: string;
  mimeType: string;
  fileSize: number;
  chunkCount: number;
  taskTag: TaskTag;
  note: string;
  status: TransferStatus;
  targetPc: TargetPc;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export const BLUEPRINT_LIMITS = {
  ID_PATTERN: /^[a-zA-Z0-9_-]+$/,
  ID_MAX_LENGTH: 128,
  OFFICE_NAME_MAX_LENGTH: 80,
  SENDER_NAME_MAX_LENGTH: 60,
  FILE_NAME_MAX_LENGTH: 180,
  FILE_EXT_MAX_LENGTH: 12,
  FILE_EXT_PATTERN: /^[a-z0-9]+$/,
  MIME_TYPE_MAX_LENGTH: 120,
  FILE_SIZE_MAX_BYTES: 10485760, // 10 MB
  MAX_CHUNK_COUNT: 25,
  MAX_CHUNK_DATA_LENGTH: 700000,
  NOTE_MAX_LENGTH: 300,
  TARGET_PC_MAX_LENGTH: 30,
} as const;

export const SENDER_ROLES: readonly SenderRole[] = ['CEO', 'Manager', 'Staff'] as const;
export const TASK_TAGS: readonly TaskTag[] = ['Print', 'Email', 'Save'] as const;
export const TARGET_PCS: readonly TargetPc[] = ['All PCs', 'Waqas', 'NAC', 'Laptop'] as const;
