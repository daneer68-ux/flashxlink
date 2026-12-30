import { prisma } from '../config/db';

export type ChatMode = 'direct' | 'dropbox' | 'group';

export interface RoomMetaRecord {
  chatId: string;
  mode: ChatMode;
  name: string | null;
  ownerId: string | null;
  joinCode: string | null;
  createdAt: string;
}

let initPromise: Promise<void> | null = null;

export async function ensureRoomMetaTable(): Promise<void> {
  if (!initPromise) {
    initPromise = (async () => {
      await prisma.$executeRawUnsafe(
        `CREATE TABLE IF NOT EXISTS "RoomMeta" (
          "chatId" TEXT PRIMARY KEY,
          "mode" TEXT NOT NULL DEFAULT 'direct',
          "name" TEXT,
          "ownerId" TEXT,
          "joinCode" TEXT UNIQUE,
          "createdAt" TEXT NOT NULL
        )`
      );
    })().catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
}

export async function upsertRoomMeta(meta: {
  chatId: string;
  mode: ChatMode;
  name?: string | null;
  ownerId?: string | null;
  joinCode?: string | null;
}): Promise<RoomMetaRecord> {
  await ensureRoomMetaTable();
  const createdAt = new Date().toISOString();
  await prisma.$executeRawUnsafe(
    `INSERT OR REPLACE INTO "RoomMeta" ("chatId", "mode", "name", "ownerId", "joinCode", "createdAt")
     VALUES (?, ?, ?, ?, ?, ?)`,
    meta.chatId,
    meta.mode,
    meta.name || null,
    meta.ownerId || null,
    meta.joinCode || null,
    createdAt
  );

  return {
    chatId: meta.chatId,
    mode: meta.mode,
    name: meta.name || null,
    ownerId: meta.ownerId || null,
    joinCode: meta.joinCode || null,
    createdAt,
  };
}

export async function getRoomMeta(chatId: string): Promise<RoomMetaRecord | null> {
  await ensureRoomMetaTable();
  const rows = await prisma.$queryRawUnsafe<RoomMetaRecord[]>(
    `SELECT "chatId", "mode", "name", "ownerId", "joinCode", "createdAt" FROM "RoomMeta" WHERE "chatId" = ? LIMIT 1`,
    chatId
  );
  return rows[0] || null;
}

export async function getAllRoomMetaMap(): Promise<Map<string, RoomMetaRecord>> {
  await ensureRoomMetaTable();
  const rows = await prisma.$queryRawUnsafe<RoomMetaRecord[]>(
    `SELECT "chatId", "mode", "name", "ownerId", "joinCode", "createdAt" FROM "RoomMeta"`
  );
  return new Map(rows.map((r) => [r.chatId, r]));
}

export async function findRoomMetaByCode(code: string): Promise<RoomMetaRecord | null> {
  if (!code) return null;
  await ensureRoomMetaTable();
  const cleanCode = code.trim().toUpperCase();
  const rows = await prisma.$queryRawUnsafe<RoomMetaRecord[]>(
    `SELECT "chatId", "mode", "name", "ownerId", "joinCode", "createdAt" FROM "RoomMeta" WHERE UPPER("joinCode") = ? LIMIT 1`,
    cleanCode
  );
  return rows[0] || null;
}

export async function findOwnerDropboxMeta(ownerId: string): Promise<RoomMetaRecord | null> {
  await ensureRoomMetaTable();
  const rows = await prisma.$queryRawUnsafe<RoomMetaRecord[]>(
    `SELECT "chatId", "mode", "name", "ownerId", "joinCode", "createdAt" FROM "RoomMeta" WHERE "ownerId" = ? AND "mode" = 'dropbox' LIMIT 1`,
    ownerId
  );
  return rows[0] || null;
}
