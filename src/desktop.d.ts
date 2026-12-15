export interface SiteDropAutoSaveConfig {
  enabled: boolean;
  folderPath: string;
}

export interface SiteDropPickAutoSaveResult {
  enabled: boolean;
  folderPath: string;
  canceled?: boolean;
}

export interface SiteDropSaveFilePayload {
  folderName: string;
  fileName: string;
  bytes?: Uint8Array;
  fileUrl?: string;
}

export interface SiteDropSaveFileResult {
  ok: boolean;
  savedPath?: string;
  filePath?: string;
  path?: string;
  fileUrl?: string;
  reason?: string;
}

export interface SiteDropLanFileReceivedItem {
  transferId?: string;
  verifiedSenderUid?: string;
  senderUid?: string;
  senderUidVerified?: boolean;
  identityVerified?: boolean;
  recipientUid?: string;
  senderName?: string;
  senderRole?: string;
  fileName?: string;
  mimeType?: string;
  fileSize?: number;
  taskTag?: string;
  note?: string;
  targetPc?: string;
  fileUrl?: string;
  savedPath?: string;
  forwarded?: boolean;
  [key: string]: unknown;
}

export interface SiteDropLanPcMessageReceivedItem {
  messageId: string;
  senderUid?: string;
  fromPc: string;
  toPc: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  note: string;
  savedPath?: string;
  fileUrl?: string;
  voiceNoteData?: string;
  voiceNoteMimeType?: string;
  voiceNoteDurationSec?: number;
  transferMode?: string;
  forwarded?: boolean;
  [key: string]: unknown;
}

export interface SiteDropLanInfo {
  ip?: string;
  lanIp?: string;
  ips?: string[];
  port?: number;
  [key: string]: unknown;
}

export interface SiteDropDesktopBridge {
  isDesktopApp: boolean;
  notify(title: string, body: string): void;
  getAutoSaveConfig(): Promise<SiteDropAutoSaveConfig>;
  pickAutoSaveFolder(): Promise<SiteDropPickAutoSaveResult>;
  toggleAutoSave(enabled: boolean): Promise<SiteDropAutoSaveConfig>;
  saveFileToDisk(payload: SiteDropSaveFilePayload): Promise<SiteDropSaveFileResult>;
  saveFile?: (payload: SiteDropSaveFilePayload) => Promise<SiteDropSaveFileResult>;
  openAutoSaveFolder(): Promise<{ ok: boolean }>;
  showInFolder?: (filePath: string) => Promise<{ ok: boolean } | void> | { ok: boolean } | void;
  setActivePcName?: (pcName: string) => void;
  onLanFileReceived?: (cb: (item: SiteDropLanFileReceivedItem) => void) => () => void;
  getLanInfo?: () => SiteDropLanInfo | Promise<SiteDropLanInfo>;
  discoverLanPcs?: () => Promise<Array<{ pcName: string; ip: string; port: number; url: string }>>;
  pingLanPc?: (ip: string, port: number) => Promise<boolean>;
  getFilePath?: (file: File) => string;
  sendPcLanFile?: (payload: {
    ip: string;
    port: number;
    senderUid?: string;
    fromPc: string;
    toPc: string;
    fileName: string;
    mimeType: string;
    note: string;
    messageId: string;
    forwarded?: boolean;
    filePath?: string;
    bytes?: Uint8Array;
  }) => Promise<{ ok: boolean; messageId?: string; fileSize?: number; reason?: string }>;
  sendPcLanMessage?: (payload: {
    ip: string;
    port: number;
    senderUid?: string;
    fromPc: string;
    toPc: string;
    note: string;
    messageId: string;
    forwarded?: boolean;
    voiceNoteData?: string;
    voiceNoteMimeType?: string;
    voiceNoteDurationSec?: number;
  }) => Promise<{ ok: boolean; messageId?: string; reason?: string }>;
  onLanPcMessageReceived?: (cb: (item: SiteDropLanPcMessageReceivedItem) => void) => () => void;
  onLanPcUploadProgress?: (cb: (progress: { messageId: string; percent: number }) => void) => () => void;
}

export interface SiteDropAndroidBridge {
  isAndroidApp: () => boolean;
  discoverLanPcs: () => string;
  pingLanPc?: (ip: string, port: number) => boolean;
  uploadToLan?: (
    uploadUrl: string,
    fileName: string,
    fileSize: number,
    mimeType: string,
    headersJson: string,
    uploadId: string
  ) => boolean;
  uploadSharedToLan?: (
    uploadUrl: string,
    shareId: string,
    mimeType: string,
    headersJson: string,
    uploadId: string
  ) => boolean;
  cancelLanUpload?: (uploadId: string) => void;
  isShareBatchLoading?: () => boolean;
  consumePendingSharedFiles?: () => string;
  readSharedFileBase64?: (shareId: string) => string;
  releaseSharedFile?: (shareId: string) => void;
}

declare global {
  interface Window {
    siteDropDesktop?: SiteDropDesktopBridge;
    siteDropAndroid?: SiteDropAndroidBridge;
    __siteDropNativeShare?: () => void;
    __siteDropNativeShareLoading?: (loading: boolean, count: number) => void;
    __siteDropLanProgress?: (
      uploadId: string,
      percent: number,
      uploadedBytes: number
    ) => void;
    __siteDropLanComplete?: (
      uploadId: string,
      ok: boolean,
      statusCode: number,
      bodyOrError: string
    ) => void;
  }
}
