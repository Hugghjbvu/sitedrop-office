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
  [key: string]: unknown;
}

export interface SiteDropDesktopBridge {
  isDesktopApp: boolean;
  notify(title: string, body: string): void;
  getAutoSaveConfig(): Promise<SiteDropAutoSaveConfig>;
  pickAutoSaveFolder(): Promise<SiteDropPickAutoSaveResult>;
  toggleAutoSave(enabled: boolean): Promise<SiteDropAutoSaveConfig>;
  saveFileToDisk(payload: SiteDropSaveFilePayload): Promise<SiteDropSaveFileResult>;
  openAutoSaveFolder(): Promise<{ ok: boolean }>;
  setActivePcName?: (pcName: string) => void;
  onLanFileReceived?: (cb: (item: any) => void) => () => void;
}

export interface SiteDropAndroidBridge {
  isAndroidApp: () => boolean;
  discoverLanPcs: () => string;
}

declare global {
  interface Window {
    siteDropDesktop?: SiteDropDesktopBridge;
    siteDropAndroid?: SiteDropAndroidBridge;
  }
}
