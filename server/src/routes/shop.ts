import { Router, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import { prisma, STANDARD_PLAN_PRICE_INR } from '../config/db';
import { authMiddleware, AuthRequest } from '../middleware/auth';
import { createOrGetDropboxForOwner, addParticipantToChat } from './rooms';
import { encodeMessageContent } from '../utils/messageCodec';
import { getIstStartOfDayDate, getIstHistoryBucket } from '../utils/istTime';
import {
  deleteStoredFileIfUnreferenced,
  ensureUploadsDir,
  extractStoredFilenameFromUrl,
  registerStoredFile,
  resolveSafeUploadPath,
} from '../utils/fileStorage';

const router = Router();

ensureUploadsDir();

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, ensureUploadsDir()),
  filename: (_req, file, cb) => {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
    const safeOriginal = file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_');
    cb(null, uniqueSuffix + '-' + safeOriginal);
  },
});

const upload = multer({
  storage,
});

function slugifyShopName(raw: string): string {
  const base = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  return base || 'print-shop';
}

export async function generateUniqueShopSlug(preferred: string): Promise<string> {
  const base = slugifyShopName(preferred);
  const existing = await prisma.shop.findUnique({ where: { slug: base } });
  if (!existing) return base;
  for (let i = 0; i < 15; i++) {
    const candidate = `${base}-${Math.floor(100 + Math.random() * 900)}`;
    const taken = await prisma.shop.findUnique({ where: { slug: candidate } });
    if (!taken) return candidate;
  }
  return `${base}-${Date.now().toString().slice(-5)}`;
}

export function resolveEffectiveShopPlan(shop: {
  planCode: string;
  subscriptionExpiresAt: Date | null;
}) {
  const now = new Date();
  const isStandardActive =
    shop.planCode === 'standard' &&
    (!shop.subscriptionExpiresAt || shop.subscriptionExpiresAt.getTime() > now.getTime());
  return isStandardActive ? 'standard' : 'free';
}

export async function getShopLimitsAndRate(shop: {
  planCode: string;
  customPriceInr: number | null;
  subscriptionExpiresAt: Date | null;
}) {
  const [freePlan, standardPlan] = await Promise.all([
    prisma.plan.findUnique({ where: { code: 'free' } }),
    prisma.plan.findUnique({ where: { code: 'standard' } }),
  ]);
  const activePlanCode = resolveEffectiveShopPlan(shop);
  const activePlan = activePlanCode === 'standard' ? standardPlan : freePlan;
  const standardBaseInr = standardPlan?.priceInr ?? STANDARD_PLAN_PRICE_INR;
  const effectivePriceInr =
    shop.customPriceInr !== null && shop.customPriceInr !== undefined
      ? shop.customPriceInr
      : standardBaseInr;

  return {
    activePlanCode,
    planName: activePlan?.name || (activePlanCode === 'standard' ? 'Standard Print Shop' : 'Free Starter'),
    dailyFileLimit: activePlan?.dailyFileLimit ?? (activePlanCode === 'standard' ? -1 : 20),
    maxFileMb: activePlan?.maxFileMb ?? (activePlanCode === 'standard' ? -1 : 15),
    standardPriceInr: standardBaseInr,
    customPriceInr: shop.customPriceInr,
    effectivePriceInr,
  };
}

/** Removes expired jobs (including Ghost items after expiry) and deletes unreferenced files from disk. */
async function cleanupExpiredJobs(shopId?: string) {
  const expired = await prisma.printJob.findMany({
    where: {
      ...(shopId ? { shopId } : {}),
      expiresAt: { lte: new Date() },
    },
  });
  if (expired.length === 0) return;

  await prisma.printJob.deleteMany({
    where: { id: { in: expired.map((e) => e.id) } },
  });

  await Promise.all(expired.map((e) => deleteStoredFileIfUnreferenced(e.fileUrl)));
}

/** Counts jobs uploaded since IST midnight (Asia/Kolkata). */
async function countTodayJobs(shopId: string): Promise<number> {
  const istStart = getIstStartOfDayDate();
  return prisma.printJob.count({
    where: {
      shopId,
      createdAt: { gte: istStart },
    },
  });
}

function serializeJob(j: any) {
  return {
    id: j.id,
    shopId: j.shopId,
    customerUserId: j.customerUserId,
    customerName: j.customerName,
    customerTag: j.customerTag || 'Guest-0000',
    fileName: j.fileName,
    fileUrl: j.fileUrl,
    fileSize: j.fileSize,
    copies: j.copies,
    colorMode: j.colorMode,
    sides: j.sides,
    note: j.note || undefined,
    status: j.status,
    isGhost: Boolean(j.isGhost),
    createdAt: j.createdAt.getTime(),
    expiresAt: j.expiresAt.getTime(),
  };
}

async function createShopForOwnerWithVerifiedPin(userId: string, preferredName?: string, rawPin?: string) {
  const existing = await prisma.shop.findUnique({ where: { ownerUserId: userId } });
  const owner = await prisma.user.findUnique({ where: { id: userId } });
  if (!owner) {
    throw new Error('User account not found');
  }

  if (existing) {
    return { shop: existing, requiresPinSetup: !owner.pinHash };
  }

  // Enforce 6-digit owner PIN before creating ANY new Print Shop
  if (!owner.pinHash) {
    const cleanPin = String(rawPin ?? '').trim();
    if (!/^\d{6}$/.test(cleanPin)) {
      const err: any = new Error('A 6-digit owner PIN is required to create a print shop.');
      err.statusCode = 400;
      throw err;
    }
    const pinHash = await bcrypt.hash(cleanPin, 10);
    await prisma.user.update({
      where: { id: owner.id },
      data: { pinHash, failedAuthAttempts: 0, lockedUntil: null },
    });
  }

  const shopName = preferredName?.trim() || `${owner.displayName || owner.username || 'My'} Print Shop`;
  const { chat } = await createOrGetDropboxForOwner(userId, shopName, false);
  const slug = await generateUniqueShopSlug(owner.username || shopName);

  const createdShop = await prisma.shop.create({
    data: {
      ownerUserId: userId,
      slug,
      name: shopName,
      chatId: chat.id,
      planCode: 'free',
      subscriptionStatus: 'active',
    },
  });

  return { shop: createdShop, requiresPinSetup: false };
}

/** Shared helper for creating a PrintJob (used by both multipart & parallel chunked submissions). */
async function createAndBroadcastPrintJob(params: {
  req: AuthRequest;
  shop: any;
  meta: Awaited<ReturnType<typeof getShopLimitsAndRate>>;
  fileName: string;
  fileUrl: string;
  fileSize: number;
  copiesRaw: any;
  colorModeRaw: any;
  sidesRaw: any;
  noteRaw: any;
  customerNameRaw: any;
  customerTagRaw: any;
  isGhostRaw: any;
}) {
  const {
    req,
    shop,
    meta,
    fileName,
    fileUrl,
    fileSize,
    copiesRaw,
    colorModeRaw,
    sidesRaw,
    noteRaw,
    customerNameRaw,
    customerTagRaw,
    isGhostRaw,
  } = params;

  const copiesNum = Number(copiesRaw || 1);
  const copies = Number.isFinite(copiesNum) && copiesNum >= 1 ? Math.min(999, Math.round(copiesNum)) : 1;
  const colorMode = colorModeRaw === 'color' ? 'color' : 'bw';
  const sides = sidesRaw === 'double' ? 'double' : 'single';
  const note = typeof noteRaw === 'string' && noteRaw.trim() ? noteRaw.trim().slice(0, 200) : null;
  const isGhost = isGhostRaw === true || isGhostRaw === 'true' || isGhostRaw === '1';

  const cleanTag =
    typeof customerTagRaw === 'string' && /^[a-zA-Z0-9 _.-]{1,20}-\d{4}$/.test(customerTagRaw.trim())
      ? customerTagRaw.trim()
      : null;

  const customer = await prisma.user.findUnique({ where: { id: req.userId! } });
  const customerNameInput =
    typeof customerNameRaw === 'string' && customerNameRaw.trim()
      ? customerNameRaw.trim().slice(0, 40)
      : null;

  const customerTag = cleanTag || `${(customerNameInput || customer?.displayName || 'Guest').slice(0, 16).trim()}-0000`;
  const customerName = customerNameInput || customerTag.replace(/-\d{4}$/, '') || customer?.displayName || 'Customer';

  // Ghost items vanish quickly and never enter long-term customer history; normal items retained 90 days for history grouping
  const retentionMs = isGhost ? 60 * 60 * 1000 : 90 * 24 * 60 * 60 * 1000;
  const expiresAt = new Date(Date.now() + retentionMs);

  await addParticipantToChat(shop.chatId, req.userId!);

  const job = await prisma.printJob.create({
    data: {
      shopId: shop.id,
      customerUserId: req.userId!,
      customerName,
      customerTag,
      fileName,
      fileUrl,
      fileSize,
      copies,
      colorMode,
      sides,
      note,
      status: 'pending',
      isGhost,
      expiresAt,
    },
  });

  const summaryText = `${fileName} • ${copies} ${copies === 1 ? 'copy' : 'copies'} • ${
    colorMode === 'color' ? 'Color' : 'B&W'
  } • ${sides === 'double' ? 'Both Sides' : 'Single Side'}${note ? ` — "${note}"` : ''}`;

  let msgId: string | undefined;
  let msgCreatedAt = Date.now();
  if (!isGhost) {
    const msg = await prisma.message.create({
      data: {
        chatId: shop.chatId,
        senderId: req.userId!,
        senderName: customerTag,
        type: 'file',
        status: 'sent',
        content: encodeMessageContent(summaryText, {
          recipientId: shop.ownerUserId,
          fileUrl,
          fileName,
          fileSize,
        }),
      },
    });
    msgId = msg.id;
    msgCreatedAt = msg.createdAt.getTime();
  } else {
    msgId = `ghost_job_${job.id}`;
  }

  const jobPayload = serializeJob(job);
  const io = req.app.get('io');
  if (io) {
    io.to(shop.ownerUserId).to(req.userId!).emit('shop-job-created', jobPayload);
    io.to(shop.ownerUserId).to(req.userId!).emit('chat-message', {
      id: msgId,
      chatId: shop.chatId,
      senderId: req.userId!,
      senderName: customerTag,
      content: summaryText,
      type: 'file',
      status: 'sent',
      createdAt: msgCreatedAt,
      recipientId: shop.ownerUserId,
      fileUrl,
      fileName,
      fileSize,
      isGhost,
    });
  }

  return jobPayload;
}

/** Shared helper for permanently deleting a PrintJob (anytime) + mirrored chat message + disk blob. */
async function deletePrintJobCompletely(job: any, io: any, fallbackUserIds: string[] = []) {
  await prisma.printJob.deleteMany({ where: { id: job.id } });

  const baseUrl = job.fileUrl.split('?')[0];
  const mirroredMessages = await prisma.message.findMany({
    where: {
      chatId: job.shop.chatId,
      content: { contains: baseUrl },
    },
  });
  if (mirroredMessages.length > 0) {
    await prisma.message.deleteMany({
      where: { id: { in: mirroredMessages.map((m) => m.id) } },
    });
  }

  await deleteStoredFileIfUnreferenced(job.fileUrl);

  if (io) {
    const targets = new Set<string>([job.shop.ownerUserId, job.customerUserId, ...fallbackUserIds]);
    const deletedEvent = {
      itemType: 'print_job',
      id: job.id,
      shopId: job.shopId,
      fileUrl: job.fileUrl,
    };
    for (const target of targets) {
      io.to(target).emit('item:deleted', deletedEvent);
      for (const m of mirroredMessages) {
        io.to(target).emit('item:deleted', {
          itemType: 'message',
          id: m.id,
          messageId: m.id,
          chatId: m.chatId,
          fileUrl: baseUrl,
        });
        io.to(target).emit('message-deleted', { messageId: m.id, chatId: m.chatId });
      }
    }
  }
}

// POST /api/shop/setup — Create Print Shop (strictly requires 6-digit owner PIN)
router.post('/setup', authMiddleware, async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const { name, pin } = req.body as { name?: string; pin?: string };
    const { shop, requiresPinSetup } = await createShopForOwnerWithVerifiedPin(userId, name, pin);
    const meta = await getShopLimitsAndRate(shop);
    const todayFileCount = await countTodayJobs(shop.id);

    res.json({
      shop: {
        ...shop,
        requiresPinSetup,
        subscriptionExpiresAt: shop.subscriptionExpiresAt ? shop.subscriptionExpiresAt.getTime() : null,
        createdAt: shop.createdAt.getTime(),
        updatedAt: shop.updatedAt.getTime(),
        ...meta,
        todayFileCount,
      },
    });
  } catch (err: any) {
    console.error('[Shop] Setup error:', err);
    res.status(err.statusCode || 500).json({ error: err.message || 'Failed to setup print shop' });
  }
});

// GET /api/shop/me — Today-first (IST Asia/Kolkata) print queue & shop summary (never auto-creates without PIN)
router.get('/me', authMiddleware, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const userId = req.userId!;
    const [shop, owner] = await Promise.all([
      prisma.shop.findUnique({ where: { ownerUserId: userId } }),
      prisma.user.findUnique({ where: { id: userId }, select: { pinHash: true } }),
    ]);
    if (!shop) {
      res.status(404).json({ error: 'Print shop not created yet.' });
      return;
    }
    await cleanupExpiredJobs(shop.id);

    const istStart = getIstStartOfDayDate();
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';

    const [meta, todayFileCount, todayJobs, matchingHistoryJobs, payments] = await Promise.all([
      getShopLimitsAndRate(shop),
      countTodayJobs(shop.id),
      prisma.printJob.findMany({
        where: {
          shopId: shop.id,
          createdAt: { gte: istStart },
        },
        orderBy: { createdAt: 'desc' },
      }),
      q.length >= 2
        ? prisma.printJob.findMany({
            where: {
              shopId: shop.id,
              isGhost: false,
              createdAt: { lt: istStart },
              OR: [
                { customerTag: { contains: q } },
                { customerName: { contains: q } },
                { fileName: { contains: q } },
              ],
            },
            orderBy: { createdAt: 'desc' },
            take: 40,
          })
        : Promise.resolve([]),
      prisma.payment.findMany({
        where: { shopId: shop.id },
        orderBy: { createdAt: 'desc' },
        take: 15,
      }),
    ]);

    res.json({
      shop: {
        id: shop.id,
        ownerUserId: shop.ownerUserId,
        slug: shop.slug,
        name: shop.name,
        chatId: shop.chatId,
        planCode: meta.activePlanCode,
        planName: meta.planName,
        dailyFileLimit: meta.dailyFileLimit,
        maxFileMb: meta.maxFileMb,
        standardPriceInr: meta.standardPriceInr,
        customPriceInr: meta.customPriceInr,
        effectivePriceInr: meta.effectivePriceInr,
        subscriptionStatus:
          meta.activePlanCode === 'standard'
            ? 'active'
            : shop.planCode === 'standard'
              ? 'expired'
              : 'active',
        subscriptionExpiresAt: shop.subscriptionExpiresAt ? shop.subscriptionExpiresAt.getTime() : null,
        todayFileCount,
        requiresPinSetup: !owner?.pinHash,
        createdAt: shop.createdAt.getTime(),
      },
      jobs: todayJobs.map(serializeJob),
      searchHistoryMatches: matchingHistoryJobs.map(serializeJob),
      payments: payments.map((p) => ({
        id: p.id,
        planCode: p.planCode,
        baseAmountInr: p.baseAmountInr,
        discountInr: p.discountInr,
        amountInr: p.amountInr,
        payableAmountInr: p.payableAmountInr ?? p.amountInr,
        couponCode: p.couponCode,
        status: p.status,
        sourceApp: p.sourceApp,
        razorpayOrderId: p.razorpayOrderId,
        razorpayPaymentId: p.razorpayPaymentId,
        createdAt: p.createdAt.getTime(),
        paidAt: p.paidAt ? p.paidAt.getTime() : null,
      })),
    });
  } catch (err: any) {
    console.error('[Shop] /me error:', err);
    res.status(500).json({ error: err.message || 'Failed to load print shop' });
  }
});

// GET /api/shop/customers/:customerKey/history — Past non-Ghost files grouped into Yesterday, Last 7 Days, Previous Months (IST)
router.get('/customers/:customerKey/history', authMiddleware, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const userId = req.userId!;
    const shop = await prisma.shop.findUnique({ where: { ownerUserId: userId } });
    if (!shop) {
      res.status(404).json({ error: 'Print shop not found' });
      return;
    }

    await cleanupExpiredJobs(shop.id);
    const customerKey = decodeURIComponent(req.params.customerKey);
    const istStart = getIstStartOfDayDate();

    const pastJobs = await prisma.printJob.findMany({
      where: {
        shopId: shop.id,
        isGhost: false,
        createdAt: { lt: istStart },
        OR: [{ customerTag: customerKey }, { customerUserId: customerKey }],
      },
      orderBy: { createdAt: 'desc' },
      take: 150,
    });

    const nowMs = Date.now();
    const grouped = {
      yesterday: [] as any[],
      last7Days: [] as any[],
      previousMonths: [] as any[],
    };

    for (const job of pastJobs) {
      const serialized = serializeJob(job);
      const bucket = getIstHistoryBucket(serialized.createdAt, nowMs);
      if (bucket === 'yesterday') grouped.yesterday.push(serialized);
      else if (bucket === 'last_7_days') grouped.last7Days.push(serialized);
      else grouped.previousMonths.push(serialized);
    }

    res.json({
      customerKey,
      totalCount: pastJobs.length,
      grouped,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to load customer history' });
  }
});

// PATCH /api/shop/me — Owner updates Shop Name or Slug (never pricing!)
router.patch('/me', authMiddleware, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const userId = req.userId!;
    const shop = await prisma.shop.findUnique({ where: { ownerUserId: userId } });
    if (!shop) {
      res.status(404).json({ error: 'Print shop not found' });
      return;
    }

    const { name, slug } = req.body as { name?: string; slug?: string };
    const updates: { name?: string; slug?: string } = {};

    if (name !== undefined && name.trim()) {
      updates.name = name.trim().slice(0, 60);
    }

    if (slug !== undefined && slug.trim()) {
      const cleanSlug = slug.trim().toLowerCase().replace(/[^a-z0-9-]/g, '');
      if (cleanSlug.length < 3 || cleanSlug.length > 32) {
        res.status(400).json({ error: 'Shop link slug must be 3–32 lowercase letters, numbers, or hyphens.' });
        return;
      }
      const conflict = await prisma.shop.findFirst({
        where: { slug: cleanSlug, id: { not: shop.id } },
      });
      if (conflict) {
        res.status(409).json({ error: 'That shop link URL is already taken.' });
        return;
      }
      updates.slug = cleanSlug;
    }

    const updated = await prisma.shop.update({
      where: { id: shop.id },
      data: updates,
    });

    res.json({ success: true, shop: updated });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to update print shop' });
  }
});

// POST /api/shop/jobs/:jobId/status — Owner marks a job pending | printing | printed
router.post('/jobs/:jobId/status', authMiddleware, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const userId = req.userId!;
    const { jobId } = req.params;
    const { status } = req.body as { status?: string };

    if (!status || !['pending', 'printing', 'printed'].includes(status)) {
      res.status(400).json({ error: 'Status must be pending, printing, or printed' });
      return;
    }

    const job = await prisma.printJob.findUnique({
      where: { id: jobId },
      include: { shop: true },
    });
    if (!job || job.shop.ownerUserId !== userId) {
      res.status(404).json({ error: 'Print job not found' });
      return;
    }

    const updated = await prisma.printJob.update({
      where: { id: job.id },
      data: { status },
    });

    const payload = serializeJob(updated);
    const io = req.app.get('io');
    if (io) {
      io.to(job.shop.ownerUserId).to(job.customerUserId).emit('shop-job-updated', payload);
    }

    res.json({ success: true, job: payload });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to update print job status' });
  }
});

// DELETE /api/shop/jobs/:jobId & POST /api/shop/jobs/:jobId/delete — Anytime "Delete for Everyone" (even after printed/downloaded)
async function handleDeleteSingleJob(req: AuthRequest, res: Response): Promise<void> {
  try {
    const userId = req.userId!;
    const { jobId } = req.params;
    const job = await prisma.printJob.findUnique({
      where: { id: jobId },
      include: { shop: true },
    });

    if (!job) {
      res.status(404).json({ error: 'Print job not found' });
      return;
    }

    const isShopOwner = job.shop.ownerUserId === userId;
    const isSender = job.customerUserId === userId;
    if (!isShopOwner && !isSender) {
      res.status(403).json({ error: 'Only the shopkeeper or sender can delete this job.' });
      return;
    }

    const io = req.app.get('io');
    await deletePrintJobCompletely(job, io);

    res.json({ success: true, deletedId: job.id });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to delete print job' });
  }
}

router.delete('/jobs/:jobId', authMiddleware, handleDeleteSingleJob);
router.post('/jobs/:jobId/delete', authMiddleware, handleDeleteSingleJob);

// POST /api/shop/customers/:customerKey/delete — Owner deletes all jobs for a customer entry ("Delete for Everyone")
router.post('/customers/:customerKey/delete', authMiddleware, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const userId = req.userId!;
    const shop = await prisma.shop.findUnique({ where: { ownerUserId: userId } });
    if (!shop) {
      res.status(404).json({ error: 'Print shop not found' });
      return;
    }

    const customerKey = decodeURIComponent(req.params.customerKey);
    const scope = typeof req.body?.scope === 'string' ? req.body.scope : 'all';
    const istStart = getIstStartOfDayDate();

    const jobs = await prisma.printJob.findMany({
      where: {
        shopId: shop.id,
        OR: [{ customerTag: customerKey }, { customerUserId: customerKey }],
        ...(scope === 'today' ? { createdAt: { gte: istStart } } : {}),
      },
      include: { shop: true },
    });

    const io = req.app.get('io');
    for (const job of jobs) {
      await deletePrintJobCompletely(job, io);
    }

    res.json({ success: true, deletedCount: jobs.length });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to delete customer items' });
  }
});

// POST /api/shop/jobs/clear-printed — Clear completed jobs from shop queue + clean disk blobs
router.post('/jobs/clear-printed', authMiddleware, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const userId = req.userId!;
    const shop = await prisma.shop.findUnique({ where: { ownerUserId: userId } });
    if (!shop) {
      res.status(404).json({ error: 'Print shop not found' });
      return;
    }

    const printedJobs = await prisma.printJob.findMany({
      where: { shopId: shop.id, status: 'printed' },
      include: { shop: true },
    });

    const io = req.app.get('io');
    for (const job of printedJobs) {
      await deletePrintJobCompletely(job, io);
    }

    res.json({ success: true, clearedCount: printedJobs.length });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to clear printed jobs' });
  }
});

// ================= PUBLIC CUSTOMER ROUTES (/s/:slug) =================

// GET /api/shop/public/:slug — Customer landing metadata (no auth required)
router.get('/public/:slug', async (req: Request, res: Response): Promise<void> => {
  try {
    const cleanSlug = req.params.slug.trim().toLowerCase();
    const shop = await prisma.shop.findUnique({ where: { slug: cleanSlug } });
    if (!shop) {
      res.status(404).json({ error: 'Print shop not found. Check the QR code or URL.' });
      return;
    }

    await cleanupExpiredJobs(shop.id);
    const [meta, todayFileCount] = await Promise.all([
      getShopLimitsAndRate(shop),
      countTodayJobs(shop.id),
    ]);

    const limitReached = meta.dailyFileLimit > 0 && todayFileCount >= meta.dailyFileLimit;

    res.json({
      id: shop.id,
      slug: shop.slug,
      name: shop.name,
      planCode: meta.activePlanCode,
      maxFileMb: meta.maxFileMb,
      dailyFileLimit: meta.dailyFileLimit,
      todayFileCount,
      isAcceptingJobs: !limitReached,
    });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to load print shop profile' });
  }
});

// GET /api/shop/public/:slug/my-jobs — Returns ONLY this customer's own non-deleted jobs (strict isolation!)
router.get('/public/:slug/my-jobs', authMiddleware, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const cleanSlug = req.params.slug.trim().toLowerCase();
    const shop = await prisma.shop.findUnique({ where: { slug: cleanSlug } });
    if (!shop) {
      res.status(404).json({ error: 'Print shop not found' });
      return;
    }

    await cleanupExpiredJobs(shop.id);
    const myJobs = await prisma.printJob.findMany({
      where: {
        shopId: shop.id,
        customerUserId: req.userId!,
      },
      orderBy: { createdAt: 'desc' },
    });

    res.json({ jobs: myJobs.map(serializeJob) });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to fetch your print jobs' });
  }
});

// POST /api/shop/public/:slug/submit — Multipart single-request submission (small files / direct API)
router.post(
  '/public/:slug/submit',
  authMiddleware,
  upload.single('file'),
  async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const cleanSlug = req.params.slug.trim().toLowerCase();
      const shop = await prisma.shop.findUnique({ where: { slug: cleanSlug } });
      if (!shop) {
        if (req.file?.path && fs.existsSync(req.file.path)) {
          try { fs.unlinkSync(req.file.path); } catch {}
        }
        res.status(404).json({ error: 'Print shop not found' });
        return;
      }

      const file = req.file;
      if (!file) {
        res.status(400).json({ error: 'Please select a file to send for printing.' });
        return;
      }

      const [meta, todayFileCount] = await Promise.all([
        getShopLimitsAndRate(shop),
        countTodayJobs(shop.id),
      ]);

      const removeUploadedFile = () => {
        try {
          if (fs.existsSync(file.path)) fs.unlinkSync(file.path);
        } catch {}
      };

      if (meta.dailyFileLimit > 0 && todayFileCount >= meta.dailyFileLimit) {
        removeUploadedFile();
        res.status(429).json({
          error: `${shop.name} has reached today's Free limit (${meta.dailyFileLimit} files/day). Shop owner can upgrade to Standard (₹169/mo) for unlimited jobs.`,
        });
        return;
      }

      if (meta.maxFileMb > 0 && file.size > meta.maxFileMb * 1024 * 1024) {
        removeUploadedFile();
        res.status(413).json({
          error: `File exceeds ${meta.maxFileMb} MB limit on this shop's ${meta.activePlanCode} plan.`,
        });
        return;
      }

      if (req.deviceId) {
        await prisma.fileTransfer.create({
          data: {
            deviceId: req.deviceId,
            fileName: file.originalname,
            fileSize: file.size,
            mimeType: file.mimetype || 'application/octet-stream',
            status: 'completed',
            direction: 'send',
          },
        });
      }

      const fileUrl = `/api/files/download/${encodeURIComponent(file.filename)}`;
      await registerStoredFile({
        filename: file.filename,
        uploaderUserId: req.userId!,
        shopId: shop.id,
        isRelayTemp: false,
      });

      const jobPayload = await createAndBroadcastPrintJob({
        req,
        shop,
        meta,
        fileName: file.originalname,
        fileUrl,
        fileSize: file.size,
        copiesRaw: req.body.copies,
        colorModeRaw: req.body.colorMode,
        sidesRaw: req.body.sides,
        noteRaw: req.body.note,
        customerNameRaw: req.body.customerName,
        customerTagRaw: req.body.customerTag,
        isGhostRaw: req.body.isGhost,
      });

      res.json({ success: true, job: jobPayload });
    } catch (err: any) {
      console.error('[Shop] Customer submit error:', err);
      res.status(500).json({ error: err.message || 'Failed to upload print job' });
    }
  }
);

// POST /api/shop/public/:slug/submit-chunked — Finalize a 4x parallel chunked upload into PrintJob queue
router.post('/public/:slug/submit-chunked', authMiddleware, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const cleanSlug = req.params.slug.trim().toLowerCase();
    const shop = await prisma.shop.findUnique({ where: { slug: cleanSlug } });
    if (!shop) {
      res.status(404).json({ error: 'Print shop not found' });
      return;
    }

    const { uploadedUrl, fileName, copies, colorMode, sides, note, customerName, customerTag, isGhost } =
      req.body as Record<string, any>;

    const storedFilename = extractStoredFilenameFromUrl(uploadedUrl);
    if (!storedFilename || !fileName) {
      res.status(400).json({ error: 'Invalid uploaded file reference.' });
      return;
    }

    const diskPath = resolveSafeUploadPath(storedFilename);
    if (!diskPath || !fs.existsSync(diskPath)) {
      res.status(404).json({ error: 'Uploaded file not found on server.' });
      return;
    }

    const storedRecord = await prisma.storedFile.findUnique({ where: { filename: storedFilename } });
    if (!storedRecord || storedRecord.uploaderUserId !== req.userId!) {
      res.status(403).json({ error: 'You do not own this uploaded file.' });
      return;
    }

    const actualSize = fs.statSync(diskPath).size;
    const [meta, todayFileCount] = await Promise.all([
      getShopLimitsAndRate(shop),
      countTodayJobs(shop.id),
    ]);

    if (meta.dailyFileLimit > 0 && todayFileCount >= meta.dailyFileLimit) {
      await deleteStoredFileIfUnreferenced(uploadedUrl);
      res.status(429).json({
        error: `${shop.name} has reached today's Free limit (${meta.dailyFileLimit} files/day). Shop owner can upgrade to Standard (₹169/mo) for unlimited jobs.`,
      });
      return;
    }

    if (meta.maxFileMb > 0 && actualSize > meta.maxFileMb * 1024 * 1024) {
      await deleteStoredFileIfUnreferenced(uploadedUrl);
      res.status(413).json({
        error: `File exceeds ${meta.maxFileMb} MB limit on this shop's ${meta.activePlanCode} plan.`,
      });
      return;
    }

    const canonicalUrl = `/api/files/download/${encodeURIComponent(storedFilename)}`;
    await registerStoredFile({
      filename: storedFilename,
      uploaderUserId: req.userId!,
      shopId: shop.id,
      isRelayTemp: false,
    });

    const jobPayload = await createAndBroadcastPrintJob({
      req,
      shop,
      meta,
      fileName: path.basename(String(fileName)),
      fileUrl: canonicalUrl,
      fileSize: actualSize,
      copiesRaw: copies,
      colorModeRaw: colorMode,
      sidesRaw: sides,
      noteRaw: note,
      customerNameRaw: customerName,
      customerTagRaw: customerTag,
      isGhostRaw: isGhost,
    });

    res.json({ success: true, job: jobPayload });
  } catch (err: any) {
    console.error('[Shop] submit-chunked error:', err);
    res.status(500).json({ error: err.message || 'Failed to finalize print job' });
  }
});

export default router;
