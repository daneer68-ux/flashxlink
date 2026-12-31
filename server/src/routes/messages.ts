import { Router, Response } from 'express';
import { prisma } from '../config/db';
import { authMiddleware, AuthRequest } from '../middleware/auth';
import { getRoomMeta } from '../utils/roomMeta';
import { decodeMessageContent, encodeMessageContent } from '../utils/messageCodec';
import { deleteStoredFileIfUnreferenced, extractStoredFilenameFromUrl } from '../utils/fileStorage';

const router = Router();

// REST Route: Get message history for a chat (enforces disappearing timers & Drop-Box privacy isolation)
router.get('/history', authMiddleware, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { chatId } = req.query;
    const userId = req.userId!;

    if (!chatId) {
      res.status(400).json({ error: 'Chat ID is required' });
      return;
    }

    let chat = await prisma.chat.findUnique({
      where: { id: String(chatId) },
    });

    if (!chat) {
      const pairing = await prisma.pairing.findUnique({
        where: { id: String(chatId) },
      });

      if (pairing) {
        const allChats = await prisma.chat.findMany();
        chat =
          allChats.find((c) => {
            const parts = c.participants.split(',').filter(Boolean);
            return parts.includes(pairing.senderId) && parts.includes(pairing.receiverId);
          }) || null;
      }
    }

    if (!chat) {
      res.json([]);
      return;
    }

    const participantIds = chat.participants.split(',').filter(Boolean);
    if (!participantIds.includes(userId)) {
      res.status(403).json({ error: 'Access denied to this conversation' });
      return;
    }

    const meta = await getRoomMeta(chat.id);
    const mode = meta?.mode || 'direct';
    const ownerId = meta?.ownerId || null;
    const isOwner = ownerId === userId;

    const messages = await prisma.message.findMany({
      where: { chatId: chat.id },
      orderBy: { createdAt: 'asc' },
    });

    const now = Date.now();
    const expiredIds: string[] = [];
    const visibleMessages: any[] = [];

    for (const m of messages) {
      const decoded = decodeMessageContent(m.content);
      if (decoded.expiresAt && now >= decoded.expiresAt) {
        expiredIds.push(m.id);
        continue;
      }

      // Drop-Box Privacy Rule:
      // Host sees ALL messages; a Customer ONLY sees their own sent messages and host replies addressed to them (or 'ALL')
      if (mode === 'dropbox' && !isOwner) {
        const isMySent = m.senderId === userId;
        const isHostReplyToMe =
          m.senderId === ownerId && (decoded.recipientId === userId || decoded.recipientId === 'ALL');
        if (!isMySent && !isHostReplyToMe) {
          continue;
        }
      }

      visibleMessages.push({
        id: m.id,
        chatId: m.chatId,
        senderId: m.senderId,
        senderName: m.senderName,
        content: decoded.content,
        type: m.type,
        status: m.status,
        createdAt: m.createdAt.getTime(),
        expiresAt: decoded.expiresAt,
        recipientId: decoded.recipientId,
        recipientName: decoded.recipientName,
        senderDevice: decoded.senderDevice,
        fileUrl: decoded.fileUrl,
        fileName: decoded.fileName,
        fileSize: decoded.fileSize,
        isGhost: false,
      });
    }

    if (expiredIds.length > 0) {
      prisma.message
        .deleteMany({
          where: { id: { in: expiredIds } },
        })
        .catch((e) => console.warn('[Messages] Auto-delete expired failed:', e));
    }

    // Mark peer messages visible to this user as 'seen'
    const unreadMsgs = visibleMessages.filter((m) => m.senderId !== userId && m.status !== 'seen');
    const unreadMessageIds = unreadMsgs.map((m) => m.id);

    if (unreadMessageIds.length > 0) {
      await prisma.message.updateMany({
        where: { id: { in: unreadMessageIds } },
        data: { status: 'seen' },
      });

      const io = req.app.get('io');
      if (io) {
        const senderIds = Array.from(new Set(unreadMsgs.map((m) => m.senderId)));
        for (const sid of senderIds) {
          const messageIds = unreadMsgs.filter((m) => m.senderId === sid).map((m) => m.id);
          io.to(sid).emit('message-status-update', {
            chatId: chat.id,
            messageIds,
            status: 'seen',
          });
        }
      }
    }

    const formatted = visibleMessages.map((m) => ({
      ...m,
      status: unreadMessageIds.includes(m.id) ? 'seen' : m.status,
    }));

    res.json(formatted);
  } catch (err: any) {
    console.error('[Messages] Error fetching history:', err);
    res.status(500).json({ error: 'Failed to fetch message history' });
  }
});

// REST Route: Send a new message (Supports Direct, Drop-Box Privacy Routing, Group Chat, Ghost Mode, Disappearing Timers, & File Metadata)
router.post('/send', authMiddleware, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const {
      chatId: rawChatId,
      content,
      type,
      isGhost,
      ttl,
      recipientId: requestedRecipientId,
      fileUrl,
      fileName,
      fileSize,
    } = req.body;
    const userId = req.userId!;

    if (!rawChatId || !content) {
      res.status(400).json({ error: 'Chat ID and content are required' });
      return;
    }

    let chat = await prisma.chat.findUnique({
      where: { id: String(rawChatId) },
    });

    if (!chat) {
      const pairing = await prisma.pairing.findUnique({
        where: { id: String(rawChatId) },
      });

      if (pairing) {
        const allChats = await prisma.chat.findMany();
        chat =
          allChats.find((c) => {
            const parts = c.participants.split(',').filter(Boolean);
            return parts.includes(pairing.senderId) && parts.includes(pairing.receiverId);
          }) || null;

        if (!chat) {
          chat = await prisma.chat.create({
            data: {
              participants: `${pairing.senderId},${pairing.receiverId}`,
            },
          });
        }
      }
    }

    if (!chat) {
      res.status(404).json({ error: 'Conversation room not found. Please re-pair.' });
      return;
    }

    const participantIds = chat.participants.split(',').filter(Boolean);
    if (!participantIds.includes(userId)) {
      res.status(403).json({ error: 'You are not a member of this conversation' });
      return;
    }

    const meta = await getRoomMeta(chat.id);
    const mode = meta?.mode || 'direct';
    const ownerId = meta?.ownerId || null;
    const isOwner = ownerId === userId;

    // Resolve recipient privacy rules for Drop-Box mode
    let targetRecipientId: string | undefined = undefined;
    let targetRecipientName: string | undefined = undefined;

    if (mode === 'dropbox') {
      const customers = participantIds.filter((id) => id !== ownerId);
      if (isOwner) {
        if (requestedRecipientId === 'ALL') {
          targetRecipientId = 'ALL';
          targetRecipientName = 'All Senders';
        } else if (requestedRecipientId && customers.includes(requestedRecipientId)) {
          targetRecipientId = requestedRecipientId;
        } else if (customers.length === 1) {
          targetRecipientId = customers[0];
        } else if (customers.length > 1) {
          res.status(400).json({
            error: 'Select which sender to reply to privately (or pick Everyone).',
          });
          return;
        }

        if (targetRecipientId && targetRecipientId !== 'ALL') {
          const recUser = await prisma.user.findUnique({ where: { id: targetRecipientId } });
          targetRecipientName = recUser?.displayName || recUser?.username || 'Sender';
        }
      } else {
        // Customer sending to Drop-Box Host ONLY
        targetRecipientId = ownerId || undefined;
      }
    }

    const [sender, senderDeviceRecord] = await Promise.all([
      prisma.user.findUnique({ where: { id: userId } }),
      req.deviceId ? prisma.device.findUnique({ where: { id: req.deviceId } }) : Promise.resolve(null),
    ]);

    const formatDeviceBadge = (d: typeof senderDeviceRecord): string => {
      if (!d) return 'Web Device';
      if (d.platform === 'ios') return 'iPhone / iPad';
      if (d.platform === 'android') return 'Android Phone';
      if (d.deviceType === 'phone') return d.deviceName || 'Mobile';
      if (d.platform === 'mac') return 'Mac';
      if (d.platform === 'windows') return 'Windows PC';
      return d.deviceName || 'Web Device';
    };

    const senderDeviceTag = formatDeviceBadge(senderDeviceRecord);
    const io = req.app.get('io');

    const cleanContent = String(content).trim();
    const expiresAt = ttl && Number(ttl) > 0 ? Date.now() + Number(ttl) * 1000 : undefined;

    // Prevent message trick: sender cannot attach someone else's stored file name/URL or a print shop file
    if (typeof fileUrl === 'string' && fileUrl.trim() && !fileUrl.trim().startsWith('p2p://')) {
      const storedFilename = extractStoredFilenameFromUrl(fileUrl.trim());
      if (!storedFilename) {
        res.status(403).json({ error: 'Invalid or unauthorized file reference.' });
        return;
      }
      const storedFile = await prisma.storedFile.findUnique({ where: { filename: storedFilename } });
      if (!storedFile || storedFile.uploaderUserId !== userId) {
        res.status(403).json({ error: 'You cannot attach another user’s file to a message.' });
        return;
      }
      if (storedFile.shopId) {
        res.status(403).json({ error: 'Print shop files cannot be sent inside chat rooms.' });
        return;
      }
      if (storedFile.chatId && storedFile.chatId !== chat.id) {
        res.status(403).json({ error: 'This file is already bound to another conversation.' });
        return;
      }
      if (!storedFile.chatId) {
        await prisma.storedFile.update({
          where: { id: storedFile.id },
          data: { chatId: chat.id },
        });
      }
    }

    // Helper to deliver message over Socket.IO with strict Drop-Box isolation
    const emitRealTimeMessage = (msgPayload: any) => {
      if (!io) return;

      if (mode === 'dropbox') {
        // NEVER emit blindly to io.to(chat.id) unless Host explicitly broadcasts to 'ALL'!
        if (isOwner) {
          if (targetRecipientId === 'ALL') {
            let broadcast = io.to(ownerId!);
            for (const cid of participantIds) {
              broadcast = broadcast.to(cid);
            }
            broadcast.emit('chat-message', msgPayload);
          } else if (targetRecipientId) {
            io.to(targetRecipientId).to(ownerId!).emit('chat-message', msgPayload);
          } else {
            io.to(ownerId!).emit('chat-message', msgPayload);
          }
        } else {
          // Customer message -> ONLY Host and Customer's own devices receive it!
          if (ownerId) {
            io.to(ownerId).to(userId).emit('chat-message', msgPayload);
          } else {
            io.to(userId).emit('chat-message', msgPayload);
          }
        }
        return;
      }

      // Group or Direct mode: broadcast once per socket across chat room + all participant rooms
      let broadcast = io.to(chat!.id);
      for (const pid of participantIds) {
        broadcast = broadcast.to(pid);
      }
      broadcast.emit('chat-message', msgPayload);
    };

    // --- GHOST MODE: Ephemeral memory-only relay, zero database storage ---
    if (isGhost) {
      const ghostMessage = {
        id: `ghost_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`,
        chatId: chat.id,
        senderId: userId,
        senderName: sender?.displayName || sender?.username || 'Me',
        senderDevice: senderDeviceTag,
        content: cleanContent,
        type: type || 'text',
        status: 'delivered',
        createdAt: Date.now(),
        isGhost: true,
        expiresAt,
        recipientId: targetRecipientId,
        recipientName: targetRecipientName,
        fileUrl,
        fileName,
        fileSize,
      };

      emitRealTimeMessage(ghostMessage);
      res.json(ghostMessage);
      return;
    }

    // --- STANDARD MODE: SQLite Persistence ---
    const dbContent = encodeMessageContent(cleanContent, {
      expiresAt,
      recipientId: targetRecipientId,
      recipientName: targetRecipientName,
      senderDevice: senderDeviceTag,
      fileUrl,
      fileName,
      fileSize,
    });

    const message = await prisma.message.create({
      data: {
        chatId: chat.id,
        senderId: userId,
        senderName: sender?.displayName || sender?.username || 'Me',
        content: dbContent,
        type: type || 'text',
        status: 'sent',
      },
    });

    const formattedMessage = {
      id: message.id,
      chatId: message.chatId,
      senderId: message.senderId,
      senderName: message.senderName,
      senderDevice: senderDeviceTag,
      content: cleanContent,
      type: message.type,
      status: message.status,
      createdAt: message.createdAt.getTime(),
      expiresAt,
      recipientId: targetRecipientId,
      recipientName: targetRecipientName,
      fileUrl,
      fileName,
      fileSize,
      isGhost: false,
    };

    emitRealTimeMessage(formattedMessage);
    res.json(formattedMessage);
  } catch (err: any) {
    console.error('[Messages] Send error:', err);
    res.status(500).json({ error: err.message || 'Failed to send message' });
  }
});

// REST Route: Panic Button / Instant Wipe ("Clear Chat & Data")
router.post('/clear', authMiddleware, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { chatId } = req.body;
    const userId = req.userId!;

    if (!chatId) {
      res.status(400).json({ error: 'Chat ID is required' });
      return;
    }

    const meta = await getRoomMeta(String(chatId));
    const io = req.app.get('io');

    // In Drop-Box mode, a customer can only wipe their OWN messages so they never erase someone else's print job
    if (meta?.mode === 'dropbox' && meta.ownerId !== userId) {
      const ownMessages = await prisma.message.findMany({
        where: { chatId: String(chatId), senderId: userId },
      });
      const ownFileUrls = ownMessages
        .map((m) => decodeMessageContent(m.content).fileUrl)
        .filter((u): u is string => Boolean(u));

      await prisma.message.deleteMany({
        where: { chatId: String(chatId), senderId: userId },
      });
      await Promise.all(ownFileUrls.map((u) => deleteStoredFileIfUnreferenced(u)));

      if (io) {
        io.to(userId).emit('chat-cleared', { chatId: String(chatId) });
      }
      res.json({ success: true, message: 'Your messages cleared' });
      return;
    }

    const allChatMessages = await prisma.message.findMany({
      where: { chatId: String(chatId) },
    });
    const fileUrls = allChatMessages
      .map((m) => decodeMessageContent(m.content).fileUrl)
      .filter((u): u is string => Boolean(u));

    await prisma.message.deleteMany({
      where: { chatId: String(chatId) },
    });
    await Promise.all(fileUrls.map((u) => deleteStoredFileIfUnreferenced(u)));

    if (io) {
      const chat = await prisma.chat.findUnique({ where: { id: String(chatId) } });
      const parts = chat?.participants.split(',').filter(Boolean) || [];
      let broadcast = io.to(String(chatId));
      for (const pid of parts) {
        broadcast = broadcast.to(pid);
      }
      broadcast.emit('chat-cleared', { chatId: String(chatId) });
    }

    console.log(`[Panic Wipe] Chat ${chatId} cleared completely`);
    res.json({ success: true, message: 'All messages wiped successfully' });
  } catch (err: any) {
    console.error('[Messages] Clear error:', err);
    res.status(500).json({ error: 'Failed to wipe chat history' });
  }
});

// Helper: Delete any single message or attachment for everyone (even after seen/downloaded) and purge file blob
async function performMessageDeleteForEveryone(
  req: AuthRequest,
  res: Response,
  messageId: string,
  rawChatId?: string,
  fallbackFileUrl?: string
) {
  const userId = req.userId!;
  const existing = await prisma.message.findUnique({ where: { id: messageId } });
  const chatId = existing?.chatId || (rawChatId ? String(rawChatId) : undefined);

  if (existing && chatId) {
    const meta = await getRoomMeta(chatId);
    const chat = await prisma.chat.findUnique({ where: { id: chatId } });
    const parts = chat?.participants.split(',').filter(Boolean) || [];
    if (!parts.includes(userId)) {
      res.status(403).json({ error: 'Access denied' });
      return;
    }
    if (meta?.mode === 'dropbox' && meta.ownerId !== userId && existing.senderId !== userId) {
      res.status(403).json({ error: 'Drop-Box customers can only delete their own items' });
      return;
    }
  }

  const decodedFileUrl = existing ? decodeMessageContent(existing.content).fileUrl : fallbackFileUrl;

  if (existing) {
    await prisma.message.deleteMany({ where: { id: messageId } });
  }

  if (decodedFileUrl) {
    await deleteStoredFileIfUnreferenced(decodedFileUrl);
  }

  const io = req.app.get('io');
  if (io && chatId) {
    const meta = await getRoomMeta(chatId);
    const chat = await prisma.chat.findUnique({ where: { id: chatId } });
    const parts = chat?.participants.split(',').filter(Boolean) || [];

    const legacyPayload = { messageId, chatId };
    const unifiedPayload = {
      itemType: 'message',
      id: messageId,
      messageId,
      chatId,
      fileUrl: decodedFileUrl,
    };

    if (meta?.mode === 'dropbox') {
      const targets = new Set<string>([userId]);
      if (meta.ownerId) targets.add(meta.ownerId);
      if (existing?.senderId) targets.add(existing.senderId);
      if (decodedFileUrl) {
        const refJobs = await prisma.printJob.findMany({ where: { fileUrl: decodedFileUrl.split('?')[0] } });
        refJobs.forEach((j) => targets.add(j.customerUserId));
      }
      for (const target of targets) {
        io.to(target).emit('message-deleted', legacyPayload);
        io.to(target).emit('item:deleted', unifiedPayload);
      }
    } else {
      let broadcast = io.to(chatId);
      for (const pid of parts) {
        broadcast = broadcast.to(pid);
      }
      broadcast.emit('message-deleted', legacyPayload);
      broadcast.emit('item:deleted', unifiedPayload);
    }
  }

  res.json({ success: true, deletedId: messageId });
}

// REST Route: Delete a single message/file for everyone at any time (even after seen/downloaded)
router.post('/delete', authMiddleware, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { messageId, chatId, fileUrl } = req.body as {
      messageId?: string;
      chatId?: string;
      fileUrl?: string;
    };
    if (!messageId) {
      res.status(400).json({ error: 'Message ID is required' });
      return;
    }
    await performMessageDeleteForEveryone(req, res, String(messageId), chatId, fileUrl);
  } catch (err: any) {
    console.error('[Messages] Delete error:', err);
    res.status(500).json({ error: 'Failed to delete message' });
  }
});

router.delete('/:messageId', authMiddleware, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { messageId } = req.params;
    const chatId = req.query.chatId ? String(req.query.chatId) : undefined;
    await performMessageDeleteForEveryone(req, res, String(messageId), chatId);
  } catch (err: any) {
    console.error('[Messages] Delete error:', err);
    res.status(500).json({ error: 'Failed to delete message' });
  }
});

export default router;
