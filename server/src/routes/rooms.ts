import { Router, Response } from 'express';
import { User } from '@prisma/client';
import { prisma } from '../config/db';
import { authMiddleware, AuthRequest } from '../middleware/auth';
import {
  ChatMode,
  findOwnerDropboxMeta,
  findRoomMetaByCode,
  getRoomMeta,
  RoomMetaRecord,
  upsertRoomMeta,
} from '../utils/roomMeta';
import { formatChatForUser } from '../utils/chatFormatter';
import { activeFlashCodes } from './pair';

const router = Router();

export async function generateUniqueRoomCode(): Promise<string> {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (let attempt = 0; attempt < 20; attempt++) {
    let code = '';
    for (let i = 0; i < 6; i++) {
      code += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    const existing = await findRoomMetaByCode(code);
    if (!existing && !activeFlashCodes.has(code)) {
      return code;
    }
  }
  return Math.random().toString(36).substring(2, 8).toUpperCase();
}

export async function buildUserMap(userIds: string[]): Promise<Map<string, User>> {
  const uniqueIds = Array.from(new Set(userIds.filter(Boolean)));
  if (uniqueIds.length === 0) return new Map();
  const users = await prisma.user.findMany({
    where: { id: { in: uniqueIds } },
  });
  return new Map(users.map((u) => [u.id, u]));
}

export async function addParticipantToChat(chatId: string, userId: string) {
  const chat = await prisma.chat.findUnique({ where: { id: chatId } });
  if (!chat) return null;

  const existingParts = chat.participants.split(',').filter(Boolean);
  if (existingParts.includes(userId)) {
    return chat;
  }

  const updatedParticipants = [...existingParts, userId].join(',');
  return prisma.chat.update({
    where: { id: chatId },
    data: { participants: updatedParticipants },
  });
}

export async function createOrGetDropboxForOwner(
  ownerId: string,
  name?: string,
  forceNew: boolean = false
): Promise<{ chat: any; meta: RoomMetaRecord }> {
  if (!forceNew) {
    const existingMeta = await findOwnerDropboxMeta(ownerId);
    if (existingMeta) {
      const existingChat = await prisma.chat.findUnique({
        where: { id: existingMeta.chatId },
        include: {
          messages: {
            take: 15,
            orderBy: { createdAt: 'desc' },
          },
        },
      });
      if (existingChat) {
        let finalMeta = existingMeta;
        if (name && name.trim() && name.trim() !== existingMeta.name) {
          finalMeta = await upsertRoomMeta({
            chatId: existingMeta.chatId,
            mode: 'dropbox',
            name: name.trim(),
            ownerId,
            joinCode: existingMeta.joinCode || (await generateUniqueRoomCode()),
          });
        }
        return { chat: existingChat, meta: finalMeta };
      }
    }
  }

  const joinCode = await generateUniqueRoomCode();
  const chat = await prisma.chat.create({
    data: {
      participants: ownerId,
    },
    include: {
      messages: true,
    },
  });

  const meta = await upsertRoomMeta({
    chatId: chat.id,
    mode: 'dropbox',
    name: name?.trim() || 'Print Shop Drop-Box',
    ownerId,
    joinCode,
  });

  return { chat, meta };
}

export async function joinUserToRoomByMeta(
  meta: RoomMetaRecord,
  joiningUserId: string,
  io?: any
) {
  const updatedChat = await addParticipantToChat(meta.chatId, joiningUserId);
  if (!updatedChat) return null;

  const fullChat = await prisma.chat.findUnique({
    where: { id: updatedChat.id },
    include: {
      messages: {
        orderBy: { createdAt: 'asc' },
      },
    },
  });
  if (!fullChat) return null;

  const participantIds = fullChat.participants.split(',').filter(Boolean);
  const userMap = await buildUserMap(participantIds);
  const joiningUserFormatted = formatChatForUser(fullChat, meta, joiningUserId, userMap);

  if (io) {
    if (meta.mode === 'dropbox') {
      // Drop-Box privacy: ONLY notify the Drop-Box owner, NEVER notify other senders!
      if (meta.ownerId && meta.ownerId !== joiningUserId) {
        const ownerFormatted = formatChatForUser(fullChat, meta, meta.ownerId, userMap);
        const joiningUser = userMap.get(joiningUserId);
        io.to(meta.ownerId).emit('room-updated', {
          chatId: fullChat.id,
          chat: ownerFormatted,
          joinedUser: joiningUser
            ? {
                id: joiningUser.id,
                displayName: joiningUser.displayName,
                username: joiningUser.username,
              }
            : undefined,
        });
      }
    } else if (meta.mode === 'group') {
      // Open group: notify all members so live member list & UI updates immediately
      for (const memberId of participantIds) {
        if (memberId !== joiningUserId) {
          const memberFormatted = formatChatForUser(fullChat, meta, memberId, userMap);
          io.to(memberId).emit('room-updated', {
            chatId: fullChat.id,
            chat: memberFormatted,
          });
        }
      }
    }
  }

  return {
    chat: joiningUserFormatted,
    rawChat: fullChat,
    meta,
    userMap,
  };
}

// REST Route: Create or fetch Drop-Box / Create Open Group Chat
router.post('/create', authMiddleware, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const userId = req.userId!;
    const { mode, name, forceNew } = req.body as {
      mode?: ChatMode;
      name?: string;
      forceNew?: boolean;
    };

    if (mode !== 'dropbox' && mode !== 'group') {
      res.status(400).json({ error: 'Mode must be "dropbox" or "group"' });
      return;
    }

    if (mode === 'dropbox') {
      const { chat, meta } = await createOrGetDropboxForOwner(userId, name, Boolean(forceNew));
      const allParts = chat.participants.split(',').filter(Boolean);
      const userMap = await buildUserMap(allParts);
      const formatted = formatChatForUser(chat, meta, userId, userMap);
      res.json({ success: true, chat: formatted });
      return;
    }

    // Create new Open Group Chat
    const joinCode = await generateUniqueRoomCode();
    const chat = await prisma.chat.create({
      data: {
        participants: userId,
      },
      include: {
        messages: true,
      },
    });

    const meta = await upsertRoomMeta({
      chatId: chat.id,
      mode: 'group',
      name: name?.trim() || 'Group Discussion',
      ownerId: userId,
      joinCode,
    });

    const userMap = await buildUserMap([userId]);
    const formatted = formatChatForUser(chat, meta, userId, userMap);

    res.json({ success: true, chat: formatted });
  } catch (err: any) {
    console.error('[Rooms] Create error:', err);
    res.status(500).json({ error: err.message || 'Failed to create room' });
  }
});

// REST Route: Join a Drop-Box or Group by joinCode or chatId
router.post('/join', authMiddleware, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const userId = req.userId!;
    const { code, chatId } = req.body;

    let meta: RoomMetaRecord | null = null;
    if (code) {
      meta = await findRoomMetaByCode(String(code));
    } else if (chatId) {
      meta = await getRoomMeta(String(chatId));
    }

    if (!meta) {
      res.status(404).json({ error: 'Room code or room not found' });
      return;
    }

    const result = await joinUserToRoomByMeta(meta, userId, req.app.get('io'));
    if (!result) {
      res.status(404).json({ error: 'Room chat record no longer exists' });
      return;
    }

    res.json({ success: true, chat: result.chat });
  } catch (err: any) {
    console.error('[Rooms] Join error:', err);
    res.status(500).json({ error: err.message || 'Failed to join room' });
  }
});

// REST Route: Group Scanner (Host scans a sender's QR/FlashCode to pull them into Host's single Drop-Box)
router.post('/collect-peer', authMiddleware, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const hostUserId = req.userId!;
    const { flashId: rawFlashId, code: rawCode, user: rawUser, chatId } = req.body;

    const cleanInput = (rawFlashId || rawUser || '').trim().replace(/^@+/, '');
    const cleanCode = (rawCode || '').trim().toUpperCase();

    let peerUser: User | null = null;

    if (cleanCode && activeFlashCodes.has(cleanCode)) {
      const session = activeFlashCodes.get(cleanCode);
      if (session) {
        peerUser = await prisma.user.findUnique({ where: { id: session.userId } });
      }
    }

    if (!peerUser && cleanInput) {
      peerUser = await prisma.user.findFirst({
        where: {
          OR: [
            { flashId: `@${cleanInput}` },
            { flashId: cleanInput },
            { username: cleanInput },
            { id: cleanInput },
          ],
        },
      });
    }

    if (!peerUser && cleanCode) {
      peerUser = await prisma.user.findFirst({
        where: {
          OR: [
            { flashId: `@${cleanCode}` },
            { flashId: cleanCode },
            { username: cleanCode },
            { id: cleanCode },
          ],
        },
      });
    }

    if (!peerUser) {
      res.status(404).json({ error: 'Scanned user or pairing code not found. Ensure the sender is online.' });
      return;
    }

    if (peerUser.id === hostUserId) {
      res.status(400).json({ error: 'Cannot scan yourself into your own Drop-Box' });
      return;
    }

    // Find or create the Host's Drop-Box room
    let dropboxChat: any;
    let dropboxMeta: RoomMetaRecord;

    if (chatId) {
      const candidateMeta = await getRoomMeta(String(chatId));
      if (candidateMeta && candidateMeta.mode === 'dropbox' && candidateMeta.ownerId === hostUserId) {
        const candidateChat = await prisma.chat.findUnique({ where: { id: candidateMeta.chatId } });
        if (candidateChat) {
          dropboxChat = candidateChat;
          dropboxMeta = candidateMeta;
        }
      }
    }

    if (!dropboxChat) {
      const created = await createOrGetDropboxForOwner(hostUserId);
      dropboxChat = created.chat;
      dropboxMeta = created.meta;
    }

    const updatedChat = await addParticipantToChat(dropboxChat.id, peerUser.id);
    if (!updatedChat) {
      res.status(500).json({ error: 'Failed to add sender to Drop-Box' });
      return;
    }

    const fullChat = await prisma.chat.findUnique({
      where: { id: updatedChat.id },
      include: { messages: { orderBy: { createdAt: 'asc' } } },
    });

    const participantIds = (fullChat?.participants || '').split(',').filter(Boolean);
    const userMap = await buildUserMap(participantIds);
    const hostFormatted = formatChatForUser(fullChat!, dropboxMeta!, hostUserId, userMap);
    const peerFormatted = formatChatForUser(fullChat!, dropboxMeta!, peerUser.id, userMap);
    const hostUser = userMap.get(hostUserId);

    const io = req.app.get('io');
    if (io) {
      // Auto-route the scanned customer directly into their Private Send Drop-Box view
      io.to(peerUser.id).emit('auto-route-chat', {
        chatId: fullChat!.id,
        chat: peerFormatted,
        peerProfile: {
          id: hostUserId,
          displayName: hostUser?.displayName || hostUser?.username || 'Host',
          username: hostUser?.username,
          flashId: hostUser?.flashId,
        },
      });
    }

    res.json({
      success: true,
      message: `${peerUser.displayName || peerUser.username} added to your Drop-Box`,
      chat: hostFormatted,
      peerUser: {
        id: peerUser.id,
        displayName: peerUser.displayName || peerUser.username,
        username: peerUser.username,
        flashId: peerUser.flashId,
        isOnline: peerUser.isOnline,
      },
    });
  } catch (err: any) {
    console.error('[Rooms] collect-peer error:', err);
    res.status(500).json({ error: err.message || 'Failed to add device to Drop-Box' });
  }
});

// REST Route: Regenerate room 6-digit code (Owner only)
router.post('/regenerate-code', authMiddleware, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const userId = req.userId!;
    const { chatId } = req.body;
    const meta = await getRoomMeta(String(chatId));
    if (!meta) {
      res.status(404).json({ error: 'Room not found' });
      return;
    }
    if (meta.ownerId !== userId) {
      res.status(403).json({ error: 'Only the room host can regenerate the code' });
      return;
    }

    const joinCode = await generateUniqueRoomCode();
    const updatedMeta = await upsertRoomMeta({
      chatId: meta.chatId,
      mode: meta.mode,
      name: meta.name,
      ownerId: meta.ownerId,
      joinCode,
    });

    res.json({ success: true, joinCode: updatedMeta.joinCode, meta: updatedMeta });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to regenerate room code' });
  }
});

// REST Route: Group creator removes a member from group chat
router.post('/:chatId/remove-member', authMiddleware, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const userId = req.userId!;
    const { chatId } = req.params;
    const { targetUserId } = req.body as { targetUserId?: string };

    if (!targetUserId) {
      res.status(400).json({ error: 'targetUserId is required' });
      return;
    }
    if (targetUserId === userId) {
      res.status(400).json({ error: 'Group creator cannot remove themselves.' });
      return;
    }

    const meta = await getRoomMeta(String(chatId));
    if (!meta || meta.mode !== 'group') {
      res.status(404).json({ error: 'Group chat not found' });
      return;
    }
    if (meta.ownerId !== userId) {
      res.status(403).json({ error: 'Only the group creator can remove a member.' });
      return;
    }

    const chat = await prisma.chat.findUnique({ where: { id: String(chatId) } });
    if (!chat) {
      res.status(404).json({ error: 'Chat not found' });
      return;
    }

    const nextParticipants = chat.participants
      .split(',')
      .filter((id) => id && id !== targetUserId);

    await prisma.chat.update({
      where: { id: chat.id },
      data: { participants: nextParticipants.join(',') },
    });

    const io = req.app.get('io');
    if (io) {
      io.to(targetUserId).emit('removed-from-room', {
        chatId: chat.id,
        roomName: meta.name,
      });
      try {
        io.in(targetUserId).socketsLeave(chat.id);
      } catch {}
      io.to(chat.id).emit('room-updated', { chatId: chat.id });
    }

    res.json({ success: true, removedUserId: targetUserId });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to remove group member' });
  }
});

// REST Route: Report a member or message inside a group/chat room so /admin can review it
router.post('/:chatId/report', authMiddleware, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const userId = req.userId!;
    const { chatId } = req.params;
    const { targetUserId, messageId, reason } = req.body as {
      targetUserId?: string;
      messageId?: string;
      reason?: string;
    };

    const chat = await prisma.chat.findUnique({ where: { id: String(chatId) } });
    if (!chat) {
      res.status(404).json({ error: 'Chat room not found' });
      return;
    }

    const participants = chat.participants.split(',').filter(Boolean);
    if (!participants.includes(userId)) {
      res.status(403).json({ error: 'You are not a member of this room.' });
      return;
    }

    const cleanReason = typeof reason === 'string' && reason.trim() ? reason.trim().slice(0, 300) : 'Abusive or unwanted content';

    const report = await prisma.report.create({
      data: {
        reporterUserId: userId,
        targetUserId: targetUserId || null,
        chatId: chat.id,
        messageId: messageId || null,
        reason: cleanReason,
      },
    });

    const io = req.app.get('io');
    if (io) {
      io.emit('admin-report-created', {
        id: report.id,
        chatId: report.chatId,
        reason: report.reason,
        createdAt: report.createdAt.getTime(),
      });
    }

    res.json({ success: true, report });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to submit report' });
  }
});

export default router;
