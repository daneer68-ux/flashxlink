import { Router, Request, Response, NextFunction } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { prisma } from '../config/db';
import { authMiddleware, AuthRequest } from '../middleware/auth';
import { getAllRoomMetaMap } from '../utils/roomMeta';
import {
  checkIpRateLimit,
  clearIpFailures,
  getClientIp,
  LOCKOUT_WINDOW_MS,
  MAX_AUTH_ATTEMPTS,
  recordIpFailure,
} from '../utils/rateLimiter';

const router = Router();
const JWT_SECRET = process.env.JWT_SECRET || 'flashlink_x_jwt_secret_key_2026';

function normalizeUsername(raw: string): string {
  return raw.trim().replace(/^@+/, '');
}

async function findUserByUsernameInsensitive(rawUsername: string) {
  const clean = normalizeUsername(rawUsername);
  if (!clean) return null;
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "User" WHERE LOWER("username") = LOWER(${clean}) LIMIT 1
  `;
  if (!rows || rows.length === 0) return null;
  return prisma.user.findUnique({ where: { id: rows[0].id } });
}

function serializeUserResponse(user: any, hasShop: boolean) {
  return {
    id: user.id,
    flashId: user.flashId,
    username: user.username,
    displayName: user.displayName,
    isOnline: user.isOnline,
    lastSeen: user.lastSeen instanceof Date ? user.lastSeen.getTime() : user.lastSeen,
    createdAt: user.createdAt instanceof Date ? user.createdAt.getTime() : user.createdAt,
    hasPin: Boolean(user.pinHash),
    hasPassword: Boolean(user.passwordHash),
    hasShop,
  };
}

// REST Route: Check Real-time Username Availability (case-insensitive)
router.get('/check-username', async (req: Request, res: Response): Promise<void> => {
  try {
    const rawUsername = (req.query.username as string) || '';
    const username = normalizeUsername(rawUsername);

    if (!username) {
      res.status(400).json({ available: false, message: 'Username cannot be empty.' });
      return;
    }

    if (username.length < 2) {
      res.status(400).json({ available: false, message: 'Username must be at least 2 characters.' });
      return;
    }

    if (username.length > 24) {
      res.status(400).json({ available: false, message: 'Username cannot exceed 24 characters.' });
      return;
    }

    if (!/^[a-zA-Z0-9_-]+$/.test(username)) {
      res.status(400).json({ available: false, message: 'Only letters, numbers, hyphens, and underscores are allowed.' });
      return;
    }

    const existingUser = await findUserByUsernameInsensitive(username);
    if (existingUser) {
      res.json({
        available: false,
        message: 'Username not available. Sign in if this is your account.',
      });
      return;
    }

    res.json({
      available: true,
      message: 'Username available',
    });
  } catch {
    res.status(500).json({ available: false, message: 'Server error checking username' });
  }
});

// REST Route: Create a NEW account only (Username alone NEVER signs into an existing shop/account)
router.post('/join', async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const {
      username: rawUsername,
      accountType,
      pin,
      password,
      deviceName,
      deviceType,
      platform,
    } = req.body as {
      username?: string;
      accountType?: 'shop' | 'chat';
      pin?: string;
      password?: string;
      deviceName?: string;
      deviceType?: string;
      platform?: string;
    };

    const username = normalizeUsername(rawUsername || '').toLowerCase();

    if (!username || username.length < 2 || username.length > 24 || !/^[a-z0-9_-]+$/.test(username)) {
      res.status(400).json({ error: 'Please provide a valid handle (2-24 lowercase letters, numbers, hyphens, or underscores).' });
      return;
    }

    const existing = await findUserByUsernameInsensitive(username);
    if (existing) {
      res.status(409).json({ error: 'That handle already exists. Sign in with your PIN or password.' });
      return;
    }

    let pinHash: string | null = null;
    if (accountType === 'shop' || pin !== undefined) {
      const cleanPin = String(pin ?? '').trim();
      if (!/^\d{6}$/.test(cleanPin)) {
        res.status(400).json({ error: 'Shop owner accounts require a valid 6-digit numeric PIN.' });
        return;
      }
      pinHash = await bcrypt.hash(cleanPin, 10);
    }

    let passwordHash: string | null = null;
    if (typeof password === 'string' && password.length > 0) {
      if (password.trim().length < 6) {
        res.status(400).json({ error: 'Password must be at least 6 characters.' });
        return;
      }
      passwordHash = await bcrypt.hash(password, 10);
    }

    const flashId = `@${username}`;
    const user = await prisma.user.create({
      data: {
        username,
        displayName: username,
        flashId,
        pinHash,
        passwordHash,
        isOnline: true,
      },
    });

    const device = await prisma.device.create({
      data: {
        userId: user.id,
        deviceName: deviceName || 'Web Device',
        deviceType: deviceType || 'laptop',
        platform: platform || 'windows',
        ipAddress: getClientIp(req),
        isTrusted: true,
        isOnline: true,
      },
    });

    const token = jwt.sign({ userId: user.id, deviceId: device.id }, JWT_SECRET, { expiresIn: '180d' });

    res.json({
      token,
      user: serializeUserResponse(user, false),
      device,
    });
  } catch (err) {
    next(err);
  }
});

// REST Route: Sign in to existing account on new/signed-out device (Shop: Username + 6-digit PIN; Chat: Username + Password)
router.post('/login', async (req: Request, res: Response): Promise<void> => {
  try {
    const clientIp = getClientIp(req);
    const ipLimit = checkIpRateLimit('auth_login', clientIp);
    if (ipLimit.blocked) {
      res.status(429).json({
        error: `Too many wrong attempts from this IP. Try again in ${Math.ceil(ipLimit.retryAfterSeconds / 60)} minutes.`,
        locked: true,
        retryAfterSeconds: ipLimit.retryAfterSeconds,
      });
      return;
    }

    const { username: rawUsername, pin, password, deviceName, deviceType, platform } = req.body as {
      username?: string;
      pin?: string;
      password?: string;
      deviceName?: string;
      deviceType?: string;
      platform?: string;
    };

    const cleanUsername = normalizeUsername(rawUsername || '');
    if (!cleanUsername) {
      res.status(400).json({ error: 'Handle / username is required.' });
      return;
    }

    const user = await findUserByUsernameInsensitive(cleanUsername);
    if (!user) {
      const fail = recordIpFailure('auth_login', clientIp);
      res.status(fail.blocked ? 429 : 401).json({
        error: fail.blocked
          ? 'Too many wrong login attempts. Try again in 15 minutes.'
          : 'Invalid handle or credentials.',
      });
      return;
    }

    // Account lockout check (does NOT affect already signed-in trusted devices)
    const nowMs = Date.now();
    if (user.lockedUntil && user.lockedUntil.getTime() > nowMs) {
      const remMins = Math.max(1, Math.ceil((user.lockedUntil.getTime() - nowMs) / 60000));
      res.status(429).json({
        error: `Account temporarily locked due to too many wrong attempts. Try again in ${remMins} minute${remMins === 1 ? '' : 's'}.`,
        locked: true,
        lockedUntil: user.lockedUntil.getTime(),
      });
      return;
    }

    const shop = await prisma.shop.findUnique({ where: { ownerUserId: user.id } });
    const isShopAccount = Boolean(shop || user.pinHash);

    let verified = false;

    if (isShopAccount) {
      if (!user.pinHash) {
        res.status(403).json({
          error: 'This shop owner has not set a 6-digit PIN yet. Set a PIN from your already signed-in device, or reset it from /admin.',
        });
        return;
      }
      const cleanPin = String(pin ?? '').trim();
      if (!/^\d{6}$/.test(cleanPin)) {
        // Count invalid PIN format towards brute-force tries so username alone fails cleanly
        const nextFails = user.failedAuthAttempts + 1;
        const willLock = nextFails >= MAX_AUTH_ATTEMPTS;
        await prisma.user.update({
          where: { id: user.id },
          data: {
            failedAuthAttempts: nextFails,
            lockedUntil: willLock ? new Date(nowMs + LOCKOUT_WINDOW_MS) : null,
          },
        });
        recordIpFailure('auth_login', clientIp);
        res.status(willLock ? 429 : 400).json({
          error: willLock
            ? 'Locked for 15 minutes after 5 wrong PIN attempts.'
            : `Enter your 6-digit PIN (${MAX_AUTH_ATTEMPTS - nextFails} attempts left).`,
        });
        return;
      }
      verified = await bcrypt.compare(cleanPin, user.pinHash);
    } else {
      // Chat-only account: IDs without a password can ONLY stay on already signed-in devices!
      if (!user.passwordHash) {
        res.status(403).json({
          error: 'This ID has no password and can only be used on an already signed-in device. Add a password in Settings first.',
        });
        return;
      }
      const cleanPass = String(password ?? '');
      if (!cleanPass) {
        res.status(400).json({ error: 'Password is required.' });
        return;
      }
      verified = await bcrypt.compare(cleanPass, user.passwordHash);
    }

    if (!verified) {
      const nextFails = user.failedAuthAttempts + 1;
      const willLock = nextFails >= MAX_AUTH_ATTEMPTS;
      const lockUntilDate = willLock ? new Date(nowMs + LOCKOUT_WINDOW_MS) : null;

      await prisma.user.update({
        where: { id: user.id },
        data: {
          failedAuthAttempts: nextFails,
          lockedUntil: lockUntilDate,
        },
      });
      const ipFail = recordIpFailure('auth_login', clientIp);

      res.status(willLock || ipFail.blocked ? 429 : 401).json({
        error: willLock || ipFail.blocked
          ? 'Too many wrong attempts. Locked for 15 minutes.'
          : `${isShopAccount ? 'Wrong PIN' : 'Wrong password'}. ${MAX_AUTH_ATTEMPTS - nextFails} attempt${
              MAX_AUTH_ATTEMPTS - nextFails === 1 ? '' : 's'
            } remaining.`,
        locked: willLock || ipFail.blocked,
      });
      return;
    }

    // Success: clear failure counters cleanly & trust this new device without revoking other trusted devices
    clearIpFailures('auth_login', clientIp);
    await prisma.user.update({
      where: { id: user.id },
      data: {
        failedAuthAttempts: 0,
        lockedUntil: null,
        isOnline: true,
        lastSeen: new Date(),
      },
    });

    const device = await prisma.device.create({
      data: {
        userId: user.id,
        deviceName: deviceName || 'Trusted Device',
        deviceType: deviceType || 'phone',
        platform: platform || 'web',
        ipAddress: clientIp,
        isTrusted: true,
        isOnline: true,
      },
    });

    const token = jwt.sign({ userId: user.id, deviceId: device.id }, JWT_SECRET, { expiresIn: '180d' });

    res.json({
      token,
      user: serializeUserResponse(user, Boolean(shop)),
      device,
    });
  } catch (err: any) {
    console.error('[Auth] Login error:', err);
    res.status(500).json({ error: 'Login failed' });
  }
});

// REST Route: Signed-in owner sets first 6-digit PIN (legacy owners) OR changes existing PIN
router.post('/set-pin', authMiddleware, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.userId! } });
    if (!user) {
      res.status(404).json({ error: 'User not found' });
      return;
    }

    const { currentPin, newPin } = req.body as { currentPin?: string; newPin?: string };
    const cleanNew = String(newPin ?? '').trim();
    if (!/^\d{6}$/.test(cleanNew)) {
      res.status(400).json({ error: 'PIN must be exactly 6 digits.' });
      return;
    }

    if (user.pinHash) {
      const nowMs = Date.now();
      if (user.lockedUntil && user.lockedUntil.getTime() > nowMs) {
        res.status(429).json({ error: 'Too many wrong attempts. Try changing your PIN again in 15 minutes.' });
        return;
      }
      const cleanCurr = String(currentPin ?? '').trim();
      const ok = /^\d{6}$/.test(cleanCurr) && (await bcrypt.compare(cleanCurr, user.pinHash));
      if (!ok) {
        const nextFails = user.failedAuthAttempts + 1;
        const willLock = nextFails >= MAX_AUTH_ATTEMPTS;
        await prisma.user.update({
          where: { id: user.id },
          data: {
            failedAuthAttempts: nextFails,
            lockedUntil: willLock ? new Date(nowMs + LOCKOUT_WINDOW_MS) : null,
          },
        });
        res.status(willLock ? 429 : 401).json({
          error: willLock ? 'Locked for 15 minutes after 5 wrong tries.' : 'Current PIN is incorrect.',
        });
        return;
      }
    }

    const pinHash = await bcrypt.hash(cleanNew, 10);
    const updated = await prisma.user.update({
      where: { id: user.id },
      data: {
        pinHash,
        failedAuthAttempts: 0,
        lockedUntil: null,
      },
    });
    const shop = await prisma.shop.findUnique({ where: { ownerUserId: user.id } });

    res.json({
      success: true,
      user: serializeUserResponse(updated, Boolean(shop)),
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to save PIN' });
  }
});

// REST Route: Signed-in Chat user adds or updates optional password
router.post('/set-password', authMiddleware, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.userId! } });
    if (!user) {
      res.status(404).json({ error: 'User not found' });
      return;
    }

    const { currentPassword, newPassword } = req.body as {
      currentPassword?: string;
      newPassword?: string;
    };

    const cleanNew = String(newPassword ?? '');
    if (cleanNew.trim().length < 6) {
      res.status(400).json({ error: 'Password must be at least 6 characters.' });
      return;
    }

    if (user.passwordHash) {
      const ok =
        typeof currentPassword === 'string' && (await bcrypt.compare(currentPassword, user.passwordHash));
      if (!ok) {
        res.status(401).json({ error: 'Current password is incorrect.' });
        return;
      }
    }

    const passwordHash = await bcrypt.hash(cleanNew, 10);
    const updated = await prisma.user.update({
      where: { id: user.id },
      data: { passwordHash },
    });
    const shop = await prisma.shop.findUnique({ where: { ownerUserId: user.id } });

    res.json({
      success: true,
      user: serializeUserResponse(updated, Boolean(shop)),
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to save password' });
  }
});

// REST Route: Sign out ONLY the current device (keeps owner's other trusted devices signed in)
router.post('/logout', authMiddleware, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (req.deviceId) {
      await prisma.device.deleteMany({
        where: { id: req.deviceId, userId: req.userId! },
      });
    }
    res.json({ success: true });
  } catch {
    res.status(500).json({ error: 'Failed to sign out device' });
  }
});

// REST Route: Silent Auto-Assign Guest Identity (Customers scanning /s/:slug need NO login)
router.post('/guest', async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { deviceName, deviceType, platform } = req.body;
    const randomSuffix = Math.floor(100 + Math.random() * 900);
    const guestUsername = `guest_${randomSuffix}_${Math.random().toString(36).substring(2, 6)}`;
    const displayName = `Guest_${randomSuffix}`;
    const flashId = `@${displayName}`;

    const user = await prisma.user.create({
      data: {
        username: guestUsername,
        displayName,
        flashId,
        isOnline: true,
      },
    });

    const device = await prisma.device.create({
      data: {
        userId: user.id,
        deviceName: deviceName || 'Mobile Phone',
        deviceType: deviceType || 'phone',
        platform: platform || 'android',
        ipAddress: getClientIp(req),
        isTrusted: true,
        isOnline: true,
      },
    });

    const token = jwt.sign({ userId: user.id, deviceId: device.id }, JWT_SECRET, { expiresIn: '180d' });

    res.json({ token, user: serializeUserResponse(user, false), device });
  } catch (err) {
    next(err);
  }
});

// REST Route: Current Session Info
router.get('/me', authMiddleware, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const [user, shop] = await Promise.all([
      prisma.user.findUnique({
        where: { id: req.userId },
        include: { devices: true },
      }),
      prisma.shop.findUnique({ where: { ownerUserId: req.userId! } }),
    ]);

    if (!user) {
      res.status(404).json({ error: 'User session not found' });
      return;
    }

    const currentDevice = user.devices.find((d) => d.id === req.deviceId) || user.devices[0];

    res.json({
      user: serializeUserResponse(user, Boolean(shop)),
      device: currentDevice,
    });
  } catch {
    res.status(500).json({ error: 'Failed to retrieve session' });
  }
});

// REST Route: Update Username (enforces case-insensitive uniqueness)
router.post('/update-username', authMiddleware, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const userId = req.userId!;
    const rawUsername = (req.body?.username as string) || '';
    const username = normalizeUsername(rawUsername).toLowerCase();

    if (!username || username.length < 2 || username.length > 24 || !/^[a-z0-9_-]+$/.test(username)) {
      res.status(400).json({ error: 'Username must be 2-24 letters, numbers, hyphens, or underscores.' });
      return;
    }

    const existing = await findUserByUsernameInsensitive(username);
    if (existing && existing.id !== userId) {
      res.status(409).json({ error: 'Username not available. Please choose another.' });
      return;
    }

    const flashId = `@${username}`;
    const updatedUser = await prisma.user.update({
      where: { id: userId },
      data: {
        username,
        displayName: username,
        flashId,
      },
    });
    const shop = await prisma.shop.findUnique({ where: { ownerUserId: userId } });

    const io = req.app.get('io');
    if (io) {
      const metaMap = await getAllRoomMetaMap();
      const allChats = await prisma.chat.findMany();
      const notifyTargets = new Set<string>();

      for (const c of allChats) {
        const parts = c.participants.split(',').filter(Boolean);
        if (!parts.includes(userId)) continue;
        const meta = metaMap.get(c.id);
        if (meta?.mode === 'dropbox') {
          if (meta.ownerId === userId) {
            parts.forEach((pid) => { if (pid !== userId) notifyTargets.add(pid); });
          } else if (meta.ownerId) {
            notifyTargets.add(meta.ownerId);
          }
        } else {
          parts.forEach((pid) => { if (pid !== userId) notifyTargets.add(pid); });
        }
      }

      notifyTargets.forEach((targetId) => {
        io.to(targetId).emit('room-updated', { chatId: '' });
      });
    }

    res.json({
      success: true,
      user: serializeUserResponse(updatedUser, Boolean(shop)),
    });
  } catch (err: any) {
    console.error('[Auth] Update username error:', err);
    res.status(500).json({ error: err.message || 'Failed to update username' });
  }
});

export default router;
