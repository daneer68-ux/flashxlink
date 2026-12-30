import { Router, Request, Response } from 'express';
import { prisma, STANDARD_PLAN_PRICE_INR } from '../config/db';
import { authMiddleware, AuthRequest } from '../middleware/auth';
import {
  assertWholeInr,
  buildSignedTestWebhook,
  createGatewayOrder,
  getWebhookSecret,
  isRazorpayTestMode,
  toRazorpaySubunits,
  verifyWebhookSignature,
} from '../services/razorpayAdapter';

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

/**
 * Shared atomic, idempotent Razorpay webhook verifier & processor.
 * Used identically by POST /api/webhooks/razorpay and the test-mode simulator.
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
    return { statusCode: 400, body: { error: 'Missing required Razorpay webhook event fields' } };
  }

  // Only process successful capture/paid events; acknowledge unrelated event types cleanly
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

    // Verify currency & converted subunit amount match expected whole-INR payment
    const expectedSubunits = toRazorpaySubunits(payment.amountInr);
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

    const now = new Date();
    const updatedPayment = await tx.payment.update({
      where: { id: payment.id },
      data: {
        status: 'PAID',
        razorpayPaymentId: evt.razorpayPaymentId || payment.razorpayPaymentId,
        paidAt: now,
      },
    });

    await tx.ledgerEntry.create({
      data: {
        shopId: payment.shopId,
        paymentId: payment.id,
        entryType: 'SUBSCRIPTION_CREDIT',
        amountInr: payment.amountInr,
        description: `${payment.shop.name} — Standard Monthly Plan (₹${payment.amountInr})`,
      },
    });

    const plan = await tx.plan.findUnique({ where: { code: payment.planCode } });
    const durationDays = plan?.durationDays || 30;
    const currentExpiry = payment.shop.subscriptionExpiresAt;
    const baseDate = currentExpiry && currentExpiry.getTime() > now.getTime() ? currentExpiry : now;
    const newExpiresAt = new Date(baseDate.getTime() + durationDays * 24 * 60 * 60 * 1000);

    const updatedShop = await tx.shop.update({
      where: { id: payment.shopId },
      data: {
        planCode: 'standard',
        subscriptionStatus: 'active',
        subscriptionExpiresAt: newExpiresAt,
      },
    });

    return {
      activated: true,
      shop: updatedShop,
      payment: updatedPayment,
      newExpiresAt: newExpiresAt.getTime(),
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

  if (params.io && result.shop) {
    params.io.to(result.shop.ownerUserId).emit('subscription-updated', {
      shopId: result.shop.id,
      planCode: 'standard',
      subscriptionStatus: 'active',
      subscriptionExpiresAt: result.shop.subscriptionExpiresAt
        ? result.shop.subscriptionExpiresAt.getTime()
        : null,
      amountInr: result.payment?.amountInr,
    });
    params.io.emit('admin-revenue-updated', {
      shopId: result.shop.id,
      amountInr: result.payment?.amountInr,
    });
  }

  return {
    statusCode: 200,
    body: {
      ok: true,
      status: 'PAID',
      webhookEventId: evt.eventId,
      razorpayOrderId: evt.razorpayOrderId,
      razorpayPaymentId: evt.razorpayPaymentId,
      amountInr: result.payment?.amountInr,
      subscriptionExpiresAt: result.shop?.subscriptionExpiresAt?.getTime() || null,
    },
  };
}

// Raw-body Express route handler mounted directly at POST /api/webhooks/razorpay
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
      testMode: isRazorpayTestMode(),
    });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to load plans' });
  }
});

// POST /api/billing/checkout — Creates clean whole-INR Razorpay order (with Admin custom price / coupon if present)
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
      const zeroOrderId = `order_free_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const now = new Date();
      const durationDays = standardPlan?.durationDays || 30;
      const baseDate =
        shop.subscriptionExpiresAt && shop.subscriptionExpiresAt.getTime() > now.getTime()
          ? shop.subscriptionExpiresAt
          : now;
      const newExpiresAt = new Date(baseDate.getTime() + durationDays * 24 * 60 * 60 * 1000);

      await prisma.$transaction(async (tx) => {
        const payment = await tx.payment.create({
          data: {
            shopId: shop.id,
            planCode: 'standard',
            baseAmountInr,
            discountInr,
            amountInr: 0,
            couponCode: appliedCoupon,
            status: 'PAID',
            razorpayOrderId: zeroOrderId,
            razorpayPaymentId: 'promo_zero_inr',
            paidAt: now,
          },
        });
        await tx.ledgerEntry.create({
          data: {
            shopId: shop.id,
            paymentId: payment.id,
            entryType: 'SUBSCRIPTION_CREDIT',
            amountInr: 0,
            description: `${shop.name} — Promo Activation (₹0)`,
          },
        });
        await tx.shop.update({
          where: { id: shop.id },
          data: {
            planCode: 'standard',
            subscriptionStatus: 'active',
            subscriptionExpiresAt: newExpiresAt,
          },
        });
      });

      res.json({
        instantActivated: true,
        status: 'PAID',
        razorpayOrderId: zeroOrderId,
        baseAmountInr,
        discountInr,
        amountInr: 0,
        couponCode: appliedCoupon,
        subscriptionExpiresAt: newExpiresAt.getTime(),
      });
      return;
    }

    const receipt = `rcpt_${shop.slug.slice(0, 14)}_${Date.now().toString().slice(-6)}`;
    const gatewayOrder = await createGatewayOrder({
      amountInr,
      receipt,
      notes: {
        shopId: shop.id,
        shopSlug: shop.slug,
        planCode: 'standard',
        amountInr: String(amountInr),
      },
    });

    const payment = await prisma.payment.create({
      data: {
        shopId: shop.id,
        planCode: 'standard',
        baseAmountInr,
        discountInr,
        amountInr,
        couponCode: appliedCoupon,
        status: 'CREATED',
        razorpayOrderId: gatewayOrder.razorpayOrderId,
      },
    });

    res.json({
      paymentId: payment.id,
      status: payment.status,
      razorpayOrderId: gatewayOrder.razorpayOrderId,
      keyId: gatewayOrder.keyId,
      gatewayAmountSubunits: gatewayOrder.gatewayAmountSubunits,
      baseAmountInr,
      discountInr,
      amountInr,
      couponCode: appliedCoupon,
      currency: 'INR',
      testMode: gatewayOrder.testMode,
      isCustomPrice: shop.customPriceInr !== null && shop.customPriceInr !== undefined,
    });
  } catch (err: any) {
    console.error('[Billing] Checkout error:', err);
    res.status(500).json({ error: err.message || 'Failed to initiate Razorpay checkout' });
  }
});

// GET /api/billing/orders/:orderId — Frontend polling while awaiting webhook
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
      razorpayOrderId: payment.razorpayOrderId,
      razorpayPaymentId: payment.razorpayPaymentId,
      status: payment.status,
      amountInr: payment.amountInr,
      paidAt: payment.paidAt ? payment.paidAt.getTime() : null,
      subscriptionExpiresAt: payment.shop.subscriptionExpiresAt
        ? payment.shop.subscriptionExpiresAt.getTime()
        : null,
    });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to check payment status' });
  }
});

// POST /api/billing/test/simulate-webhook — Signed test webhook simulator (TEST MODE ONLY)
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

    const simulated = buildSignedTestWebhook({
      razorpayOrderId: payment.razorpayOrderId,
      amountInr: payment.amountInr,
    });

    const outcome = await processVerifiedRazorpayWebhook({
      rawBody: Buffer.from(simulated.rawBody, 'utf8'),
      signature: simulated.signature,
      headerEventId: simulated.eventId,
      io: req.app.get('io'),
    });

    res.status(outcome.statusCode).json(outcome.body);
  } catch (err: any) {
    console.error('[Billing] Simulate webhook error:', err);
    res.status(500).json({ error: err.message || 'Webhook simulation failed' });
  }
});

export default router;
