import React, { useEffect, useRef, useState } from 'react';
import { Clock, Copy, Loader2, QrCode, Smartphone, Tag } from 'lucide-react';
import { Modal } from '../common/Modal';
import { Button } from '../common/Button';
import { useApp } from '../../context/AppContext';
import { useAuth } from '../../context/AuthContext';
import { apiService } from '../../services/apiService';
import { qrService } from '../../services/qrService';
import { clipboardService } from '../../services/clipboardService';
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
    addToast({
      type: 'success',
      title: 'Standard Plan Activated',
      description: `₹${paidAmountInr} UPI credit confirmed.`,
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

  useEffect(() => {
    if (!order?.upiUrl) {
      setUpiQrDataUrl('');
      return;
    }
    let active = true;
    qrService.generateQRCodeDataUrl(order.upiUrl, { dark: '#1C1C1E', light: '#FFFFFF' }).then((url) => {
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
          setError('Reservation expired. Generate a fresh UPI QR.');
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
    <Modal isOpen={isOpen} onClose={onClose} title="Upgrade to Standard" maxWidth="max-w-md">
      <div className="space-y-4">
        {/* Clean Grouped Plan Summary */}
        <div className="rounded-[12px] bg-[#F2F2F7] border border-[#E5E5EA] p-4 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="text-xs font-semibold text-[#007AFF]">Standard • 30 Days</div>
              <h4 className="text-base font-bold text-[#1C1C1E] mt-0.5">{shop.name}</h4>
            </div>
            <div className="text-right shrink-0">
              <div className="text-xl font-bold text-[#1C1C1E]">₹{payableAmount}</div>
              <div className="text-xs text-[#6E6E73]">per month</div>
            </div>
          </div>

          <div className="pt-2 border-t border-[#E5E5EA] grid grid-cols-2 gap-2 text-xs text-[#1C1C1E]">
            <div className="rounded-[10px] bg-white border border-[#E5E5EA] p-2.5 text-center">
              <div className="font-semibold">Unlimited files</div>
              <div className="text-[#6E6E73] text-[11px]">No daily limit</div>
            </div>
            <div className="rounded-[10px] bg-white border border-[#E5E5EA] p-2.5 text-center">
              <div className="font-semibold">Unlimited size</div>
              <div className="text-[#6E6E73] text-[11px]">Unlimited files and file size</div>
            </div>
          </div>
        </div>

        {!order && (
          <>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-[#6E6E73] flex items-center gap-1.5">
                <Tag size={13} />
                Coupon code (optional)
              </label>
              <input
                type="text"
                value={couponCode}
                onChange={(e) => setCouponCode(e.target.value.toUpperCase())}
                placeholder="Enter code"
                className="w-full ios-input px-3.5 py-2.5 text-[15px] uppercase"
              />
            </div>

            {error && (
              <div className="rounded-[12px] bg-[#FFF2F2] border border-[#FF3B30]/30 px-3.5 py-2.5 text-xs text-[#FF3B30]">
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
              {creatingOrder ? 'Preparing UPI QR...' : `Pay ₹${shop.effectivePriceInr} via UPI`}
            </Button>
          </>
        )}

        {order && (
          <div className="rounded-[12px] bg-[#F2F2F7] border border-[#E5E5EA] p-4 space-y-3.5 text-center">
            <div className="flex items-center justify-between text-xs text-[#6E6E73]">
              <span>Ref: {order.orderRef || order.razorpayOrderId}</span>
              <span className="inline-flex items-center gap-1 font-semibold text-[#1C1C1E]">
                <Clock size={12} />
                {formatTimer(secondsLeft)}
              </span>
            </div>

            {order.payableAmountInr !== undefined && order.payableAmountInr !== order.amountInr && (
              <div className="rounded-[10px] bg-white border border-[#E5E5EA] px-3 py-2 text-xs text-[#1C1C1E]">
                Pay exact <strong>₹{order.payableAmountInr}</strong> so your shop unlocks automatically.
              </div>
            )}

            <div className="mx-auto w-44 h-44 rounded-[12px] bg-white border border-[#E5E5EA] p-2.5 flex items-center justify-center">
              {upiQrDataUrl ? (
                <img src={upiQrDataUrl} alt={`UPI QR ₹${payableAmount}`} className="w-full h-full object-contain" />
              ) : (
                <Loader2 size={24} className="animate-spin text-[#007AFF]" />
              )}
            </div>

            <div className="text-xs text-[#6E6E73]">
              Scan with PhonePe, Google Pay, or Paytm
              {order.ownerUpiId && (
                <button
                  type="button"
                  onClick={async () => {
                    await clipboardService.copyToClipboard(order.ownerUpiId!);
                    addToast({ type: 'success', title: 'UPI ID copied', description: order.ownerUpiId });
                  }}
                  className="mx-auto mt-1 flex items-center gap-1 text-xs font-medium text-[#007AFF] min-h-[36px]"
                >
                  <span>{order.ownerUpiId}</span>
                  <Copy size={12} />
                </button>
              )}
            </div>

            {order.upiUrl && (
              <a
                href={order.upiUrl}
                className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-[12px] bg-[#007AFF] text-white text-[15px] font-semibold"
              >
                <Smartphone size={16} />
                Pay ₹{payableAmount} in UPI App
              </a>
            )}

            <div className="flex items-center justify-center gap-2 text-xs text-[#6E6E73]">
              <Loader2 size={13} className="animate-spin text-[#007AFF]" />
              Waiting for UPI confirmation...
            </div>

            {error && (
              <div className="rounded-[12px] bg-[#FFF2F2] border border-[#FF3B30]/30 px-3 py-2 text-xs text-[#FF3B30]">
                {error}
              </div>
            )}

            {order.testMode && (
              <Button
                variant="secondary"
                size="sm"
                className="w-full"
                onClick={handleSimulateUpiAlert}
                disabled={simulating}
              >
                {simulating ? 'Confirming...' : `Simulate ₹${payableAmount} UPI Alert`}
              </Button>
            )}

            <button
              type="button"
              onClick={() => {
                stopPolling();
                setOrder(null);
              }}
              className="text-xs font-medium text-[#007AFF] min-h-[36px]"
            >
              Change coupon or cancel
            </button>
          </div>
        )}
      </div>
    </Modal>
  );
};
