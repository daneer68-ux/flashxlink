import crypto from 'crypto';
import { assertWholeInr } from './razorpayAdapter';

export const PENDING_UPI_WINDOW_MS = 15 * 60 * 1000;

export function getUpiRelaySecret(): string {
  return process.env.UPI_RELAY_SECRET?.trim() || 'flashlink_upi_relay_dev_secret';
}

export function isUpiRelayTestMode(): boolean {
  const flag = (process.env.UPI_RELAY_TEST_MODE ?? process.env.RAZORPAY_TEST_MODE)?.trim().toLowerCase();
  if (flag === 'false' || flag === '0') return false;
  if (flag === 'true' || flag === '1') return true;
  return process.env.NODE_ENV !== 'production';
}

export function getOwnerUpiConfig(): { pa: string; pn: string } {
  return {
    pa: process.env.OWNER_UPI_ID?.trim() || 'flashlink@upi',
    pn: process.env.OWNER_UPI_NAME?.trim() || 'FlashLink Print SaaS',
  };
}

/**
 * Verifies X-UPI-Relay-Secret against UPI_RELAY_SECRET accepting either:
 * 1) lowercase hex HMAC-SHA256 digest of exact raw JSON body bytes (optional "sha256=" prefix), OR
 * 2) exact plain UPI_RELAY_SECRET compared with crypto.timingSafeEqual (safe over HTTPS).
 */
export function verifyUpiRelaySignature(
  rawBody: Buffer | string,
  headerSignature: string | undefined,
  secret: string = getUpiRelaySecret()
): boolean {
  if (!headerSignature || !secret) return false;

  const trimmed = headerSignature.trim();
  const cleanHex = trimmed.replace(/^sha256=/i, '').toLowerCase();
  if (/^[a-f0-9]{64}$/.test(cleanHex)) {
    const expectedHex = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
    try {
      if (crypto.timingSafeEqual(Buffer.from(expectedHex, 'hex'), Buffer.from(cleanHex, 'hex'))) {
        return true;
      }
    } catch {
      // Fall through to plain secret comparison
    }
  }

  const expectedBuf = Buffer.from(secret, 'utf8');
  const providedBuf = Buffer.from(trimmed, 'utf8');
  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

/** Builds a standard Android/iOS UPI deep-link URI encoding exact whole-rupee payable amount. */
export function buildUpiPayUri(params: {
  payableAmountInr: number;
  orderRef: string;
}): string {
  const payable = assertWholeInr(params.payableAmountInr, 'payable_amount_inr');
  const { pa, pn } = getOwnerUpiConfig();
  return `upi://pay?pa=${encodeURIComponent(pa)}&pn=${encodeURIComponent(pn)}&am=${payable}&cu=INR&tn=${encodeURIComponent(params.orderRef)}`;
}

/** Computes a deterministic SHA-256 deduplication ID for incoming Android UPI notifications. */
export function computeNotificationDedupId(params: {
  notificationId?: string;
  sourceApp: string;
  amountInr: number;
  receivedAt?: string | number;
  rawBody: string;
}): string {
  const rawNotifId = (params.notificationId || '').trim();
  const keySource = rawNotifId
    ? `notif:${rawNotifId}`
    : `hash:${params.sourceApp}|${params.amountInr}|${params.receivedAt || ''}|${params.rawBody}`;
  const digest = crypto.createHash('sha256').update(keySource).digest('hex');
  return `upi_${digest.slice(0, 40)}`;
}

/** Builds a real HMAC-SHA256 signed payload for test-mode UPI notification simulation. */
export function buildSignedTestUpiNotify(params: {
  payableAmountInr: number;
  sourceApp?: string;
}) {
  const sourceApp = (params.sourceApp || 'phonepe').toLowerCase();
  const payloadObj = {
    amount_inr: assertWholeInr(params.payableAmountInr, 'amount_inr'),
    source_app: sourceApp,
    notification_id: `test_${sourceApp}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    received_at: new Date().toISOString(),
  };
  const rawBody = JSON.stringify(payloadObj);
  const signature = crypto.createHmac('sha256', getUpiRelaySecret()).update(rawBody).digest('hex');

  return {
    rawBody,
    signature,
    payload: payloadObj,
  };
}
