import { Router, Response } from 'express';
import multer from 'multer';
import crypto from 'crypto';
import path from 'path';
import fs from 'fs';
import { prisma } from '../config/db';
import { authMiddleware, AuthRequest } from '../middleware/auth';
import { ensureUploadsDir, UPLOADS_DIR } from '../utils/fileStorage';

const router = Router();

ensureUploadsDir();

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
  finalFilename: string;
  tempPath: string;
  finalPath: string;
  receivedChunks: Set<number>;
  createdAt: number;
  lastActivityAt: number;
}

const chunkSessions = new Map<string, ChunkUploadSession>();

// Periodically purge abandoned partial uploads so incomplete transfers never leak disk
setInterval(() => {
  const cutoff = Date.now() - 30 * 60 * 1000;
  for (const [id, session] of chunkSessions.entries()) {
    if (session.lastActivityAt < cutoff) {
      chunkSessions.delete(id);
      try {
        if (fs.existsSync(session.tempPath)) fs.unlinkSync(session.tempPath);
      } catch {}
    }
  }
}, 5 * 60 * 1000).unref();

// REST Route: Initialize parallel chunked HTTP streaming upload (zero whole-file RAM allocation)
router.post('/chunked/init', authMiddleware, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { fileName, fileSize, mimeType, chunkSize, totalChunks } = req.body as {
      fileName?: string;
      fileSize?: number;
      mimeType?: string;
      chunkSize?: number;
      totalChunks?: number;
    };

    if (
      !fileName ||
      typeof fileSize !== 'number' ||
      !Number.isFinite(fileSize) ||
      fileSize < 0 ||
      fileSize > 2 * 1024 * 1024 * 1024
    ) {
      res.status(400).json({ error: 'Invalid file metadata for chunked upload.' });
      return;
    }

    const validChunkSize =
      typeof chunkSize === 'number' && chunkSize >= 64 * 1024 && chunkSize <= 8 * 1024 * 1024
        ? Math.round(chunkSize)
        : 512 * 1024;
    const expectedChunks = Math.max(1, Math.ceil(fileSize / validChunkSize));
    const requestedChunks = typeof totalChunks === 'number' ? Math.round(totalChunks) : expectedChunks;

    if (requestedChunks !== expectedChunks || requestedChunks > 20000) {
      res.status(400).json({ error: 'Chunk count mismatch.' });
      return;
    }

    const uploadId = crypto.randomUUID();
    const safeOriginal = path.basename(fileName).replace(/[^a-zA-Z0-9._-]/g, '_') || 'file.bin';
    const finalFilename = `${Date.now()}-${Math.round(Math.random() * 1e9)}-${safeOriginal}`;
    const uploadsRoot = ensureUploadsDir();
    const finalPath = path.join(uploadsRoot, finalFilename);
    const tempPath = path.join(uploadsRoot, `${finalFilename}.part`);

    // Pre-allocate exact file size so 4 parallel chunk writers stream straight to disjoint offsets on disk
    const handle = await fs.promises.open(tempPath, 'w');
    try {
      await handle.truncate(fileSize);
    } finally {
      await handle.close();
    }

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
      finalFilename,
      tempPath,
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

// REST Route: Stream one binary chunk directly to disk at exact byte offset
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
  session.lastActivityAt = Date.now();

  let bytesWritten = 0;
  let responded = false;

  const writeStream = fs.createWriteStream(session.tempPath, {
    flags: 'r+',
    start: startOffset,
  });

  const fail = (status: number, message: string) => {
    if (responded) return;
    responded = true;
    writeStream.destroy();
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
  });

  writeStream.on('error', (err) => {
    console.error('[Files] chunk write error:', err);
    fail(500, 'Disk write error during chunk stream');
  });

  writeStream.on('finish', () => {
    if (responded) return;
    responded = true;
    if (bytesWritten !== expectedLength) {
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

// REST Route: Finalize chunked stream -> atomic rename & register FileTransfer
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

    await fs.promises.rename(session.tempPath, session.finalPath);
    chunkSessions.delete(uploadId);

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

    const fileUrl = `/api/files/download/${encodeURIComponent(session.finalFilename)}`;
    res.json({
      success: true,
      url: fileUrl,
      fileName: session.fileName,
      fileSize: session.fileSize,
      mimeType: session.mimeType,
      transfer,
    });
  } catch (err: any) {
    console.error('[Files] chunked complete error:', err);
    res.status(500).json({ error: err.message || 'Failed to finalize chunked upload' });
  }
});

// REST Route: Cancel/abort chunked upload and clean partial file from disk
router.delete('/chunked/:uploadId', authMiddleware, async (req: AuthRequest, res: Response): Promise<void> => {
  const { uploadId } = req.params;
  const session = chunkSessions.get(uploadId);
  if (session && session.userId === req.userId) {
    chunkSessions.delete(uploadId);
    try {
      if (fs.existsSync(session.tempPath)) fs.unlinkSync(session.tempPath);
    } catch {}
  }
  res.json({ ok: true });
});

// REST Route: Single-request file attachment upload (used for small files < 256 KB or direct fallback)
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

// REST Route: HTTP Range streaming download or inline preview (no-store prevents deleted file ghosts)
router.get('/download/:filename', (req, res) => {
  const filename = path.basename(req.params.filename);
  const filePath = path.join(UPLOADS_DIR, filename);

  if (!filePath.startsWith(UPLOADS_DIR) || !fs.existsSync(filePath)) {
    res.status(404).json({ error: 'File attachment not found' });
    return;
  }

  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.setHeader('Accept-Ranges', 'bytes');

  const stat = fs.statSync(filePath);
  const range = req.headers.range;
  const cleanName = filename.replace(/^\d+-\d+-/, '');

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
    if (req.query.inline !== '1' && req.query.inline !== 'true') {
      res.setHeader('Content-Disposition', `attachment; filename="${cleanName}"`);
    }
    fs.createReadStream(filePath, { start, end }).pipe(res);
    return;
  }

  if (req.query.inline === '1' || req.query.inline === 'true') {
    res.sendFile(filePath);
  } else {
    res.download(filePath, cleanName);
  }
});

export default router;
