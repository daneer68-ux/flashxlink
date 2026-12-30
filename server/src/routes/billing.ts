import { Router, Request, Response } from 'express';
import { prisma, STANDARD_PLAN_PRICE_INR } from '../config/db';
import { authMiddleware, AuthRequest } from '../middleware/auth';
import {
  assertWholeInr,
  buildSignedTestWebhook,
  getWebhookSecret,
  isRazorpayTestMode,
  toRazorpaySubunits,
  verifyWebhookSignature,
} from '../services/razorpayAdapter';
import {
  PENDING_UPI_WINDOW_MS,
  buildSignedTestUpiNotify,
  buildUpiPayUri,
  computeNotificationDedupId,
  getOwnerUpiConfig,
  getUpiRelaySecret,
  isUpiRelayTestMode,
  verifyUpiRelaySignature,
} from '../services/upiRelay';

const router = Router();

interface ParsedRazorpayWebhook {
  eventType: string;
  eventId: string;
  razorpayOrderId?: string;
  razorpayPaymentId?: string;
  amountSubunits?: number;
  currency?: string;
}

function parseWebhookPayload(rawJson: any, headerEventId?: string): ParsedRazorpayWebhook | null {
  if (!rawJson || typeof rawJson !== 'object') return null;
  const eventType = String(rawJson.event || '');
  const paymentEntity = rawJson.payload?.payment?.entity;
  const orderEntity = rawJson.payload?.order?.entity;

  const razorpayOrderId = paymentEntity?.order_id || orderEntity?.id;
  const razorpayPaymentId = paymentEntity?.id;
  const amountSubunits =
    typeof paymentEntity?.amount === 'number'
      ? paymentEntity.amount
      : typeof orderEntity?.amount_paid === 'number'
        ? orderEntity.amount_paid
        : typeof orderEntity?.amount === 'number'
          ? orderEntity.amount
          : undefined;
  const currency = paymentEntity?.currency || orderEntity?.currency || 'INR';

  const eventId =
    headerEventId?.trim() ||
    (typeof rawJson.id === 'string' && rawJson.id.trim()) ||
    (eventType && razorpayOrderId ? `${eventType}:${razorpayOrderId}:${razorpayPaymentId || 'none'}` : '');

  if (!eventType || !eventId) return null;
  return {
    eventType,
    eventId,
    razorpayOrderId,
    razorpayPaymentId,
    amountSubunits,
    currency,
  };
}

/** Shared atomic subscription activation used by Android UPI webhook, Razorpay webhook, and Admin fallback. */
export async function activateShopPaymentTx(
  tx: any,
  params: {
    payment: any;
    shop: any;
    creditedInr: number;
    externalPaymentId: string;
    sourceApp: string;
    notificationId?: string | null;
    ledgerLabel: string;
  }
) {
  const { payment, shop, creditedInr, externalPaymentId, sourceApp, notificationId, ledgerLabel } = params;
  const now = new Date();

  const updatedPayment = await tx.payment.update({
    where: { id: payment.id },
    data: {
      status: 'PAID',
      razorpayPaymentId: externalPaymentId,
      sourceApp,
      notificationId: notificationId || payment.notificationId || null,
      paidAt: now,
    },
  });

  await tx.ledgerEntry.create({
    data: {
      shopId: shop.id,
      paymentId: payment.id,
      entryType: 'SUBSCRIPTION_CREDIT',
      amountInr: creditedInr,
      description: ledgerLabel,
    },
  });

  const plan = await tx.plan.findUnique({ where: { code: payment.planCode } });
  const durationDays = plan?.durationDays || 30;
  const currentExpiry = shop.subscriptionExpiresAt;
  const baseDate = currentExpiry && currentExpiry.getTime() > now.getTime() ? currentExpiry : now;
  const newExpiresAt = new Date(baseDate.getTime() + durationDays * 24 * 60 * 60 * 1000);

  const updatedShop = await tx.shop.update({
    where: { id: shop.id },
    data: {
      planCode: 'standard',
      subscriptionStatus: 'active',
      subscriptionExpiresAt: newExpiresAt,
    },
  });

  return {
    shop: updatedShop,
    payment: updatedPayment,
    newExpiresAt: newExpiresAt.getTime(),
  };
}

/** Emits real-time Socket.IO subscription:activated & admin revenue updates to unlock client UI immediately. */
export function emitSubscriptionActivated(
  io: any,
  params: { shop: any; payment: any; sourceApp?: string }
) {
  if (!io || !params.shop) return;
  const expiresAt = params.shop.subscriptionExpiresAt
    ? params.shop.subscriptionExpiresAt.getTime()
    : null;
  const paidAmountInr = params.payment?.payableAmountInr ?? params.payment?.amountInr;

  const payload = {
    shopId: params.shop.id,
    paymentId: params.payment?.id,
    orderRef: params.payment?.razorpayOrderId,
    planCode: 'standard',
    subscriptionStatus: 'active',
    subscriptionExpiresAt: expiresAt,
    amountInr: paidAmountInr,
    sourceApp: params.sourceApp || params.payment?.sourceApp || 'upi',
  };

  io.to(params.shop.ownerUserId).emit('subscription:activated', payload);
  io.to(params.shop.ownerUserId).emit('subscription-updated', payload);
  io.emit('admin-revenue-updated', {
    shopId: params.shop.id,
    amountInr: paidAmountInr,
  });
}

/**
 * Signed Android UPI Notification Webhook verifier & atomic processor.
 * Verifies X-UPI-Relay-Secret via HMAC-SHA256, deduplicates via notification_id/hash,
 * matches unique PENDING payable_amount_inr, activates subscription, and emits subscription:activated.
 */
export async function processVerifiedUpiNotification(params: {
  rawBody: Buffer | string;
  signature: string | undefined;
  io?: any;
}): Promise<{
  statusCode: number;
  body: Record<string, any>;
}> {
  const secret = getUpiRelaySecret();
  if (!verifyUpiRelaySignature(params.rawBody, params.signature, secret)) {
    return { statusCode: 401, body: { error: 'Invalid X-UPI-Relay-Secret HMAC-SHA256 signature' } };
  }

  let parsedJson: any;
  const rawStr = Buffer.isBuffer(params.rawBody) ? params.rawBody.toString('utf8') : String(params.rawBody);
  try {
    parsedJson = JSON.parse(rawStr);
  } catch {
    return { statusCode: 400, body: { error: 'Malformed JSON payload' } };
  }

  if (!parsedJson || typeof parsedJson !== 'object') {
    return { statusCode: 400, body: { error: 'Expected JSON object payload' } };
  }

  let amountInr: number;
  try {
    amountInr = assertWholeInr(parsedJson.amount_inr, 'amount_inr');
  } catch (err: any) {
    return { statusCode: 400, body: { error: err.message || 'amount_inr must be a whole INR integer' } };
  }

  if (amountInr <= 0) {
    return { statusCode: 400, body: { error: 'amount_inr must be > 0' } };
  }

  const sourceApp = String(parsedJson.source_app || 'upi').trim().toLowerCase().slice(0, 32) || 'upi';
  const notificationId =
    typeof parsedJson.notification_id === 'string' && parsedJson.notification_id.trim()
      ? parsedJson.notification_id.trim().slice(0, 128)
      : undefined;
  const receivedAt = parsedJson.received_at;

  const dedupId = computeNotificationDedupId({
    notificationId,
    sourceApp,
    amountInr,
    receivedAt,
    rawBody: rawStr,
  });

  const result = await prisma.$transaction(async (tx) => {
    const existingEvent = await tx.webhookEvent.findUnique({
      where: { webhookEventId: dedupId },
    });
    if (existingEvent) {
      return { deduplicated: true };
    }

    const now = new Date();
    // Cleanly expire any stale PENDING reservations before matching
    await tx.payment.updateMany({
      where: { status: 'PENDING', expiresAt: { lte: now } },
      data: { status: 'EXPIRED' },
    });

    const pendingOrder = await tx.payment.findFirst({
      where: {
        status: 'PENDING',
        payableAmountInr: amountInr,
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
      orderBy: { createdAt: 'desc' },
      include: { shop: true },
    });

    if (!pendingOrder) {
      return { notFound: true };
    }

    await tx.webhookEvent.create({
      data: {
        webhookEventId: dedupId,
        eventType: `upi.credit.${sourceApp}`,
        razorpayOrderId: pendingOrder.razorpayOrderId,
        razorpayPaymentId: notificationId || dedupId,
      },
    });

    const activated = await activateShopPaymentTx(tx, {
      payment: pendingOrder,
      shop: pendingOrder.shop,
      creditedInr: amountInr,
      externalPaymentId: notificationId || `upi_${sourceApp}_${Date.now()}`,
      sourceApp,
      notificationId: notificationId || dedupId,
      ledgerLabel: `${pendingOrder.shop.name} — UPI Credit (${sourceApp}) ₹${amountInr}`,
    });

    return {
      activated: true,
      shop: activated.shop,
      payment: activated.payment,
    };
  });

  if ('deduplicated' in result && result.deduplicated) {
    return {
      statusCode: 200,
      body: { ok: true, deduplicated: true, dedupId },
    };
  }
  if ('notFound' in result && result.notFound) {
    return {
      statusCode: 404,
      body: { ok: false, error: `No active PENDING UPI order found for ₹${amountInr}` },
    };
  }

  emitSubscriptionActivated(params.io, {
    shop: result.shop,
    payment: result.payment,
    sourceApp,
  });

  return {
    statusCode: 200,
    body: {
      ok: true,
      status: 'PAID',
      orderRef: result.payment?.razorpayOrderId,
      amountInr,
      sourceApp,
      dedupId,
      subscriptionExpiresAt: result.shop?.subscriptionExpiresAt?.getTime() || null,
    },
  };
}

// Raw-body Express handler mounted BEFORE express.json() at POST /api/webhooks/upi-notify
export async function handleUpiNotifyWebhook(req: Request, res: Response): Promise<void> {
  try {
    const rawBody = Buffer.isBuffer(req.body)
      ? req.body
      : Buffer.from(typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {}), 'utf8');
    const signature = req.header('x-upi-relay-secret');

    const outcome = await processVerifiedUpiNotification({
      rawBody,
      signature,
      io: req.app.get('io'),
    });

    res.status(outcome.statusCode).json(outcome.body);
  } catch (err: any) {
    console.error('[Webhook] UPI notify error:', err);
    res.status(500).json({ error: err.message || 'UPI notification webhook failed' });
  }
}

/**
 * Legacy Razorpay webhook verifier kept intact so Razorpay compatibility tests keep working cleanly.
 */
export async function processVerifiedRazorpayWebhook(params: {
  rawBody: Buffer | string;
  signature: string | undefined;
  headerEventId?: string;
  io?: any;
}): Promise<{
  statusCode: number;
  body: Record<string, any>;
}> {
  const secret = getWebhookSecret();
  if (!verifyWebhookSignature(params.rawBody, params.signature, secret)) {
    return { statusCode: 401, body: { error: 'Invalid Razorpay webhook signature' } };
  }

  let parsedJson: any;
  try {
    const rawStr = Buffer.isBuffer(params.rawBody) ? params.rawBody.toString('utf8') : String(params.rawBody);
    parsedJson = JSON.parse(rawStr);
  } catch {
    return { statusCode: 400, body: { error: 'Malformed webhook JSON payload' } };
  }

  const evt = parseWebhookPayload(parsedJson, params.headerEventId);
  if (!evt) {
    return { statusCode: 400, body: { error: 'Missing required webhook event fields' } };
  }

  if (!['payment.captured', 'order.paid', 'subscription.charged'].includes(evt.eventType)) {
    return { statusCode: 200, body: { ok: true, ignored: true, eventType: evt.eventType } };
  }

  if (!evt.razorpayOrderId) {
    return { statusCode: 400, body: { error: 'Webhook missing order_id' } };
  }

  const result = await prisma.$transaction(async (tx) => {
    const existingEvent = await tx.webhookEvent.findUnique({
      where: { webhookEventId: evt.eventId },
    });
    if (existingEvent) {
      return { deduplicated: true };
    }

    const payment = await tx.payment.findUnique({
      where: { razorpayOrderId: evt.razorpayOrderId! },
      include: { shop: true },
    });
    if (!payment) {
      return { notFound: true };
    }

    const expectedInr = payment.payableAmountInr ?? payment.amountInr;
    const expectedSubunits = toRazorpaySubunits(expectedInr);
    if (evt.currency !== 'INR' || evt.amountSubunits !== expectedSubunits) {
      return {
        amountMismatch: true,
        expectedSubunits,
        actualSubunits: evt.amountSubunits,
      };
    }

    await tx.webhookEvent.create({
      data: {
        webhookEventId: evt.eventId,
        eventType: evt.eventType,
        razorpayOrderId: evt.razorpayOrderId,
        razorpayPaymentId: evt.razorpayPaymentId || null,
      },
    });

    if (payment.status === 'PAID') {
      return {
        alreadyPaid: true,
        shop: payment.shop,
        payment,
      };
    }

    const activated = await activateShopPaymentTx(tx, {
      payment,
      shop: payment.shop,
      creditedInr: expectedInr,
      externalPaymentId: evt.razorpayPaymentId || `rzp_${Date.now()}`,
      sourceApp: 'razorpay',
      ledgerLabel: `${payment.shop.name} — Standard Monthly Plan (₹${expectedInr})`,
    });

    return {
      activated: true,
      shop: activated.shop,
      payment: activated.payment,
    };
  });

  if ('deduplicated' in result && result.deduplicated) {
    return { statusCode: 200, body: { ok: true, deduplicated: true, webhookEventId: evt.eventId } };
  }
  if ('notFound' in result && result.notFound) {
    return { statusCode: 404, body: { error: 'Order not found for webhook' } };
  }
  if ('amountMismatch' in result && result.amountMismatch) {
    return {
      statusCode: 400,
      body: {
        error: `Amount mismatch: expected ${result.expectedSubunits} subunits, received ${result.actualSubunits}`,
      },
    };
  }

  emitSubscriptionActivated(params.io, {
    shop: result.shop,
    payment: result.payment,
    sourceApp: 'razorpay',
  });

  return {
    statusCode: 200,
    body: {
      ok: true,
      status: 'PAID',
      webhookEventId: evt.eventId,
      razorpayOrderId: evt.razorpayOrderId,
      razorpayPaymentId: evt.razorpayPaymentId,
      amountInr: result.payment?.payableAmountInr ?? result.payment?.amountInr,
      subscriptionExpiresAt: result.shop?.subscriptionExpiresAt?.getTime() || null,
    },
  };
}

export async function handleRazorpayWebhook(req: Request, res: Response): Promise<void> {
  try {
    const rawBody = Buffer.isBuffer(req.body)
      ? req.body
      : Buffer.from(typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {}), 'utf8');
    const signature = req.header('x-razorpay-signature');
    const headerEventId = req.header('x-razorpay-event-id');

    const outcome = await processVerifiedRazorpayWebhook({
      rawBody,
      signature,
      headerEventId,
      io: req.app.get('io'),
    });

    res.status(outcome.statusCode).json(outcome.body);
  } catch (err: any) {
    console.error('[Webhook] Razorpay error:', err);
    res.status(500).json({ error: err.message || 'Webhook processing failed' });
  }
}

// GET /api/billing/plans — Whole-INR plans
router.get('/plans', async (_req: Request, res: Response) => {
  try {
    const plans = await prisma.plan.findMany({ orderBy: { priceInr: 'asc' } });
    res.json({
      plans: plans.map((p) => ({
        id: p.id,
        code: p.code,
        name: p.name,
        priceInr: p.priceInr,
        durationDays: p.durationDays,
        dailyFileLimit: p.dailyFileLimit,
        maxFileMb: p.maxFileMb,
      })),
      testMode: isUpiRelayTestMode() || isRazorpayTestMode(),
    });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to load plans' });
  }
});

// POST /api/billing/checkout — Reserves unique whole-INR PENDING UPI order (15 min TTL, +1 bump on collision)
router.post('/checkout', authMiddleware, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const userId = req.userId!;
    const { couponCode } = req.body as { couponCode?: string };

    const shop = await prisma.shop.findUnique({ where: { ownerUserId: userId } });
    if (!shop) {
      res.status(404).json({ error: 'Set up your Print Shop first before upgrading.' });
      return;
    }

    const standardPlan = await prisma.plan.findUnique({ where: { code: 'standard' } });
    const baseAmountInr = assertWholeInr(
      shop.customPriceInr !== null && shop.customPriceInr !== undefined
        ? shop.customPriceInr
        : standardPlan?.priceInr ?? STANDARD_PLAN_PRICE_INR,
      'base_amount_inr'
    );

    let discountInr = 0;
    let appliedCoupon: string | null = null;
    if (couponCode && couponCode.trim()) {
      const cleanCoupon = couponCode.trim().toUpperCase();
      const coupon = await prisma.coupon.findUnique({ where: { code: cleanCoupon } });
      if (!coupon || !coupon.isActive) {
        res.status(400).json({ error: `Coupon "${cleanCoupon}" is invalid or inactive.` });
        return;
      }
      discountInr = Math.min(baseAmountInr, assertWholeInr(coupon.discountInr, 'discount_inr'));
      appliedCoupon = coupon.code;
    }

    const amountInr = assertWholeInr(Math.max(0, baseAmountInr - discountInr), 'amount_inr');

    // If custom price or coupon reduces payable amount to ₹0, activate immediately
    if (amountInr === 0) {
      const zeroOrderId = `FLXFREE${Date.now().toString().slice(-6)}${Math.random().toString(36).slice(2, 5).toUpperCase()}`;
      const activated = await prisma.$transaction(async (tx) => {
        const payment = await tx.payment.create({
          data: {
            shopId: shop.id,
            planCode: 'standard',
            baseAmountInr,
            discountInr,
            amountInr: 0,
            payableAmountInr: 0,
            couponCode: appliedCoupon,
            status: 'PAID',
            razorpayOrderId: zeroOrderId,
            razorpayPaymentId: 'promo_zero_inr',
            sourceApp: 'promo',
            paidAt: new Date(),
          },
        });
        return activateShopPaymentTx(tx, {
          payment,
          shop,
          creditedInr: 0,
          externalPaymentId: 'promo_zero_inr',
          sourceApp: 'promo',
          ledgerLabel: `${shop.name} — Promo Activation (₹0)`,
        });
      });

      emitSubscriptionActivated(req.app.get('io'), {
        shop: activated.shop,
        payment: activated.payment,
        sourceApp: 'promo',
      });

      res.json({
        instantActivated: true,
        status: 'PAID',
        orderRef: zeroOrderId,
        razorpayOrderId: zeroOrderId,
        baseAmountInr,
        discountInr,
        amountInr: 0,
        payableAmountInr: 0,
        couponCode: appliedCoupon,
        subscriptionExpiresAt: activated.newExpiresAt,
      });
      return;
    }

    const orderRef = `FLX${Date.now().toString().slice(-6)}${Math.floor(100 + Math.random() * 900)}`;
    const expiresAt = new Date(Date.now() + PENDING_UPI_WINDOW_MS);

    const createdPayment = await prisma.$transaction(async (tx) => {
      const now = new Date();
      // Expire stale reservations globally AND supersede this shop's prior open PENDING order
      await tx.payment.updateMany({
        where: {
          status: 'PENDING',
          OR: [{ expiresAt: { lte: now } }, { shopId: shop.id }],
        },
        data: { status: 'EXPIRED' },
      });

      const activeOthers = await tx.payment.findMany({
        where: {
          status: 'PENDING',
          OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
        },
        select: { payableAmountInr: true, amountInr: true },
      });

      const reservedAmounts = new Set(
        activeOthers.map((p) => (p.payableAmountInr !== null ? p.payableAmountInr : p.amountInr))
      );

      let uniquePayable = amountInr;
      while (reservedAmounts.has(uniquePayable)) {
        uniquePayable += 1;
      }

      return tx.payment.create({
        data: {
          shopId: shop.id,
          planCode: 'standard',
          baseAmountInr,
          discountInr,
          amountInr,
          payableAmountInr: uniquePayable,
          couponCode: appliedCoupon,
          status: 'PENDING',
          razorpayOrderId: orderRef,
          expiresAt,
        },
      });
    });

    const payableAmountInr = createdPayment.payableAmountInr ?? createdPayment.amountInr;
    const ownerUpi = getOwnerUpiConfig();
    const upiUrl = buildUpiPayUri({
      payableAmountInr,
      orderRef,
    });

    res.json({
      paymentId: createdPayment.id,
      status: createdPayment.status,
      orderRef,
      razorpayOrderId: orderRef,
      baseAmountInr,
      discountInr,
      amountInr,
      payableAmountInr,
      upiUrl,
      ownerUpiId: ownerUpi.pa,
      ownerUpiName: ownerUpi.pn,
      expiresAt: expiresAt.getTime(),
      couponCode: appliedCoupon,
      currency: 'INR',
      testMode: isUpiRelayTestMode(),
      isCustomPrice: shop.customPriceInr !== null && shop.customPriceInr !== undefined,
    });
  } catch (err: any) {
    console.error('[Billing] Checkout error:', err);
    res.status(500).json({ error: err.message || 'Failed to initiate UPI checkout' });
  }
});

// GET /api/billing/orders/:orderId — Check live status of pending UPI checkout
router.get('/orders/:orderId', authMiddleware, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const payment = await prisma.payment.findUnique({
      where: { razorpayOrderId: req.params.orderId },
      include: { shop: true },
    });
    if (!payment || payment.shop.ownerUserId !== req.userId!) {
      res.status(404).json({ error: 'Payment order not found' });
      return;
    }

    res.json({
      paymentId: payment.id,
      orderRef: payment.razorpayOrderId,
      razorpayOrderId: payment.razorpayOrderId,
      razorpayPaymentId: payment.razorpayPaymentId,
      status: payment.status,
      amountInr: payment.amountInr,
      payableAmountInr: payment.payableAmountInr ?? payment.amountInr,
      expiresAt: payment.expiresAt ? payment.expiresAt.getTime() : null,
      paidAt: payment.paidAt ? payment.paidAt.getTime() : null,
      subscriptionExpiresAt: payment.shop.subscriptionExpiresAt
        ? payment.shop.subscriptionExpiresAt.getTime()
        : null,
    });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to check payment status' });
  }
});

// POST /api/billing/test/simulate-upi-notify — Signed Android UPI credit test simulator (TEST MODE ONLY)
router.post('/test/simulate-upi-notify', authMiddleware, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!isUpiRelayTestMode()) {
      res.status(403).json({ error: 'Test simulation is disabled in live production mode.' });
      return;
    }

    const { orderRef, sourceApp } = req.body as { orderRef?: string; sourceApp?: string };
    if (!orderRef) {
      res.status(400).json({ error: 'orderRef is required' });
      return;
    }

    const payment = await prisma.payment.findUnique({
      where: { razorpayOrderId: orderRef },
      include: { shop: true },
    });
    if (!payment || payment.shop.ownerUserId !== req.userId!) {
      res.status(404).json({ error: 'Order not found for your shop' });
      return;
    }

    const payableAmountInr = payment.payableAmountInr ?? payment.amountInr;
    const simulated = buildSignedTestUpiNotify({
      payableAmountInr,
      sourceApp: sourceApp || 'phonepe',
    });

    const outcome = await processVerifiedUpiNotification({
      rawBody: Buffer.from(simulated.rawBody, 'utf8'),
      signature: simulated.signature,
      io: req.app.get('io'),
    });

    res.status(outcome.statusCode).json(outcome.body);
  } catch (err: any) {
    console.error('[Billing] Simulate UPI notify error:', err);
    res.status(500).json({ error: err.message || 'UPI notification simulation failed' });
  }
});

// Kept for Razorpay webhook test compatibility
router.post('/test/simulate-webhook', authMiddleware, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!isRazorpayTestMode()) {
      res.status(403).json({ error: 'Webhook simulation is disabled in live production mode.' });
      return;
    }

    const { razorpayOrderId } = req.body as { razorpayOrderId?: string };
    if (!razorpayOrderId) {
      res.status(400).json({ error: 'razorpayOrderId is required' });
      return;
    }

    const payment = await prisma.payment.findUnique({
      where: { razorpayOrderId },
      include: { shop: true },
    });
    if (!payment || payment.shop.ownerUserId !== req.userId!) {
      res.status(404).json({ error: 'Order not found for your shop' });
      return;
    }

    const expectedInr = payment.payableAmountInr ?? payment.amountInr;
    const simulated = buildSignedTestWebhook({
      razorpayOrderId: payment.razorpayOrderId,
      amountInr: expectedInr,
    });

    const outcome = await processVerifiedRazorpayWebhook({
      rawBody: Buffer.from(simulated.rawBody, 'utf8'),
      signature: simulated.signature,
      headerEventId: simulated.eventId,
      io: req.app.get('io'),
    });

    res.status(outcome.statusCode).json(outcome.body);
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Webhook simulation failed' });
  }
});

export default router;
