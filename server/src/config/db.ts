import { PrismaClient } from '@prisma/client';

const customDbUrl = process.env.DATABASE_URL?.trim();

export const prisma = new PrismaClient(
  customDbUrl
    ? {
        datasources: {
          db: { url: customDbUrl },
        },
      }
    : undefined
);

/**
 * Ensures core SQLite tables exist on fresh cloud disks/ephemeral environments
 * even before external migration tools run.
 */
export async function ensureDatabaseSchema(): Promise<void> {
  const statements = [
    `CREATE TABLE IF NOT EXISTS "User" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "flashId" TEXT NOT NULL UNIQUE,
      "username" TEXT NOT NULL UNIQUE,
      "displayName" TEXT NOT NULL,
      "passwordHash" TEXT,
      "isOnline" INTEGER NOT NULL DEFAULT 0,
      "lastSeen" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS "Device" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "userId" TEXT NOT NULL,
      "deviceName" TEXT NOT NULL,
      "deviceType" TEXT NOT NULL,
      "platform" TEXT NOT NULL,
      "ipAddress" TEXT,
      "socketId" TEXT,
      "isOnline" INTEGER NOT NULL DEFAULT 0,
      "lastSyncAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS "Pairing" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "senderId" TEXT NOT NULL,
      "receiverId" TEXT NOT NULL,
      "status" TEXT NOT NULL,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY ("senderId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
      FOREIGN KEY ("receiverId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS "Chat" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "participants" TEXT NOT NULL,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS "Message" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "chatId" TEXT NOT NULL,
      "senderId" TEXT NOT NULL,
      "senderName" TEXT NOT NULL,
      "content" TEXT NOT NULL,
      "type" TEXT NOT NULL,
      "status" TEXT NOT NULL,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY ("chatId") REFERENCES "Chat"("id") ON DELETE RESTRICT ON UPDATE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS "FileTransfer" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "deviceId" TEXT NOT NULL,
      "fileName" TEXT NOT NULL,
      "fileSize" INTEGER NOT NULL,
      "mimeType" TEXT NOT NULL,
      "progress" INTEGER NOT NULL DEFAULT 0,
      "status" TEXT NOT NULL,
      "direction" TEXT NOT NULL,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY ("deviceId") REFERENCES "Device"("id") ON DELETE RESTRICT ON UPDATE CASCADE
    )`,
  ];

  for (const sql of statements) {
    await prisma.$executeRawUnsafe(sql);
  }
}

export default prisma;
