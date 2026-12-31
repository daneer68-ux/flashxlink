import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  IndianRupee,
  KeyRound,
  Lock,
  Plus,
  RefreshCw,
  ShieldCheck,
  Store,
  Tag,
  ToggleLeft,
  ToggleRight,
} from 'lucide-react';
import { GlassCard } from '../common/GlassCard';
import { Button } from '../common/Button';
import { useAuth } from '../../context/AuthContext';
import { useApp } from '../../context/AppContext';
import { apiService } from '../../services/apiService';

interface AdminOverviewResponse {
  stats: {
    totalRevenueInr: number;
    todayRevenueInr: number;
    activePaidSubscriptions: number;
    totalShops: number;
    totalJobs: number;
    standardPriceInr: number;
  };
  shops: Array<{
    id: string;
    name: string;
    slug: string;
    ownerUsername: string;
    ownerHasPin?: boolean;
    ownerLockedUntil?: number | null;
    planCode: string;
    standardPriceInr: number;
    customPriceInr: number | null;
    effectivePriceInr: number;
    subscriptionStatus: string;
    subscriptionExpiresAt: number | null;
    todayFileCount: number;
    totalJobsCount: number;
  }>;
  coupons: Array<{
    id: string;
    code: string;
    discountInr: number;
    isActive: boolean;
    usedCount: number;
    createdAt: number;
  }>;
  payments: Array<{
    id: string;
    shopId: string;
    shopName: string;
    amountInr: number;
    payableAmountInr?: number;
    status: string;
    sourceApp?: string | null;
    razorpayOrderId: string;
    razorpayPaymentId: string | null;
    expiresAt?: number | null;
    paidAt: number | null;
    createdAt: number;
  }>;
  ledger: Array<{
    id: string;
    shopId: string;
    shopName: string;
    paymentId: string;
    amountInr: number;
    razorpayPaymentId: string | null;
    webhookEventId: string | null;
    recordedAt: number;
  }>;
  reports?: Array<{
    id: string;
    reporterUserId: string;
    reporterUsername: string;
    targetUserId: string | null;
    targetUsername: string | null;
    chatId: string;
    messageId: string | null;
    reason: string;
    status: string;
    createdAt: number;
  }>;
}

const ADMIN_TOKEN_KEY = 'flashlink_admin_session_token';

export const AdminView: React.FC = () => {
  const { socket } = useAuth();
  const { addToast } = useApp();

  const [adminToken, setAdminToken] = useState<string>(
    () => sessionStorage.getItem(ADMIN_TOKEN_KEY) || ''
  );
  const [adminKeyInput, setAdminKeyInput] = useState('');
  const [loggingIn, setLoggingIn] = useState(false);

  const [overview, setOverview] = useState<AdminOverviewResponse | null>(null);
  const [loadingOverview, setLoadingOverview] = useState(false);
  const [priceDrafts, setPriceDrafts] = useState<Record<string, string>>({});
  const [savingShopId, setSavingShopId] = useState<string | null>(null);

  const [newCouponCode, setNewCouponCode] = useState('');
  const [newCouponDiscount, setNewCouponDiscount] = useState('');
  const [creatingCoupon, setCreatingCoupon] = useState(false);
  const [approvingPaymentId, setApprovingPaymentId] = useState<string | null>(null);
  const [resettingPinShopId, setResettingPinShopId] = useState<string | null>(null);
  const [resetPinResult, setResetPinResult] = useState<{ shopName: string; tempPin: string } | null>(null);

  const loadOverview = useCallback(async (tokenToUse: string) => {
    if (!tokenToUse) return;
    setLoadingOverview(true);
    try {
      const data = await apiService.getWithToken<AdminOverviewResponse>(
        '/admin/overview',
        tokenToUse
      );
      setOverview(data);
    } catch (err: any) {
      sessionStorage.removeItem(ADMIN_TOKEN_KEY);
      setAdminToken('');
      setOverview(null);
      addToast({
        type: 'error',
        title: 'Admin Session Expired',
        description: err?.message || 'Please enter your Admin Key again.',
      });
    } finally {
      setLoadingOverview(false);
    }
  }, [addToast]);

  useEffect(() => {
    if (adminToken) {
      loadOverview(adminToken);
    }
  }, [adminToken, loadOverview]);

  useEffect(() => {
    if (!socket || !adminToken) return;
    const handleRevenueUpdate = () => {
      loadOverview(adminToken);
    };
    socket.on('admin-revenue-updated', handleRevenueUpdate);
    socket.on('admin-report-created', handleRevenueUpdate);
    return () => {
      socket.off('admin-revenue-updated', handleRevenueUpdate);
      socket.off('admin-report-created', handleRevenueUpdate);
    };
  }, [socket, adminToken, loadOverview]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminKeyInput.trim()) return;
    setLoggingIn(true);
    try {
      const res = await apiService.post<{ token: string; role: string }>('/admin/login', {
        adminKey: adminKeyInput.trim(),
      });
      sessionStorage.setItem(ADMIN_TOKEN_KEY, res.token);
      setAdminToken(res.token);
      setAdminKeyInput('');
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Invalid Admin Key',
        description: err?.message || 'Authentication rejected.',
      });
    } finally {
      setLoggingIn(false);
    }
  };

  const handleSignOutAdmin = () => {
    sessionStorage.removeItem(ADMIN_TOKEN_KEY);
    setAdminToken('');
    setOverview(null);
  };

  const handleSaveCustomPrice = async (shopId: string, resetToStandard = false) => {
    if (!adminToken) return;
    setSavingShopId(shopId);
    try {
      let customPriceInr: number | null = null;
      if (!resetToStandard) {
        const raw = (priceDrafts[shopId] || '').trim();
        const parsed = Number(raw);
        if (!raw || !Number.isInteger(parsed) || parsed < 0) {
          throw new Error('Enter a valid whole INR amount (0, 100, 169, etc.)');
        }
        customPriceInr = parsed;
      }

      await apiService.post(
        `/admin/shops/${encodeURIComponent(shopId)}/custom-price`,
        { customPriceInr },
        adminToken
      );

      setPriceDrafts((prev) => ({ ...prev, [shopId]: '' }));
      addToast({
        type: 'success',
        title: resetToStandard
          ? 'Reset to Standard ₹169'
          : `Custom Rate Saved: ₹${customPriceInr}/mo`,
      });
      loadOverview(adminToken);
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Price Update Failed',
        description: err?.message || 'Invalid INR value.',
      });
    } finally {
      setSavingShopId(null);
    }
  };

  const handleCreateCoupon = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminToken) return;
    const discountInr = Number(newCouponDiscount);
    if (!Number.isInteger(discountInr) || discountInr <= 0) {
      addToast({ type: 'error', title: 'Discount must be a positive whole INR integer.' });
      return;
    }

    setCreatingCoupon(true);
    try {
      await apiService.post(
        '/admin/coupons',
        { code: newCouponCode.trim().toUpperCase(), discountInr },
        adminToken
      );
      setNewCouponCode('');
      setNewCouponDiscount('');
      addToast({ type: 'success', title: 'Coupon Created' });
      loadOverview(adminToken);
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Coupon Error',
        description: err?.message || 'Could not create coupon.',
      });
    } finally {
      setCreatingCoupon(false);
    }
  };

  const handleToggleCoupon = async (id: string) => {
    if (!adminToken) return;
    try {
      await apiService.post(`/admin/coupons/${encodeURIComponent(id)}/toggle`, {}, adminToken);
      loadOverview(adminToken);
    } catch (err: any) {
      addToast({ type: 'error', title: 'Toggle failed', description: err?.message });
    }
  };

  const handleApproveFallbackPayment = async (paymentId: string) => {
    if (!adminToken) return;
    setApprovingPaymentId(paymentId);
    try {
      const res = await apiService.post<{ success: boolean; amountInr: number }>(
        `/admin/payments/${encodeURIComponent(paymentId)}/approve`,
        {},
        adminToken
      );
      addToast({
        type: 'success',
        title: `Approved ₹${res.amountInr}`,
        description: 'Shop Standard plan activated via admin fallback.',
      });
      loadOverview(adminToken);
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Approve Failed',
        description: err?.message || 'Could not approve payment.',
      });
    } finally {
      setApprovingPaymentId(null);
    }
  };

  const handleResetShopPin = async (shopId: string, shopName: string) => {
    if (!adminToken) return;
    setResettingPinShopId(shopId);
    try {
      const res = await apiService.post<{ success: boolean; tempPin: string }>(
        `/admin/shops/${encodeURIComponent(shopId)}/reset-pin`,
        {},
        adminToken
      );
      setResetPinResult({ shopName, tempPin: res.tempPin });
      addToast({
        type: 'success',
        title: `PIN Reset for ${shopName}`,
        description: `New 6-digit PIN: ${res.tempPin} (All owner devices signed out)`,
      });
      loadOverview(adminToken);
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'PIN Reset Failed',
        description: err?.message || 'Could not reset owner PIN.',
      });
    } finally {
      setResettingPinShopId(null);
    }
  };

  const handleResolveReport = async (reportId: string) => {
    if (!adminToken) return;
    try {
      await apiService.post(`/admin/reports/${encodeURIComponent(reportId)}/resolve`, {}, adminToken);
      loadOverview(adminToken);
    } catch (err: any) {
      addToast({ type: 'error', title: 'Update failed', description: err?.message });
    }
  };

  if (!adminToken) {
    return (
      <div className="min-h-screen w-full bg-[#F2F2F7] text-[#1C1C1E] flex items-center justify-center p-4">
        <GlassCard className="w-full max-w-md space-y-5">
          <div className="flex items-center justify-between">
            <div className="w-11 h-11 rounded-[12px] bg-[#007AFF]/10 border border-[#E5E5EA] flex items-center justify-center text-[#007AFF]">
              <KeyRound size={20} />
            </div>
            <a
              href="/"
              className="min-h-[44px] px-2 text-xs font-semibold text-[#007AFF] inline-flex items-center gap-1"
            >
              <ArrowLeft size={14} />
              Back to App
            </a>
          </div>

          <div>
            <h1 className="text-xl font-bold text-[#1C1C1E]">Owner Admin Console</h1>
            <p className="text-xs text-[#6E6E73] mt-1">
              Manage per-shop custom ₹ pricing, coupons, owner PIN resets, and group reports.
            </p>
          </div>

          <form onSubmit={handleLogin} className="space-y-4">
            <input
              type="password"
              value={adminKeyInput}
              onChange={(e) => setAdminKeyInput(e.target.value)}
              placeholder="Enter ADMIN_KEY"
              required
              className="w-full min-h-[44px] px-4 rounded-[12px] bg-[#F2F2F7] border border-[#E5E5EA] text-[15px] text-[#1C1C1E] placeholder-[#8E8E93] focus:outline-none focus:border-[#007AFF]"
            />
            <Button
              type="submit"
              className="w-full"
              disabled={loggingIn}
              icon={<Lock size={16} />}
            >
              {loggingIn ? 'Unlocking...' : 'Unlock Admin Console'}
            </Button>
          </form>
        </GlassCard>
      </div>
    );
  }

  return (
    <div className="min-h-screen w-full bg-[#F2F2F7] text-[#1C1C1E] p-4 sm:p-6">
      <div className="max-w-6xl mx-auto space-y-5">
        {/* Top Bar */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold text-[#1C1C1E] flex items-center gap-2">
              <ShieldCheck size={22} className="text-[#007AFF]" />
              FlashLink X Admin
            </h1>
            <p className="text-xs text-[#6E6E73]">
              Whole-INR revenue, custom shop rates, owner PIN resets, and moderation reports
            </p>
          </div>
          <div className="flex items-center gap-2">
            <a
              href="/"
              className="min-h-[44px] px-3.5 rounded-[12px] bg-white border border-[#E5E5EA] text-xs font-semibold text-[#1C1C1E] inline-flex items-center gap-1.5"
            >
              <ArrowLeft size={14} />
              App
            </a>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => loadOverview(adminToken)}
              icon={<RefreshCw size={14} />}
            >
              {loadingOverview ? 'Loading...' : 'Refresh'}
            </Button>
            <Button variant="secondary" size="sm" onClick={handleSignOutAdmin}>
              Lock
            </Button>
          </div>
        </div>

        {overview && (
          <>
            {/* Whole-INR KPI Cards */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
              <GlassCard className="p-4">
                <div className="text-xs font-semibold text-[#6E6E73]">Total Revenue</div>
                <div className="text-2xl font-bold text-[#1C1C1E] mt-1 flex items-center gap-0.5">
                  <IndianRupee size={18} className="text-[#007AFF]" />
                  {overview.stats.totalRevenueInr}
                </div>
              </GlassCard>
              <GlassCard className="p-4">
                <div className="text-xs font-semibold text-[#6E6E73]">Today’s Revenue</div>
                <div className="text-2xl font-bold text-[#007AFF] mt-1 flex items-center gap-0.5">
                  <IndianRupee size={18} />
                  {overview.stats.todayRevenueInr}
                </div>
              </GlassCard>
              <GlassCard className="p-4">
                <div className="text-xs font-semibold text-[#6E6E73]">Paid Print Shops</div>
                <div className="text-2xl font-bold text-[#1C1C1E] mt-1">
                  {overview.stats.activePaidSubscriptions}
                  <span className="text-xs font-normal text-[#6E6E73]">
                    {' '}
                    / {overview.stats.totalShops}
                  </span>
                </div>
              </GlassCard>
              <GlassCard className="p-4">
                <div className="text-xs font-semibold text-[#6E6E73]">Standard Monthly</div>
                <div className="text-2xl font-bold text-[#1C1C1E] mt-1 flex items-center gap-0.5">
                  <IndianRupee size={18} className="text-[#007AFF]" />
                  {overview.stats.standardPriceInr}
                  <span className="text-xs font-normal text-[#6E6E73] ml-1">/mo</span>
                </div>
              </GlassCard>
            </div>

            {/* Pending UPI Offline Fallback Approvals */}
            {overview.payments.some((p) => p.status === 'PENDING' || p.status === 'CREATED') && (
              <GlassCard className="space-y-3 border border-[#007AFF]/40">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-base font-bold text-[#1C1C1E]">Pending UPI Fallback Queue</h2>
                  <span className="text-xs text-[#6E6E73]">
                    Use 1-click Approve only if phone relay was offline
                  </span>
                </div>
                <div className="rounded-[12px] border border-[#E5E5EA] divide-y divide-[#E5E5EA]">
                  {overview.payments
                    .filter((p) => p.status === 'PENDING' || p.status === 'CREATED')
                    .map((p) => {
                      const amt = p.payableAmountInr ?? p.amountInr;
                      return (
                        <div
                          key={p.id}
                          className="p-3.5 flex items-center justify-between gap-3 text-xs"
                        >
                          <div className="min-w-0">
                            <div className="font-semibold text-[#1C1C1E] truncate">
                              {p.shopName} • <span className="text-[#007AFF]">₹{amt}</span>
                            </div>
                            <div className="text-xs text-[#6E6E73] truncate">
                              {p.razorpayOrderId} • {new Date(p.createdAt).toLocaleTimeString('en-IN')}
                            </div>
                          </div>
                          <Button
                            size="sm"
                            variant="primary"
                            disabled={approvingPaymentId === p.id}
                            onClick={() => handleApproveFallbackPayment(p.id)}
                          >
                            {approvingPaymentId === p.id ? 'Approving...' : `Approve ₹${amt}`}
                          </Button>
                        </div>
                      );
                    })}
                </div>
              </GlassCard>
            )}

            {/* Print Shops, PIN & Custom Pricing */}
            <GlassCard className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-base font-bold text-[#1C1C1E] flex items-center gap-2">
                  <Store size={17} className="text-[#007AFF]" />
                  Print Shops, PIN & Custom Pricing
                </h2>
                <span className="text-xs text-[#6E6E73]">Owner-only pricing & PIN reset</span>
              </div>

              {resetPinResult && (
                <div className="rounded-[12px] bg-[#007AFF]/10 border border-[#007AFF]/30 px-4 py-3 text-xs text-[#1C1C1E] flex items-center justify-between gap-2">
                  <span>
                    Temporary 6-digit PIN for <strong>{resetPinResult.shopName}</strong>:{' '}
                    <strong>{resetPinResult.tempPin}</strong> (all devices signed out)
                  </span>
                  <button
                    type="button"
                    onClick={() => setResetPinResult(null)}
                    className="text-[#007AFF] font-semibold"
                  >
                    Dismiss
                  </button>
                </div>
              )}

              {overview.shops.length === 0 ? (
                <p className="text-xs text-[#6E6E73] py-3">No print shops registered yet.</p>
              ) : (
                <div className="rounded-[12px] border border-[#E5E5EA] divide-y divide-[#E5E5EA]">
                  {overview.shops.map((s) => (
                    <div
                      key={s.id}
                      className="p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3"
                    >
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-sm text-[#1C1C1E]">{s.name}</span>
                          <span className="text-xs text-[#6E6E73]">/s/{s.slug}</span>
                          <span
                            className={`px-2 py-0.5 rounded-[8px] text-[11px] font-semibold uppercase ${
                              s.planCode === 'standard'
                                ? 'bg-[#007AFF] text-white'
                                : 'bg-[#F2F2F7] text-[#6E6E73]'
                            }`}
                          >
                            {s.planCode}
                          </span>
                        </div>
                        <div className="text-xs text-[#6E6E73]">
                          Owner @{s.ownerUsername} • Rate:{' '}
                          <strong className="text-[#1C1C1E]">₹{s.effectivePriceInr}/mo</strong>
                          {s.customPriceInr !== null && (
                            <span className="text-[#007AFF] ml-1.5">(Custom Override)</span>
                          )}{' '}
                          • Jobs: {s.totalJobsCount} • PIN:{' '}
                          {s.ownerLockedUntil ? 'Locked 15m' : s.ownerHasPin ? 'Set' : 'Missing'}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={resettingPinShopId === s.id}
                          onClick={() => handleResetShopPin(s.id, s.name)}
                        >
                          {resettingPinShopId === s.id ? 'Resetting...' : 'Reset PIN'}
                        </Button>
                        <input
                          type="number"
                          min={0}
                          step={1}
                          value={priceDrafts[s.id] ?? ''}
                          onChange={(e) =>
                            setPriceDrafts((prev) => ({ ...prev, [s.id]: e.target.value }))
                          }
                          placeholder={`₹${s.effectivePriceInr}`}
                          className="w-24 min-h-[38px] px-2.5 rounded-[10px] bg-[#F2F2F7] border border-[#E5E5EA] text-xs text-[#1C1C1E] focus:outline-none focus:border-[#007AFF]"
                        />
                        <Button
                          size="sm"
                          variant="primary"
                          disabled={savingShopId === s.id}
                          onClick={() => handleSaveCustomPrice(s.id, false)}
                        >
                          Set ₹
                        </Button>
                        {s.customPriceInr !== null && (
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={savingShopId === s.id}
                            onClick={() => handleSaveCustomPrice(s.id, true)}
                          >
                            Reset ₹{overview.stats.standardPriceInr}
                          </Button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </GlassCard>

            {/* Coupons + Automated Webhook Ledger */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
              <GlassCard className="lg:col-span-5 space-y-4">
                <h2 className="text-base font-bold text-[#1C1C1E] flex items-center gap-2">
                  <Tag size={16} className="text-[#007AFF]" />
                  Whole-INR Coupons
                </h2>

                <form onSubmit={handleCreateCoupon} className="flex gap-2">
                  <input
                    type="text"
                    value={newCouponCode}
                    onChange={(e) => setNewCouponCode(e.target.value.toUpperCase())}
                    placeholder="CODE"
                    required
                    className="flex-1 min-w-0 min-h-[40px] px-3 rounded-[10px] bg-[#F2F2F7] border border-[#E5E5EA] text-xs text-[#1C1C1E] uppercase focus:outline-none focus:border-[#007AFF]"
                  />
                  <input
                    type="number"
                    min={1}
                    step={1}
                    value={newCouponDiscount}
                    onChange={(e) => setNewCouponDiscount(e.target.value)}
                    placeholder="₹ off"
                    required
                    className="w-20 min-h-[40px] px-3 rounded-[10px] bg-[#F2F2F7] border border-[#E5E5EA] text-xs text-[#1C1C1E] focus:outline-none focus:border-[#007AFF]"
                  />
                  <Button type="submit" size="sm" disabled={creatingCoupon} icon={<Plus size={14} />}>
                    Add
                  </Button>
                </form>

                <div className="rounded-[12px] border border-[#E5E5EA] divide-y divide-[#E5E5EA]">
                  {overview.coupons.map((c) => (
                    <div
                      key={c.id}
                      className="px-3 py-2.5 flex items-center justify-between text-xs"
                    >
                      <div>
                        <span className="font-bold text-[#1C1C1E]">{c.code}</span>
                        <span className="text-[#007AFF] font-semibold ml-2">-₹{c.discountInr}</span>
                        <span className="text-[#6E6E73] ml-2">({c.usedCount} used)</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleToggleCoupon(c.id)}
                        className="text-[#6E6E73] hover:text-[#1C1C1E]"
                        title="Toggle active"
                      >
                        {c.isActive ? (
                          <ToggleRight size={22} className="text-[#007AFF]" />
                        ) : (
                          <ToggleLeft size={22} className="text-[#6E6E73]" />
                        )}
                      </button>
                    </div>
                  ))}
                </div>
              </GlassCard>

              <GlassCard className="lg:col-span-7 space-y-4">
                <div className="flex items-center justify-between">
                  <h2 className="text-base font-bold text-[#1C1C1E] flex items-center gap-2">
                    <CheckCircle2 size={16} className="text-[#007AFF]" />
                    Automated Webhook Revenue Ledger
                  </h2>
                  <span className="text-xs text-[#6E6E73]">Zero manual approvals</span>
                </div>

                {overview.ledger.length === 0 ? (
                  <p className="text-xs text-[#6E6E73] py-3">No verified UPI payments recorded yet.</p>
                ) : (
                  <div className="rounded-[12px] border border-[#E5E5EA] divide-y divide-[#E5E5EA] max-h-80 overflow-y-auto">
                    {overview.ledger.map((entry) => (
                      <div
                        key={entry.id}
                        className="px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="font-semibold text-[#1C1C1E] truncate">{entry.shopName}</div>
                          <div className="text-xs text-[#6E6E73] truncate">
                            {entry.razorpayPaymentId || entry.paymentId}
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          <div className="font-bold text-[#007AFF]">₹{entry.amountInr}</div>
                          <div className="text-[11px] text-[#6E6E73]">
                            {new Date(entry.recordedAt).toLocaleString('en-IN')}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </GlassCard>
            </div>

            {/* Group Chat Moderation Reports */}
            {overview.reports && overview.reports.length > 0 && (
              <GlassCard className="space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="text-base font-bold text-[#1C1C1E]">Group Chat Reports</h2>
                  <span className="text-xs text-[#6E6E73]">{overview.reports.length} total</span>
                </div>
                <div className="rounded-[12px] border border-[#E5E5EA] divide-y divide-[#E5E5EA]">
                  {overview.reports.map((r) => (
                    <div
                      key={r.id}
                      className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="font-semibold text-[#1C1C1E]">
                          Reported {r.targetUsername ? `@${r.targetUsername}` : 'group/member'} • by @{r.reporterUsername}
                        </div>
                        <div className="text-[#1C1C1E] mt-0.5">{r.reason}</div>
                        <div className="text-[11px] text-[#6E6E73] mt-0.5">
                          {new Date(r.createdAt).toLocaleString('en-IN')} • Status: {r.status}
                        </div>
                      </div>
                      <Button
                        size="sm"
                        variant={r.status === 'resolved' ? 'secondary' : 'primary'}
                        onClick={() => handleResolveReport(r.id)}
                      >
                        {r.status === 'resolved' ? 'Reopen' : 'Mark Resolved'}
                      </Button>
                    </div>
                  ))}
                </div>
              </GlassCard>
            )}
          </>
        )}
      </div>
    </div>
  );
};
