import { apiService } from './apiService';

export interface ServerNetworkInfo {
  lanIp: string;
  publicUrl?: string | null;
  isTunnelActive?: boolean;
  serverPort: number;
  clientPort: number;
  lanUrl: string;
  serverUrl: string;
  isLocalhost: boolean;
}

export interface LanDevice {
  id: string;
  userId: string;
  deviceName: string;
  deviceType: string;
  platform: string;
  ipAddress: string;
  isOnline: boolean;
  user: {
    id: string;
    username: string;
    displayName: string;
    flashId: string;
    isOnline: boolean;
  };
  lastSyncAt: number;
}

export function isPrivateOrLocalHostname(hostname: string): boolean {
  if (!hostname) return true;
  const h = hostname.toLowerCase();
  if (h === 'localhost' || h === '127.0.0.1' || h === '::1') return true;
  if (/^192\.168\.\d+\.\d+$/.test(h)) return true;
  if (/^10\.\d+\.\d+\.\d+$/.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+$/.test(h)) return true;
  return false;
}

class NetworkService {
  private cachedPublicUrl: string | null = null;
  private cachedLanIp: string | null = null;
  private listeners: Set<(publicUrl: string | null) => void> = new Set();

  constructor() {
    this.fetchNetworkInfo();
  }

  public subscribe(listener: (publicUrl: string | null) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notifyListeners() {
    this.listeners.forEach((cb) => cb(this.cachedPublicUrl));
  }

  public setPublicUrl(url: string | null) {
    const clean = url ? url.trim().replace(/\/+$/, '') : null;
    if (clean !== this.cachedPublicUrl) {
      this.cachedPublicUrl = clean;
      this.notifyListeners();
    }
  }

  public async fetchNetworkInfo(): Promise<ServerNetworkInfo | null> {
    try {
      const info = await apiService.get<ServerNetworkInfo>('/network/info');
      if (info) {
        if (info.lanIp) {
          this.cachedLanIp = info.lanIp;
        }

        if (info.publicUrl) {
          try {
            const parsed = new URL(info.publicUrl);
            this.setPublicUrl(parsed.origin);
          } catch {
            // Ignore invalid URL
          }
        }
      }
      return info;
    } catch (e) {
      console.warn('[NetworkService] Failed to fetch network info from /api/network/info:', e);
      return null;
    }
  }

  public getCachedLanIp(): string | null {
    return this.cachedLanIp;
  }

  public getCachedPublicUrl(): string | null {
    return this.getReachableAppUrl() || null;
  }

  /**
   * Resolves the app base URL cleanly from PUBLIC_URL / VITE_PUBLIC_URL,
   * the active browser HTTPS/domain origin, or the server's reported Host/URL.
   */
  public getReachableAppUrl(): string {
    // 1. Explicit Vite build-time URL if provided
    const envPublicUrl =
      typeof import.meta !== 'undefined' && import.meta.env
        ? import.meta.env.VITE_PUBLIC_URL || import.meta.env.VITE_APP_URL
        : undefined;
    if (envPublicUrl && envPublicUrl.trim()) {
      try {
        return new URL(envPublicUrl.trim()).origin;
      } catch {
        // Ignore invalid URL
      }
    }

    // 2. When served from a deployed cloud HTTPS/public domain, use the browser's live origin directly
    if (typeof window !== 'undefined' && window.location.hostname) {
      if (!isPrivateOrLocalHostname(window.location.hostname)) {
        return window.location.origin.replace(/\/+$/, '');
      }
    }

    // 3. Authoritative URL resolved by backend (PUBLIC_URL, Render/Railway host, or request Host header)
    if (this.cachedPublicUrl) {
      try {
        const parsed = new URL(this.cachedPublicUrl);
        if (!isPrivateOrLocalHostname(parsed.hostname)) {
          return parsed.origin;
        }
      } catch {
        // Ignore invalid URL
      }
    }

    // 4. Fallback to current origin or LAN IP so local/LAN instances never hang waiting for a tunnel
    if (typeof window !== 'undefined' && window.location.origin) {
      if (this.cachedLanIp && window.location.hostname === 'localhost') {
        const portPart = window.location.port ? `:${window.location.port}` : '';
        return `${window.location.protocol}//${this.cachedLanIp}${portPart}`;
      }
      return window.location.origin.replace(/\/+$/, '');
    }

    return '';
  }

  /**
   * Generates a public QR pairing URL using ONLY the live public tunnel URL.
   * Returns empty string while the public tunnel is still initializing.
   */
  public generateQRPayload(
    pairingCode: string,
    usernameOrFlashId?: string,
    mode?: 'direct' | 'dropbox' | 'group',
    roomName?: string
  ): string {
    const baseUrl = this.getReachableAppUrl();
    if (!baseUrl) return '';

    const cleanCode = (pairingCode || 'CNBZ2L').trim().toUpperCase();
    const cleanUser = usernameOrFlashId ? usernameOrFlashId.trim().replace(/^@+/, '') : '';

    const params = new URLSearchParams();
    params.set('code', cleanCode);
    if (cleanUser) {
      params.set('user', cleanUser);
    }
    if (mode && mode !== 'direct') {
      params.set('mode', mode);
    }
    if (roomName && roomName.trim()) {
      params.set('room', roomName.trim());
    }

    return `${baseUrl}/pair?${params.toString()}`;
  }

  public getShareablePairLink(pairingCode: string): string {
    return this.generateQRPayload(pairingCode);
  }

  public async getActiveDevices(): Promise<LanDevice[]> {
    try {
      return await apiService.get<LanDevice[]>('/devices/list');
    } catch (err) {
      console.warn('[Network] Failed to fetch active devices:', err);
      return [];
    }
  }
}

export const networkService = new NetworkService();
export default networkService;
