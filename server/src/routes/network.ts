import { Router, Request, Response } from 'express';
import os from 'os';
import fs from 'fs';
import path from 'path';
import { prisma } from '../config/db';

const router = Router();

const VIRTUAL_ADAPTER_PATTERN = /vethernet|wsl|virtualbox|vmware|docker|hyper-v|vbox|loopback|tailscale|zerotier/i;
const TUNNEL_FILE_PATH = path.resolve(__dirname, '../../.tunnel-url');

let livePublicUrl: string | null = process.env.PUBLIC_URL ? process.env.PUBLIC_URL.trim().replace(/\/+$/, '') : null;

function isCloudHosted(): boolean {
  return Boolean(
    process.env.PUBLIC_URL ||
      process.env.RENDER ||
      process.env.RAILWAY_ENVIRONMENT ||
      process.env.RAILWAY_PUBLIC_DOMAIN ||
      process.env.NODE_ENV === 'production'
  );
}

function resolveRequestOrigin(req: Request): string | null {
  const forwardedProto = (req.headers['x-forwarded-proto'] as string | undefined)?.split(',')[0]?.trim();
  const forwardedHost = (req.headers['x-forwarded-host'] as string | undefined)?.split(',')[0]?.trim();
  const host = forwardedHost || req.get('host');
  if (!host) return null;
  const protocol = forwardedProto || req.protocol || 'http';
  return `${protocol}://${host}`.replace(/\/+$/, '');
}

function isPrivateOrLocalHostname(hostname: string): boolean {
  if (!hostname) return true;
  if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1') return true;
  if (/^192\.168\.\d+\.\d+$/.test(hostname)) return true;
  if (/^10\.\d+\.\d+\.\d+$/.test(hostname)) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+$/.test(hostname)) return true;
  return false;
}

export function getLivePublicUrl(): string | null {
  if (process.env.PUBLIC_URL?.trim()) {
    return process.env.PUBLIC_URL.trim().replace(/\/+$/, '');
  }
  if (process.env.RAILWAY_PUBLIC_DOMAIN?.trim()) {
    return `https://${process.env.RAILWAY_PUBLIC_DOMAIN.trim().replace(/\/+$/, '')}`;
  }
  if (process.env.RENDER_EXTERNAL_URL?.trim()) {
    return process.env.RENDER_EXTERNAL_URL.trim().replace(/\/+$/, '');
  }

  try {
    if (!isCloudHosted() && fs.existsSync(TUNNEL_FILE_PATH)) {
      const fromFile = fs.readFileSync(TUNNEL_FILE_PATH, 'utf8').trim().replace(/\/+$/, '');
      if (fromFile && /^https?:\/\//i.test(fromFile)) {
        const parsed = new URL(fromFile);
        if (!isPrivateOrLocalHostname(parsed.hostname)) {
          livePublicUrl = fromFile;
        }
      }
    }
  } catch {
    // Ignore file read errors
  }
  return livePublicUrl;
}

export function setLivePublicUrl(url: string | null): void {
  if (!url) {
    livePublicUrl = null;
    try {
      if (fs.existsSync(TUNNEL_FILE_PATH)) fs.unlinkSync(TUNNEL_FILE_PATH);
    } catch {}
    return;
  }
  const clean = url.trim().replace(/\/+$/, '');
  livePublicUrl = clean;
  try {
    fs.writeFileSync(TUNNEL_FILE_PATH, clean, 'utf8');
  } catch {}
}

// Helper: Detect the primary local LAN IPv4 address (skipping virtual adapters)
export function getPrimaryLanIp(): string {
  const interfaces = os.networkInterfaces();
  const preferred: string[] = [];
  const fallback: string[] = [];

  for (const name of Object.keys(interfaces)) {
    const isVirtual = VIRTUAL_ADAPTER_PATTERN.test(name);
    for (const iface of interfaces[name] || []) {
      if (iface.family === 'IPv4' && !iface.internal) {
        if (!isVirtual) {
          if (iface.address.startsWith('192.168.') || iface.address.startsWith('10.') || iface.address.startsWith('172.')) {
            preferred.push(iface.address);
          } else {
            fallback.push(iface.address);
          }
        } else {
          fallback.push(iface.address);
        }
      }
    }
  }

  return preferred[0] || fallback[0] || '127.0.0.1';
}

// REST Route: Register live public tunnel URL (local launcher only, never forwarded through proxy/tunnel)
router.post('/tunnel', (req: Request, res: Response): void => {
  const remoteIp = req.ip || req.socket?.remoteAddress || '';
  const hasProxyHeader = Boolean(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for']);
  const isLocalCaller =
    !hasProxyHeader &&
    (remoteIp === '127.0.0.1' || remoteIp === '::1' || remoteIp === '::ffff:127.0.0.1');

  if (!isLocalCaller) {
    res.status(403).json({ error: 'Only local host may register tunnel URL' });
    return;
  }

  const { publicUrl } = req.body as { publicUrl?: string | null };
  if (!publicUrl) {
    setLivePublicUrl(null);
    req.app.get('io')?.emit('network-updated', { publicUrl: null, isTunnelActive: false });
    res.json({ success: true, publicUrl: null });
    return;
  }

  try {
    const parsed = new URL(publicUrl.trim());
    if (!['https:', 'http:'].includes(parsed.protocol) || isPrivateOrLocalHostname(parsed.hostname)) {
      res.status(400).json({ error: 'Invalid public tunnel URL' });
      return;
    }
    const clean = parsed.origin;
    setLivePublicUrl(clean);
    console.log(`[Network] Live Public Tunnel URL registered: ${clean}`);
    req.app.get('io')?.emit('network-updated', { publicUrl: clean, isTunnelActive: true });
    res.json({ success: true, publicUrl: clean });
  } catch {
    res.status(400).json({ error: 'Malformed URL' });
  }
});

// REST Route: Get network, PUBLIC_URL, or incoming request Host reachability info
router.get('/info', async (req: Request, res: Response) => {
  try {
    const lanIp = getPrimaryLanIp();
    const configuredOrTunnelUrl = getLivePublicUrl();
    const requestOrigin = resolveRequestOrigin(req);
    const resolvedPublicUrl = configuredOrTunnelUrl || requestOrigin;
    const serverPort = Number(process.env.PORT) || 3000;
    const clientPort = process.env.SERVE_CLIENT !== 'false' ? serverPort : 3000;
    const publicHost = resolvedPublicUrl ? new URL(resolvedPublicUrl).hostname : 'localhost';

    res.json({
      lanIp,
      publicUrl: resolvedPublicUrl,
      isTunnelActive: Boolean(configuredOrTunnelUrl),
      serverPort,
      clientPort,
      lanUrl: resolvedPublicUrl || `http://${lanIp}:${clientPort}`,
      serverUrl: resolvedPublicUrl || `http://${lanIp}:${serverPort}`,
      isLocalhost: isPrivateOrLocalHostname(publicHost),
    });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to retrieve network info' });
  }
});

// REST Route: Get active online LAN peers/devices
router.get('/devices', async (req: Request, res: Response) => {
  try {
    const onlineDevices = await prisma.device.findMany({
      where: { isOnline: true },
      include: {
        user: {
          select: {
            id: true,
            username: true,
            displayName: true,
            flashId: true,
            isOnline: true,
          },
        },
      },
    });

    const lanIp = getPrimaryLanIp();

    const formatted = onlineDevices.map((d) => ({
      id: d.id,
      userId: d.userId,
      deviceName: d.deviceName,
      deviceType: d.deviceType,
      platform: d.platform,
      ipAddress: lanIp,
      isOnline: d.isOnline,
      user: d.user,
      lastSyncAt: d.lastSyncAt.getTime(),
    }));

    res.json(formatted);
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to retrieve online devices' });
  }
});

export default router;
