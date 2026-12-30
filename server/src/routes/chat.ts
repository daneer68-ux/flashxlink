import { Router, Response } from 'express';
import { prisma } from '../config/db';
import { authMiddleware, AuthRequest } from '../middleware/auth';
import { getAllRoomMetaMap } from '../utils/roomMeta';
import { findOrCreateDirectChat } from '../utils/directChat';
import { formatChatForUser } from '../utils/chatFormatter';

const router = Router();

// REST Route: List active chats, Drop-Box rooms, and Open Groups
router.get('/list', authMiddleware, async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const metaMap = await getAllRoomMetaMap();

    const allChats = await prisma.chat.findMany({
      orderBy: { createdAt: 'desc' },
      include: {
        messages: {
          take: 25,
          orderBy: { createdAt: 'asc' },
        },
      },
    });

    const userChats = allChats.filter((c) => {
      const parts = c.participants.split(',').filter(Boolean);
      return parts.includes(userId);
    });

    // Ensure every accepted 1-to-1 Pairing has a 'direct' Chat record (never collide with dropbox/group)
    const pairings = await prisma.pairing.findMany({
      where: {
        OR: [
          { senderId: userId, status: 'accepted' },
          { receiverId: userId, status: 'accepted' },
        ],
      },
    });

    for (const p of pairings) {
      const peerId = p.senderId === userId ? p.receiverId : p.senderId;
      const directExists = userChats.some((c) => {
        const meta = metaMap.get(c.id);
        const mode = meta?.mode || 'direct';
        if (mode !== 'direct') return false;
        const parts = c.participants.split(',').filter(Boolean);
        return parts.includes(userId) && parts.includes(peerId);
      });

      if (!directExists) {
        const directChat = await findOrCreateDirectChat(userId, peerId);
        if (!userChats.some((c) => c.id === directChat.id)) {
          const withMsgs = await prisma.chat.findUnique({
            where: { id: directChat.id },
            include: {
              messages: {
                take: 25,
                orderBy: { createdAt: 'asc' },
              },
            },
          });
          if (withMsgs) userChats.push(withMsgs);
        }
      }
    }

    // Collect all participant User IDs across userChats
    const allParticipantIds = new Set<string>();
    userChats.forEach((c) => {
      c.participants.split(',').filter(Boolean).forEach((id) => allParticipantIds.add(id));
    });

    const users = await prisma.user.findMany({
      where: { id: { in: Array.from(allParticipantIds) } },
    });
    const userMap = new Map(users.map((u) => [u.id, u]));

    const chatsFormatted = userChats
      .map((c) => formatChatForUser(c, metaMap.get(c.id), userId, userMap))
      .sort((a, b) => b.updatedAt - a.updatedAt);

    res.json(chatsFormatted);
  } catch (err: any) {
    console.error('[Chat] Error fetching chats list:', err);
    res.status(500).json({ error: 'Failed to fetch conversations' });
  }
});

export default router;
