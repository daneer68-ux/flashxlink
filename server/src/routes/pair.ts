import { Router, Response } from 'express';
import { prisma } from '../config/db';
import { authMiddleware, AuthRequest } from '../middleware/auth';
import {
  findRoomMetaByCode,
  upsertRoomMeta,
} from '../utils/roomMeta';
import { findOrCreateDirectChat } from '../utils/directChat';
import { createOrGetDropboxForOwner, joinUserToRoomByMeta } from './rooms';

const router = Router();

// Global map to hold active 1-to-1 FlashCodes in memory for pairing
export const activeFlashCodes = new Map<string, { userId: string; createdAt: number }>();

// Helper: Generate a unique 6-character uppercase code
function generateFlashCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return code;
}

// Helper: Find or create a 1-to-1 DIRECT Chat room between two users (never collides or duplicates)
export async function findOrCreateChat(userAId: string, userBId: string) {
  return findOrCreateDirectChat(userAId, userBId);
}

// REST Route: Generate a temporary 1-to-1 FlashCode
router.post('/flash-generate', authMiddleware, async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const code = generateFlashCode();

    activeFlashCodes.set(code, {
      userId,
      createdAt: Date.now(),
    });

    console.log(`[FlashCode] Generated code ${code} for user ${userId}`);

    setTimeout(() => {
      activeFlashCodes.delete(code);
    }, 10 * 60 * 1000);

    res.json({ code, expiresAt: Date.now() + 10 * 60 * 1000 });
  } catch (err) {
    res.status(500).json({ error: 'Failed to generate FlashCode' });
  }
});

// REST Route: Connect/Pair using FlashCode OR Room Join Code (Drop-Box / Group)
router.post('/flash-connect', authMiddleware, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { code } = req.body;
    const currentUserId = req.userId!;

    if (!code) {
      res.status(400).json({ error: 'Code is required' });
      return;
    }

    const cleanCode = code.toUpperCase().trim();
    const io = req.app.get('io');

    // 1. Check if code matches a Drop-Box or Open Group room first
    const roomMeta = await findRoomMetaByCode(cleanCode);
    if (roomMeta && (roomMeta.mode === 'dropbox' || roomMeta.mode === 'group')) {
      const joined = await joinUserToRoomByMeta(roomMeta, currentUserId, io);
      if (!joined) {
        res.status(404).json({ error: 'Room not found' });
        return;
      }

      res.json({
        success: true,
        message:
          roomMeta.mode === 'dropbox'
            ? 'Connected to Drop-Box (Private Send)'
            : `Joined Group "${roomMeta.name || 'Group'}"`,
        chat: joined.chat,
      });
      return;
    }

    // 2. Otherwise check 1-to-1 temporary FlashCodes
    const targetSession = activeFlashCodes.get(cleanCode);
    if (!targetSession) {
      res.status(404).json({ error: 'Invalid or expired code. Please check and try again.' });
      return;
    }

    const peerUserId = targetSession.userId;
    if (peerUserId === currentUserId) {
      res.status(400).json({ error: 'Cannot pair with yourself' });
      return;
    }

    const [currentUser, peerUser] = await Promise.all([
      prisma.user.findUnique({ where: { id: currentUserId } }),
      prisma.user.findUnique({ where: { id: peerUserId } }),
    ]);

    if (!peerUser) {
      res.status(404).json({ error: 'Host user session not found' });
      return;
    }

    let pairing = await prisma.pairing.findFirst({
      where: {
        OR: [
          { senderId: currentUserId, receiverId: peerUserId },
          { senderId: peerUserId, receiverId: currentUserId },
        ],
      },
    });

    if (!pairing) {
      pairing = await prisma.pairing.create({
        data: {
          senderId: currentUserId,
          receiverId: peerUserId,
          status: 'accepted',
        },
      });
    }

    const chat = await findOrCreateChat(currentUserId, peerUserId);

    const chatFormatted = {
      id: chat.id,
      isGroup: false,
      mode: 'direct',
      participants: [currentUserId, peerUser.id],
      participantProfiles: {
        [currentUserId]: {
          id: currentUserId,
          displayName: currentUser?.displayName || currentUser?.username || 'Me',
          username: currentUser?.username,
          flashId: currentUser?.flashId,
          isOnline: true,
        },
        [peerUser.id]: {
          id: peerUser.id,
          displayName: peerUser.displayName || peerUser.username || 'Unknown',
          username: peerUser.username,
          flashId: peerUser.flashId,
          isOnline: peerUser.isOnline,
        },
      },
      updatedAt: chat.createdAt.getTime(),
    };

    activeFlashCodes.delete(cleanCode);

    if (io) {
      io.to(peerUserId).emit('auto-route-chat', {
        chatId: chat.id,
        chat: chatFormatted,
        peerProfile: {
          id: currentUserId,
          displayName: currentUser?.displayName || currentUser?.username,
          username: currentUser?.username,
          flashId: currentUser?.flashId,
        },
      });

      io.to(peerUserId).emit('peer-status', { userId: currentUserId, isOnline: true });
      io.to(currentUserId).emit('peer-status', { userId: peerUserId, isOnline: peerUser.isOnline });
    }

    res.json({
      success: true,
      message: 'Devices paired successfully',
      chat: chatFormatted,
      peerUser: {
        id: peerUser.id,
        displayName: peerUser.displayName || peerUser.username,
        username: peerUser.username,
        flashId: peerUser.flashId,
        isOnline: peerUser.isOnline,
      },
    });
  } catch (err: any) {
    console.error('[FlashCode] Error in flash-connect:', err);
    res.status(500).json({ error: err.message || 'Failed to connect via FlashCode' });
  }
});

// REST Route: Generate pairing token for QR code
router.post('/qr-generate', authMiddleware, async (req: AuthRequest, res: Response) => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.userId },
    });
    res.json({ qrCodeValue: user?.flashId || user?.username });
  } catch (err) {
    res.status(500).json({ error: 'Failed to generate QR pairing code' });
  }
});

// REST Route: Scan and pair via QR (supports 1-to-1, Drop-Box, and Open Group QRs)
router.post('/qr-scan', authMiddleware, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { flashId: rawFlashId, code: rawCode, user: rawUser, mode: requestedMode } = req.body;
    const currentUserId = req.userId!;
    const io = req.app.get('io');

    const cleanInput = (rawFlashId || rawUser || '').trim().replace(/^@+/, '');
    const cleanCode = (rawCode || '').trim().toUpperCase();

    // 1. Check if code corresponds to a Drop-Box or Open Group room first
    if (cleanCode) {
      const roomMeta = await findRoomMetaByCode(cleanCode);
      if (roomMeta && (roomMeta.mode === 'dropbox' || roomMeta.mode === 'group')) {
        const joined = await joinUserToRoomByMeta(roomMeta, currentUserId, io);
        if (joined) {
          res.json({
            success: true,
            message:
              roomMeta.mode === 'dropbox'
                ? 'Connected to Drop-Box'
                : `Joined Group "${roomMeta.name || 'Group'}"`,
            chat: joined.chat,
          });
          return;
        }
      }
    }

    // 2. Check active 1-to-1 FlashCodes or user lookup
    let targetUserId: string | null = null;
    if (cleanCode && activeFlashCodes.has(cleanCode)) {
      const session = activeFlashCodes.get(cleanCode);
      if (session) {
        targetUserId = session.userId;
      }
    }

    let peerUser = null;
    if (targetUserId) {
      peerUser = await prisma.user.findUnique({ where: { id: targetUserId } });
    } else if (cleanInput) {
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
    } else if (cleanCode) {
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
      res.status(404).json({
        error: 'Pairing code or user profile not found or expired. Make sure the host device is online.',
      });
      return;
    }

    // If scanning a Drop-Box QR by host username fallback
    if (requestedMode === 'dropbox' && peerUser.id !== currentUserId) {
      const { meta } = await createOrGetDropboxForOwner(peerUser.id);
      const joined = await joinUserToRoomByMeta(meta, currentUserId, io);
      if (joined) {
        res.json({
          success: true,
          message: 'Connected to Drop-Box',
          chat: joined.chat,
          peerUser: {
            id: peerUser.id,
            displayName: peerUser.displayName || peerUser.username,
            username: peerUser.username,
            flashId: peerUser.flashId,
            isOnline: peerUser.isOnline,
          },
        });
        return;
      }
    }

    if (peerUser.id === currentUserId) {
      res.status(400).json({ error: 'Cannot pair with yourself' });
      return;
    }

    const currentUser = await prisma.user.findUnique({ where: { id: currentUserId } });

    let pairing = await prisma.pairing.findFirst({
      where: {
        OR: [
          { senderId: currentUserId, receiverId: peerUser.id },
          { senderId: peerUser.id, receiverId: currentUserId },
        ],
      },
    });

    if (!pairing) {
      pairing = await prisma.pairing.create({
        data: {
          senderId: currentUserId,
          receiverId: peerUser.id,
          status: 'accepted',
        },
      });
    }

    const chat = await findOrCreateChat(currentUserId, peerUser.id);

    const chatFormatted = {
      id: chat.id,
      isGroup: false,
      mode: 'direct',
      participants: [currentUserId, peerUser.id],
      participantProfiles: {
        [currentUserId]: {
          id: currentUserId,
          displayName: currentUser?.displayName || currentUser?.username || 'Me',
          username: currentUser?.username,
          flashId: currentUser?.flashId,
          isOnline: true,
        },
        [peerUser.id]: {
          id: peerUser.id,
          displayName: peerUser.displayName || peerUser.username || 'Unknown',
          username: peerUser.username,
          flashId: peerUser.flashId,
          isOnline: peerUser.isOnline,
        },
      },
      updatedAt: chat.createdAt.getTime(),
    };

    if (io) {
      io.to(peerUser.id).emit('auto-route-chat', {
        chatId: chat.id,
        chat: chatFormatted,
        peerProfile: {
          id: currentUserId,
          displayName: currentUser?.displayName || currentUser?.username,
          username: currentUser?.username,
          flashId: currentUser?.flashId,
        },
      });

      io.to(peerUser.id).emit('peer-status', { userId: currentUserId, isOnline: true });
      io.to(currentUserId).emit('peer-status', { userId: peerUser.id, isOnline: peerUser.isOnline });
    }

    console.log(`[QR Scan] Successfully paired ${currentUserId} with ${peerUser.id} (Chat: ${chat.id})`);

    res.json({
      success: true,
      message: 'Devices paired successfully via QR Code',
      pairingId: pairing.id,
      chat: chatFormatted,
      peerUser: {
        id: peerUser.id,
        displayName: peerUser.displayName || peerUser.username,
        username: peerUser.username,
        flashId: peerUser.flashId,
        isOnline: peerUser.isOnline,
      },
    });
  } catch (err: any) {
    console.error('[QR Scan] Error in qr-scan:', err);
    res.status(500).json({ error: err.message || 'Failed to pair via QR code' });
  }
});

export default router;
