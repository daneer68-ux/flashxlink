import express from 'express';
import http from 'http';
import path from 'path';
import fs from 'fs';
import { Server } from 'socket.io';
import cors from 'cors';
import dotenv from 'dotenv';
import authRoutes from './routes/auth';
import deviceRoutes from './routes/devices';
import pairRoutes from './routes/pair';
import chatRoutes from './routes/chat';
import messageRoutes from './routes/messages';
import fileRoutes from './routes/files';
import clipboardRoutes from './routes/clipboard';
import networkRoutes, { getPrimaryLanIp } from './routes/network';
import roomRoutes from './routes/rooms';
import shopRoutes from './routes/shop';
import billingRoutes, { handleRazorpayWebhook, handleUpiNotifyWebhook } from './routes/billing';
import adminRoutes from './routes/admin';
import { prisma, ensureDatabaseSchema } from './config/db';
import { getRoomMeta } from './utils/roomMeta';
import { ensureUploadsDir } from './utils/fileStorage';

// Load server/.env if present, plus root .env (platform env vars in Render/Railway take precedence)
dotenv.config({ path: path.resolve(__dirname, '../.env') });
dotenv.config();

const rawCors = process.env.CORS_ORIGIN?.trim() || '*';
const parsedOrigins =
  rawCors === '*'
    ? null
    : new Set(
        rawCors
          .split(',')
          .map((s) => s.trim().replace(/\/+$/, ''))
          .filter(Boolean)
      );

if (parsedOrigins && process.env.PUBLIC_URL?.trim()) {
  parsedOrigins.add(process.env.PUBLIC_URL.trim().replace(/\/+$/, ''));
}

const corsOriginResolver = (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => {
  if (!origin || !parsedOrigins) {
    callback(null, true);
    return;
  }
  const cleanOrigin = origin.trim().replace(/\/+$/, '');
  if (parsedOrigins.has(cleanOrigin)) {
    callback(null, true);
    return;
  }
  callback(null, false);
};

const app = express();
const trustProxyRaw = process.env.TRUST_PROXY_HOPS?.trim();
const trustProxySetting =
  trustProxyRaw && /^\d+$/.test(trustProxyRaw) ? Number(trustProxyRaw) : 1;
app.set('trust proxy', trustProxySetting);
app.use(
  cors({
    origin: corsOriginResolver,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-UPI-Relay-Secret', 'X-Razorpay-Signature', 'X-Razorpay-Event-Id'],
    credentials: true,
  })
);
// Raw body parsers BEFORE express.json() so HMAC-SHA256 verifies exact webhook bytes
app.post('/api/webhooks/upi-notify', express.raw({ type: 'application/json' }), handleUpiNotifyWebhook);
app.post('/api/webhooks/razorpay', express.raw({ type: 'application/json' }), handleRazorpayWebhook);
app.use(express.json());

const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: corsOriginResolver,
    methods: ['GET', 'POST'],
    credentials: true,
  },
});

// Attach io to app so routes can access it via req.app.get('io')
app.set('io', io);

// Health check for Render / Railway / Load Balancers
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, status: 'healthy', timestamp: new Date().toISOString() });
});

// Bind REST routes
app.use('/api/auth', authRoutes);
app.use('/api/devices', deviceRoutes);
app.use('/api/pair', pairRoutes);
app.use('/api/chat', chatRoutes);
app.use('/api/messages', messageRoutes);
app.use('/api/files', fileRoutes);
app.use('/api/clipboard', clipboardRoutes);
app.use('/api/network', networkRoutes);
app.use('/api/rooms', roomRoutes);
app.use('/api/shop', shopRoutes);
app.use('/api/billing', billingRoutes);
app.use('/api/admin', adminRoutes);

// Single-port static serving of compiled frontend (active automatically in production or when dist exists unless SERVE_CLIENT=false)
const clientDistDir = path.resolve(__dirname, '../../dist');
const shouldServeClient = process.env.SERVE_CLIENT !== 'false' && fs.existsSync(path.join(clientDistDir, 'index.html'));
if (shouldServeClient) {
  app.use(express.static(clientDistDir));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/') || req.path.startsWith('/socket.io')) {
      return next();
    }
    res.sendFile(path.join(clientDistDir, 'index.html'));
  });
}

// Socket.IO Events registry
io.on('connection', (socket) => {
  console.log(`[Socket] Connected: ${socket.id}`);

  // Device registration / identify online status (verifies device was not revoked)
  socket.on('device-register', async (data: { userId: string; deviceId?: string }) => {
    try {
      if (!data.userId) return;

      if (data.deviceId) {
        const activeDevice = await prisma.device.findFirst({
          where: { id: data.deviceId, userId: data.userId },
        });
        if (!activeDevice) {
          socket.emit('force-logout', { reason: 'Session expired or revoked' });
          socket.disconnect(true);
          return;
        }
      }

      socket.join(data.userId); // Join room for user's personal ID
      if (data.deviceId) {
        socket.join(data.deviceId); // Join private room for this specific device
      }

      console.log(`[Socket] User ${data.userId} registered (Socket: ${socket.id})`);

      // Update online status in database
      if (data.deviceId) {
        await prisma.device.updateMany({
          where: { id: data.deviceId },
          data: { socketId: socket.id, isOnline: true, lastSyncAt: new Date() },
        });
      }

      await prisma.user.updateMany({
        where: { id: data.userId },
        data: { isOnline: true, lastSeen: new Date() },
      });

      // Auto-join non-dropbox chats and notify relevant peers of online status
      const allUserChats = await prisma.chat.findMany();
      const statusTargets = new Set<string>();

      for (const c of allUserChats) {
        const parts = c.participants.split(',').filter(Boolean);
        if (!parts.includes(data.userId)) continue;
        const meta = await getRoomMeta(c.id);
        if (meta?.mode === 'dropbox') {
          if (meta.ownerId === data.userId) {
            parts.forEach((pid) => { if (pid !== data.userId) statusTargets.add(pid); });
          } else if (meta.ownerId) {
            statusTargets.add(meta.ownerId);
          }
        } else {
          socket.join(c.id);
          parts.forEach((pid) => { if (pid !== data.userId) statusTargets.add(pid); });
        }
      }

      // Also include paired peers
      const pairings = await prisma.pairing.findMany({
        where: {
          OR: [
            { senderId: data.userId, status: 'accepted' },
            { receiverId: data.userId, status: 'accepted' },
          ],
        },
      });

      pairings.forEach((p) => {
        statusTargets.add(p.senderId === data.userId ? p.receiverId : p.senderId);
      });

      statusTargets.forEach((targetRoom) => {
        io.to(targetRoom).emit('peer-status', { userId: data.userId, isOnline: true });
      });

      // Broadcast local LAN discovery to other devices on the same user
      socket.to(data.userId).emit('nearby-discover', { deviceId: data.deviceId, socketId: socket.id });

      // Acknowledge that server-side rooms (userId & chat rooms) are now joined
      socket.emit('device-registered', { userId: data.userId });
    } catch (err) {
      console.warn('[Socket] Registration failed:', err);
    }
  });

  // Join a specific chat room (only joins shared room for direct/group; dropbox routes privately via userId rooms)
  socket.on('join-chat', async (chatId: string) => {
    if (!chatId) return;
    try {
      const meta = await getRoomMeta(chatId);
      if (meta?.mode === 'dropbox') return;
      socket.join(chatId);
    } catch {
      socket.join(chatId);
    }
  });

  // Real-time Chat: Message relay enforcing Drop-Box privacy isolation
  socket.on('chat-message-send', async (data: { targetUserId?: string; chatId: string; message: any }) => {
    try {
      const meta = data.chatId ? await getRoomMeta(data.chatId) : null;
      if (meta?.mode === 'dropbox') {
        // Strictly relay only between sender and Drop-Box owner (or explicit recipient)
        if (meta.ownerId) {
          io.to(meta.ownerId).emit('chat-message', data.message);
        }
        if (data.message?.recipientId && data.message.recipientId !== 'ALL') {
          io.to(data.message.recipientId).emit('chat-message', data.message);
        }
        return;
      }

      if (data.chatId) {
        socket.to(data.chatId).emit('chat-message', data.message);
      }
      if (data.targetUserId) {
        io.to(data.targetUserId).emit('chat-message', data.message);
      }
    } catch (err) {
      console.warn('[Socket] Message relay error:', err);
    }
  });

  // Message Delivery Acknowledgment
  socket.on('message-delivered', async (data: { messageId: string; senderId: string; chatId: string }) => {
    try {
      await prisma.message.updateMany({
        where: { id: data.messageId },
        data: { status: 'delivered' },
      });
      io.to(data.senderId).emit('message-status-update', {
        messageId: data.messageId,
        chatId: data.chatId,
        status: 'delivered',
      });
    } catch (err) {
      console.warn('[Socket] Delivered ack error:', err);
    }
  });

  // Message Seen / Read Acknowledgment
  socket.on('message-seen', async (data: { messageId: string; senderId: string; chatId: string }) => {
    try {
      await prisma.message.updateMany({
        where: { id: data.messageId },
        data: { status: 'seen' },
      });
      io.to(data.senderId).emit('message-status-update', {
        messageId: data.messageId,
        chatId: data.chatId,
        status: 'seen',
      });
    } catch (err) {
      console.warn('[Socket] Seen ack error:', err);
    }
  });

  // Chat Privacy settings sync (Disappearing timer & Ghost mode)
  socket.on('chat-privacy-sync', async (data: { chatId: string; disappearingTimer: number; isGhostMode: boolean }) => {
    const meta = data.chatId ? await getRoomMeta(data.chatId) : null;
    if (meta?.mode === 'dropbox') return;
    socket.to(data.chatId).emit('chat-privacy-update', data);
  });

  // Chat Cleared (Panic Button / Instant Wipe) - note REST /messages/clear handles authoritative dropbox isolation
  socket.on('chat-cleared', async (data: { chatId: string }) => {
    const meta = data.chatId ? await getRoomMeta(data.chatId) : null;
    if (meta?.mode === 'dropbox') return;
    socket.to(data.chatId).emit('chat-cleared', data);
  });

  // Single Message / File / PrintJob Deleted for Everyone (syncs across clients immediately)
  socket.on('message-deleted', async (data: { messageId: string; chatId: string }) => {
    const meta = data.chatId ? await getRoomMeta(data.chatId) : null;
    if (meta?.mode === 'dropbox') {
      if (meta.ownerId) io.to(meta.ownerId).emit('message-deleted', data);
      return;
    }
    socket.to(data.chatId).emit('message-deleted', data);
  });

  socket.on('item:deleted', async (data: { itemType?: string; id: string; chatId?: string; shopId?: string }) => {
    if (!data?.chatId) return;
    const meta = await getRoomMeta(data.chatId);
    if (meta?.mode === 'dropbox') {
      if (meta.ownerId) io.to(meta.ownerId).emit('item:deleted', data);
      return;
    }
    socket.to(data.chatId).emit('item:deleted', data);
  });

  // WebRTC P2P Signaling relay (for direct file transfer)
  socket.on('signal-send', (data: { targetUserId: string; targetDeviceId?: string; signal: any }) => {
    if (data.targetDeviceId) {
      socket.to(data.targetDeviceId).emit('signal-receive', {
        senderSocketId: socket.id,
        signal: data.signal,
      });
    } else if (data.targetUserId) {
      io.to(data.targetUserId).emit('signal-receive', {
        senderSocketId: socket.id,
        signal: data.signal,
      });
    }
  });

  // Clipboard sync broadcast
  socket.on('clipboard-sync', (data: { userId: string; content: string }) => {
    socket.to(data.userId).emit('clipboard-receive', { content: data.content });
  });

  // Real-time Chat: Typing Indicator (scoped to chat room or Drop-Box owner)
  socket.on('typing', async (data: { chatId: string; userId: string; displayName: string; isTyping: boolean }) => {
    if (!data.chatId) return;
    const meta = await getRoomMeta(data.chatId);
    if (meta?.mode === 'dropbox') {
      if (meta.ownerId && data.userId !== meta.ownerId) {
        io.to(meta.ownerId).emit('typing-status', data);
      }
      return;
    }
    socket.to(data.chatId).emit('typing-status', data);
  });

  // Direct QR/Link connect auto-route handshake
  socket.on('peer-connect-request', (data: { targetUserId: string; chatId: string; senderProfile: any }) => {
    io.to(data.targetUserId).emit('auto-route-chat', {
      chatId: data.chatId,
      peerProfile: data.senderProfile,
    });
  });

  // Socket Disconnect handler
  socket.on('disconnect', async () => {
    console.log(`[Socket] Disconnected: ${socket.id}`);
    try {
      const device = await prisma.device.findFirst({ where: { socketId: socket.id } });
      if (device) {
        await prisma.device.updateMany({
          where: { id: device.id },
          data: { isOnline: false },
        });

        const onlineDevices = await prisma.device.findMany({
          where: { userId: device.userId, isOnline: true },
        });

        if (onlineDevices.length === 0) {
          await prisma.user.updateMany({
            where: { id: device.userId },
            data: { isOnline: false, lastSeen: new Date() },
          });

          const statusTargets = new Set<string>();
          const allUserChats = await prisma.chat.findMany();
          for (const c of allUserChats) {
            const parts = c.participants.split(',').filter(Boolean);
            if (!parts.includes(device.userId)) continue;
            const meta = await getRoomMeta(c.id);
            if (meta?.mode === 'dropbox') {
              if (meta.ownerId === device.userId) {
                parts.forEach((pid) => { if (pid !== device.userId) statusTargets.add(pid); });
              } else if (meta.ownerId) {
                statusTargets.add(meta.ownerId);
              }
            } else {
              parts.forEach((pid) => { if (pid !== device.userId) statusTargets.add(pid); });
            }
          }

          const pairings = await prisma.pairing.findMany({
            where: {
              OR: [
                { senderId: device.userId, status: 'accepted' },
                { receiverId: device.userId, status: 'accepted' },
              ],
            },
          });

          pairings.forEach((p) => {
            statusTargets.add(p.senderId === device.userId ? p.receiverId : p.senderId);
          });

          statusTargets.forEach((targetRoom) => {
            io.to(targetRoom).emit('peer-status', { userId: device.userId, isOnline: false });
          });
        }
      }
    } catch (err) {
      console.warn('[Socket] Disconnect update failed:', err);
    }
  });
});

const PORT = Number(process.env.PORT) || 3000;

async function startServer() {
  try {
    await ensureDatabaseSchema();
  } catch (err) {
    console.warn('[DB] Schema initialization warning:', err);
  }
  const uploadsPath = ensureUploadsDir();
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`FlashLink X Server running on http://0.0.0.0:${PORT}`);
    console.log(`Uploads directory: ${uploadsPath}`);
  });
}

startServer();
