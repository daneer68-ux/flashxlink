import { Router, Response } from 'express';
import { prisma } from '../config/db';
import { authMiddleware, AuthRequest } from '../middleware/auth';

const router = Router();

// REST Route: List user's active linked devices
router.get('/list', authMiddleware, async (req: AuthRequest, res: Response) => {
  try {
    const devices = await prisma.device.findMany({
      where: { userId: req.userId },
      orderBy: { lastSyncAt: 'desc' },
    });
    res.json(devices);
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch linked devices' });
  }
});

// REST Route: Rename a linked device
router.post('/rename', authMiddleware, async (req: AuthRequest, res: Response) => {
  try {
    const { deviceId, newName } = req.body;
    if (!deviceId || !newName) {
      res.status(400).json({ error: 'Device ID and new name are required' });
      return;
    }

    const device = await prisma.device.update({
      where: { id: deviceId },
      data: { deviceName: newName },
    });
    res.json(device);
  } catch (err) {
    res.status(500).json({ error: 'Failed to rename device' });
  }
});

// REST Route: Remove / Disconnect a device
router.post('/remove', authMiddleware, async (req: AuthRequest, res: Response) => {
  try {
    const { deviceId } = req.body;
    if (!deviceId) {
      res.status(400).json({ error: 'Device ID is required' });
      return;
    }

    await prisma.device.delete({
      where: { id: deviceId },
    });
    res.json({ success: true, message: 'Device disconnected successfully' });
  } catch (err) {
    res.status(500).json({ error: 'Failed to disconnect device' });
  }
});

export default router;
