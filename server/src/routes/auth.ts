import { Router, Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { prisma } from '../config/db';
import { authMiddleware, AuthRequest } from '../middleware/auth';
import { getAllRoomMetaMap } from '../utils/roomMeta';

const router = Router();
const JWT_SECRET = process.env.JWT_SECRET || 'flashlink_x_jwt_secret_key_2026';

// Helper: Normalize username (trim and lowercase)
function normalizeUsername(raw: string): string {
  return raw.trim().replace(/^@+/, '');
}

// REST Route: Check Real-time Username Availability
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

    const existingUser = await prisma.user.findFirst({
      where: {
        username: {
          equals: username,
        },
      },
    });

    if (existingUser) {
      res.json({
        available: false,
        message: 'Username not available. Please choose another.',
      });
      return;
    }

    res.json({
      available: true,
      message: 'Username available',
    });
  } catch (err) {
    res.status(500).json({ available: false, message: 'Server error checking username' });
  }
});

// REST Route: Mandatory Username Setup & Join (No passwords, instant session)
router.post('/join', async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { username: rawUsername, deviceName, deviceType, platform } = req.body;
    const username = normalizeUsername(rawUsername || '');

    if (!username || username.length < 2 || username.length > 24 || !/^[a-zA-Z0-9_-]+$/.test(username)) {
      res.status(400).json({ error: 'Please provide a valid username (2-24 letters/numbers/hyphens/underscores).' });
      return;
    }

    // Check availability
    const existing = await prisma.user.findFirst({
      where: {
        username: {
          equals: username,
        },
      },
    });

    if (existing) {
      res.status(409).json({ error: 'Username not available. Please choose another.' });
      return;
    }

    const flashId = `@${username}`;

    const user = await prisma.user.create({
      data: {
        username,
        displayName: username,
        flashId,
        isOnline: true,
      },
    });

    const device = await prisma.device.create({
      data: {
        userId: user.id,
        deviceName: deviceName || 'Web Device',
        deviceType: deviceType || 'laptop',
        platform: platform || 'windows',
        isOnline: true,
      },
    });

    const token = jwt.sign({ userId: user.id, deviceId: device.id }, JWT_SECRET);

    res.json({ token, user, device });
  } catch (err) {
    next(err);
  }
});

// REST Route: Silent Auto-Assign Guest Identity (Zero Friction QR scan entry)
router.post('/guest', async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { deviceName, deviceType, platform } = req.body;
    const randomSuffix = Math.floor(100 + Math.random() * 900); // e.g. 492
    const guestUsername = `Guest_${randomSuffix}_${Math.random().toString(36).substring(2, 6)}`;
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
        isOnline: true,
      },
    });

    const token = jwt.sign({ userId: user.id, deviceId: device.id }, JWT_SECRET);

    res.json({ token, user, device });
  } catch (err) {
    next(err);
  }
});

// REST Route: Current Session Info
router.get('/me', authMiddleware, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.userId },
      include: {
        devices: true,
      },
    });

    if (!user) {
      res.status(404).json({ error: 'User session not found' });
      return;
    }

    const currentDevice = user.devices.find((d) => d.id === req.deviceId) || user.devices[0];

    res.json({
      user: {
        id: user.id,
        flashId: user.flashId,
        username: user.username,
        displayName: user.displayName,
        isOnline: user.isOnline,
        lastSeen: user.lastSeen.getTime(),
        createdAt: user.createdAt.getTime(),
      },
      device: currentDevice,
    });
  } catch (err) {
    res.status(500).json({ error: 'Failed to retrieve session' });
  }
});

// REST Route: Add or Update Username / Display Name
router.post('/update-username', authMiddleware, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const userId = req.userId!;
    const rawUsername = (req.body?.username as string) || '';
    const username = normalizeUsername(rawUsername);

    if (!username || username.length < 2 || username.length > 24 || !/^[a-zA-Z0-9_-]+$/.test(username)) {
      res.status(400).json({ error: 'Username must be 2-24 letters, numbers, hyphens, or underscores.' });
      return;
    }

    const flashId = `@${username}`;

    // Check uniqueness excluding current user
    const conflict = await prisma.user.findFirst({
      where: {
        id: { not: userId },
        OR: [{ username }, { flashId }],
      },
    });

    if (conflict) {
      res.status(409).json({ error: 'Username not available. Please choose another.' });
      return;
    }

    const updatedUser = await prisma.user.update({
      where: { id: userId },
      data: {
        username,
        displayName: username,
        flashId,
      },
    });

    // Notify relevant active chat peers cleanly (respecting Drop-Box isolation)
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
      user: {
        id: updatedUser.id,
        flashId: updatedUser.flashId,
        username: updatedUser.username,
        displayName: updatedUser.displayName,
        isOnline: updatedUser.isOnline,
        lastSeen: updatedUser.lastSeen.getTime(),
        createdAt: updatedUser.createdAt.getTime(),
      },
    });
  } catch (err: any) {
    console.error('[Auth] Update username error:', err);
    res.status(500).json({ error: err.message || 'Failed to update username' });
  }
});

export default router;
