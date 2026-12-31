import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import { prisma, ensureDatabaseSchema } from '../config/db';
import { decodeMessageContent } from '../utils/messageCodec';
import {
  ensureUploadsDir,
  extractStoredFilenameFromUrl,
  getUploadsDir,
  registerStoredFile,
} from '../utils/fileStorage';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config();

const UPLOAD_TO_MESSAGE_WINDOW_MS = 5 * 60 * 1000;
const CLOCK_SKEW_TOLERANCE_MS = 5 * 1000;

export interface BackfillDecision {
  filename: string;
  action: 'already_owned' | 'assign_printjob' | 'assign_chat' | 'skip_denied';
  reason: string;
  uploaderUserId?: string;
  shopId?: string | null;
  chatId?: string | null;
}

export interface BackfillSummary {
  dryRun: boolean;
  uploadsDir: string;
  totalDiskFiles: number;
  alreadyOwned: number;
  assignedFromPrintJob: number;
  assignedFromChat: number;
  skippedDenied: number;
  decisions: BackfillDecision[];
}

export function parseUploadTimestampMs(filename: string): number | null {
  const match = path.basename(filename).match(/^(?:relay-)?(\d{13})-\d+-/);
  if (!match) return null;
  const ts = Number(match[1]);
  return Number.isFinite(ts) && ts > 0 ? ts : null;
}

function toEpochMs(val: Date | string | number): number {
  if (val instanceof Date) return val.getTime();
  if (typeof val === 'number') return val;
  return new Date(val).getTime();
}

function extractAllDownloadFilenames(rawContent: string): string[] {
  const found = new Set<string>();
  const decoded = decodeMessageContent(rawContent);
  const fromMeta = extractStoredFilenameFromUrl(decoded.fileUrl);
  if (fromMeta) found.add(fromMeta);

  const regex = /\/api\/files\/download\/([^\s"'?&#\\]+)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(rawContent)) !== null) {
    try {
      const name = path.basename(decodeURIComponent(match[1]));
      if (name) found.add(name);
    } catch {
      const name = path.basename(match[1]);
      if (name) found.add(name);
    }
  }
  return Array.from(found);
}

async function getExistingTables(): Promise<Set<string>> {
  const rows = await prisma.$queryRawUnsafe<Array<{ name: string }>>(
    `SELECT name FROM sqlite_master WHERE type='table'`
  );
  return new Set(rows.map((r) => r.name));
}

export async function runStoredFileBackfill(options: { apply?: boolean } = {}): Promise<BackfillSummary> {
  const dryRun = !options.apply;

  if (!dryRun) {
    await ensureDatabaseSchema();
  }

  const uploadsDir = dryRun ? getUploadsDir() : ensureUploadsDir();
  const tables = await getExistingTables();

  const diskEntries = fs.existsSync(uploadsDir) ? fs.readdirSync(uploadsDir, { withFileTypes: true }) : [];
  const diskFiles = diskEntries
    .filter((entry) => entry.isFile() && !entry.name.startsWith('.'))
    .map((entry) => {
      const fullPath = path.join(uploadsDir, entry.name);
      const stat = fs.statSync(fullPath);
      return {
        filename: entry.name,
        size: stat.size,
        mtimeMs: stat.mtimeMs,
      };
    })
    .sort((a, b) => a.filename.localeCompare(b.filename));

  const existingOwned = new Set<string>();
  if (tables.has('StoredFile')) {
    const ownedRows = await prisma.$queryRawUnsafe<Array<{ filename: string }>>(
      `SELECT "filename" FROM "StoredFile"`
    );
    ownedRows.forEach((r) => existingOwned.add(r.filename));
  }

  const shopMap = new Map<string, { id: string; ownerUserId: string; chatId: string }>();
  if (tables.has('Shop')) {
    const shops = await prisma.$queryRawUnsafe<Array<{ id: string; owner_user_id: string; chat_id: string }>>(
      `SELECT "id", "owner_user_id", "chat_id" FROM "Shop"`
    );
    for (const s of shops) {
      shopMap.set(s.id, { id: s.id, ownerUserId: s.owner_user_id, chatId: s.chat_id });
    }
  }

  const printJobsByFile = new Map<
    string,
    Array<{ id: string; shopId: string; customerUserId: string; createdAtMs: number }>
  >();
  if (tables.has('PrintJob')) {
    const jobs = await prisma.$queryRawUnsafe<
      Array<{ id: string; shop_id: string; customer_user_id: string; file_url: string; createdAt: any }>
    >(
      `SELECT "id", "shop_id", "customer_user_id", "file_url", "createdAt" FROM "PrintJob" ORDER BY "createdAt" ASC`
    );
    for (const job of jobs) {
      const fname = extractStoredFilenameFromUrl(job.file_url);
      if (!fname) continue;
      const list = printJobsByFile.get(fname) || [];
      list.push({
        id: job.id,
        shopId: job.shop_id,
        customerUserId: job.customer_user_id,
        createdAtMs: toEpochMs(job.createdAt),
      });
      printJobsByFile.set(fname, list);
    }
  }

  const roomModeMap = new Map<string, string>();
  if (tables.has('RoomMeta')) {
    const rooms = await prisma.$queryRawUnsafe<Array<{ chatId: string; mode: string }>>(
      `SELECT "chatId", "mode" FROM "RoomMeta"`
    );
    for (const rm of rooms) {
      roomModeMap.set(rm.chatId, rm.mode);
    }
  }

  const chatParticipantsMap = new Map<string, Set<string>>();
  if (tables.has('Chat')) {
    const chats = await prisma.$queryRawUnsafe<Array<{ id: string; participants: string }>>(
      `SELECT "id", "participants" FROM "Chat"`
    );
    for (const c of chats) {
      chatParticipantsMap.set(c.id, new Set(c.participants.split(',').filter(Boolean)));
    }
  }

  interface MessageRef {
    id: string;
    chatId: string;
    senderId: string;
    type: string;
    createdAtMs: number;
    isStructuredFileMsg: boolean;
    decodedFileSize?: number;
  }
  const messagesByFile = new Map<string, MessageRef[]>();
  if (tables.has('Message')) {
    const messages = await prisma.$queryRawUnsafe<
      Array<{ id: string; chatId: string; senderId: string; type: string; content: string; createdAt: any }>
    >(`SELECT "id", "chatId", "senderId", "type", "content", "createdAt" FROM "Message" ORDER BY "createdAt" ASC`);

    for (const m of messages) {
      const decoded = decodeMessageContent(m.content);
      const structuredFname = extractStoredFilenameFromUrl(decoded.fileUrl);
      const allFnames = extractAllDownloadFilenames(m.content);
      if (allFnames.length === 0) continue;

      for (const fname of allFnames) {
        const list = messagesByFile.get(fname) || [];
        list.push({
          id: m.id,
          chatId: m.chatId,
          senderId: m.senderId,
          type: m.type,
          createdAtMs: toEpochMs(m.createdAt),
          isStructuredFileMsg: m.type === 'file' && structuredFname === fname,
          decodedFileSize: decoded.fileSize,
        });
        messagesByFile.set(fname, list);
      }
    }
  }

  interface TransferRef {
    userId: string;
    fileSize: number;
    createdAtMs: number;
  }
  const transfers: TransferRef[] = [];
  if (tables.has('FileTransfer') && tables.has('Device')) {
    const rows = await prisma.$queryRawUnsafe<
      Array<{ userId: string | null; fileSize: number; createdAt: any }>
    >(
      `SELECT d."userId" AS userId, f."fileSize" AS fileSize, f."createdAt" AS createdAt
       FROM "FileTransfer" f LEFT JOIN "Device" d ON d."id" = f."deviceId"
       ORDER BY f."createdAt" ASC`
    );
    for (const r of rows) {
      if (r.userId) {
        transfers.push({
          userId: r.userId,
          fileSize: Number(r.fileSize),
          createdAtMs: toEpochMs(r.createdAt),
        });
      }
    }
  }

  const decisions: BackfillDecision[] = [];
  let alreadyOwned = 0;
  let assignedFromPrintJob = 0;
  let assignedFromChat = 0;
  let skippedDenied = 0;

  for (const file of diskFiles) {
    const { filename, size: diskSize, mtimeMs } = file;

    if (existingOwned.has(filename)) {
      alreadyOwned += 1;
      decisions.push({ filename, action: 'already_owned', reason: 'StoredFile record already exists' });
      continue;
    }

    const pJobs = printJobsByFile.get(filename) || [];
    const msgRefs = messagesByFile.get(filename) || [];
    const uploadTs = parseUploadTimestampMs(filename);

    // 1. PrintJob backfill first (when unambiguous)
    if (pJobs.length > 0) {
      const distinctOwners = new Set(pJobs.map((j) => `${j.shopId}:${j.customerUserId}`));
      const primary = pJobs[0];
      const shop = shopMap.get(primary.shopId);

      if (distinctOwners.size > 1 || !shop) {
        skippedDenied += 1;
        decisions.push({
          filename,
          action: 'skip_denied',
          reason: !shop ? 'PrintJob shop no longer exists' : 'Ambiguous PrintJob owners',
        });
        continue;
      }

      // Check whether any earlier message (before PrintJob) from another user/chat conflicted
      const earlierConflict = msgRefs.some(
        (m) =>
          m.createdAtMs < primary.createdAtMs - CLOCK_SKEW_TOLERANCE_MS &&
          (m.senderId !== primary.customerUserId || m.chatId !== shop.chatId)
      );
      if (earlierConflict) {
        skippedDenied += 1;
        decisions.push({
          filename,
          action: 'skip_denied',
          reason: 'Earlier conflicting message disagrees with PrintJob ownership',
        });
        continue;
      }

      if (!dryRun) {
        await registerStoredFile({
          filename,
          uploaderUserId: primary.customerUserId,
          shopId: primary.shopId,
          chatId: null,
          isRelayTemp: filename.startsWith('relay-'),
        });
      }

      assignedFromPrintJob += 1;
      decisions.push({
        filename,
        action: 'assign_printjob',
        reason: `Unambiguous PrintJob (${primary.id})`,
        uploaderUserId: primary.customerUserId,
        shopId: primary.shopId,
        chatId: null,
      });
      continue;
    }

    // 2. Chat file backfill ONLY when unambiguous and corroborated at upload time
    if (msgRefs.length === 0) {
      skippedDenied += 1;
      decisions.push({ filename, action: 'skip_denied', reason: 'No PrintJob or Message reference' });
      continue;
    }

    const earliest = msgRefs[0];
    if (!earliest.isStructuredFileMsg) {
      skippedDenied += 1;
      decisions.push({
        filename,
        action: 'skip_denied',
        reason: 'Earliest reference is not a structured file attachment message',
      });
      continue;
    }

    if (roomModeMap.get(earliest.chatId) === 'dropbox') {
      skippedDenied += 1;
      decisions.push({
        filename,
        action: 'skip_denied',
        reason: 'Drop-box chat message without matching PrintJob kept denied',
      });
      continue;
    }

    const participants = chatParticipantsMap.get(earliest.chatId);
    if (!participants || !participants.has(earliest.senderId)) {
      skippedDenied += 1;
      decisions.push({
        filename,
        action: 'skip_denied',
        reason: 'Sender is not a current participant of the referenced chat',
      });
      continue;
    }

    if (earliest.decodedFileSize !== undefined && earliest.decodedFileSize !== diskSize) {
      skippedDenied += 1;
      decisions.push({
        filename,
        action: 'skip_denied',
        reason: 'File size mismatch between message metadata and disk file',
      });
      continue;
    }

    // Reject if ANY conflicting message (different sender OR different chat) references the same filename
    const distinctChatSenders = new Set(msgRefs.map((m) => `${m.chatId}:${m.senderId}`));
    if (distinctChatSenders.size > 1) {
      skippedDenied += 1;
      decisions.push({
        filename,
        action: 'skip_denied',
        reason: 'Ambiguous: multiple senders or chats reference this file',
      });
      continue;
    }

    // Cross-check FileTransfer records near upload timestamp / message timestamp
    const msgTs = earliest.createdAtMs;
    const nearbyTransfers = transfers.filter(
      (t) =>
        t.fileSize === diskSize &&
        ((uploadTs !== null &&
          t.createdAtMs >= uploadTs - 60_000 &&
          t.createdAtMs <= uploadTs + 60 * 60 * 1000) ||
          Math.abs(t.createdAtMs - msgTs) <= 60_000)
    );
    const matchingSenderTransfer = nearbyTransfers.find((t) => t.userId === earliest.senderId);

    if (uploadTs === null && !matchingSenderTransfer) {
      skippedDenied += 1;
      decisions.push({
        filename,
        action: 'skip_denied',
        reason: 'Non-timestamped disk file lacks corroborating upload transfer record',
      });
      continue;
    }

    if (nearbyTransfers.length > 0 && !matchingSenderTransfer) {
      skippedDenied += 1;
      decisions.push({
        filename,
        action: 'skip_denied',
        reason: 'Matching FileTransfer upload belongs to a different user',
      });
      continue;
    }

    // Guard against a LATER message mentioning an older unowned file on disk.
    // Never widen window with filesystem mtimeMs when immutable filename timestamp exists.
    const anchorStart = uploadTs !== null ? uploadTs : mtimeMs;
    const anchorEnd =
      uploadTs !== null
        ? Math.max(uploadTs, matchingSenderTransfer ? matchingSenderTransfer.createdAtMs : uploadTs)
        : mtimeMs;
    const windowStart = anchorStart - CLOCK_SKEW_TOLERANCE_MS;
    const windowEnd = anchorEnd + UPLOAD_TO_MESSAGE_WINDOW_MS;

    if (msgTs < windowStart || msgTs > windowEnd) {
      skippedDenied += 1;
      decisions.push({
        filename,
        action: 'skip_denied',
        reason: 'Later message outside upload window must not grant ownership',
      });
      continue;
    }

    if (!dryRun) {
      await registerStoredFile({
        filename,
        uploaderUserId: earliest.senderId,
        shopId: null,
        chatId: earliest.chatId,
        isRelayTemp: filename.startsWith('relay-'),
      });
    }

    assignedFromChat += 1;
    decisions.push({
      filename,
      action: 'assign_chat',
      reason: `Unambiguous upload-time chat file (${earliest.id})`,
      uploaderUserId: earliest.senderId,
      shopId: null,
      chatId: earliest.chatId,
    });
  }

  return {
    dryRun,
    uploadsDir,
    totalDiskFiles: diskFiles.length,
    alreadyOwned,
    assignedFromPrintJob,
    assignedFromChat,
    skippedDenied,
    decisions,
  };
}

async function main() {
  const applyFlag = process.argv.includes('--apply');
  const summary = await runStoredFileBackfill({ apply: applyFlag });
  console.log(JSON.stringify(summary, null, 2));
  await prisma.$disconnect();
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[Backfill] Failed:', err);
    process.exit(1);
  });
}
