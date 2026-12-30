import { Router, Response } from 'express';
import { authMiddleware, AuthRequest } from '../middleware/auth';

const router = Router();

// In-memory registry for clipboard items per user ID
export const userClipboards = new Map<string, { content: string; updatedAt: number }>();

// REST Route: Synchronize clipboard content
router.post('/sync', authMiddleware, async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const { content } = req.body;

    if (content !== undefined) {
      userClipboards.set(userId, {
        content,
        updatedAt: Date.now(),
      });
    }

    const current = userClipboards.get(userId) || { content: '', updatedAt: Date.now() };
    res.json(current);
  } catch (err) {
    res.status(500).json({ error: 'Failed to sync clipboard' });
  }
});

export default router;
