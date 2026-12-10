export type DetectedNetworkKind = 'cellular' | 'wifi' | 'offline' | 'unknown';
export type ResolvedWifiStatus = 'connected' | 'cloud';

const LAST_LINK_STATUS_KEY = 'sitedrop_last_link_status';

interface BrowserNetworkInformation {
  type?: string;
  effectiveType?: string;
  addEventListener?: (
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions
  ) => void;
  removeEventListener?: (
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | EventListenerOptions
  ) => void;
}

interface NavigatorWithConnection extends Navigator {
  connection?: BrowserNetworkInformation;
  mozConnection?: BrowserNetworkInformation;
  webkitConnection?: BrowserNetworkInformation;
}

export function getNetworkConnection(): BrowserNetworkInformation | null {
  if (typeof navigator === 'undefined') return null;
  const nav = navigator as NavigatorWithConnection;
  return nav.connection ?? nav.mozConnection ?? nav.webkitConnection ?? null;
}

/**
 * Reads the current network transport synchronously in 0ms using
 * navigator.onLine + the Network Information API (navigator.connection?.type).
 */
export function getDetectedNetworkKind(): DetectedNetworkKind {
  if (typeof navigator === 'undefined') return 'unknown';
  if (navigator.onLine === false) return 'offline';

  const rawType = getNetworkConnection()?.type;
  if (typeof rawType === 'string') {
    const normalized = rawType.toLowerCase();
    if (normalized === 'cellular') return 'cellular';
    if (normalized === 'wifi' || normalized === 'ethernet') return 'wifi';
    if (normalized === 'none') return 'offline';
  }

  return 'unknown';
}

export function isCellularConnection(): boolean {
  return getDetectedNetworkKind() === 'cellular';
}

export function isDirectWifiBlockedByNetwork(): boolean {
  const kind = getDetectedNetworkKind();
  return kind === 'cellular' || kind === 'offline';
}

export function loadLastKnownLinkStatus(): ResolvedWifiStatus {
  if (typeof window === 'undefined') return 'cloud';
  try {
    return localStorage.getItem(LAST_LINK_STATUS_KEY) === 'connected' ? 'connected' : 'cloud';
  } catch {
    return 'cloud';
  }
}

export function saveLastKnownLinkStatus(status: ResolvedWifiStatus): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(LAST_LINK_STATUS_KEY, status);
  } catch {
    // Ignore storage quota or private browsing errors
  }
}

/**
 * Returns the instant 0ms initial display status with ZERO "Checking..." flash:
 * - Cellular (SIM data) or offline -> immediate 'cloud'
 * - Wi-Fi or unknown -> restores last-known status from localStorage
 */
export function getInitialDisplayWifiStatus(): ResolvedWifiStatus {
  if (isDirectWifiBlockedByNetwork()) return 'cloud';
  return loadLastKnownLinkStatus();
}

/**
 * Subscribes to live network & app-resume events:
 * - navigator.connection "change" (Wi-Fi <-> SIM data switches)
 * - window "online" & "offline"
 * - document "visibilitychange" (returning to the app after changing settings)
 */
export function subscribeNetworkChanges(
  onChange: (kind: DetectedNetworkKind, reason: 'connection' | 'online' | 'offline' | 'visible') => void
): () => void {
  if (typeof window === 'undefined') return () => {};

  const handleConnectionChange = () => {
    onChange(getDetectedNetworkKind(), 'connection');
  };

  const handleOnline = () => {
    onChange(getDetectedNetworkKind(), 'online');
  };

  const handleOffline = () => {
    onChange('offline', 'offline');
  };

  const handleVisibilityChange = () => {
    if (document.visibilityState === 'visible') {
      onChange(getDetectedNetworkKind(), 'visible');
    }
  };

  const conn = getNetworkConnection();
  conn?.addEventListener?.('change', handleConnectionChange);
  window.addEventListener('online', handleOnline);
  window.addEventListener('offline', handleOffline);
  document.addEventListener('visibilitychange', handleVisibilityChange);

  return () => {
    conn?.removeEventListener?.('change', handleConnectionChange);
    window.removeEventListener('online', handleOnline);
    window.removeEventListener('offline', handleOffline);
    document.removeEventListener('visibilitychange', handleVisibilityChange);
  };
}
