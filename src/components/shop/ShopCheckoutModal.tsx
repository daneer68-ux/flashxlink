import React, { useEffect, useRef, useState } from 'react';
import { CheckCircle2, CreditCard, Loader2, ShieldCheck, Sparkles, Tag, Zap } from 'lucide-react';
import { Modal } from '../common/Modal';
import { Button } from '../common/Button';
import { useApp } from '../../context/AppContext';
import { apiService } from '../../services/apiService';
import { BillingCheckoutOrder, PrintShopProfile } from '../../types';

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, any>) => { open: () => void };
  }
}

interface ShopCheckoutModalProps {
  isOpen: boolean;
  onClose: () => void;
  shop: PrintShopProfile;
  onActivated: () => void;
}

const loadRazorpayScript = (): Promise<boolean> => {
  if (typeof window === 'undefined') return Promise.resolve(false);
  if (window.Razorpay) return Promise.resolve(true);

  return new Promise((resolve) => {
    const existing = document.querySelector('script[data-razorpay-checkout="true"]');
    if (existing) {
      existing.addEventListener('load', () => resolve(Boolean(window.Razorpay)), { once: true });
      existing.addEventListener('error', () => resolve(false), { once: true });
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.async = true;
    script.dataset.razorpayCheckout = 'true';
    script.onload = () => resolve(Boolean(window.Razorpay));
    script.onerror = () => resolve(false);
    document.body.appendChild(script);
  });
};

export const ShopCheckoutModal: React.FC<ShopCheckoutModalProps> = ({
  isOpen,
  onClose,
  shop,
  onActivated,
}) => {
  const { addToast } = useApp();
  const [couponCode, setCouponCode] = useState('');
  const [creatingOrder, setCreatingOrder] = useState(false);
  const [simulating, setSimulating] = useState(false);
  const [waitingWebhook, setWaitingWebhook] = useState(false);
  const [order, setOrder] = useState<BillingCheckoutOrder | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pollRef = useRef<number | null>(null);

  const stopPolling = () => {
    if (pollRef.current !== null) {
      window.clearInterval(pollRef.current);
      pollRef.current = null;
    }
  };

  useEffect(() => {
    if (!isOpen) {
      stopPolling();
      setOrder(null);
      setError(null);
      setCouponCode('');
      setCreatingOrder(false);
      setSimulating(false);
      setWaitingWebhook(false);
    }
    return () => stopPolling();
  }, [isOpen]);

  const startOrderPolling = (razorpayOrderId: string) => {
    stopPolling();
    setWaitingWebhook(true);
    let attempts = 0;

    pollRef.current = window.setInterval(async () => {
      attempts += 1;
      try {
        const res = await apiService.get<{ status: string; amountInr: number }>(
          `/billing/orders/${encodeURIComponent(razorpayOrderId)}`
        );
        if (res.status === 'PAID') {
          stopPolling();
          setWaitingWebhook(false);
          addToast({
            type: 'success',
            title: 'Standard Plan Activated',
            description: `₹${res.amountInr} UPI payment confirmed automatically.`,
          });
          onActivated();
          onClose();
        }
      } catch {
        // Keep polling transiently until timeout
      }
      if (attempts >= 45) {
        stopPolling();
        setWaitingWebhook(false);
      }
    }, 2000);
  };

  const handleStartCheckout = async () => {
    setError(null);
    setCreatingOrder(true);
    try {
      const created = await apiService.post<BillingCheckoutOrder>('/billing/checkout', {
        couponCode: couponCode.trim() || undefined,
      });

      if (created.instantActivated || created.status === 'PAID') {
        addToast({
          type: 'success',
          title: 'Standard Plan Activated',
          description: `Activated for 30 days at ₹${created.amountInr}.`,
        });
        onActivated();
        onClose();
        return;
      }

      setOrder(created);

      if (!created.testMode && created.keyId && created.gatewayAmountSubunits) {
        const loaded = await loadRazorpayScript();
        if (!loaded || !window.Razorpay) {
          throw new Error('Could not load Razorpay Checkout script.');
        }

        const rzp = new window.Razorpay({
          key: created.keyId,
          amount: created.gatewayAmountSubunits,
          currency: created.currency || 'INR',
          name: 'FlashLink X Print Shop',
          description: `${shop.name} — Standard Plan (30 Days)`,
          order_id: created.razorpayOrderId,
          theme: { color: '#FF7A00' },
          handler: () => {
            startOrderPolling(created.razorpayOrderId);
          },
          modal: {
            ondismiss: () => {
              setWaitingWebhook(false);
            },
          },
        });
        rzp.open();
      }
    } catch (err: any) {
      setError(err?.message || 'Unable to start Razorpay checkout.');
    } finally {
      setCreatingOrder(false);
    }
  };

  const handleSimulateWebhook = async () => {
    if (!order) return;
    setError(null);
    setSimulating(true);
    try {
      const res = await apiService.post<{
        ok: boolean;
        status: string;
        amountInr: number;
      }>('/billing/test/simulate-webhook', {
        razorpayOrderId: order.razorpayOrderId,
      });

      if (res.status === 'PAID') {
        addToast({
          type: 'success',
          title: 'Standard Plan Activated',
          description: `₹${res.amountInr} verified automatically via Razorpay webhook.`,
        });
        onActivated();
        onClose();
      }
    } catch (err: any) {
      setError(err?.message || 'Simulated webhook verification failed.');
    } finally {
      setSimulating(false);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Upgrade Print Shop" maxWidth="max-w-md">
      <div className="space-y-5">
        {/* Plan Card */}
        <div className="rounded-2xl bg-gradient-to-br from-[#FF7A00]/15 via-[#FF7A00]/5 to-transparent border border-[#FF7A00]/30 p-4 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#FF7A00]">
                <Sparkles size={12} />
                Standard Plan • 30 Days
              </div>
              <h4 className="text-base font-bold text-white mt-0.5">{shop.name}</h4>
            </div>
            <div className="text-right shrink-0">
              <div className="text-2xl font-extrabold text-white">
                ₹{order ? order.amountInr : shop.effectivePriceInr}
              </div>
              <div className="text-[11px] text-slate-400">per month</div>
            </div>
          </div>

          {shop.customPriceInr !== null && (
            <div className="text-[11px] text-emerald-300 bg-emerald-500/10 border border-emerald-500/20 rounded-xl px-2.5 py-1.5 inline-flex items-center gap-1.5">
              <CheckCircle2 size={12} />
              Custom shop rate applied (Standard ₹{shop.standardPriceInr})
            </div>
          )}

          <div className="grid grid-cols-3 gap-2 pt-1 text-[11px] text-slate-300">
            <div className="rounded-xl bg-black/25 px-2.5 py-2 text-center border border-white/5">
              <div className="font-bold text-white">Unlimited</div>
              <div className="text-slate-400">Files / day</div>
            </div>
            <div className="rounded-xl bg-black/25 px-2.5 py-2 text-center border border-white/5">
              <div className="font-bold text-white">100 MB</div>
              <div className="text-slate-400">Max file</div>
            </div>
            <div className="rounded-xl bg-black/25 px-2.5 py-2 text-center border border-white/5">
              <div className="font-bold text-white">24 hrs</div>
              <div className="text-slate-400">Queue history</div>
            </div>
          </div>
        </div>

        {!order && (
          <>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-slate-300 flex items-center gap-1.5">
                <Tag size={13} className="text-slate-400" />
                Coupon Code (optional)
              </label>
              <input
                type="text"
                value={couponCode}
                onChange={(e) => setCouponCode(e.target.value.toUpperCase())}
                placeholder="e.g. LAUNCH50"
                className="w-full px-3.5 py-2.5 rounded-xl bg-black/30 border border-white/10 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-[#FF7A00]/60 uppercase"
              />
            </div>

            {error && (
              <div className="rounded-xl bg-rose-500/15 border border-rose-500/30 px-3.5 py-2.5 text-xs text-rose-300">
                {error}
              </div>
            )}

            <Button
              variant="primary"
              className="w-full"
              onClick={handleStartCheckout}
              disabled={creatingOrder}
              icon={creatingOrder ? <Loader2 size={16} className="animate-spin" /> : <CreditCard size={16} />}
            >
              {creatingOrder ? 'Creating Order...' : `Pay ₹${shop.effectivePriceInr} via Razorpay UPI`}
            </Button>
          </>
        )}

        {order && order.testMode && (
          <div className="rounded-2xl bg-black/35 border border-white/10 p-4 space-y-3.5">
            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-400 font-medium">Razorpay Test Checkout</span>
              <span className="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/25 font-mono text-[10px]">
                TEST MODE
              </span>
            </div>

            <div className="space-y-1.5 text-xs">
              <div className="flex justify-between text-slate-300">
                <span>Order ID</span>
                <span className="font-mono text-white">{order.razorpayOrderId}</span>
              </div>
              {order.discountInr > 0 && (
                <div className="flex justify-between text-emerald-300">
                  <span>Coupon ({order.couponCode})</span>
                  <span>-₹{order.discountInr}</span>
                </div>
              )}
              <div className="flex justify-between text-white font-semibold pt-1 border-t border-white/10">
                <span>Payable Amount</span>
                <span>₹{order.amountInr}</span>
              </div>
            </div>

            {error && (
              <div className="rounded-xl bg-rose-500/15 border border-rose-500/30 px-3 py-2 text-xs text-rose-300">
                {error}
              </div>
            )}

            <div className="flex flex-col gap-2">
              <Button
                variant="primary"
                className="w-full"
                onClick={handleSimulateWebhook}
                disabled={simulating}
                icon={simulating ? <Loader2 size={16} className="animate-spin" /> : <Zap size={16} />}
              >
                {simulating ? 'Verifying Webhook...' : 'Simulate Successful UPI Webhook'}
              </Button>
              <button
                type="button"
                onClick={() => setOrder(null)}
                className="text-xs text-slate-400 hover:text-white py-1 transition-colors"
              >
                Change coupon / cancel
              </button>
            </div>
          </div>
        )}

        {order && !order.testMode && (
          <div className="rounded-2xl bg-black/35 border border-white/10 p-4 space-y-3 text-center">
            <div className="flex items-center justify-center gap-2 text-sm font-semibold text-white">
              {waitingWebhook ? (
                <>
                  <Loader2 size={16} className="animate-spin text-[#FF7A00]" />
                  Waiting for automatic UPI confirmation...
                </>
              ) : (
                <>Order created: {order.razorpayOrderId}</>
              )}
            </div>
            <p className="text-xs text-slate-400">
              Your Standard plan activates automatically the moment Razorpay confirms UPI payment.
            </p>
            {error && (
              <div className="rounded-xl bg-rose-500/15 border border-rose-500/30 px-3 py-2 text-xs text-rose-300">
                {error}
              </div>
            )}
          </div>
        )}

        <div className="flex items-center justify-center gap-1.5 text-[11px] text-slate-400">
          <ShieldCheck size={13} className="text-emerald-400" />
          100% automatic webhook activation — no manual approval needed
        </div>
      </div>
    </Modal>
  );
};
