import fs from 'fs';
import path from 'path';
import { prisma } from '../config/db';

export const UPLOADS_DIR = path.resolve(__dirname, '../../uploads');

export function ensureUploadsDir(): string {
  if (!fs.existsSync(UPLOADS_DIR)) {
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  }
  return UPLOADS_DIR;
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

/** Removes an uploaded file blob from disk only when no DB record still references its URL. */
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

  const targetPath = path.join(UPLOADS_DIR, filename);
  if (!targetPath.startsWith(UPLOADS_DIR)) return false;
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
