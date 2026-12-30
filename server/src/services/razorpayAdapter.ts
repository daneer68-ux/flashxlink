import crypto from 'crypto';

export function assertWholeInr(value: unknown, label = 'amount_inr'): number {
  const num = typeof value === 'string' ? Number(value) : value;
  if (typeof num !== 'number' || !Number.isFinite(num) || !Number.isInteger(num) || num < 0) {
    throw new Error(`${label} must be a non-negative whole-rupee integer`);
  }
  return num;
}

/**
 * Razorpay API unit conversion (INR rupees -> paise) lives strictly inside this adapter.
 */
export function toRazorpaySubunits(amountInr: number): number {
  const whole = assertWholeInr(amountInr);
  return whole * 100;
}

export function getRazorpayKeyId(): string {
  return process.env.RAZORPAY_KEY_ID?.trim() || 'rzp_test_flashlink_local';
}

export function getRazorpayKeySecret(): string {
  return process.env.RAZORPAY_KEY_SECRET?.trim() || '';
}

export function getWebhookSecret(): string {
  return process.env.RAZORPAY_WEBHOOK_SECRET?.trim() || 'flashlink_razorpay_webhook_test_secret';
}

export function isRazorpayTestMode(): boolean {
  const keyId = process.env.RAZORPAY_KEY_ID?.trim() || '';
  const keySecret = process.env.RAZORPAY_KEY_SECRET?.trim() || '';
  if (keyId.startsWith('rzp_live_') && keySecret && process.env.RAZORPAY_TEST_MODE !== 'true') {
    return false;
  }
  return process.env.RAZORPAY_TEST_MODE === 'true' || !keyId || !keySecret || keyId.startsWith('rzp_test_');
}

export function verifyWebhookSignature(
  rawBody: Buffer | string,
  signatureHeader: string | undefined,
  secret: string = getWebhookSecret()
): boolean {
  if (!signatureHeader || !secret) return false;
  const expectedHex = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const provided = Buffer.from(signatureHeader.trim(), 'utf8');
  const expected = Buffer.from(expectedHex, 'utf8');
  if (provided.length !== expected.length) return false;
  return crypto.timingSafeEqual(provided, expected);
}

export function signWebhookPayload(rawPayload: string | Buffer, secret: string = getWebhookSecret()): string {
  return crypto.createHmac('sha256', secret).update(rawPayload).digest('hex');
}

export interface CreateGatewayOrderResult {
  razorpayOrderId: string;
  keyId: string;
  gatewayAmountSubunits: number;
  currency: 'INR';
  testMode: boolean;
}

export async function createGatewayOrder(params: {
  amountInr: number;
  receipt: string;
  notes?: Record<string, string>;
}): Promise<CreateGatewayOrderResult> {
  const wholeInr = assertWholeInr(params.amountInr);
  const gatewayAmountSubunits = toRazorpaySubunits(wholeInr);
  const keyId = getRazorpayKeyId();
  const keySecret = getRazorpayKeySecret();
  const hasRealRazorpayCreds = Boolean(
    keyId &&
      keySecret &&
      !keyId.includes('flashlink_local') &&
      process.env.RAZORPAY_TEST_MODE !== 'true'
  );

  if (hasRealRazorpayCreds && wholeInr > 0) {
    const authHeader = 'Basic ' + Buffer.from(`${keyId}:${keySecret}`).toString('base64');
    const res = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        Authorization: authHeader,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        amount: gatewayAmountSubunits,
        currency: 'INR',
        receipt: params.receipt,
        notes: params.notes || {},
      }),
    });

    if (!res.ok) {
      const errBody = await res.text();
      throw new Error(`Razorpay order creation failed (${res.status}): ${errBody}`);
    }

    const orderJson = (await res.json()) as { id: string };
    return {
      razorpayOrderId: orderJson.id,
      keyId,
      gatewayAmountSubunits,
      currency: 'INR',
      testMode: keyId.startsWith('rzp_test_'),
    };
  }

  return {
    razorpayOrderId: `order_test_${crypto.randomBytes(8).toString('hex')}`,
    keyId,
    gatewayAmountSubunits,
    currency: 'INR',
    testMode: true,
  };
}

export function buildSignedTestWebhook(params: {
  razorpayOrderId: string;
  amountInr: number;
  eventId?: string;
  paymentId?: string;
}): {
  rawBody: string;
  signature: string;
  eventId: string;
  paymentId: string;
} {
  const wholeInr = assertWholeInr(params.amountInr);
  const gatewayAmountSubunits = toRazorpaySubunits(wholeInr);
  const eventId = params.eventId || `evt_test_${crypto.randomBytes(8).toString('hex')}`;
  const paymentId = params.paymentId || `pay_test_${crypto.randomBytes(8).toString('hex')}`;

  const payload = {
    entity: 'event',
    account_id: 'acc_flashlink_test',
    event: 'payment.captured',
    contains: ['payment'],
    id: eventId,
    payload: {
      payment: {
        entity: {
          id: paymentId,
          entity: 'payment',
          amount: gatewayAmountSubunits,
          currency: 'INR',
          status: 'captured',
          method: 'upi',
          order_id: params.razorpayOrderId,
          vpa: 'shop@okaxis',
        },
      },
    },
    created_at: Math.floor(Date.now() / 1000),
  };

  const rawBody = JSON.stringify(payload);
  const signature = signWebhookPayload(rawBody, getWebhookSecret());
  return { rawBody, signature, eventId, paymentId };
}
