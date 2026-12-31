import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  History,
  KeyRound,
  LogOut,
  MoreVertical,
  Printer,
  QrCode,
  RefreshCw,
  Search,
  Settings2,
  Smartphone,
  Trash2,
  UserCheck,
} from 'lucide-react';
import { Button } from '../common/Button';
import { GlassCard } from '../common/GlassCard';
import { ShopCheckoutModal } from './ShopCheckoutModal';
import { useAuth } from '../../context/AuthContext';
import { useApp } from '../../context/AppContext';
import { apiService } from '../../services/apiService';
import { qrService } from '../../services/qrService';
import { clipboardService } from '../../services/clipboardService';
import { networkService } from '../../services/networkService';
import { formatIstDate, formatIstTime } from '../../utils/istTime';
import { PrintJobRecord, ShopPaymentRecord, PrintShopProfile } from '../../types';

type DashboardTab = 'today' | 'qr' | 'account';
type StatusFilter = 'all' | 'pending' | 'printing' | 'printed';

interface CustomerHistoryState {
  loading: boolean;
  open: boolean;
  totalCount: number;
  grouped?: {
    yesterday: PrintJobRecord[];
    last7Days: PrintJobRecord[];
    previousMonths: PrintJobRecord[];
  };
}

interface CustomerGroup {
  customerKey: string;
  customerTag: string;
  customerName: string;
  latestAt: number;
  jobs: PrintJobRecord[];
}

const formatFileSize = (bytes: number): string => {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
};

const getStatusBadgeStyle = (status: PrintJobRecord['status']): string => {
  if (status === 'printed') return 'bg-[#F2F2F7] text-[#6E6E73] border border-[#E5E5EA]';
  if (status === 'printing') return 'bg-[#007AFF]/10 text-[#007AFF] border border-[#007AFF]/20';
  return 'bg-[#007AFF] text-white';
};

const getStatusLabel = (status: PrintJobRecord['status']): string => {
  if (status === 'printed') return 'Printed';
  if (status === 'printing') return 'Printing';
  return 'Pending';
};

export const ShopDashboardView: React.FC = () => {
  const {
    currentUser,
    linkedDevices,
    refreshUser,
    setOwnerPin,
    removeTrustedDevice,
    signOut,
    socket,
  } = useAuth();
  const { addToast } = useApp();

  const [activeTab, setActiveTab] = useState<DashboardTab>('today');
  const [shop, setShop] = useState<PrintShopProfile | null>(null);
  const [jobs, setJobs] = useState<PrintJobRecord[]>([]);
  const [historyMatches, setHistoryMatches] = useState<PrintJobRecord[]>([]);
  const [payments, setPayments] = useState<ShopPaymentRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  // Queue filters & search
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [hiddenCustomerKeys, setHiddenCustomerKeys] = useState<Record<string, number>>({});

  // Menus & confirmations
  const [openMenuKey, setOpenMenuKey] = useState<string | null>(null);
  const [confirmDeleteJobId, setConfirmDeleteJobId] = useState<string | null>(null);
  const [confirmDeleteCustomerKey, setConfirmDeleteCustomerKey] = useState<string | null>(null);
  const [confirmRemoveDeviceId, setConfirmRemoveDeviceId] = useState<string | null>(null);

  // Customer history expansion
  const [customerHistories, setCustomerHistories] = useState<Record<string, CustomerHistoryState>>({});

  // My QR & shop settings
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [copiedLink, setCopiedLink] = useState(false);
  const [editName, setEditName] = useState('');
  const [editSlug, setEditSlug] = useState('');
  const [savingShop, setSavingShop] = useState(false);
  const [showCheckoutModal, setShowCheckoutModal] = useState(false);

  // Account PIN management
  const [currentPinInput, setCurrentPinInput] = useState('');
  const [newPinInput, setNewPinInput] = useState('');
  const [confirmPinInput, setConfirmPinInput] = useState('');
  const [savingPin, setSavingPin] = useState(false);

  const isMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(searchQuery.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [searchQuery]);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (isMenuRef.current && !isMenuRef.current.contains(e.target as Node)) {
        setOpenMenuKey(null);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  const loadShopDashboard = useCallback(async (queryText = '') => {
    try {
      const qs = queryText ? `?q=${encodeURIComponent(queryText)}` : '';
      const res = await apiService.get<{
        shop: PrintShopProfile;
        jobs: PrintJobRecord[];
        searchHistoryMatches?: PrintJobRecord[];
        payments: ShopPaymentRecord[];
      }>(`/shop/me${qs}`);

      setShop(res.shop);
      setJobs(res.jobs || []);
      setHistoryMatches(res.searchHistoryMatches || []);
      setPayments(res.payments || []);
      setEditName((prev) => prev || res.shop.name);
      setEditSlug((prev) => prev || res.shop.slug);
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Failed to Load Shop',
        description: err?.message || 'Could not load print shop queue.',
      });
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [addToast]);

  useEffect(() => {
    loadShopDashboard(debouncedQuery);
  }, [debouncedQuery, loadShopDashboard]);

  // Live socket updates for print shop jobs & UPI subscription activation
  useEffect(() => {
    if (!socket) return;

    const handleJobCreated = (job: PrintJobRecord) => {
      if (!job?.id) return;
      const customerKey = job.customerTag || job.customerUserId;
      setHiddenCustomerKeys((prev) => {
        if (!prev[customerKey]) return prev;
        const copy = { ...prev };
        delete copy[customerKey];
        return copy;
      });
      setJobs((prev) => {
        if (prev.some((item) => item.id === job.id)) return prev;
        return [job, ...prev];
      });
      setShop((prev) =>
        prev ? { ...prev, todayFileCount: prev.todayFileCount + 1 } : prev
      );
    };

    const handleJobUpdated = (updated: PrintJobRecord) => {
      if (!updated?.id) return;
      setJobs((prev) => prev.map((j) => (j.id === updated.id ? updated : j)));
    };

    const handleItemDeleted = (payload: { id?: string; jobId?: string; messageId?: string; fileUrl?: string }) => {
      const targetId = payload.jobId || payload.id || payload.messageId;
      setJobs((prev) =>
        prev.filter((j) => j.id !== targetId && (!payload.fileUrl || j.fileUrl !== payload.fileUrl))
      );
      setHistoryMatches((prev) =>
        prev.filter((j) => j.id !== targetId && (!payload.fileUrl || j.fileUrl !== payload.fileUrl))
      );
    };

    const handleSubActivated = () => {
      loadShopDashboard(debouncedQuery);
    };

    socket.on('shop-job-created', handleJobCreated);
    socket.on('shop-job-updated', handleJobUpdated);
    socket.on('item:deleted', handleItemDeleted);
    socket.on('subscription:activated', handleSubActivated);

    return () => {
      socket.off('shop-job-created', handleJobCreated);
      socket.off('shop-job-updated', handleJobUpdated);
      socket.off('item:deleted', handleItemDeleted);
      socket.off('subscription:activated', handleSubActivated);
    };
  }, [socket, debouncedQuery, loadShopDashboard]);

  const publicShopUrl = useMemo(() => {
    if (!shop?.slug) return '';
    return `${networkService.getReachableAppUrl()}/s/${encodeURIComponent(shop.slug)}`;
  }, [shop?.slug]);

  useEffect(() => {
    if (!publicShopUrl) {
      setQrDataUrl('');
      return;
    }
    let mounted = true;
    qrService
      .generateQRCodeDataUrl(publicShopUrl, { dark: '#1C1C1E', light: '#FFFFFF' })
      .then((url) => {
        if (mounted) setQrDataUrl(url);
      });
    return () => {
      mounted = false;
    };
  }, [publicShopUrl]);

  // Group today's jobs by customer, newest activity first
  const customerGroups = useMemo<CustomerGroup[]>(() => {
    const q = searchQuery.trim().toLowerCase();
    const map = new Map<string, CustomerGroup>();

    for (const job of jobs) {
      if (statusFilter !== 'all' && job.status !== statusFilter) continue;

      const customerKey = job.customerTag || job.customerUserId;
      const hiddenSince = hiddenCustomerKeys[customerKey];
      if (hiddenSince && job.createdAt <= hiddenSince) continue;

      if (q) {
        const hay = `${job.customerTag} ${job.customerName} ${job.fileName} ${job.note || ''}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }

      const existing = map.get(customerKey);
      if (existing) {
        existing.jobs.push(job);
        if (job.createdAt > existing.latestAt) existing.latestAt = job.createdAt;
      } else {
        map.set(customerKey, {
          customerKey,
          customerTag: job.customerTag || job.customerName,
          customerName: job.customerName || 'Customer',
          latestAt: job.createdAt,
          jobs: [job],
        });
      }
    }

    return Array.from(map.values()).sort((a, b) => b.latestAt - a.latestAt);
  }, [jobs, searchQuery, statusFilter, hiddenCustomerKeys]);

  const hiddenCount = Object.keys(hiddenCustomerKeys).length;
  const requiresPinSetup = Boolean(shop?.requiresPinSetup || (currentUser && currentUser.hasPin === false));

  const handleOpenOrDownloadJob = async (job: PrintJobRecord, mode: 'open' | 'download') => {
    try {
      const signedUrl = await apiService.getAuthorizedDownloadUrl(job.fileUrl, mode === 'open');
      if (mode === 'open') {
        window.open(signedUrl, '_blank', 'noopener,noreferrer');
      } else {
        const a = document.createElement('a');
        a.href = signedUrl;
        a.download = job.fileName;
        a.rel = 'noopener noreferrer';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
      }
    } catch (err: any) {
      addToast({
        type: 'error',
        title: mode === 'open' ? 'Could Not Open File' : 'Download Failed',
        description: err?.message || 'File authorization failed.',
      });
    }
  };

  const handleUpdateStatus = async (jobId: string, status: PrintJobRecord['status']) => {
    try {
      const res = await apiService.post<{ success: boolean; job: PrintJobRecord }>(
        `/shop/jobs/${encodeURIComponent(jobId)}/status`,
        { status }
      );
      if (res.job) {
        setJobs((prev) => prev.map((j) => (j.id === jobId ? res.job : j)));
      }
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Status Update Failed',
        description: err?.message || 'Could not update print job status.',
      });
    }
  };

  const handleDeleteJob = async (jobId: string) => {
    try {
      await apiService.delete(`/shop/jobs/${encodeURIComponent(jobId)}`);
      setJobs((prev) => prev.filter((j) => j.id !== jobId));
      setHistoryMatches((prev) => prev.filter((j) => j.id !== jobId));
      setConfirmDeleteJobId(null);
      addToast({ type: 'success', title: 'File Deleted' });
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Delete Failed',
        description: err?.message || 'Could not delete print job.',
      });
    }
  };

  const handleToggleHistory = async (customerKey: string) => {
    setOpenMenuKey(null);
    const existing = customerHistories[customerKey];
    if (existing?.open) {
      setCustomerHistories((prev) => ({
        ...prev,
        [customerKey]: { ...prev[customerKey], open: false },
      }));
      return;
    }

    setCustomerHistories((prev) => ({
      ...prev,
      [customerKey]: { loading: true, open: true, totalCount: prev[customerKey]?.totalCount || 0 },
    }));

    try {
      const res = await apiService.get<{
        customerKey: string;
        totalCount: number;
        grouped: {
          yesterday: PrintJobRecord[];
          last7Days: PrintJobRecord[];
          previousMonths: PrintJobRecord[];
        };
      }>(`/shop/customers/${encodeURIComponent(customerKey)}/history`);

      setCustomerHistories((prev) => ({
        ...prev,
        [customerKey]: {
          loading: false,
          open: true,
          totalCount: res.totalCount,
          grouped: res.grouped,
        },
      }));
    } catch (err: any) {
      setCustomerHistories((prev) => ({
        ...prev,
        [customerKey]: { loading: false, open: false, totalCount: 0 },
      }));
      addToast({
        type: 'error',
        title: 'History Unavailable',
        description: err?.message || 'Could not load customer history.',
      });
    }
  };

  const handleHideFinishedCustomer = (customerKey: string) => {
    setOpenMenuKey(null);
    setHiddenCustomerKeys((prev) => ({ ...prev, [customerKey]: Date.now() }));
  };

  const handleDeleteCustomerItems = async (customerKey: string) => {
    try {
      await apiService.post(`/shop/customers/${encodeURIComponent(customerKey)}/delete`, {});
      setJobs((prev) => prev.filter((j) => (j.customerTag || j.customerUserId) !== customerKey));
      setConfirmDeleteCustomerKey(null);
      setOpenMenuKey(null);
      addToast({ type: 'success', title: 'Customer Files Deleted' });
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Delete Failed',
        description: err?.message || 'Could not delete customer files.',
      });
    }
  };

  const handleCopyShopLink = async () => {
    if (!publicShopUrl) return;
    await clipboardService.copyToClipboard(publicShopUrl);
    setCopiedLink(true);
    addToast({ type: 'success', title: 'Shop Link Copied' });
    window.setTimeout(() => setCopiedLink(false), 2000);
  };

  const handleDownloadStandeePng = async () => {
    if (!qrDataUrl || !shop) return;
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = 720;
      canvas.height = 920;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      ctx.strokeStyle = '#E5E5EA';
      ctx.lineWidth = 4;
      ctx.strokeRect(20, 20, 680, 880);

      ctx.fillStyle = '#1C1C1E';
      ctx.font = '700 38px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(shop.name, 360, 108);

      ctx.fillStyle = '#6E6E73';
      ctx.font = '500 24px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.fillText('Scan to send files to print', 360, 152);

      ctx.drawImage(img, 140, 200, 440, 440);

      ctx.fillStyle = '#007AFF';
      ctx.font = '600 22px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.fillText(publicShopUrl, 360, 710);

      ctx.fillStyle = '#6E6E73';
      ctx.font = '400 20px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.fillText('FlashLink X • No login needed', 360, 765);

      const url = canvas.toDataURL('image/png');
      const a = document.createElement('a');
      a.href = url;
      a.download = `${shop.slug}-counter-qr.png`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    };
    img.src = qrDataUrl;
  };

  const handleSaveShopSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editName.trim() || !editSlug.trim()) return;
    setSavingShop(true);
    try {
      const res = await apiService.patch<{ success: boolean; shop: PrintShopProfile }>('/shop/me', {
        name: editName.trim(),
        slug: editSlug.trim().toLowerCase(),
      });
      if (res.shop) {
        setShop((prev) => (prev ? { ...prev, name: res.shop.name, slug: res.shop.slug } : prev));
        setEditName(res.shop.name);
        setEditSlug(res.shop.slug);
      }
      addToast({ type: 'success', title: 'Shop Details Saved' });
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Save Failed',
        description: err?.message || 'Could not update shop details.',
      });
    } finally {
      setSavingShop(false);
    }
  };

  const handleSavePin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!/^\d{6}$/.test(newPinInput.trim())) {
      addToast({ type: 'error', title: 'PIN must be exactly 6 digits.' });
      return;
    }
    if (newPinInput.trim() !== confirmPinInput.trim()) {
      addToast({ type: 'error', title: 'PINs do not match.' });
      return;
    }
    setSavingPin(true);
    try {
      await setOwnerPin({
        currentPin: !requiresPinSetup ? currentPinInput.trim() : undefined,
        newPin: newPinInput.trim(),
      });
      setCurrentPinInput('');
      setNewPinInput('');
      setConfirmPinInput('');
      await Promise.all([refreshUser(), loadShopDashboard(debouncedQuery)]);
      addToast({ type: 'success', title: '6-Digit PIN Saved' });
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'PIN Update Failed',
        description: err?.message || 'Could not update owner PIN.',
      });
    } finally {
      setSavingPin(false);
    }
  };

  const handleRemoveDevice = async (deviceId: string) => {
    try {
      await removeTrustedDevice(deviceId);
      setConfirmRemoveDeviceId(null);
      addToast({ type: 'success', title: 'Device Removed' });
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Remove Failed',
        description: err?.message || 'Could not remove trusted device.',
      });
    }
  };

  if (loading && !shop) {
    return (
      <div className="min-h-screen w-full bg-[#F2F2F7] text-[#1C1C1E] flex items-center justify-center p-6">
        <div className="text-sm text-[#6E6E73]">Loading print shop...</div>
      </div>
    );
  }

  return (
    <div className="min-h-screen w-full bg-[#F2F2F7] text-[#1C1C1E] pb-24 md:pb-10">
      {/* Top Bar */}
      <header className="bg-white border-b border-[#E5E5EA] sticky top-0 z-20">
        <div className="max-w-3xl mx-auto px-4 py-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-[12px] bg-[#007AFF] text-white flex items-center justify-center shrink-0">
              <Printer size={18} />
            </div>
            <div className="min-w-0">
              <h1 className="text-base font-bold text-[#1C1C1E] truncate">
                {shop?.name || 'Print Shop'}
              </h1>
              <p className="text-xs text-[#6E6E73] truncate">
                {shop?.planCode === 'standard'
                  ? 'Standard • Unlimited'
                  : `Free • ${shop?.todayFileCount ?? 0}/20 today`}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setRefreshing(true);
                loadShopDashboard(debouncedQuery);
              }}
              aria-label="Refresh Queue"
              className="min-h-[44px] min-w-[44px] rounded-[12px] bg-[#F2F2F7] text-[#1C1C1E] hover:bg-[#E5E5EA] flex items-center justify-center"
            >
              <RefreshCw size={17} />
            </button>

            {/* Desktop 3-tab Switcher */}
            <nav className="hidden md:flex items-center bg-[#F2F2F7] p-1 rounded-[12px] border border-[#E5E5EA]">
              {([
                { id: 'today', label: 'Today' },
                { id: 'qr', label: 'My QR' },
                { id: 'account', label: 'Account' },
              ] as const).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`min-h-[36px] px-4 rounded-[10px] text-sm font-semibold ${
                    activeTab === tab.id
                      ? 'bg-white text-[#007AFF]'
                      : 'text-[#6E6E73] hover:text-[#1C1C1E]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </nav>
          </div>
        </div>
      </header>

      <main className="max-w-3xl mx-auto px-4 pt-5 space-y-5">
        {/* Mandatory PIN prompt for pre-existing owners who signed in before PIN rule */}
        {requiresPinSetup && (
          <GlassCard className="border border-[#007AFF]/40 space-y-3">
            <div className="flex items-start gap-2.5">
              <KeyRound size={18} className="text-[#007AFF] shrink-0 mt-0.5" />
              <div>
                <h2 className="text-base font-semibold text-[#1C1C1E]">
                  Set a 6-digit Owner PIN
                </h2>
                <p className="text-xs text-[#6E6E73] mt-0.5">
                  Protect your shop so only you can sign in on a new phone or after Sign Out.
                </p>
              </div>
            </div>

            <form onSubmit={handleSavePin} className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <input
                type="password"
                inputMode="numeric"
                pattern="[0-9]{6}"
                maxLength={6}
                value={newPinInput}
                onChange={(e) => setNewPinInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="New 6-digit PIN"
                required
                className="min-h-[44px] px-3.5 rounded-[12px] bg-[#F2F2F7] border border-[#E5E5EA] text-sm text-[#1C1C1E] focus:outline-none focus:border-[#007AFF]"
              />
              <input
                type="password"
                inputMode="numeric"
                pattern="[0-9]{6}"
                maxLength={6}
                value={confirmPinInput}
                onChange={(e) => setConfirmPinInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="Confirm PIN"
                required
                className="min-h-[44px] px-3.5 rounded-[12px] bg-[#F2F2F7] border border-[#E5E5EA] text-sm text-[#1C1C1E] focus:outline-none focus:border-[#007AFF]"
              />
              <Button type="submit" disabled={savingPin}>
                {savingPin ? 'Saving...' : 'Save PIN'}
              </Button>
            </form>
          </GlassCard>
        )}

        {/* TAB 1: TODAY */}
        {activeTab === 'today' && (
          <div className="space-y-4">
            {/* Search & Status Filters */}
            <GlassCard className="p-3 space-y-3">
              <div className="relative">
                <Search
                  size={16}
                  className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#6E6E73]"
                />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search customer, tag, or file name..."
                  className="w-full min-h-[44px] pl-10 pr-4 rounded-[12px] bg-[#F2F2F7] text-[15px] text-[#1C1C1E] placeholder-[#8E8E93] focus:outline-none focus:ring-2 focus:ring-[#007AFF]/20"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap gap-1.5">
                  {(['all', 'pending', 'printing', 'printed'] as const).map((st) => (
                    <button
                      key={st}
                      type="button"
                      onClick={() => setStatusFilter(st)}
                      className={`min-h-[36px] px-3 rounded-[10px] text-xs font-semibold capitalize ${
                        statusFilter === st
                          ? 'bg-[#007AFF] text-white'
                          : 'bg-[#F2F2F7] text-[#6E6E73] hover:text-[#1C1C1E]'
                      }`}
                    >
                      {st}
                    </button>
                  ))}
                </div>

                {hiddenCount > 0 && (
                  <button
                    type="button"
                    onClick={() => setHiddenCustomerKeys({})}
                    className="text-xs font-medium text-[#007AFF] min-h-[36px] px-2"
                  >
                    Show {hiddenCount} hidden
                  </button>
                )}
              </div>
            </GlassCard>

            {/* Customer Queue */}
            {customerGroups.length === 0 ? (
              <GlassCard className="text-center py-10 space-y-2">
                <p className="text-[15px] font-semibold text-[#1C1C1E]">
                  No print jobs in Today’s queue
                </p>
                <p className="text-xs text-[#6E6E73]">
                  Share your counter QR from the My QR tab so customers can send files.
                </p>
              </GlassCard>
            ) : (
              <div className="space-y-3">
                {customerGroups.map((group) => {
                  const historyState = customerHistories[group.customerKey];
                  const isMenuOpen = openMenuKey === group.customerKey;
                  const isConfirmingCustDelete = confirmDeleteCustomerKey === group.customerKey;

                  return (
                    <GlassCard key={group.customerKey} className="p-0 overflow-visible">
                      {/* Customer Header */}
                      <div className="px-4 py-3 flex items-center justify-between gap-3 border-b border-[#E5E5EA]">
                        <div className="min-w-0">
                          <div className="text-[15px] font-bold text-[#1C1C1E] truncate">
                            {group.customerTag}
                          </div>
                          <div className="text-xs text-[#6E6E73]">
                            {group.jobs.length} {group.jobs.length === 1 ? 'file' : 'files'} today •{' '}
                            {formatIstTime(group.latestAt)}
                          </div>
                        </div>

                        <div
                          className="relative"
                          ref={isMenuOpen ? isMenuRef : undefined}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmDeleteCustomerKey(null);
                              setOpenMenuKey(isMenuOpen ? null : group.customerKey);
                            }}
                            aria-label={`Customer options for ${group.customerTag}`}
                            className="min-h-[44px] min-w-[44px] rounded-[12px] text-[#6E6E73] hover:bg-[#F2F2F7] flex items-center justify-center"
                          >
                            <MoreVertical size={18} />
                          </button>

                          {isMenuOpen && (
                            <div className="absolute right-0 mt-1 w-56 bg-white rounded-[12px] border border-[#E5E5EA] z-30 divide-y divide-[#E5E5EA] overflow-hidden">
                              <button
                                type="button"
                                onClick={() => handleToggleHistory(group.customerKey)}
                                className="w-full min-h-[44px] px-4 text-left text-sm font-medium text-[#1C1C1E] hover:bg-[#F2F2F7] flex items-center gap-2.5"
                              >
                                <History size={15} className="text-[#007AFF]" />
                                {historyState?.open ? 'Hide History' : 'Show History'}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleHideFinishedCustomer(group.customerKey)}
                                className="w-full min-h-[44px] px-4 text-left text-sm font-medium text-[#1C1C1E] hover:bg-[#F2F2F7] flex items-center gap-2.5"
                              >
                                <Check size={15} className="text-[#6E6E73]" />
                                Hide finished
                              </button>
                              {!isConfirmingCustDelete ? (
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteCustomerKey(group.customerKey)}
                                  className="w-full min-h-[44px] px-4 text-left text-sm font-medium text-[#FF3B30] hover:bg-[#F2F2F7] flex items-center gap-2.5"
                                >
                                  <Trash2 size={15} />
                                  Delete
                                </button>
                              ) : (
                                <div className="p-2.5 bg-[#F2F2F7] space-y-2">
                                  <div className="text-xs font-medium text-[#1C1C1E]">
                                    Delete all files from {group.customerTag}?
                                  </div>
                                  <div className="flex gap-2">
                                    <button
                                      type="button"
                                      onClick={() => handleDeleteCustomerItems(group.customerKey)}
                                      className="flex-1 min-h-[36px] rounded-[10px] bg-[#FF3B30] text-white text-xs font-semibold"
                                    >
                                      Confirm Delete
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDeleteCustomerKey(null)}
                                      className="flex-1 min-h-[36px] rounded-[10px] bg-white border border-[#E5E5EA] text-[#1C1C1E] text-xs font-semibold"
                                    >
                                      Cancel
                                    </button>
                                  </div>
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Job Rows */}
                      <div className="divide-y divide-[#E5E5EA]">
                        {group.jobs.map((job) => {
                          const isConfirmingDelete = confirmDeleteJobId === job.id;

                          return (
                            <div key={job.id} className="p-4 space-y-3">
                              <div className="flex items-start justify-between gap-3">
                                <div className="min-w-0">
                                  <div className="text-[15px] font-semibold text-[#1C1C1E] break-all">
                                    {job.fileName}
                                  </div>
                                  <div className="text-xs text-[#6E6E73] mt-0.5">
                                    {formatFileSize(job.fileSize)} • {job.copies}{' '}
                                    {job.copies === 1 ? 'copy' : 'copies'} •{' '}
                                    {job.colorMode === 'color' ? 'Colour' : 'B&W'} •{' '}
                                    {job.sides === 'double' ? 'Double side' : 'Single side'} •{' '}
                                    {formatIstTime(job.createdAt)}
                                  </div>
                                  {job.note && (
                                    <div className="mt-1.5 text-xs text-[#1C1C1E] bg-[#F2F2F7] px-3 py-1.5 rounded-[10px]">
                                      Note: {job.note}
                                    </div>
                                  )}
                                </div>

                                <span
                                  className={`px-2.5 py-1 rounded-[8px] text-[11px] font-semibold shrink-0 ${getStatusBadgeStyle(
                                    job.status
                                  )}`}
                                >
                                  {getStatusLabel(job.status)}
                                </span>
                              </div>

                              {/* Touch-friendly Actions */}
                              <div className="flex flex-wrap items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => handleOpenOrDownloadJob(job, 'open')}
                                  className="min-h-[44px] px-3.5 rounded-[12px] bg-[#007AFF] text-white text-xs font-semibold inline-flex items-center gap-1.5"
                                >
                                  <ExternalLink size={14} />
                                  Open
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleOpenOrDownloadJob(job, 'download')}
                                  className="min-h-[44px] px-3.5 rounded-[12px] bg-[#F2F2F7] border border-[#E5E5EA] text-[#1C1C1E] text-xs font-semibold inline-flex items-center gap-1.5"
                                >
                                  <Download size={14} />
                                  Download
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleUpdateStatus(
                                      job.id,
                                      job.status === 'printing' ? 'printed' : 'printing'
                                    )
                                  }
                                  className="min-h-[44px] px-3.5 rounded-[12px] bg-[#F2F2F7] border border-[#E5E5EA] text-[#1C1C1E] text-xs font-semibold"
                                >
                                  {job.status === 'printing' ? 'Mark Printed' : 'Printing'}
                                </button>
                                {job.status !== 'printed' && (
                                  <button
                                    type="button"
                                    onClick={() => handleUpdateStatus(job.id, 'printed')}
                                    className="min-h-[44px] px-3.5 rounded-[12px] bg-[#F2F2F7] border border-[#E5E5EA] text-[#1C1C1E] text-xs font-semibold"
                                  >
                                    Printed
                                  </button>
                                )}

                                {!isConfirmingDelete ? (
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteJobId(job.id)}
                                    className="min-h-[44px] px-3 rounded-[12px] text-[#FF3B30] hover:bg-[#F2F2F7] text-xs font-semibold inline-flex items-center gap-1 ml-auto"
                                  >
                                    <Trash2 size={14} />
                                    Delete
                                  </button>
                                ) : (
                                  <div className="flex items-center gap-1.5 ml-auto">
                                    <button
                                      type="button"
                                      onClick={() => handleDeleteJob(job.id)}
                                      className="min-h-[44px] px-3 rounded-[12px] bg-[#FF3B30] text-white text-xs font-semibold"
                                    >
                                      Confirm Delete
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDeleteJobId(null)}
                                      className="min-h-[44px] px-3 rounded-[12px] bg-[#F2F2F7] text-[#1C1C1E] text-xs font-semibold"
                                    >
                                      Cancel
                                    </button>
                                  </div>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      {/* Expandable History Section */}
                      {historyState?.open && (
                        <div className="border-t border-[#E5E5EA] bg-[#F2F2F7]/60 p-4 space-y-3">
                          <div className="flex items-center justify-between text-xs font-semibold text-[#6E6E73]">
                            <span>Past Print Files</span>
                            <span>{historyState.totalCount} total</span>
                          </div>
                          {historyState.loading ? (
                            <p className="text-xs text-[#6E6E73]">Loading history...</p>
                          ) : historyState.totalCount === 0 ? (
                            <p className="text-xs text-[#6E6E73]">No earlier files for this customer.</p>
                          ) : (
                            <div className="space-y-3">
                              {([
                                { title: 'Yesterday', items: historyState.grouped?.yesterday || [] },
                                { title: 'Last 7 Days', items: historyState.grouped?.last7Days || [] },
                                { title: 'Previous Months', items: historyState.grouped?.previousMonths || [] },
                              ] as const)
                                .filter((sec) => sec.items.length > 0)
                                .map((sec) => (
                                  <div key={sec.title} className="space-y-1.5">
                                    <div className="text-[11px] font-semibold uppercase text-[#6E6E73]">
                                      {sec.title}
                                    </div>
                                    <div className="bg-white rounded-[12px] border border-[#E5E5EA] divide-y divide-[#E5E5EA]">
                                      {sec.items.map((past) => (
                                        <div
                                          key={past.id}
                                          className="px-3 py-2.5 flex items-center justify-between gap-2 text-xs"
                                        >
                                          <div className="min-w-0">
                                            <div className="font-semibold text-[#1C1C1E] truncate">
                                              {past.fileName}
                                            </div>
                                            <div className="text-[#6E6E73]">
                                              {formatIstDate(past.createdAt)} • {past.copies}x •{' '}
                                              {formatFileSize(past.fileSize)}
                                            </div>
                                          </div>
                                          <div className="flex items-center gap-1.5 shrink-0">
                                            <button
                                              type="button"
                                              onClick={() => handleOpenOrDownloadJob(past, 'open')}
                                              className="min-h-[36px] px-2.5 rounded-[10px] bg-[#007AFF] text-white font-semibold"
                                            >
                                              Open
                                            </button>
                                            <button
                                              type="button"
                                              onClick={() => handleOpenOrDownloadJob(past, 'download')}
                                              className="min-h-[36px] px-2.5 rounded-[10px] bg-[#F2F2F7] text-[#1C1C1E] font-semibold"
                                            >
                                              Download
                                            </button>
                                          </div>
                                        </div>
                                      ))}
                                    </div>
                                  </div>
                                ))}
                            </div>
                          )}
                        </div>
                      )}
                    </GlassCard>
                  );
                })}
              </div>
            )}

            {/* Matching Older Files From Search */}
            {historyMatches.length > 0 && (
              <div className="space-y-2">
                <div className="px-1 text-xs font-semibold uppercase text-[#6E6E73]">
                  Matching Past Files
                </div>
                <GlassCard className="p-0 overflow-hidden divide-y divide-[#E5E5EA]">
                  {historyMatches.map((m) => (
                    <div
                      key={m.id}
                      className="p-3.5 flex items-center justify-between gap-3 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="font-semibold text-[#1C1C1E] truncate">{m.fileName}</div>
                        <div className="text-[#6E6E73]">
                          {m.customerTag} • {formatIstDate(m.createdAt)}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleOpenOrDownloadJob(m, 'open')}
                          className="min-h-[40px] px-3 rounded-[10px] bg-[#007AFF] text-white font-semibold"
                        >
                          Open
                        </button>
                        <button
                          type="button"
                          onClick={() => handleOpenOrDownloadJob(m, 'download')}
                          className="min-h-[40px] px-3 rounded-[10px] bg-[#F2F2F7] border border-[#E5E5EA] text-[#1C1C1E] font-semibold"
                        >
                          Download
                        </button>
                      </div>
                    </div>
                  ))}
                </GlassCard>
              </div>
            )}
          </div>
        )}

        {/* TAB 2: MY QR */}
        {activeTab === 'qr' && shop && (
          <div className="space-y-4">
            <GlassCard className="text-center space-y-4">
              <div>
                <h2 className="text-lg font-bold text-[#1C1C1E]">{shop.name}</h2>
                <p className="text-xs text-[#6E6E73] mt-0.5">
                  Print and place this QR code at your counter
                </p>
              </div>

              <div className="inline-flex p-3 bg-white rounded-[12px] border border-[#E5E5EA]">
                {qrDataUrl ? (
                  <img
                    src={qrDataUrl}
                    alt={`Counter QR for ${shop.name}`}
                    className="w-56 h-56 object-contain"
                  />
                ) : (
                  <div className="w-56 h-56 flex items-center justify-center text-xs text-[#6E6E73]">
                    Generating QR...
                  </div>
                )}
              </div>

              <div className="px-3 py-2.5 rounded-[12px] bg-[#F2F2F7] text-xs font-medium text-[#1C1C1E] break-all">
                {publicShopUrl}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <Button
                  variant="primary"
                  icon={copiedLink ? <Check size={16} /> : <Copy size={16} />}
                  onClick={handleCopyShopLink}
                >
                  {copiedLink ? 'Copied' : 'Copy Link'}
                </Button>
                <Button
                  variant="secondary"
                  icon={<Download size={16} />}
                  onClick={handleDownloadStandeePng}
                >
                  Save QR PNG
                </Button>
                <Button
                  variant="secondary"
                  icon={<ExternalLink size={16} />}
                  onClick={() => window.open(publicShopUrl, '_blank', 'noopener,noreferrer')}
                >
                  Preview Page
                </Button>
              </div>
            </GlassCard>

            <GlassCard className="space-y-4">
              <div className="flex items-center gap-2 text-base font-bold text-[#1C1C1E]">
                <Settings2 size={18} className="text-[#007AFF]" />
                Shop Name & Link
              </div>

              <form onSubmit={handleSaveShopSettings} className="space-y-3">
                <div>
                  <label className="block text-xs font-semibold text-[#6E6E73] mb-1">
                    Shop Name
                  </label>
                  <input
                    type="text"
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    required
                    className="w-full min-h-[44px] px-3.5 rounded-[12px] bg-[#F2F2F7] border border-[#E5E5EA] text-[15px] text-[#1C1C1E] focus:outline-none focus:border-[#007AFF]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#6E6E73] mb-1">
                    Counter Link Handle (/s/{editSlug || 'your-shop'})
                  </label>
                  <input
                    type="text"
                    value={editSlug}
                    onChange={(e) =>
                      setEditSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))
                    }
                    required
                    className="w-full min-h-[44px] px-3.5 rounded-[12px] bg-[#F2F2F7] border border-[#E5E5EA] text-[15px] text-[#1C1C1E] focus:outline-none focus:border-[#007AFF]"
                  />
                </div>

                <Button type="submit" disabled={savingShop}>
                  {savingShop ? 'Saving...' : 'Save Changes'}
                </Button>
              </form>
            </GlassCard>
          </div>
        )}

        {/* TAB 3: ACCOUNT */}
        {activeTab === 'account' && shop && (
          <div className="space-y-4">
            {/* Plan Summary */}
            <GlassCard className="space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="text-xs font-semibold uppercase text-[#6E6E73]">
                    Current Plan
                  </div>
                  <div className="text-lg font-bold text-[#1C1C1E] mt-0.5">
                    {shop.planCode === 'standard'
                      ? `Standard — ₹${shop.effectivePriceInr}/month`
                      : 'Free — ₹0'}
                  </div>
                  <div className="text-xs text-[#6E6E73] mt-1">
                    {shop.planCode === 'standard'
                      ? 'Unlimited files and file size'
                      : '20 files/day, 15 MB per file'}
                  </div>
                  {shop.planCode === 'standard' && shop.subscriptionExpiresAt && (
                    <div className="text-xs text-[#007AFF] font-medium mt-1">
                      Valid until {formatIstDate(shop.subscriptionExpiresAt)}
                    </div>
                  )}
                </div>

                <span
                  className={`px-2.5 py-1 rounded-[8px] text-xs font-semibold ${
                    shop.planCode === 'standard'
                      ? 'bg-[#007AFF] text-white'
                      : 'bg-[#F2F2F7] text-[#1C1C1E]'
                  }`}
                >
                  {shop.planCode === 'standard' ? 'Active' : `${shop.todayFileCount}/20 today`}
                </span>
              </div>

              <Button
                variant="primary"
                className="w-full"
                onClick={() => setShowCheckoutModal(true)}
              >
                {shop.planCode === 'standard'
                  ? `Renew Standard (₹${shop.effectivePriceInr}/month)`
                  : `Upgrade to Standard (₹${shop.effectivePriceInr}/month)`}
              </Button>
            </GlassCard>

            {/* Change 6-digit Owner PIN */}
            <GlassCard className="space-y-3">
              <div className="flex items-center gap-2 text-base font-bold text-[#1C1C1E]">
                <KeyRound size={18} className="text-[#007AFF]" />
                6-Digit Owner PIN
              </div>
              <form onSubmit={handleSavePin} className="space-y-2.5">
                {!requiresPinSetup && (
                  <input
                    type="password"
                    inputMode="numeric"
                    pattern="[0-9]{6}"
                    maxLength={6}
                    value={currentPinInput}
                    onChange={(e) =>
                      setCurrentPinInput(e.target.value.replace(/\D/g, '').slice(0, 6))
                    }
                    placeholder="Current 6-digit PIN"
                    required
                    className="w-full min-h-[44px] px-3.5 rounded-[12px] bg-[#F2F2F7] border border-[#E5E5EA] text-[15px] text-[#1C1C1E] focus:outline-none focus:border-[#007AFF]"
                  />
                )}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <input
                    type="password"
                    inputMode="numeric"
                    pattern="[0-9]{6}"
                    maxLength={6}
                    value={newPinInput}
                    onChange={(e) => setNewPinInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="New 6-digit PIN"
                    required
                    className="w-full min-h-[44px] px-3.5 rounded-[12px] bg-[#F2F2F7] border border-[#E5E5EA] text-[15px] text-[#1C1C1E] focus:outline-none focus:border-[#007AFF]"
                  />
                  <input
                    type="password"
                    inputMode="numeric"
                    pattern="[0-9]{6}"
                    maxLength={6}
                    value={confirmPinInput}
                    onChange={(e) =>
                      setConfirmPinInput(e.target.value.replace(/\D/g, '').slice(0, 6))
                    }
                    placeholder="Confirm new PIN"
                    required
                    className="w-full min-h-[44px] px-3.5 rounded-[12px] bg-[#F2F2F7] border border-[#E5E5EA] text-[15px] text-[#1C1C1E] focus:outline-none focus:border-[#007AFF]"
                  />
                </div>
                <Button type="submit" variant="secondary" disabled={savingPin}>
                  {savingPin ? 'Saving PIN...' : requiresPinSetup ? 'Set Owner PIN' : 'Change PIN'}
                </Button>
              </form>
            </GlassCard>

            {/* Trusted Devices */}
            <GlassCard className="p-0 overflow-hidden">
              <div className="px-4 py-3 border-b border-[#E5E5EA] flex items-center gap-2 text-base font-bold text-[#1C1C1E]">
                <Smartphone size={18} className="text-[#007AFF]" />
                Trusted Devices
              </div>

              {linkedDevices.length === 0 ? (
                <div className="p-4 text-xs text-[#6E6E73]">No trusted devices found.</div>
              ) : (
                <div className="divide-y divide-[#E5E5EA]">
                  {linkedDevices.map((dev) => {
                    const isConfirming = confirmRemoveDeviceId === dev.id;
                    return (
                      <div
                        key={dev.id}
                        className="px-4 py-3 flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <div className="text-sm font-semibold text-[#1C1C1E] flex items-center gap-2">
                            <span className="truncate">{dev.deviceName}</span>
                            {dev.isCurrentDevice && (
                              <span className="px-2 py-0.5 rounded-[8px] bg-[#007AFF]/10 text-[#007AFF] text-[11px] font-semibold shrink-0">
                                This device
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-[#6E6E73]">
                            {dev.platform} • {dev.isOnline ? 'Active now' : 'Offline'}
                          </div>
                        </div>

                        {!isConfirming ? (
                          <button
                            type="button"
                            onClick={() => setConfirmRemoveDeviceId(dev.id)}
                            className="min-h-[40px] px-3 rounded-[10px] text-xs font-semibold text-[#FF3B30] hover:bg-[#F2F2F7] shrink-0"
                          >
                            Remove
                          </button>
                        ) : (
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleRemoveDevice(dev.id)}
                              className="min-h-[40px] px-3 rounded-[10px] bg-[#FF3B30] text-white text-xs font-semibold"
                            >
                              Confirm
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmRemoveDeviceId(null)}
                              className="min-h-[40px] px-3 rounded-[10px] bg-[#F2F2F7] text-[#1C1C1E] text-xs font-semibold"
                            >
                              Cancel
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </GlassCard>

            {/* Billing History */}
            <GlassCard className="p-0 overflow-hidden">
              <div className="px-4 py-3 border-b border-[#E5E5EA] text-base font-bold text-[#1C1C1E]">
                Payment History
              </div>
              {payments.length === 0 ? (
                <div className="p-4 text-xs text-[#6E6E73]">No payments recorded yet.</div>
              ) : (
                <div className="divide-y divide-[#E5E5EA]">
                  {payments.map((p) => (
                    <div
                      key={p.id}
                      className="px-4 py-3 flex items-center justify-between gap-3 text-sm"
                    >
                      <div>
                        <div className="font-semibold text-[#1C1C1E]">
                          Standard Plan — ₹{p.payableAmountInr ?? p.amountInr}
                        </div>
                        <div className="text-xs text-[#6E6E73]">
                          {formatIstDate(p.createdAt)} • {p.status}
                        </div>
                      </div>
                      <span
                        className={`px-2.5 py-1 rounded-[8px] text-xs font-semibold ${
                          p.status === 'PAID'
                            ? 'bg-[#007AFF]/10 text-[#007AFF]'
                            : 'bg-[#F2F2F7] text-[#6E6E73]'
                        }`}
                      >
                        {p.status}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </GlassCard>

            {/* Sign Out */}
            <GlassCard className="flex items-center justify-between gap-3">
              <div>
                <div className="text-sm font-semibold text-[#1C1C1E]">
                  Owner @{currentUser?.username}
                </div>
                <div className="text-xs text-[#6E6E73]">
                  Signed in on this device
                </div>
              </div>
              <Button
                variant="danger"
                icon={<LogOut size={16} />}
                onClick={signOut}
              >
                Sign Out
              </Button>
            </GlassCard>
          </div>
        )}
      </main>

      {/* Mobile Bottom Tab Bar (Classic iOS Tab Bar, 3 tabs only) */}
      <nav
        aria-label="Shop Navigation"
        className="md:hidden fixed bottom-0 inset-x-0 bg-white border-t border-[#E5E5EA] z-30 flex items-center justify-around"
      >
        {([
          { id: 'today', label: 'Today', Icon: Printer },
          { id: 'qr', label: 'My QR', Icon: QrCode },
          { id: 'account', label: 'Account', Icon: UserCheck },
        ] as const).map(({ id, label, Icon }) => {
          const active = activeTab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setActiveTab(id)}
              className={`flex-1 min-h-[56px] flex flex-col items-center justify-center gap-0.5 text-[11px] font-semibold ${
                active ? 'text-[#007AFF]' : 'text-[#6E6E73]'
              }`}
            >
              <Icon size={20} />
              <span>{label}</span>
            </button>
          );
        })}
      </nav>

      {shop && (
        <ShopCheckoutModal
          isOpen={showCheckoutModal}
          onClose={() => setShowCheckoutModal(false)}
          shop={shop}
          onActivated={() => loadShopDashboard(debouncedQuery)}
        />
      )}
    </div>
  );
};
