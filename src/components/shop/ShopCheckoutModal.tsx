import React, { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Copy,
  Loader2,
  QrCode,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Tag,
  Zap,
} from 'lucide-react';
import { Modal } from '../common/Modal';
import { Button } from '../common/Button';
import { useApp } from '../../context/AppContext';
import { useAuth } from '../../context/AuthContext';
import { apiService } from '../../services/apiService';
import { qrService } from '../../services/qrService';
import { clipboardService } from '../../services/clipboardService';
import { audioService } from '../../services/audioService';
import { BillingCheckoutOrder, PrintShopProfile } from '../../types';

interface ShopCheckoutModalProps {
  isOpen: boolean;
  onClose: () => void;
  shop: PrintShopProfile;
  onActivated: () => void;
}

export const ShopCheckoutModal: React.FC<ShopCheckoutModalProps> = ({
  isOpen,
  onClose,
  shop,
  onActivated,
}) => {
  const { addToast } = useApp();
  const { socket } = useAuth();
  const [couponCode, setCouponCode] = useState('');
  const [creatingOrder, setCreatingOrder] = useState(false);
  const [simulating, setSimulating] = useState(false);
  const [order, setOrder] = useState<BillingCheckoutOrder | null>(null);
  const [upiQrDataUrl, setUpiQrDataUrl] = useState('');
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const pollRef = useRef<number | null>(null);
  const completedRef = useRef(false);

  const stopPolling = () => {
    if (pollRef.current !== null) {
      window.clearInterval(pollRef.current);
      pollRef.current = null;
    }
  };

  const handleActivationSuccess = (paidAmountInr: number) => {
    if (completedRef.current) return;
    completedRef.current = true;
    stopPolling();
    audioService.playFlashcodeSuccess();
    addToast({
      type: 'success',
      title: 'Standard Plan Activated ⚡',
      description: `₹${paidAmountInr} UPI credit confirmed — Standard features unlocked live!`,
    });
    onActivated();
    onClose();
  };

  useEffect(() => {
    if (!isOpen) {
      stopPolling();
      setOrder(null);
      setUpiQrDataUrl('');
      setError(null);
      setCouponCode('');
      setCreatingOrder(false);
      setSimulating(false);
      setSecondsLeft(0);
      completedRef.current = false;
    }
    return () => stopPolling();
  }, [isOpen]);

  // Live WebSocket instant unlock (<1s when Android phone relays PhonePe/GPay/Paytm alert)
  useEffect(() => {
    if (!isOpen || !socket) return;
    const handleLiveActivation = (payload: { shopId?: string; amountInr?: number }) => {
      if (payload?.shopId && payload.shopId !== shop.id) return;
      handleActivationSuccess(payload?.amountInr ?? order?.payableAmountInr ?? shop.effectivePriceInr);
    };
    socket.on('subscription:activated', handleLiveActivation);
    return () => {
      socket.off('subscription:activated', handleLiveActivation);
    };
  }, [isOpen, socket, shop.id, order?.payableAmountInr, shop.effectivePriceInr]);

  // Countdown timer for 15-minute unique amount reservation
  useEffect(() => {
    if (!order?.expiresAt || !isOpen) return;
    const updateTick = () => {
      const rem = Math.max(0, Math.floor((order.expiresAt! - Date.now()) / 1000));
      setSecondsLeft(rem);
    };
    updateTick();
    const timer = window.setInterval(updateTick, 1000);
    return () => window.clearInterval(timer);
  }, [order?.expiresAt, isOpen]);

  // Generate scannable UPI QR whenever checkout order is created
  useEffect(() => {
    if (!order?.upiUrl) {
      setUpiQrDataUrl('');
      return;
    }
    let active = true;
    qrService.generateQRCodeDataUrl(order.upiUrl).then((url) => {
      if (active) setUpiQrDataUrl(url);
    });
    return () => {
      active = false;
    };
  }, [order?.upiUrl]);

  const startOrderPolling = (orderRef: string) => {
    stopPolling();
    pollRef.current = window.setInterval(async () => {
      if (completedRef.current) {
        stopPolling();
        return;
      }
      try {
        const res = await apiService.get<{
          status: string;
          payableAmountInr?: number;
          amountInr: number;
        }>(`/billing/orders/${encodeURIComponent(orderRef)}`);
        if (res.status === 'PAID') {
          handleActivationSuccess(res.payableAmountInr ?? res.amountInr);
        } else if (res.status === 'EXPIRED') {
          stopPolling();
          setError('This 15-minute UPI reservation expired. Please generate a fresh QR.');
          setOrder(null);
        }
      } catch {
        // Ignore transient network poll failures
      }
    }, 2000);
  };

  const handleCreateUpiCheckout = async () => {
    setError(null);
    setCreatingOrder(true);
    try {
      const created = await apiService.post<BillingCheckoutOrder>('/billing/checkout', {
        couponCode: couponCode.trim() || undefined,
      });

      if (created.instantActivated || created.status === 'PAID') {
        handleActivationSuccess(created.payableAmountInr ?? created.amountInr);
        return;
      }

      setOrder(created);
      startOrderPolling(created.orderRef || created.razorpayOrderId);
    } catch (err: any) {
      setError(err?.message || 'Unable to generate UPI payment QR.');
    } finally {
      setCreatingOrder(false);
    }
  };

  const handleSimulateUpiAlert = async () => {
    if (!order) return;
    setError(null);
    setSimulating(true);
    try {
      const res = await apiService.post<{
        ok: boolean;
        status: string;
        amountInr: number;
      }>('/billing/test/simulate-upi-notify', {
        orderRef: order.orderRef || order.razorpayOrderId,
        sourceApp: 'phonepe',
      });

      if (res.status === 'PAID') {
        handleActivationSuccess(res.amountInr);
      }
    } catch (err: any) {
      setError(err?.message || 'Simulated UPI webhook verification failed.');
    } finally {
      setSimulating(false);
    }
  };

  const payableAmount = order ? order.payableAmountInr ?? order.amountInr : shop.effectivePriceInr;
  const formatTimer = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Upgrade Print Shop" maxWidth="max-w-md">
      <div className="space-y-4">
        {/* Clean Plan Summary Card */}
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
              <div className="text-2xl font-extrabold text-white">₹{payableAmount}</div>
              <div className="text-[11px] text-slate-400">zero fee UPI</div>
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
              <div className="font-bold text-white">Unlimited</div>
              <div className="text-slate-400">(Direct P2P)</div>
            </div>
            <div className="rounded-xl bg-black/25 px-2.5 py-2 text-center border border-white/5">
              <div className="font-bold text-white">Instant</div>
              <div className="text-slate-400">Auto-unlock</div>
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
              onClick={handleCreateUpiCheckout}
              disabled={creatingOrder}
              icon={creatingOrder ? <Loader2 size={16} className="animate-spin" /> : <QrCode size={16} />}
            >
              {creatingOrder ? 'Reserving UPI Amount...' : `Pay ₹${shop.effectivePriceInr} via UPI QR`}
            </Button>
          </>
        )}

        {order && (
          <div className="rounded-2xl bg-black/35 border border-white/10 p-4 space-y-3.5 text-center">
            <div className="flex items-center justify-between text-xs">
              <span className="font-mono text-slate-400">Ref: {order.orderRef || order.razorpayOrderId}</span>
              <span className="inline-flex items-center gap-1 text-amber-300 font-mono font-semibold">
                <Clock size={12} />
                {formatTimer(secondsLeft)}
              </span>
            </div>

            {order.payableAmountInr !== undefined && order.payableAmountInr !== order.amountInr && (
              <div className="rounded-xl bg-amber-500/15 border border-amber-500/30 px-3 py-2 text-xs text-amber-200">
                Pay exact <strong>₹{order.payableAmountInr}</strong> (reserved unique amount for instant match)
              </div>
            )}

            <div className="mx-auto w-44 h-44 rounded-2xl bg-[#0A0B0E] border border-white/10 p-2.5 flex items-center justify-center">
              {upiQrDataUrl ? (
                <img
                  src={upiQrDataUrl}
                  alt={`UPI QR ₹${payableAmount}`}
                  className="w-full h-full object-contain rounded-xl"
                />
              ) : (
                <Loader2 size={24} className="animate-spin text-[#FF7A00]" />
              )}
            </div>

            <div className="text-xs text-slate-300">
              Scan with <strong>PhonePe / Google Pay / Paytm</strong>
              {order.ownerUpiId && (
                <button
                  type="button"
                  onClick={async () => {
                    await clipboardService.copyToClipboard(order.ownerUpiId!);
                    addToast({ type: 'success', title: 'UPI ID Copied', description: order.ownerUpiId });
                  }}
                  className="mx-auto mt-1 flex items-center gap-1 text-[11px] font-mono text-slate-400 hover:text-white"
                >
                  <span>{order.ownerUpiId}</span>
                  <Copy size={11} />
                </button>
              )}
            </div>

            {order.upiUrl && (
              <a
                href={order.upiUrl}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-2xl bg-[#FF7A00] hover:bg-orange-600 text-white text-sm font-semibold shadow-flash-glow transition-all"
              >
                <Smartphone size={16} />
                Pay ₹{payableAmount} in UPI App
              </a>
            )}

            <div className="flex items-center justify-center gap-2 text-xs text-emerald-300 pt-0.5">
              <Loader2 size={13} className="animate-spin" />
              Listening for UPI payment confirmation...
            </div>

            {error && (
              <div className="rounded-xl bg-rose-500/15 border border-rose-500/30 px-3 py-2 text-xs text-rose-300">
                {error}
              </div>
            )}

            {order.testMode && (
              <div className="pt-2 border-t border-white/10 space-y-1.5">
                <Button
                  variant="secondary"
                  size="sm"
                  className="w-full"
                  onClick={handleSimulateUpiAlert}
                  disabled={simulating}
                  icon={simulating ? <Loader2 size={14} className="animate-spin" /> : <Zap size={14} />}
                >
                  {simulating ? 'Verifying Alert...' : `Simulate PhonePe ₹${payableAmount} Alert`}
                </Button>
              </div>
            )}

            <button
              type="button"
              onClick={() => {
                stopPolling();
                setOrder(null);
              }}
              className="text-xs text-slate-400 hover:text-white py-0.5 transition-colors"
            >
              Change coupon / cancel
            </button>
          </div>
        )}

        <div className="flex items-center justify-center gap-1.5 text-[11px] text-slate-400">
          <ShieldCheck size={13} className="text-emerald-400" />
          Zero-fee UPI relay • Activates automatically in under 1 second
        </div>
      </div>
    </Modal>
  );
};
