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

export const STANDARD_PLAN_PRICE_INR = 169;

/**
 * Ensures core & Print Shop SaaS tables exist (with whole-rupee CHECK constraints)
 * on fresh cloud disks/ephemeral environments, and seeds Free (₹0) & Standard (₹169) plans.
 */
export async function ensureDatabaseSchema(): Promise<void> {
  const statements = [
    `CREATE TABLE IF NOT EXISTS "User" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "flashId" TEXT NOT NULL UNIQUE,
      "username" TEXT NOT NULL UNIQUE,
      "displayName" TEXT NOT NULL,
      "passwordHash" TEXT,
      "pin_hash" TEXT,
      "failed_auth_attempts" INTEGER NOT NULL DEFAULT 0,
      "locked_until" DATETIME,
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
      "is_trusted" INTEGER NOT NULL DEFAULT 1,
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
    `CREATE TABLE IF NOT EXISTS "Plan" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "code" TEXT NOT NULL UNIQUE,
      "name" TEXT NOT NULL,
      "price_inr" INTEGER NOT NULL CHECK ("price_inr" >= 0),
      "duration_days" INTEGER NOT NULL DEFAULT 30,
      "daily_file_limit" INTEGER NOT NULL,
      "max_file_mb" INTEGER NOT NULL,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS "Shop" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "owner_user_id" TEXT NOT NULL UNIQUE,
      "slug" TEXT NOT NULL UNIQUE,
      "name" TEXT NOT NULL,
      "chat_id" TEXT NOT NULL UNIQUE,
      "custom_price_inr" INTEGER CHECK ("custom_price_inr" IS NULL OR "custom_price_inr" >= 0),
      "plan_code" TEXT NOT NULL DEFAULT 'free',
      "subscription_status" TEXT NOT NULL DEFAULT 'active',
      "subscription_expires_at" DATETIME,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS "PrintJob" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "shop_id" TEXT NOT NULL,
      "customer_user_id" TEXT NOT NULL,
      "customer_name" TEXT NOT NULL,
      "customer_tag" TEXT NOT NULL DEFAULT 'Guest-0000',
      "file_name" TEXT NOT NULL,
      "file_url" TEXT NOT NULL,
      "file_size" INTEGER NOT NULL,
      "copies" INTEGER NOT NULL DEFAULT 1,
      "color_mode" TEXT NOT NULL DEFAULT 'bw',
      "sides" TEXT NOT NULL DEFAULT 'single',
      "note" TEXT,
      "status" TEXT NOT NULL DEFAULT 'pending',
      "is_ghost" INTEGER NOT NULL DEFAULT 0,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "expires_at" DATETIME NOT NULL,
      FOREIGN KEY ("shop_id") REFERENCES "Shop"("id") ON DELETE RESTRICT ON UPDATE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS "Coupon" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "code" TEXT NOT NULL UNIQUE,
      "discount_inr" INTEGER NOT NULL CHECK ("discount_inr" >= 0),
      "is_active" INTEGER NOT NULL DEFAULT 1,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS "Payment" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "shop_id" TEXT NOT NULL,
      "plan_code" TEXT NOT NULL,
      "base_amount_inr" INTEGER NOT NULL CHECK ("base_amount_inr" >= 0),
      "discount_inr" INTEGER NOT NULL DEFAULT 0 CHECK ("discount_inr" >= 0),
      "amount_inr" INTEGER NOT NULL CHECK ("amount_inr" >= 0),
      "payable_amount_inr" INTEGER CHECK ("payable_amount_inr" IS NULL OR "payable_amount_inr" >= 0),
      "coupon_code" TEXT,
      "status" TEXT NOT NULL DEFAULT 'PENDING',
      "razorpay_order_id" TEXT NOT NULL UNIQUE,
      "razorpay_payment_id" TEXT,
      "source_app" TEXT,
      "notification_id" TEXT,
      "expires_at" DATETIME,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "paid_at" DATETIME,
      FOREIGN KEY ("shop_id") REFERENCES "Shop"("id") ON DELETE RESTRICT ON UPDATE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS "LedgerEntry" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "shop_id" TEXT NOT NULL,
      "payment_id" TEXT NOT NULL UNIQUE,
      "entry_type" TEXT NOT NULL DEFAULT 'SUBSCRIPTION_CREDIT',
      "amount_inr" INTEGER NOT NULL CHECK ("amount_inr" >= 0),
      "description" TEXT NOT NULL,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY ("shop_id") REFERENCES "Shop"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
      FOREIGN KEY ("payment_id") REFERENCES "Payment"("id") ON DELETE RESTRICT ON UPDATE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS "WebhookEvent" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "webhook_event_id" TEXT NOT NULL UNIQUE,
      "event_type" TEXT NOT NULL,
      "razorpay_order_id" TEXT,
      "razorpay_payment_id" TEXT,
      "processed_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS "Report" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "reporter_user_id" TEXT NOT NULL,
      "target_user_id" TEXT,
      "chat_id" TEXT NOT NULL,
      "message_id" TEXT,
      "reason" TEXT NOT NULL,
      "status" TEXT NOT NULL DEFAULT 'open',
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS "StoredFile" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "filename" TEXT NOT NULL UNIQUE,
      "uploader_user_id" TEXT NOT NULL,
      "shop_id" TEXT,
      "chat_id" TEXT,
      "is_relay_temp" INTEGER NOT NULL DEFAULT 0,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
  ];

  for (const sql of statements) {
    await prisma.$executeRawUnsafe(sql);
  }

  // Idempotent column migrations for User & Device (PIN, lockouts, trusted devices)
  const userCols = await prisma.$queryRawUnsafe<Array<{ name: string }>>(`PRAGMA table_info("User")`);
  const userColNames = new Set(userCols.map((c) => c.name));
  if (!userColNames.has('pin_hash')) {
    await prisma.$executeRawUnsafe(`ALTER TABLE "User" ADD COLUMN "pin_hash" TEXT`);
  }
  if (!userColNames.has('failed_auth_attempts')) {
    await prisma.$executeRawUnsafe(
      `ALTER TABLE "User" ADD COLUMN "failed_auth_attempts" INTEGER NOT NULL DEFAULT 0`
    );
  }
  if (!userColNames.has('locked_until')) {
    await prisma.$executeRawUnsafe(`ALTER TABLE "User" ADD COLUMN "locked_until" DATETIME`);
  }

  const deviceCols = await prisma.$queryRawUnsafe<Array<{ name: string }>>(`PRAGMA table_info("Device")`);
  const deviceColNames = new Set(deviceCols.map((c) => c.name));
  if (!deviceColNames.has('is_trusted')) {
    await prisma.$executeRawUnsafe(`ALTER TABLE "Device" ADD COLUMN "is_trusted" INTEGER NOT NULL DEFAULT 1`);
  }

  // Idempotent column migrations for existing PrintJob SQLite databases
  const printJobCols = await prisma.$queryRawUnsafe<Array<{ name: string }>>(
    `PRAGMA table_info("PrintJob")`
  );
  const colNames = new Set(printJobCols.map((c) => c.name));
  if (!colNames.has('customer_tag')) {
    await prisma.$executeRawUnsafe(
      `ALTER TABLE "PrintJob" ADD COLUMN "customer_tag" TEXT NOT NULL DEFAULT 'Guest-0000'`
    );
  }
  if (!colNames.has('is_ghost')) {
    await prisma.$executeRawUnsafe(
      `ALTER TABLE "PrintJob" ADD COLUMN "is_ghost" INTEGER NOT NULL DEFAULT 0`
    );
  }

  // Idempotent column migrations for existing Payment SQLite databases (UPI Relay support)
  const paymentCols = await prisma.$queryRawUnsafe<Array<{ name: string }>>(
    `PRAGMA table_info("Payment")`
  );
  const paymentColNames = new Set(paymentCols.map((c) => c.name));
  if (!paymentColNames.has('payable_amount_inr')) {
    await prisma.$executeRawUnsafe(
      `ALTER TABLE "Payment" ADD COLUMN "payable_amount_inr" INTEGER`
    );
  }
  if (!paymentColNames.has('source_app')) {
    await prisma.$executeRawUnsafe(`ALTER TABLE "Payment" ADD COLUMN "source_app" TEXT`);
  }
  if (!paymentColNames.has('notification_id')) {
    await prisma.$executeRawUnsafe(`ALTER TABLE "Payment" ADD COLUMN "notification_id" TEXT`);
  }
  if (!paymentColNames.has('expires_at')) {
    await prisma.$executeRawUnsafe(`ALTER TABLE "Payment" ADD COLUMN "expires_at" DATETIME`);
  }

  // Seed/ensure canonical Free (₹0) & Standard (₹169) plans
  await prisma.plan.upsert({
    where: { code: 'free' },
    update: {
      name: 'Free Starter',
      priceInr: 0,
      durationDays: 30,
      dailyFileLimit: 20,
      maxFileMb: 15,
    },
    create: {
      id: 'plan_free',
      code: 'free',
      name: 'Free Starter',
      priceInr: 0,
      durationDays: 30,
      dailyFileLimit: 20,
      maxFileMb: 15,
    },
  });

  await prisma.plan.upsert({
    where: { code: 'standard' },
    update: {
      name: 'Standard Print Shop',
      priceInr: STANDARD_PLAN_PRICE_INR,
      durationDays: 30,
      dailyFileLimit: -1,
      maxFileMb: -1,
    },
    create: {
      id: 'plan_standard',
      code: 'standard',
      name: 'Standard Print Shop',
      priceInr: STANDARD_PLAN_PRICE_INR,
      durationDays: 30,
      dailyFileLimit: -1,
      maxFileMb: -1,
    },
  });
}

export default prisma;
