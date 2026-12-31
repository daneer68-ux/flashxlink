class ApiService {
  private token: string | null = null;
  private baseUrl: string;
  private socketUrl: string;
  private serverHost: string;
  private serverPort: number = 3000;

  constructor() {
    if (typeof window !== 'undefined') {
      this.token = localStorage.getItem('flashlink_token');
      // Remove stale server host overrides from older versions that forced port 4000
      localStorage.removeItem('flashlink_server_host');
    }

    const envApiUrl = typeof import.meta !== 'undefined' && import.meta.env ? import.meta.env.VITE_API_URL : undefined;
    const envSocketUrl = typeof import.meta !== 'undefined' && import.meta.env ? import.meta.env.VITE_SOCKET_URL : undefined;
    const isBrowserRemote =
      typeof window !== 'undefined' &&
      window.location.hostname &&
      window.location.hostname !== 'localhost' &&
      window.location.hostname !== '127.0.0.1';

    const usableEnvApi =
      envApiUrl && envApiUrl.trim() && !(isBrowserRemote && (envApiUrl.includes('localhost') || envApiUrl.includes('127.0.0.1')));
    const usableEnvSocket =
      envSocketUrl && envSocketUrl.trim() && !(isBrowserRemote && (envSocketUrl.includes('localhost') || envSocketUrl.includes('127.0.0.1')));

    if (usableEnvApi) {
      this.baseUrl = envApiUrl!.trim().endsWith('/api') ? envApiUrl!.trim() : `${envApiUrl!.trim()}/api`;
    } else if (typeof window !== 'undefined' && window.location.origin) {
      this.baseUrl = `${window.location.origin}/api`;
    } else {
      this.baseUrl = 'http://localhost:3000/api';
    }

    if (usableEnvSocket) {
      this.socketUrl = envSocketUrl!.trim();
    } else if (typeof window !== 'undefined' && window.location.origin) {
      this.socketUrl = window.location.origin;
    } else {
      this.socketUrl = 'http://localhost:3000';
    }

    this.serverHost = typeof window !== 'undefined' && window.location.hostname ? window.location.hostname : 'localhost';
  }

  public setServerHost(host: string, port: number = 3000) {
    if (!host || !host.trim()) return;
    const cleanHost = host.trim();

    // If the browser is already loaded on that host (or on an HTTPS tunnel), keep using window.location.origin
    // so Vite/Express reverse proxy handles /api and /socket.io without hitting blocked ports or mixed-content errors.
    if (typeof window !== 'undefined' && window.location.origin) {
      if (window.location.protocol === 'https:' || cleanHost === window.location.hostname) {
        this.baseUrl = `${window.location.origin}/api`;
        this.socketUrl = window.location.origin;
        return;
      }
    }

    this.serverHost = cleanHost;
    this.serverPort = port;
    const protocol = typeof window !== 'undefined' && window.location.protocol === 'https:' ? 'https:' : 'http:';

    if (this.serverHost.startsWith('http://') || this.serverHost.startsWith('https://')) {
      this.baseUrl = this.serverHost.endsWith('/api') ? this.serverHost : `${this.serverHost}/api`;
      this.socketUrl = this.serverHost.replace(/\/api$/, '');
    } else {
      this.baseUrl = `${protocol}//${this.serverHost}:${this.serverPort}/api`;
      this.socketUrl = `${protocol}//${this.serverHost}:${this.serverPort}`;
    }
  }

  public getServerHost(): string {
    return this.serverHost;
  }

  public getServerPort(): number {
    return this.serverPort;
  }

  public getSocketUrl(): string {
    return this.socketUrl;
  }

  public getBaseUrl(): string {
    return this.baseUrl;
  }

  public setToken(token: string | null) {
    this.token = token;
    if (typeof window !== 'undefined') {
      if (token) {
        localStorage.setItem('flashlink_token', token);
      } else {
        localStorage.removeItem('flashlink_token');
      }
    }
  }

  public getToken(): string | null {
    return this.token;
  }

  private getHeaders(): HeadersInit {
    const headers: HeadersInit = {
      'Content-Type': 'application/json',
    };
    if (this.token) {
      headers['Authorization'] = `Bearer ${this.token}`;
    }
    return headers;
  }

  private async fetchWithTimeout(url: string, options: RequestInit, timeoutMs: number = 10000): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, { ...options, signal: controller.signal });
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        throw new Error('Server connection timed out. Check Wi-Fi or Windows Firewall.');
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  public async get<T>(path: string): Promise<T> {
    const res = await this.fetchWithTimeout(`${this.baseUrl}${path}`, {
      method: 'GET',
      headers: this.getHeaders(),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || 'API Request failed');
    }
    return res.json();
  }

  public async post<T>(path: string, body: any, customToken?: string): Promise<T> {
    const headers: Record<string, string> = {
      ...(this.getHeaders() as Record<string, string>),
    };
    if (customToken) {
      headers['Authorization'] = `Bearer ${customToken}`;
    }
    const res = await this.fetchWithTimeout(`${this.baseUrl}${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || 'API Request failed');
    }
    return res.json();
  }

  public async getWithToken<T>(path: string, customToken: string): Promise<T> {
    const res = await this.fetchWithTimeout(`${this.baseUrl}${path}`, {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${customToken}`,
      },
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || 'API Request failed');
    }
    return res.json();
  }

  public async patch<T>(path: string, body: any): Promise<T> {
    const res = await this.fetchWithTimeout(`${this.baseUrl}${path}`, {
      method: 'PATCH',
      headers: this.getHeaders(),
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || 'API Request failed');
    }
    return res.json();
  }

  public async delete<T>(path: string, customToken?: string): Promise<T> {
    const headers: Record<string, string> = {
      ...(this.getHeaders() as Record<string, string>),
    };
    if (customToken) {
      headers['Authorization'] = `Bearer ${customToken}`;
    }
    const res = await this.fetchWithTimeout(`${this.baseUrl}${path}`, {
      method: 'DELETE',
      headers,
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || 'API Request failed');
    }
    return res.json();
  }

  public async submitShopPrintJob(
    slug: string,
    formData: FormData
  ): Promise<{ success: boolean; job: any }> {
    const headers: HeadersInit = {};
    if (this.token) {
      headers['Authorization'] = `Bearer ${this.token}`;
    }
    const res = await this.fetchWithTimeout(
      `${this.baseUrl}/shop/public/${encodeURIComponent(slug)}/submit`,
      {
        method: 'POST',
        headers,
        body: formData,
      },
      60000
    );
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || 'Failed to submit print job');
    }
    return res.json();
  }

  public resolveFileUrl(url: string): string {
    if (!url) return '';
    if (url.startsWith('http://') || url.startsWith('https://')) return url;
    const originBase = this.baseUrl.replace(/\/api\/?$/, '');
    return url.startsWith('/') ? `${originBase}${url}` : `${originBase}/${url}`;
  }

  /** Requests a fresh 5-minute single-file, single-user signed download URL (never includes login JWT). */
  public async getAuthorizedDownloadUrl(fileUrl: string, inline = false): Promise<string> {
    if (!fileUrl || fileUrl.startsWith('blob:') || fileUrl.startsWith('p2p://')) {
      return fileUrl;
    }
    const res = await this.post<{ downloadUrl: string; inlineUrl: string }>('/files/download-ticket', {
      fileUrl,
    });
    const relPath = inline ? res.inlineUrl : res.downloadUrl;
    const originBase = this.baseUrl.replace(/\/api\/?$/, '');
    return relPath.startsWith('/') ? `${originBase}${relPath}` : `${originBase}/${relPath}`;
  }

  // Upload file via Multer Multipart Form Data
  public async uploadFile(
    file: File,
    onProgress?: (percent: number) => void
  ): Promise<{ url: string; fileName?: string; fileSize?: number; mimeType?: string; transfer: any }> {
    const formData = new FormData();
    formData.append('file', file);

    const xhr = new XMLHttpRequest();
    const token = this.token;

    return new Promise((resolve, reject) => {
      xhr.open('POST', `${this.baseUrl}/files/upload`, true);
      if (token) {
        xhr.setRequestHeader('Authorization', `Bearer ${token}`);
      }

      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && onProgress) {
          const percent = Math.round((event.loaded / event.total) * 100);
          onProgress(percent);
        }
      };

      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve(JSON.parse(xhr.responseText));
        } else {
          reject(new Error('Upload failed'));
        }
      };

      xhr.onerror = () => reject(new Error('Network error during upload'));
      xhr.send(formData);
    });
  }

  /**
   * Parallel 4-worker chunked HTTP streaming upload.
   * Reads File slices directly without loading whole files into browser or server RAM.
   */
  public async uploadFileChunked(
    file: File,
    onProgress?: (progress: {
      percent: number;
      speedMBs: number;
      bytesTransferred: number;
      etaSeconds?: number;
    }) => void,
    options?: { isRelayTemp?: boolean }
  ): Promise<{ url: string; fileName: string; fileSize: number; mimeType: string; transfer: any }> {
    if (file.size < 256 * 1024) {
      const startTime = Date.now();
      const res = await this.uploadFile(file, (percent) => {
        const bytesTransferred = Math.round(file.size * (percent / 100));
        const elapsed = Math.max(0.001, (Date.now() - startTime) / 1000);
        const bytesPerSec = bytesTransferred / elapsed;
        const speedMBs = parseFloat((bytesPerSec / (1024 * 1024)).toFixed(1));
        const etaSeconds = bytesPerSec > 0 ? Math.max(0, Math.ceil((file.size - bytesTransferred) / bytesPerSec)) : undefined;
        onProgress?.({ percent, speedMBs, bytesTransferred, etaSeconds });
      });
      return {
        url: res.url,
        fileName: res.fileName || file.name,
        fileSize: res.fileSize || file.size,
        mimeType: res.mimeType || file.type || 'application/octet-stream',
        transfer: res.transfer,
      };
    }

    const chunkSize = file.size > 32 * 1024 * 1024 ? 1024 * 1024 : 512 * 1024;
    const totalChunks = Math.max(1, Math.ceil(file.size / chunkSize));
    const init = await this.post<{ uploadId: string; chunkSize: number; totalChunks: number }>(
      '/files/chunked/init',
      {
        fileName: file.name,
        fileSize: file.size,
        mimeType: file.type || 'application/octet-stream',
        chunkSize,
        totalChunks,
        isRelayTemp: Boolean(options?.isRelayTemp),
      }
    );

    const startTime = Date.now();
    let completedBytes = 0;
    let nextIndex = 0;
    const CONCURRENCY = Math.min(4, totalChunks);

    const uploadPart = async (index: number) => {
      const start = index * chunkSize;
      const end = Math.min(file.size, start + chunkSize);
      const blobSlice = file.slice(start, end);

      const headers: Record<string, string> = {
        'Content-Type': 'application/octet-stream',
      };
      if (this.token) {
        headers['Authorization'] = `Bearer ${this.token}`;
      }

      const res = await this.fetchWithTimeout(
        `${this.baseUrl}/files/chunked/${encodeURIComponent(init.uploadId)}/part/${index}`,
        {
          method: 'PUT',
          headers,
          body: blobSlice,
        },
        60000
      );

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `Chunk ${index + 1}/${totalChunks} failed`);
      }

      completedBytes += end - start;
      const elapsed = Math.max(0.001, (Date.now() - startTime) / 1000);
      const bytesPerSec = completedBytes / elapsed;
      const speedMBs = parseFloat((bytesPerSec / (1024 * 1024)).toFixed(1));
      const etaSeconds = bytesPerSec > 0 ? Math.max(0, Math.ceil((file.size - completedBytes) / bytesPerSec)) : undefined;
      const percent = Math.min(99, Math.round((completedBytes / file.size) * 100));
      onProgress?.({ percent, speedMBs, bytesTransferred: completedBytes, etaSeconds });
    };

    try {
      const workers = Array.from({ length: CONCURRENCY }, async () => {
        while (nextIndex < totalChunks) {
          const idx = nextIndex;
          nextIndex += 1;
          await uploadPart(idx);
        }
      });
      await Promise.all(workers);

      const finalized = await this.post<{
        success: boolean;
        url: string;
        fileName: string;
        fileSize: number;
        mimeType: string;
        transfer: any;
      }>(`/files/chunked/${encodeURIComponent(init.uploadId)}/complete`, {});

      const totalElapsed = Math.max(0.001, (Date.now() - startTime) / 1000);
      onProgress?.({
        percent: 100,
        speedMBs: parseFloat((file.size / (1024 * 1024) / totalElapsed).toFixed(1)),
        bytesTransferred: file.size,
        etaSeconds: 0,
      });

      return finalized;
    } catch (err) {
      this.delete(`/files/chunked/${encodeURIComponent(init.uploadId)}`).catch(() => {});
      throw err;
    }
  }
}

export const apiService = new ApiService();
export default apiService;
