import { Router, Response } from 'express';
import { prisma } from '../config/db';
import { authMiddleware, AuthRequest } from '../middleware/auth';

const router = Router();

// REST Route: List user's trusted devices
router.get('/list', authMiddleware, async (req: AuthRequest, res: Response) => {
  try {
    const devices = await prisma.device.findMany({
      where: { userId: req.userId },
      orderBy: { lastSyncAt: 'desc' },
    });
    res.json(
      devices.map((d) => ({
        ...d,
        isCurrentDevice: d.id === req.deviceId,
      }))
    );
  } catch {
    res.status(500).json({ error: 'Failed to fetch linked devices' });
  }
});

// REST Route: Rename a linked device owned by current user
router.post('/rename', authMiddleware, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { deviceId, newName } = req.body;
    if (!deviceId || !newName) {
      res.status(400).json({ error: 'Device ID and new name are required' });
      return;
    }

    const existing = await prisma.device.findFirst({
      where: { id: String(deviceId), userId: req.userId! },
    });
    if (!existing) {
      res.status(404).json({ error: 'Device not found' });
      return;
    }

    const device = await prisma.device.update({
      where: { id: existing.id },
      data: { deviceName: String(newName).trim().slice(0, 48) || existing.deviceName },
    });
    res.json(device);
  } catch {
    res.status(500).json({ error: 'Failed to rename device' });
  }
});

async function revokeSingleDevice(req: AuthRequest, res: Response, rawDeviceId: string) {
  const existing = await prisma.device.findFirst({
    where: { id: rawDeviceId, userId: req.userId! },
  });
  if (!existing) {
    res.status(404).json({ error: 'Trusted device not found' });
    return;
  }

  await prisma.device.delete({ where: { id: existing.id } });

  const io = req.app.get('io');
  if (io) {
    io.to(existing.id).emit('force-logout', {
      deviceId: existing.id,
      reason: 'Removed from trusted devices',
    });
    try {
      const sockets = await io.in(existing.id).fetchSockets();
      for (const s of sockets) s.disconnect(true);
    } catch {}
  }

  res.json({ success: true, removedDeviceId: existing.id, message: 'Trusted device removed' });
}

// REST Route: Remove / Revoke a trusted device (keeps owner's other trusted devices signed in)
router.post('/remove', authMiddleware, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { deviceId } = req.body;
    if (!deviceId) {
      res.status(400).json({ error: 'Device ID is required' });
      return;
    }
    await revokeSingleDevice(req, res, String(deviceId));
  } catch {
    res.status(500).json({ error: 'Failed to disconnect device' });
  }
});

router.delete('/:deviceId', authMiddleware, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    await revokeSingleDevice(req, res, String(req.params.deviceId));
  } catch {
    res.status(500).json({ error: 'Failed to disconnect device' });
  }
});

export default router;
