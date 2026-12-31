import { Router, Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { prisma, STANDARD_PLAN_PRICE_INR } from '../config/db';
import { assertWholeInr } from '../services/razorpayAdapter';
import { resolveEffectiveShopPlan } from './shop';
import { activateShopPaymentTx, emitSubscriptionActivated } from './billing';
import {
  checkIpRateLimit,
  clearIpFailures,
  getClientIp,
  recordIpFailure,
} from '../utils/rateLimiter';

const router = Router();
const JWT_SECRET = process.env.JWT_SECRET || 'flashlink_x_jwt_secret_key_2026';

function getAdminKey(): string {
  return process.env.ADMIN_KEY?.trim() || process.env.ADMIN_SECRET?.trim() || 'flashlink_admin_2026';
}

function constantTimeMatch(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a).digest();
  const hashB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Admin authentication required' });
    return;
  }

  const token = authHeader.slice(7).trim();
  try {
    const decoded = jwt.verify(token, JWT_SECRET) as { role?: string };
    if (decoded.role !== 'admin') {
      res.status(403).json({ error: 'Admin privileges required' });
      return;
    }
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired admin session' });
  }
}

// POST /api/admin/login — Authenticate Admin using ADMIN_KEY (with IP rate limiting: 5 tries -> 15 min lock)
router.post('/login', (req: Request, res: Response): void => {
  const clientIp = getClientIp(req);
  const ipLimit = checkIpRateLimit('admin_login', clientIp);
  if (ipLimit.blocked) {
    res.status(429).json({
      error: `Too many wrong admin key attempts from this IP. Try again in ${Math.ceil(ipLimit.retryAfterSeconds / 60)} minutes.`,
      locked: true,
    });
    return;
  }

  const { adminKey } = req.body as { adminKey?: string };
  if (!adminKey || !adminKey.trim()) {
    res.status(400).json({ error: 'Admin key is required' });
    return;
  }

  if (!constantTimeMatch(adminKey.trim(), getAdminKey())) {
    const fail = recordIpFailure('admin_login', clientIp);
    res.status(fail.blocked ? 429 : 401).json({
      error: fail.blocked
        ? 'Too many failed admin attempts. Locked for 15 minutes.'
        : 'Invalid admin key',
      locked: fail.blocked,
    });
    return;
  }

  clearIpFailures('admin_login', clientIp);
  const token = jwt.sign({ role: 'admin' }, JWT_SECRET, { expiresIn: '12h' });
  res.json({ token, role: 'admin' });
});

// GET /api/admin/overview — Live whole-INR revenue totals, shops (with custom pricing), coupons & webhook ledger
router.get('/overview', requireAdmin, async (_req: Request, res: Response) => {
  try {
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);

    const [standardPlan, shops, ledgerEntries, payments, coupons, totalJobsCount, reports] = await Promise.all([
      prisma.plan.findUnique({ where: { code: 'standard' } }),
      prisma.shop.findMany({
        orderBy: { createdAt: 'desc' },
        include: {
          _count: { select: { jobs: true, payments: true } },
        },
      }),
      prisma.ledgerEntry.findMany({
        orderBy: { createdAt: 'desc' },
        take: 100,
        include: { shop: { select: { name: true, slug: true } } },
      }),
      prisma.payment.findMany({
        orderBy: { createdAt: 'desc' },
        take: 100,
        include: { shop: { select: { name: true, slug: true } } },
      }),
      prisma.coupon.findMany({
        orderBy: { createdAt: 'desc' },
      }),
      prisma.printJob.count(),
      prisma.report.findMany({
        orderBy: { createdAt: 'desc' },
        take: 100,
      }),
    ]);

    const userIdsToLoad = Array.from(
      new Set([
        ...shops.map((s) => s.ownerUserId),
        ...reports.map((r) => r.reporterUserId),
        ...reports.map((r) => r.targetUserId).filter((x): x is string => Boolean(x)),
      ])
    );

    const ownerUsers = await prisma.user.findMany({
      where: { id: { in: userIdsToLoad } },
      select: {
        id: true,
        username: true,
        pinHash: true,
        failedAuthAttempts: true,
        lockedUntil: true,
      },
    });
    const userById = new Map(ownerUsers.map((u) => [u.id, u]));

    const standardPriceInr = standardPlan?.priceInr ?? STANDARD_PLAN_PRICE_INR;
    const totalRevenueRows = await prisma.ledgerEntry.aggregate({
      _sum: { amountInr: true },
    });
    const todayRevenueRows = await prisma.ledgerEntry.aggregate({
      where: { createdAt: { gte: todayStart } },
      _sum: { amountInr: true },
    });

    const formattedShops = shops.map((s) => {
      const effectivePlan = resolveEffectiveShopPlan(s);
      const effectivePriceInr =
        s.customPriceInr !== null && s.customPriceInr !== undefined ? s.customPriceInr : standardPriceInr;
      const owner = userById.get(s.ownerUserId);
      const isLocked = Boolean(owner?.lockedUntil && owner.lockedUntil.getTime() > Date.now());
      return {
        id: s.id,
        slug: s.slug,
        name: s.name,
        ownerUsername: owner?.username || 'owner',
        ownerHasPin: Boolean(owner?.pinHash),
        ownerLockedUntil: isLocked && owner?.lockedUntil ? owner.lockedUntil.getTime() : null,
        planCode: effectivePlan,
        customPriceInr: s.customPriceInr,
        standardPriceInr,
        effectivePriceInr,
        subscriptionStatus: effectivePlan === 'standard' ? 'active' : 'free',
        subscriptionExpiresAt: s.subscriptionExpiresAt ? s.subscriptionExpiresAt.getTime() : null,
        totalJobsCount: s._count.jobs,
        totalJobs: s._count.jobs,
        totalPayments: s._count.payments,
        createdAt: s.createdAt.getTime(),
      };
    });

    const activePaidSubscriptions = formattedShops.filter((s) => s.planCode === 'standard').length;

    res.json({
      stats: {
        totalRevenueInr: totalRevenueRows._sum.amountInr ?? 0,
        todayRevenueInr: todayRevenueRows._sum.amountInr ?? 0,
        activePaidSubscriptions,
        totalShops: shops.length,
        totalJobs: totalJobsCount,
        standardPriceInr,
      },
      shops: formattedShops,
      coupons: coupons.map((c) => ({
        id: c.id,
        code: c.code,
        discountInr: c.discountInr,
        isActive: c.isActive,
        createdAt: c.createdAt.getTime(),
      })),
      payments: payments.map((p) => ({
        id: p.id,
        shopId: p.shopId,
        shopName: p.shop.name,
        shopSlug: p.shop.slug,
        baseAmountInr: p.baseAmountInr,
        discountInr: p.discountInr,
        amountInr: p.amountInr,
        payableAmountInr: p.payableAmountInr ?? p.amountInr,
        couponCode: p.couponCode,
        status: p.status,
        sourceApp: p.sourceApp,
        razorpayOrderId: p.razorpayOrderId,
        razorpayPaymentId: p.razorpayPaymentId,
        expiresAt: p.expiresAt ? p.expiresAt.getTime() : null,
        createdAt: p.createdAt.getTime(),
        paidAt: p.paidAt ? p.paidAt.getTime() : null,
      })),
      ledger: ledgerEntries.map((l) => ({
        id: l.id,
        shopId: l.shopId,
        shopName: l.shop.name,
        paymentId: l.paymentId,
        entryType: l.entryType,
        amountInr: l.amountInr,
        description: l.description,
        recordedAt: l.createdAt.getTime(),
        createdAt: l.createdAt.getTime(),
      })),
      reports: reports.map((r) => ({
        id: r.id,
        reporterUserId: r.reporterUserId,
        reporterUsername: userById.get(r.reporterUserId)?.username || 'user',
        targetUserId: r.targetUserId,
        targetUsername: r.targetUserId ? userById.get(r.targetUserId)?.username || 'user' : null,
        chatId: r.chatId,
        messageId: r.messageId,
        reason: r.reason,
        status: r.status,
        createdAt: r.createdAt.getTime(),
      })),
    });
  } catch (err: any) {
    console.error('[Admin] Overview error:', err);
    res.status(500).json({ error: 'Failed to load admin dashboard data' });
  }
});

// POST /api/admin/shops/:shopId/custom-price — Admin-only per-shop whole-INR custom price
router.post('/shops/:shopId/custom-price', requireAdmin, async (req: Request, res: Response): Promise<void> => {
  try {
    const { shopId } = req.params;
    const { customPriceInr } = req.body as { customPriceInr: number | null | '' };

    const shop = await prisma.shop.findUnique({ where: { id: shopId } });
    if (!shop) {
      res.status(404).json({ error: 'Shop not found' });
      return;
    }

    let parsedPrice: number | null = null;
    if (customPriceInr !== null && customPriceInr !== '' && customPriceInr !== undefined) {
      parsedPrice = assertWholeInr(customPriceInr, 'custom_price_inr');
    }

    const updated = await prisma.shop.update({
      where: { id: shop.id },
      data: { customPriceInr: parsedPrice },
    });

    res.json({
      success: true,
      shop: {
        id: updated.id,
        slug: updated.slug,
        name: updated.name,
        customPriceInr: updated.customPriceInr,
      },
    });
  } catch (err: any) {
    res.status(400).json({ error: err.message || 'Invalid whole-INR custom price' });
  }
});

// POST /api/admin/coupons — Admin creates a whole-INR discount coupon
router.post('/coupons', requireAdmin, async (req: Request, res: Response): Promise<void> => {
  try {
    const { code, discountInr } = req.body as { code?: string; discountInr?: number };
    const cleanCode = (code || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
    if (cleanCode.length < 2 || cleanCode.length > 24) {
      res.status(400).json({ error: 'Coupon code must be 2–24 letters/numbers' });
      return;
    }

    const wholeDiscount = assertWholeInr(discountInr, 'discount_inr');
    const coupon = await prisma.coupon.upsert({
      where: { code: cleanCode },
      update: { discountInr: wholeDiscount, isActive: true },
      create: { code: cleanCode, discountInr: wholeDiscount, isActive: true },
    });

    res.json({ success: true, coupon });
  } catch (err: any) {
    res.status(400).json({ error: err.message || 'Failed to save coupon' });
  }
});

// POST /api/admin/coupons/:id/toggle — Activate / deactivate coupon
router.post('/coupons/:id/toggle', requireAdmin, async (req: Request, res: Response): Promise<void> => {
  try {
    const existing = await prisma.coupon.findUnique({ where: { id: req.params.id } });
    if (!existing) {
      res.status(404).json({ error: 'Coupon not found' });
      return;
    }

    const updated = await prisma.coupon.update({
      where: { id: existing.id },
      data: { isActive: !existing.isActive },
    });

    res.json({ success: true, coupon: updated });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to toggle coupon' });
  }
});

// POST /api/admin/payments/:paymentId/approve — Strict 1-click fallback ONLY if owner's phone was offline
router.post('/payments/:paymentId/approve', requireAdmin, async (req: Request, res: Response): Promise<void> => {
  try {
    const payment = await prisma.payment.findUnique({
      where: { id: req.params.paymentId },
      include: { shop: true },
    });
    if (!payment) {
      res.status(404).json({ error: 'Payment not found' });
      return;
    }
    if (payment.status === 'PAID') {
      res.json({
        success: true,
        alreadyPaid: true,
        paymentId: payment.id,
        amountInr: payment.payableAmountInr ?? payment.amountInr,
      });
      return;
    }

    const creditedInr = payment.payableAmountInr ?? payment.amountInr;
    const activated = await prisma.$transaction(async (tx) =>
      activateShopPaymentTx(tx, {
        payment,
        shop: payment.shop,
        creditedInr,
        externalPaymentId: `admin_fallback_${Date.now()}`,
        sourceApp: 'admin_fallback',
        ledgerLabel: `${payment.shop.name} — Admin Offline Fallback (₹${creditedInr})`,
      })
    );

    emitSubscriptionActivated(req.app.get('io'), {
      shop: activated.shop,
      payment: activated.payment,
      sourceApp: 'admin_fallback',
    });

    res.json({
      success: true,
      paymentId: activated.payment.id,
      status: 'PAID',
      amountInr: creditedInr,
      subscriptionExpiresAt: activated.newExpiresAt,
    });
  } catch (err: any) {
    console.error('[Admin] Fallback approve error:', err);
    res.status(500).json({ error: err.message || 'Failed to approve pending UPI payment' });
  }
});

// POST /api/admin/shops/:shopId/reset-pin — Admin resets shop owner 6-digit PIN AND signs out ALL devices + live sockets
router.post('/shops/:shopId/reset-pin', requireAdmin, async (req: Request, res: Response): Promise<void> => {
  try {
    const shop = await prisma.shop.findUnique({ where: { id: req.params.shopId } });
    if (!shop) {
      res.status(404).json({ error: 'Shop not found' });
      return;
    }

    const providedPin = req.body?.pin ? String(req.body.pin).trim() : '';
    const newPin = providedPin || String(Math.floor(100000 + Math.random() * 900000));
    if (!/^\d{6}$/.test(newPin)) {
      res.status(400).json({ error: 'PIN must be exactly 6 digits.' });
      return;
    }

    const pinHash = await bcrypt.hash(newPin, 10);

    await prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: shop.ownerUserId },
        data: {
          pinHash,
          failedAuthAttempts: 0,
          lockedUntil: null,
          isOnline: false,
        },
      });
      await tx.device.deleteMany({
        where: { userId: shop.ownerUserId },
      });
    });

    // Terminate ALL live Socket.IO connections for this shop owner immediately
    const io = req.app.get('io');
    if (io) {
      io.to(shop.ownerUserId).emit('force-logout', {
        reason: 'Your shop PIN was reset by Admin. Please sign in again.',
      });
      try {
        const sockets = await io.in(shop.ownerUserId).fetchSockets();
        for (const s of sockets) {
          s.disconnect(true);
        }
      } catch {}
    }

    res.json({
      success: true,
      shopId: shop.id,
      tempPin: newPin,
      signedOutAllDevices: true,
    });
  } catch (err: any) {
    console.error('[Admin] Reset PIN error:', err);
    res.status(500).json({ error: err.message || 'Failed to reset shop PIN' });
  }
});

// POST /api/admin/reports/:id/resolve — Admin marks a group chat report resolved
router.post('/reports/:id/resolve', requireAdmin, async (req: Request, res: Response): Promise<void> => {
  try {
    const existing = await prisma.report.findUnique({ where: { id: req.params.id } });
    if (!existing) {
      res.status(404).json({ error: 'Report not found' });
      return;
    }
    const updated = await prisma.report.update({
      where: { id: existing.id },
      data: { status: existing.status === 'resolved' ? 'open' : 'resolved' },
    });
    res.json({ success: true, report: updated });
  } catch {
    res.status(500).json({ error: 'Failed to update report' });
  }
});

export default router;
