import { Router, Response } from 'express';
import multer from 'multer';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import path from 'path';
import fs from 'fs';
import { prisma } from '../config/db';
import { authMiddleware, AuthRequest } from '../middleware/auth';
import {
  canUserAccessFile,
  createScopedDownloadToken,
  ensureUploadsDir,
  extractStoredFilenameFromUrl,
  getTempChunksDir,
  registerStoredFile,
  resolveSafeUploadPath,
  verifyScopedDownloadToken,
} from '../utils/fileStorage';

const JWT_SECRET = process.env.JWT_SECRET || 'flashlink_x_jwt_secret_key_2026';

const router = Router();

ensureUploadsDir();

function ensureChunkDir(dirPath: string) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}
ensureChunkDir(getTempChunksDir());

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, ensureUploadsDir());
  },
  filename: (_req, file, cb) => {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
    const safeOriginal = file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_');
    cb(null, uniqueSuffix + '-' + safeOriginal);
  },
});

const upload = multer({ storage });

interface ChunkUploadSession {
  uploadId: string;
  userId: string;
  deviceId?: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  chunkSize: number;
  totalChunks: number;
  isRelayTemp: boolean;
  finalFilename: string;
  chunkDir: string;
  finalPath: string;
  receivedChunks: Set<number>;
  createdAt: number;
  lastActivityAt: number;
}

const chunkSessions = new Map<string, ChunkUploadSession>();

function removeChunkSessionFiles(session: ChunkUploadSession) {
  try {
    if (fs.existsSync(session.chunkDir)) {
      fs.rmSync(session.chunkDir, { recursive: true, force: true });
    }
  } catch {}
}

// Periodically purge abandoned partial chunk directories so failed transfers never leak disk
setInterval(() => {
  const cutoff = Date.now() - 30 * 60 * 1000;
  for (const [id, session] of chunkSessions.entries()) {
    if (session.lastActivityAt < cutoff) {
      chunkSessions.delete(id);
      removeChunkSessionFiles(session);
    }
  }
}, 5 * 60 * 1000).unref();

/** Streams a chunk file onto an open destination WriteStream without closing destStream. */
function appendPartToStream(partPath: string, destStream: fs.WriteStream): Promise<void> {
  return new Promise((resolve, reject) => {
    const readStream = fs.createReadStream(partPath);
    readStream.on('error', reject);
    readStream.on('end', resolve);
    readStream.pipe(destStream, { end: false });
  });
}

// REST Route: Initialize parallel chunked HTTP relay streaming (no arbitrary 100MB/2GB cap, zero RAM buffering)
router.post('/chunked/init', authMiddleware, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { fileName, fileSize, mimeType, chunkSize, totalChunks, isRelayTemp } = req.body as {
      fileName?: string;
      fileSize?: number;
      mimeType?: string;
      chunkSize?: number;
      totalChunks?: number;
      isRelayTemp?: boolean;
    };

    if (!fileName || typeof fileSize !== 'number' || !Number.isFinite(fileSize) || fileSize < 0) {
      res.status(400).json({ error: 'Invalid file metadata for chunked upload.' });
      return;
    }

    const validChunkSize =
      typeof chunkSize === 'number' && chunkSize >= 64 * 1024 && chunkSize <= 16 * 1024 * 1024
        ? Math.round(chunkSize)
        : 1024 * 1024;
    const expectedChunks = Math.max(1, Math.ceil(fileSize / validChunkSize));
    const requestedChunks = typeof totalChunks === 'number' ? Math.round(totalChunks) : expectedChunks;

    if (requestedChunks !== expectedChunks || requestedChunks > 500000) {
      res.status(400).json({ error: 'Chunk count mismatch.' });
      return;
    }

    const uploadId = crypto.randomUUID();
    const safeOriginal = path.basename(fileName).replace(/[^a-zA-Z0-9._-]/g, '_') || 'file.bin';
    const relayPrefix = isRelayTemp ? 'relay-' : '';
    const finalFilename = `${relayPrefix}${Date.now()}-${Math.round(Math.random() * 1e9)}-${safeOriginal}`;
    const uploadsRoot = ensureUploadsDir();
    const finalPath = path.join(uploadsRoot, finalFilename);
    const tmpChunksRoot = getTempChunksDir();
    ensureChunkDir(tmpChunksRoot);
    const chunkDir = path.join(tmpChunksRoot, uploadId);
    ensureChunkDir(chunkDir);

    const now = Date.now();
    chunkSessions.set(uploadId, {
      uploadId,
      userId: req.userId!,
      deviceId: req.deviceId,
      fileName: path.basename(fileName),
      mimeType: mimeType || 'application/octet-stream',
      fileSize,
      chunkSize: validChunkSize,
      totalChunks: expectedChunks,
      isRelayTemp: Boolean(isRelayTemp),
      finalFilename,
      chunkDir,
      finalPath,
      receivedChunks: new Set<number>(),
      createdAt: now,
      lastActivityAt: now,
    });

    res.json({
      uploadId,
      chunkSize: validChunkSize,
      totalChunks: expectedChunks,
    });
  } catch (err: any) {
    console.error('[Files] chunked init error:', err);
    res.status(500).json({ error: err.message || 'Failed to initialize chunked upload' });
  }
});

// REST Route: Stream binary chunk directly to a temporary disk chunk file (zero RAM hold)
router.put('/chunked/:uploadId/part/:index', authMiddleware, async (req: AuthRequest, res: Response): Promise<void> => {
  const { uploadId, index } = req.params;
  const session = chunkSessions.get(uploadId);
  if (!session || session.userId !== req.userId) {
    res.status(404).json({ error: 'Chunk upload session not found' });
    return;
  }

  const chunkIndex = Number(index);
  if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= session.totalChunks) {
    res.status(400).json({ error: 'Invalid chunk index' });
    return;
  }

  const startOffset = chunkIndex * session.chunkSize;
  const expectedLength = Math.min(session.chunkSize, Math.max(0, session.fileSize - startOffset));
  const partPath = path.join(session.chunkDir, `part_${chunkIndex}.bin`);
  session.lastActivityAt = Date.now();

  let bytesWritten = 0;
  let responded = false;

  const writeStream = fs.createWriteStream(partPath);

  const fail = (status: number, message: string) => {
    if (responded) return;
    responded = true;
    writeStream.destroy();
    try { if (fs.existsSync(partPath)) fs.unlinkSync(partPath); } catch {}
    if (!res.headersSent) res.status(status).json({ error: message });
  };

  req.on('data', (chunk: Buffer) => {
    bytesWritten += chunk.length;
    if (bytesWritten > expectedLength + 1024) {
      fail(413, 'Chunk exceeds expected byte range');
    }
  });

  req.on('aborted', () => {
    writeStream.destroy();
    try { if (fs.existsSync(partPath)) fs.unlinkSync(partPath); } catch {}
  });

  writeStream.on('error', (err) => {
    console.error('[Files] chunk write error:', err);
    fail(500, 'Disk write error during chunk stream');
  });

  writeStream.on('finish', () => {
    if (responded) return;
    responded = true;
    if (bytesWritten !== expectedLength) {
      try { if (fs.existsSync(partPath)) fs.unlinkSync(partPath); } catch {}
      res.status(400).json({
        error: `Chunk byte mismatch (expected ${expectedLength}, got ${bytesWritten})`,
      });
      return;
    }
    session.receivedChunks.add(chunkIndex);
    session.lastActivityAt = Date.now();
    res.json({
      ok: true,
      index: chunkIndex,
      received: session.receivedChunks.size,
      totalChunks: session.totalChunks,
    });
  });

  req.pipe(writeStream);
});

// REST Route: Stream-assemble temp disk chunks cleanly onto disk and unlink temp chunks immediately
router.post('/chunked/:uploadId/complete', authMiddleware, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { uploadId } = req.params;
    const session = chunkSessions.get(uploadId);
    if (!session || session.userId !== req.userId) {
      res.status(404).json({ error: 'Upload session not found' });
      return;
    }

    if (session.receivedChunks.size !== session.totalChunks) {
      res.status(400).json({
        error: `Incomplete upload: received ${session.receivedChunks.size}/${session.totalChunks} chunks`,
      });
      return;
    }

    const destStream = fs.createWriteStream(session.finalPath);
    try {
      for (let i = 0; i < session.totalChunks; i++) {
        const partPath = path.join(session.chunkDir, `part_${i}.bin`);
        await appendPartToStream(partPath, destStream);
        await fs.promises.unlink(partPath).catch(() => {});
      }
      await new Promise<void>((resolve, reject) => {
        destStream.on('error', reject);
        destStream.on('finish', resolve);
        destStream.end();
      });
    } catch (streamErr) {
      destStream.destroy();
      try { if (fs.existsSync(session.finalPath)) fs.unlinkSync(session.finalPath); } catch {}
      throw streamErr;
    } finally {
      removeChunkSessionFiles(session);
      chunkSessions.delete(uploadId);
    }

    const transfer = session.deviceId
      ? await prisma.fileTransfer.create({
          data: {
            deviceId: session.deviceId,
            fileName: session.fileName,
            fileSize: session.fileSize,
            mimeType: session.mimeType,
            status: 'completed',
            direction: 'send',
          },
        })
      : null;

    await registerStoredFile({
      filename: session.finalFilename,
      uploaderUserId: req.userId!,
      isRelayTemp: session.isRelayTemp,
    });

    const fileUrl = `/api/files/download/${encodeURIComponent(session.finalFilename)}`;
    res.json({
      success: true,
      url: fileUrl,
      fileName: session.fileName,
      fileSize: session.fileSize,
      mimeType: session.mimeType,
      isRelayTemp: session.isRelayTemp,
      transfer,
    });
  } catch (err: any) {
    console.error('[Files] chunked complete error:', err);
    res.status(500).json({ error: err.message || 'Failed to finalize chunked upload' });
  }
});

// REST Route: Abort chunked upload and clean temp chunks immediately
router.delete('/chunked/:uploadId', authMiddleware, async (req: AuthRequest, res: Response): Promise<void> => {
  const { uploadId } = req.params;
  const session = chunkSessions.get(uploadId);
  if (session && session.userId === req.userId) {
    chunkSessions.delete(uploadId);
    removeChunkSessionFiles(session);
  }
  res.json({ ok: true });
});

// REST Route: Single-request small file upload
router.post('/upload', authMiddleware, upload.single('file'), async (req: AuthRequest, res: Response) => {
  try {
    const file = req.file;
    const deviceId = req.deviceId!;

    if (!file) {
      res.status(400).json({ error: 'No file uploaded' });
      return;
    }

    const transfer = await prisma.fileTransfer.create({
      data: {
        deviceId,
        fileName: file.originalname,
        fileSize: file.size,
        mimeType: file.mimetype,
        status: 'completed',
        direction: 'send',
      },
    });

    await registerStoredFile({
      filename: file.filename,
      uploaderUserId: req.userId!,
    });

    const fileUrl = `/api/files/download/${encodeURIComponent(file.filename)}`;
    res.json({
      success: true,
      url: fileUrl,
      fileName: file.originalname,
      fileSize: file.size,
      mimeType: file.mimetype,
      transfer,
    });
  } catch (err) {
    res.status(500).json({ error: 'Failed to upload file attachment' });
  }
});

// REST Route: Issue a 5-minute scoped single-file, single-user download ticket (never puts login JWT in URL)
router.post('/download-ticket', authMiddleware, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const rawTarget = String(req.body?.fileUrl || req.body?.filename || '').trim();
    const filename = extractStoredFilenameFromUrl(rawTarget) || (rawTarget ? path.basename(rawTarget) : null);
    if (!filename) {
      res.status(400).json({ error: 'File reference is required.' });
      return;
    }

    const allowed = await canUserAccessFile(req.userId!, filename);
    if (!allowed) {
      res.status(403).json({ error: 'Access denied to this file.' });
      return;
    }

    const { token, expiresAt } = createScopedDownloadToken({
      userId: req.userId!,
      filename,
      expiresInSeconds: 300,
    });
    const basePath = `/api/files/download/${encodeURIComponent(filename)}`;
    res.json({
      ticket: token,
      downloadUrl: `${basePath}?dl=${encodeURIComponent(token)}`,
      inlineUrl: `${basePath}?dl=${encodeURIComponent(token)}&inline=1`,
      expiresAt,
      expiresInSeconds: 300,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to issue download ticket' });
  }
});

// REST Route: Authorized HTTP Range streaming download (accepts 5-min ?dl ticket OR Authorization header; rejects URL login JWTs & unowned files)
router.get('/download/:filename', async (req, res): Promise<void> => {
  const filename = path.basename(req.params.filename);

  // Reject attempts to put login JWT in query parameters
  if (req.query.token) {
    res.status(401).json({ error: 'Login tokens are not permitted in download URLs. Use a scoped download ticket.' });
    return;
  }

  const dlTicket = typeof req.query.dl === 'string' ? req.query.dl.trim() : '';
  const authHeader = req.headers.authorization;

  if (dlTicket) {
    const check = await verifyScopedDownloadToken(dlTicket, filename);
    if (!check.valid) {
      res.status(check.status).json({ error: check.reason || 'Forbidden' });
      return;
    }
  } else if (authHeader && authHeader.startsWith('Bearer ')) {
    const rawJwt = authHeader.slice(7).trim();
    try {
      const decoded = jwt.verify(rawJwt, JWT_SECRET) as { userId?: string; deviceId?: string };
      if (!decoded.userId) {
        res.status(401).json({ error: 'Invalid authentication token' });
        return;
      }
      if (decoded.deviceId) {
        const device = await prisma.device.findFirst({
          where: { id: decoded.deviceId, userId: decoded.userId },
        });
        if (!device) {
          res.status(401).json({ error: 'Device session revoked' });
          return;
        }
      }
      const allowed = await canUserAccessFile(decoded.userId, filename);
      if (!allowed) {
        res.status(403).json({ error: 'Access denied to this file.' });
        return;
      }
    } catch {
      res.status(401).json({ error: 'Invalid authentication token' });
      return;
    }
  } else {
    res.status(401).json({ error: 'Authentication or scoped download ticket required.' });
    return;
  }

  const filePath = resolveSafeUploadPath(filename);

  if (!filePath || !fs.existsSync(filePath)) {
    res.status(404).json({ error: 'File attachment not found' });
    return;
  }

  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.setHeader('Accept-Ranges', 'bytes');

  const stat = fs.statSync(filePath);
  const range = req.headers.range;
  const cleanName = filename.replace(/^(relay-)?\d+-\d+-/, '');
  const isRelayTemp = filename.startsWith('relay-');
  const isInline = req.query.inline === '1' || req.query.inline === 'true';

  const cleanupRelayIfCompleted = (sentThroughEnd: boolean) => {
    if (!isRelayTemp || isInline || !sentThroughEnd) return;
    prisma.storedFile.deleteMany({ where: { filename } }).catch(() => {});
    fs.promises.unlink(filePath).catch(() => {});
  };

  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!match) {
      res.status(416).setHeader('Content-Range', `bytes */${stat.size}`).end();
      return;
    }
    const start = match[1] ? parseInt(match[1], 10) : 0;
    const end = match[2] ? Math.min(parseInt(match[2], 10), stat.size - 1) : stat.size - 1;
    if (start > end || start >= stat.size) {
      res.status(416).setHeader('Content-Range', `bytes */${stat.size}`).end();
      return;
    }
    res.status(206);
    res.setHeader('Content-Range', `bytes ${start}-${end}/${stat.size}`);
    res.setHeader('Content-Length', end - start + 1);
    if (!isInline) {
      res.setHeader('Content-Disposition', `attachment; filename="${cleanName}"`);
    }
    res.on('finish', () => cleanupRelayIfCompleted(end >= stat.size - 1));
    fs.createReadStream(filePath, { start, end }).pipe(res);
    return;
  }

  res.setHeader('Content-Length', stat.size);
  if (!isInline) {
    res.setHeader('Content-Disposition', `attachment; filename="${cleanName}"`);
  }
  res.on('finish', () => cleanupRelayIfCompleted(true));
  fs.createReadStream(filePath).pipe(res);
});

export default router;
