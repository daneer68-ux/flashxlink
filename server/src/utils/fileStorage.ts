import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import jwt from 'jsonwebtoken';
import { prisma } from '../config/db';
import { decodeMessageContent } from './messageCodec';
import { getRoomMeta } from './roomMeta';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config();

/** Resolves the configurable upload root (`UPLOAD_DIR` or `<repo>/server/uploads`). */
export function getUploadsDir(): string {
  const configured = process.env.UPLOAD_DIR?.trim();
  return configured ? path.resolve(configured) : path.resolve(__dirname, '../../uploads');
}

export function getTempChunksDir(): string {
  return path.join(getUploadsDir(), '.tmp_chunks');
}

export const UPLOADS_DIR = getUploadsDir();
const JWT_SECRET = process.env.JWT_SECRET || 'flashlink_x_jwt_secret_key_2026';

// Dedicated HMAC key derived solely for short-lived scoped file download tickets (rejects login JWTs)
const DOWNLOAD_TICKET_SECRET = crypto
  .createHmac('sha256', JWT_SECRET)
  .update('flashlink_scoped_file_download_v1')
  .digest('hex');

export function ensureUploadsDir(): string {
  const uploadsDir = getUploadsDir();
  if (!fs.existsSync(uploadsDir)) {
    fs.mkdirSync(uploadsDir, { recursive: true });
  }
  return uploadsDir;
}

/** Resolves a stored filename safely inside the configured upload directory. */
export function resolveSafeUploadPath(rawFilename?: string | null): string | null {
  const safeName = path.basename(rawFilename || '');
  if (!safeName || safeName === '.' || safeName === '..') return null;
  const uploadsRoot = path.resolve(getUploadsDir());
  const resolved = path.resolve(uploadsRoot, safeName);
  if (!resolved.startsWith(uploadsRoot + path.sep)) return null;
  return resolved;
}

/** Extracts safe local upload filename from URL like /api/files/download/<file>?inline=1. */
export function extractStoredFilenameFromUrl(fileUrl?: string | null): string | null {
  if (!fileUrl) return null;
  const cleanUrl = fileUrl.split('?')[0];
  const prefix = '/api/files/download/';
  const idx = cleanUrl.indexOf(prefix);
  if (idx === -1) return null;
  try {
    const rawName = decodeURIComponent(cleanUrl.slice(idx + prefix.length));
    const safeName = path.basename(rawName);
    return safeName || null;
  } catch {
    return null;
  }
}

/** Persists strict server-side uploader & context ownership for an uploaded file blob. */
export async function registerStoredFile(params: {
  filename: string;
  uploaderUserId: string;
  shopId?: string | null;
  chatId?: string | null;
  isRelayTemp?: boolean;
}) {
  return prisma.storedFile.upsert({
    where: { filename: params.filename },
    update: {
      shopId: params.shopId ?? undefined,
      chatId: params.chatId ?? undefined,
      isRelayTemp: params.isRelayTemp ?? undefined,
    },
    create: {
      filename: params.filename,
      uploaderUserId: params.uploaderUserId,
      shopId: params.shopId || null,
      chatId: params.chatId || null,
      isRelayTemp: Boolean(params.isRelayTemp),
    },
  });
}

/**
 * Authorizes access to a stored file strictly via server-side StoredFile ownership.
 * Any file lacking a StoredFile record is DENIED automatically.
 */
export async function canUserAccessFile(userId: string, rawFilename: string): Promise<boolean> {
  const filename = path.basename(rawFilename);
  if (!filename) return false;

  const stored = await prisma.storedFile.findUnique({ where: { filename } });
  if (!stored) {
    // Strictly deny files with no ownership record
    return false;
  }

  // Original uploader can always access their own active file
  if (stored.uploaderUserId === userId) {
    return true;
  }

  // Print shop file: ONLY that shop's owner (or matching PrintJob sender) may access
  if (stored.shopId) {
    const shop = await prisma.shop.findUnique({ where: { id: stored.shopId } });
    if (shop && shop.ownerUserId === userId) {
      return true;
    }
    const baseFileUrl = `/api/files/download/${encodeURIComponent(filename)}`;
    const job = await prisma.printJob.findFirst({
      where: { shopId: stored.shopId, fileUrl: baseFileUrl },
    });
    if (job && job.customerUserId === userId) {
      return true;
    }
    return false;
  }

  // Chat room file: ONLY authorized participants of that specific bound chat may access
  if (stored.chatId) {
    const chat = await prisma.chat.findUnique({ where: { id: stored.chatId } });
    if (!chat) return false;
    const participants = chat.participants.split(',').filter(Boolean);
    if (!participants.includes(userId)) return false;

    const meta = await getRoomMeta(chat.id);
    if (meta?.mode === 'dropbox') {
      if (meta.ownerId === userId) return true;
      // Drop-Box customer can only access if the genuine uploader sent it directly to them/ALL
      const baseFileUrl = `/api/files/download/${encodeURIComponent(filename)}`;
      const msgs = await prisma.message.findMany({
        where: { chatId: chat.id, senderId: stored.uploaderUserId, content: { contains: baseFileUrl } },
      });
      return msgs.some((m) => {
        const decoded = decodeMessageContent(m.content);
        return decoded.recipientId === userId || decoded.recipientId === 'ALL';
      });
    }

    return true;
  }

  return false;
}

/** Issues a 5-minute scoped ticket bound strictly to ONE user and ONE exact filename (never includes login JWT). */
export function createScopedDownloadToken(params: {
  userId: string;
  filename: string;
  expiresInSeconds?: number;
}): { token: string; expiresAt: number } {
  const ttlSeconds = params.expiresInSeconds ?? 300;
  const token = jwt.sign(
    {
      typ: 'file_dl',
      sub: params.userId,
      fn: path.basename(params.filename),
    },
    DOWNLOAD_TICKET_SECRET,
    { expiresIn: ttlSeconds }
  );
  return {
    token,
    expiresAt: Date.now() + ttlSeconds * 1000,
  };
}

/** Verifies a 5-minute download ticket against exact filename, expiration, and live ownership permission. */
export async function verifyScopedDownloadToken(
  token: string,
  expectedFilename: string
): Promise<{ valid: boolean; status: 200 | 401 | 403; userId?: string; reason?: string }> {
  try {
    const decoded = jwt.verify(token, DOWNLOAD_TICKET_SECRET) as {
      typ?: string;
      sub?: string;
      fn?: string;
    };
    if (decoded.typ !== 'file_dl' || !decoded.sub || !decoded.fn) {
      return { valid: false, status: 403, reason: 'Invalid download ticket payload' };
    }
    if (decoded.fn !== path.basename(expectedFilename)) {
      return { valid: false, status: 403, reason: 'Download ticket does not match this filename' };
    }
    const allowed = await canUserAccessFile(decoded.sub, expectedFilename);
    if (!allowed) {
      return { valid: false, status: 403, reason: 'Access denied or file has no valid ownership record' };
    }
    return { valid: true, status: 200, userId: decoded.sub };
  } catch (err: any) {
    if (err?.name === 'TokenExpiredError') {
      return { valid: false, status: 401, reason: 'Download link expired' };
    }
    return { valid: false, status: 403, reason: 'Invalid download ticket' };
  }
}

/** Removes an uploaded file blob from disk and clears StoredFile record only when no DB record still references its URL. */
export async function deleteStoredFileIfUnreferenced(fileUrl?: string | null): Promise<boolean> {
  const filename = extractStoredFilenameFromUrl(fileUrl);
  if (!filename || !fileUrl) return false;

  const baseFileUrl = fileUrl.split('?')[0];
  const [remainingJobCount, remainingMsgCount] = await Promise.all([
    prisma.printJob.count({ where: { fileUrl: baseFileUrl } }),
    prisma.message.count({ where: { content: { contains: baseFileUrl } } }),
  ]);

  if (remainingJobCount > 0 || remainingMsgCount > 0) {
    return false;
  }

  await prisma.storedFile.deleteMany({ where: { filename } }).catch(() => {});

  const targetPath = resolveSafeUploadPath(filename);
  if (!targetPath) return false;
  try {
    if (fs.existsSync(targetPath)) {
      fs.unlinkSync(targetPath);
      return true;
    }
  } catch (err) {
    console.warn('[Storage] Failed to unlink file:', targetPath, err);
  }
  return false;
}
