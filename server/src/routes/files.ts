import { Router, Response } from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import { prisma } from '../config/db';
import { authMiddleware, AuthRequest } from '../middleware/auth';

const router = Router();

// Configure local uploads storage directory
const uploadDir = path.join(__dirname, '../../uploads');
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, uploadDir);
  },
  filename: (req, file, cb) => {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
    const safeOriginal = file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_');
    cb(null, uniqueSuffix + '-' + safeOriginal);
  },
});

const upload = multer({ storage });

// REST Route: Upload file attachment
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

    // Relative download URL so Vite proxy / LAN / tunnel all resolve cleanly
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

// REST Route: Download or inline-preview (for printing) uploaded attachment
router.get('/download/:filename', (req, res) => {
  const filename = path.basename(req.params.filename);
  const filePath = path.join(uploadDir, filename);

  if (fs.existsSync(filePath)) {
    if (req.query.inline === '1' || req.query.inline === 'true') {
      res.sendFile(filePath);
    } else {
      // Strip timestamp prefix for cleaner downloaded filename if present
      const cleanName = filename.replace(/^\d+-\d+-/, '');
      res.download(filePath, cleanName);
    }
  } else {
    res.status(404).json({ error: 'File attachment not found' });
  }
});

export default router;
