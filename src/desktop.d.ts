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
  cancelLanUpload?: (uploadId: string) => void;
}

declare global {
  interface Window {
    siteDropDesktop?: SiteDropDesktopBridge;
    siteDropAndroid?: SiteDropAndroidBridge;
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
