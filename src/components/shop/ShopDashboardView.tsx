import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  Edit3,
  ExternalLink,
  EyeOff,
  FileText,
  History,
  Loader2,
  MoreVertical,
  Printer,
  QrCode,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { GlassCard } from '../common/GlassCard';
import { Button } from '../common/Button';
import { ShopCheckoutModal } from './ShopCheckoutModal';
import { useAuth } from '../../context/AuthContext';
import { useApp } from '../../context/AppContext';
import { apiService } from '../../services/apiService';
import { networkService } from '../../services/networkService';
import { qrService } from '../../services/qrService';
import { clipboardService } from '../../services/clipboardService';
import { audioService } from '../../services/audioService';
import { formatIstDate, formatIstTime, getIstDateKey } from '../../utils/istTime';
import { PrintJobRecord, PrintShopProfile, ShopPaymentRecord } from '../../types';

interface CustomerHistoryGroups {
  yesterday: PrintJobRecord[];
  last7Days: PrintJobRecord[];
  previousMonths: PrintJobRecord[];
}

interface CustomerGroupEntry {
  customerKey: string;
  customerTag: string;
  customerName: string;
  jobs: PrintJobRecord[];
  latestAt: number;
  isSearchMatchOnly?: boolean;
}

const formatFileSize = (bytes: number): string => {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

const getClearedStorageKey = (shopId: string) =>
  `flashlink_cleared_shop_${shopId}_${getIstDateKey()}`;

const loadClearedJobIds = (shopId: string): Set<string> => {
  try {
    const raw = localStorage.getItem(getClearedStorageKey(shopId));
    return raw ? new Set<string>(JSON.parse(raw)) : new Set<string>();
  } catch {
    return new Set<string>();
  }
};

export const ShopDashboardView: React.FC = () => {
  const { socket, currentUser } = useAuth();
  const { addToast } = useApp();

  const [shop, setShop] = useState<PrintShopProfile | null>(null);
  const [jobs, setJobs] = useState<PrintJobRecord[]>([]);
  const [searchHistoryMatches, setSearchHistoryMatches] = useState<PrintJobRecord[]>([]);
  const [payments, setPayments] = useState<ShopPaymentRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [appBaseUrl, setAppBaseUrl] = useState(() => networkService.getReachableAppUrl());
  const [filter, setFilter] = useState<'all' | 'pending' | 'printing' | 'printed'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [isCheckoutOpen, setCheckoutOpen] = useState(false);

  const [openMenuKey, setOpenMenuKey] = useState<string | null>(null);
  const [expandedHistory, setExpandedHistory] = useState<Record<string, CustomerHistoryGroups | null>>({});
  const [loadingHistoryKey, setLoadingHistoryKey] = useState<string | null>(null);
  const [clearedJobIds, setClearedJobIds] = useState<Set<string>>(new Set());

  const [isEditing, setIsEditing] = useState(false);
  const [editName, setEditName] = useState('');
  const [editSlug, setEditSlug] = useState('');
  const [savingShop, setSavingShop] = useState(false);

  const loadShopData = useCallback(async (q?: string) => {
    try {
      const qs = q && q.trim().length >= 2 ? `?q=${encodeURIComponent(q.trim())}` : '';
      let data: {
        shop: PrintShopProfile;
        jobs: PrintJobRecord[];
        searchHistoryMatches?: PrintJobRecord[];
        payments: ShopPaymentRecord[];
      };
      try {
        data = await apiService.get(`/shop/me${qs}`);
      } catch {
        await apiService.post('/shop/setup', {});
        data = await apiService.get(`/shop/me${qs}`);
      }
      setShop(data.shop);
      setJobs(data.jobs || []);
      setSearchHistoryMatches(data.searchHistoryMatches || []);
      setPayments(data.payments || []);
      setClearedJobIds(loadClearedJobIds(data.shop.id));
      setEditName(data.shop.name);
      setEditSlug(data.shop.slug);
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Could not load Print Shop',
        description: err?.message || 'Please try again.',
      });
    } finally {
      setLoading(false);
    }
  }, [addToast]);

  useEffect(() => {
    loadShopData();
  }, [loadShopData]);

  // Fast server-assisted history lookup when searching by returning customer tag/4 digits/filename
  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (trimmed.length < 2) {
      setSearchHistoryMatches([]);
      return;
    }
    const timer = window.setTimeout(() => {
      loadShopData(trimmed);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [searchQuery, loadShopData]);

  useEffect(() => {
    const unsub = networkService.subscribe(() => {
      setAppBaseUrl(networkService.getReachableAppUrl());
    });
    networkService.fetchNetworkInfo().then(() => {
      setAppBaseUrl(networkService.getReachableAppUrl());
    });
    return unsub;
  }, []);

  const shopPublicUrl = shop
    ? `${(appBaseUrl || window.location.origin).replace(/\/+$/, '')}/s/${shop.slug}`
    : '';

  useEffect(() => {
    if (!shopPublicUrl) return;
    let active = true;
    qrService.generateQRCodeDataUrl(shopPublicUrl).then((url) => {
      if (active) setQrDataUrl(url);
    });
    return () => {
      active = false;
    };
  }, [shopPublicUrl]);

  useEffect(() => {
    if (!socket || !shop) return;

    const handleJobCreated = (job: PrintJobRecord) => {
      if (job.shopId !== shop.id) return;
      setJobs((prev) => [job, ...prev.filter((j) => j.id !== job.id)]);
      setShop((prev) =>
        prev ? { ...prev, todayFileCount: prev.todayFileCount + 1 } : prev
      );
      audioService.playReceive();
      addToast({
        type: 'message',
        title: `New Print Job • ${job.customerTag || job.customerName}`,
        description: `${job.fileName} (${job.copies}x ${job.colorMode === 'color' ? 'Color' : 'B&W'})`,
      });
    };

    const handleJobUpdated = (updated: PrintJobRecord) => {
      if (updated.shopId !== shop.id) return;
      setJobs((prev) => prev.map((j) => (j.id === updated.id ? updated : j)));
    };

    const handleItemDeleted = (payload: { itemType?: string; id?: string; shopId?: string }) => {
      if (!payload?.id) return;
      if (payload.itemType && payload.itemType !== 'print_job') return;
      const deletedId = payload.id;
      setJobs((prev) => prev.filter((j) => j.id !== deletedId));
      setSearchHistoryMatches((prev) => prev.filter((j) => j.id !== deletedId));
      setExpandedHistory((prev) => {
        const next: Record<string, CustomerHistoryGroups | null> = {};
        for (const [k, groups] of Object.entries(prev)) {
          if (!groups) {
            next[k] = null;
          } else {
            next[k] = {
              yesterday: groups.yesterday.filter((j) => j.id !== deletedId),
              last7Days: groups.last7Days.filter((j) => j.id !== deletedId),
              previousMonths: groups.previousMonths.filter((j) => j.id !== deletedId),
            };
          }
        }
        return next;
      });
    };

    const handleSubscriptionUpdated = (payload: { shopId: string; amountInr?: number }) => {
      if (payload.shopId !== shop.id) return;
      loadShopData(searchQuery);
    };

    socket.on('shop-job-created', handleJobCreated);
    socket.on('shop-job-updated', handleJobUpdated);
    socket.on('item:deleted', handleItemDeleted);
    socket.on('subscription:activated', handleSubscriptionUpdated);
    socket.on('subscription-updated', handleSubscriptionUpdated);
    return () => {
      socket.off('shop-job-created', handleJobCreated);
      socket.off('shop-job-updated', handleJobUpdated);
      socket.off('item:deleted', handleItemDeleted);
      socket.off('subscription:activated', handleSubscriptionUpdated);
      socket.off('subscription-updated', handleSubscriptionUpdated);
    };
  }, [socket, shop, addToast, loadShopData, searchQuery]);

  // Group Today's (IST) jobs by customer entry, newest drop always first
  const customerEntries = useMemo<CustomerGroupEntry[]>(() => {
    const q = searchQuery.trim().toLowerCase();
    const map = new Map<string, CustomerGroupEntry>();

    const matchesStatusAndQuery = (job: PrintJobRecord) => {
      if (filter !== 'all' && job.status !== filter) return false;
      if (!q) return true;
      const tag = (job.customerTag || '').toLowerCase();
      const name = (job.customerName || '').toLowerCase();
      const fname = (job.fileName || '').toLowerCase();
      return tag.includes(q) || name.includes(q) || fname.includes(q);
    };

    for (const job of jobs) {
      if (!q && clearedJobIds.has(job.id)) continue;
      if (!matchesStatusAndQuery(job)) continue;

      const key = job.customerTag || job.customerUserId;
      const existing = map.get(key);
      if (!existing) {
        map.set(key, {
          customerKey: key,
          customerTag: job.customerTag || job.customerName,
          customerName: job.customerName,
          jobs: [job],
          latestAt: job.createdAt,
        });
      } else {
        existing.jobs.push(job);
        if (job.createdAt > existing.latestAt) existing.latestAt = job.createdAt;
      }
    }

    // When user types a search query, include matching returning history entries if not already present today
    if (q.length >= 2) {
      for (const hJob of searchHistoryMatches) {
        if (!matchesStatusAndQuery(hJob)) continue;
        const key = hJob.customerTag || hJob.customerUserId;
        const existing = map.get(key);
        if (!existing) {
          map.set(key, {
            customerKey: key,
            customerTag: hJob.customerTag || hJob.customerName,
            customerName: hJob.customerName,
            jobs: [hJob],
            latestAt: hJob.createdAt,
            isSearchMatchOnly: true,
          });
        } else if (!existing.jobs.some((j) => j.id === hJob.id)) {
          existing.jobs.push(hJob);
        }
      }
    }

    return Array.from(map.values())
      .map((entry) => ({
        ...entry,
        jobs: entry.jobs.sort((a, b) => b.createdAt - a.createdAt),
      }))
      .sort((a, b) => b.latestAt - a.latestAt);
  }, [jobs, searchHistoryMatches, filter, searchQuery, clearedJobIds]);

  const handleCopyShopUrl = async () => {
    if (!shopPublicUrl) return;
    const ok = await clipboardService.copyToClipboard(shopPublicUrl);
    addToast({
      type: ok ? 'success' : 'error',
      title: ok ? 'Shop Link Copied' : 'Copy Failed',
      description: ok ? shopPublicUrl : 'Please copy the URL manually.',
    });
  };

  const handleDownloadQr = () => {
    if (!qrDataUrl || !shop) return;
    const a = document.createElement('a');
    a.href = qrDataUrl;
    a.download = `${shop.slug}-counter-qr.png`;
    a.click();
  };

  const handleSaveShopDetails = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!shop) return;
    setSavingShop(true);
    try {
      const res = await apiService.patch<{ success: boolean; shop: PrintShopProfile }>('/shop/me', {
        name: editName.trim(),
        slug: editSlug.trim(),
      });
      setShop(res.shop);
      setEditName(res.shop.name);
      setEditSlug(res.shop.slug);
      setIsEditing(false);
      addToast({ type: 'success', title: 'Shop Details Updated' });
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Update Failed',
        description: err?.message || 'Could not save shop details.',
      });
    } finally {
      setSavingShop(false);
    }
  };

  const handleUpdateJobStatus = async (
    jobId: string,
    status: 'pending' | 'printing' | 'printed'
  ) => {
    try {
      const res = await apiService.post<{ success: boolean; job: PrintJobRecord }>(
        `/shop/jobs/${jobId}/status`,
        { status }
      );
      setJobs((prev) => prev.map((j) => (j.id === jobId ? res.job : j)));
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Status Update Failed',
        description: err?.message || 'Could not update job status.',
      });
    }
  };

  const handleDeleteJobForEveryone = async (jobId: string) => {
    try {
      await apiService.delete(`/shop/jobs/${encodeURIComponent(jobId)}`);
      setJobs((prev) => prev.filter((j) => j.id !== jobId));
      setSearchHistoryMatches((prev) => prev.filter((j) => j.id !== jobId));
      addToast({
        type: 'info',
        title: 'Deleted for Everyone',
        description: 'File removed from all devices and server storage.',
      });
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
    if (expandedHistory[customerKey]) {
      setExpandedHistory((prev) => ({ ...prev, [customerKey]: null }));
      return;
    }

    setLoadingHistoryKey(customerKey);
    try {
      const res = await apiService.get<{
        customerKey: string;
        totalCount: number;
        grouped: CustomerHistoryGroups;
      }>(`/shop/customers/${encodeURIComponent(customerKey)}/history`);

      setExpandedHistory((prev) => ({ ...prev, [customerKey]: res.grouped }));
      if (res.totalCount === 0) {
        addToast({
          type: 'info',
          title: 'No Past History',
          description: `No non-Ghost past files stored for ${customerKey}.`,
        });
      }
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'History Load Failed',
        description: err?.message || 'Could not fetch history.',
      });
    } finally {
      setLoadingHistoryKey(null);
    }
  };

  const handleDeleteCustomerForEveryone = async (customerKey: string) => {
    setOpenMenuKey(null);
    try {
      await apiService.post(`/shop/customers/${encodeURIComponent(customerKey)}/delete`, {
        scope: 'all',
      });
      setJobs((prev) =>
        prev.filter((j) => (j.customerTag || j.customerUserId) !== customerKey)
      );
      setExpandedHistory((prev) => ({ ...prev, [customerKey]: null }));
      addToast({
        type: 'info',
        title: `Deleted ${customerKey} for Everyone`,
        description: 'All files removed from server disk and customer phones.',
      });
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Delete Failed',
        description: err?.message || 'Try again.',
      });
    }
  };

  const handleClearCustomerView = (entry: CustomerGroupEntry) => {
    setOpenMenuKey(null);
    if (!shop) return;
    const next = new Set(clearedJobIds);
    entry.jobs.forEach((j) => next.add(j.id));
    setClearedJobIds(next);
    try {
      localStorage.setItem(getClearedStorageKey(shop.id), JSON.stringify(Array.from(next)));
    } catch {}
    addToast({
      type: 'info',
      title: `Cleared ${entry.customerTag} from Today's View`,
      description: 'Non-Ghost files remain searchable if the customer returns.',
    });
  };

  const handleClearPrinted = async () => {
    try {
      await apiService.post('/shop/jobs/clear-printed', {});
      setJobs((prev) => prev.filter((j) => j.status !== 'printed'));
      addToast({ type: 'info', title: 'Cleared printed jobs & cleaned storage' });
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Clear Failed',
        description: err?.message || 'Try again.',
      });
    }
  };

  const renderJobRow = (job: PrintJobRecord, showDate = false) => {
    const fileHref = apiService.resolveFileUrl(job.fileUrl);
    return (
      <div
        key={job.id}
        className="rounded-2xl bg-black/35 border border-white/10 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
      >
        <div className="space-y-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-white truncate max-w-xs">
              {job.fileName}
            </span>
            {job.isGhost && (
              <span className="px-1.5 py-0.5 rounded bg-purple-500/20 text-purple-300 text-[9px] font-mono inline-flex items-center gap-1">
                <EyeOff size={9} /> Ghost
              </span>
            )}
            <span
              className={`px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase ${
                job.status === 'printed'
                  ? 'bg-emerald-500/15 text-emerald-300'
                  : job.status === 'printing'
                    ? 'bg-amber-500/15 text-amber-300'
                    : 'bg-white/10 text-slate-300'
              }`}
            >
              {job.status}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
            <span className="flex items-center gap-1">
              <Clock size={11} />
              {showDate ? `${formatIstDate(job.createdAt)} • ` : ''}
              {formatIstTime(job.createdAt)} IST
            </span>
            <span>•</span>
            <span>
              {job.copies} {job.copies === 1 ? 'Copy' : 'Copies'}
            </span>
            <span>•</span>
            <span>{job.colorMode === 'color' ? 'Color' : 'B&W'}</span>
            <span>•</span>
            <span>{job.sides === 'double' ? '2-Side' : '1-Side'}</span>
            <span>•</span>
            <span>{formatFileSize(job.fileSize)}</span>
          </div>

          {job.note && (
            <p className="text-[11px] text-amber-200/90 bg-amber-500/10 border border-amber-500/20 rounded-lg px-2 py-1 mt-1 inline-block">
              Note: {job.note}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={async () => {
              try {
                const url = await apiService.getAuthorizedDownloadUrl(job.fileUrl, true);
                window.open(url, '_blank', 'noopener,noreferrer');
              } catch (err: any) {
                addToast({ type: 'error', title: 'Open Failed', description: err?.message });
              }
            }}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-white/10 hover:bg-white/15 text-[11px] font-medium text-white transition-colors"
          >
            <ExternalLink size={12} />
            Open
          </button>
          <button
            type="button"
            onClick={async () => {
              try {
                const url = await apiService.getAuthorizedDownloadUrl(job.fileUrl, false);
                const a = document.createElement('a');
                a.href = url;
                a.download = job.fileName;
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
              } catch (err: any) {
                addToast({ type: 'error', title: 'Download Failed', description: err?.message });
              }
            }}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-white/10 hover:bg-white/15 text-[11px] font-medium text-white transition-colors"
          >
            <Download size={12} />
            Download
          </button>
          {job.status !== 'printing' && job.status !== 'printed' && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => handleUpdateJobStatus(job.id, 'printing')}
            >
              Printing
            </Button>
          )}
          {job.status !== 'printed' && (
            <Button
              size="sm"
              variant="primary"
              icon={<CheckCircle2 size={12} />}
              onClick={() => handleUpdateJobStatus(job.id, 'printed')}
            >
              Printed
            </Button>
          )}
          <button
            type="button"
            onClick={() => handleDeleteJobForEveryone(job.id)}
            className="p-1.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/30 text-rose-300 transition-colors"
            title="Delete for Everyone (anytime)"
          >
            <Trash2 size={13} />
          </button>
        </div>
      </div>
    );
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64 text-slate-400 gap-2">
        <Loader2 size={20} className="animate-spin text-[#FF7A00]" />
        Loading Print Shop counter...
      </div>
    );
  }

  if (!shop) {
    return (
      <div className="text-center py-12 text-slate-400 space-y-3">
        <p>Could not initialize Print Shop for @{currentUser?.username}.</p>
        <Button onClick={() => loadShopData()} icon={<RefreshCw size={15} />}>
          Retry
        </Button>
      </div>
    );
  }

  const pendingCount = jobs.filter((j) => j.status === 'pending' && !clearedJobIds.has(j.id)).length;
  const printingCount = jobs.filter((j) => j.status === 'printing' && !clearedJobIds.has(j.id)).length;
  const printedCount = jobs.filter((j) => j.status === 'printed' && !clearedJobIds.has(j.id)).length;
  const activeTodayCount = jobs.filter((j) => !clearedJobIds.has(j.id)).length;
  const isStandardActive = shop.planCode === 'standard' && shop.subscriptionStatus === 'active';

  return (
    <div className="space-y-6 pb-8 max-w-6xl mx-auto">
      {/* Header + Plan Bar */}
      <GlassCard glow className="p-5 sm:p-6">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <div className="w-9 h-9 rounded-2xl bg-[#FF7A00]/20 border border-[#FF7A00]/30 flex items-center justify-center text-[#FF7A00]">
                <Printer size={18} />
              </div>
              <h2 className="text-xl font-bold text-white tracking-tight">{shop.name}</h2>
              <span
                className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${
                  isStandardActive
                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                    : 'bg-slate-500/20 text-slate-300 border-white/10'
                }`}
              >
                {isStandardActive
                  ? `STANDARD ₹${shop.effectivePriceInr}/mo`
                  : 'FREE STARTER ₹0/mo'}
              </span>
              <button
                type="button"
                onClick={() => setIsEditing((v) => !v)}
                className="p-1.5 rounded-xl text-slate-400 hover:text-white hover:bg-white/10 transition-colors"
                title="Edit shop name or link"
              >
                <Edit3 size={14} />
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-xs text-slate-400">
              <span>
                Today (IST):{' '}
                <strong className="text-white">
                  {shop.todayFileCount} /{' '}
                  {shop.dailyFileLimit >= 9999 || shop.dailyFileLimit < 0
                    ? 'Unlimited'
                    : shop.dailyFileLimit}
                </strong>{' '}
                files
              </span>
              <span>•</span>
              <span>
                Max size:{' '}
                <strong className="text-white">
                  {shop.maxFileMb < 0 ? 'Unlimited (Direct P2P)' : `${shop.maxFileMb} MB`}
                </strong>
              </span>
              {isStandardActive && shop.subscriptionExpiresAt && (
                <>
                  <span>•</span>
                  <span>
                    Valid until:{' '}
                    <strong className="text-emerald-300">
                      {formatIstDate(shop.subscriptionExpiresAt)}
                    </strong>
                  </span>
                </>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => loadShopData(searchQuery)}
              icon={<RefreshCw size={14} />}
            >
              Refresh
            </Button>
            <Button
              variant="primary"
              size="md"
              onClick={() => setCheckoutOpen(true)}
              icon={<Sparkles size={15} />}
            >
              {isStandardActive
                ? `Renew Standard ₹${shop.effectivePriceInr}/mo`
                : `Upgrade Standard ₹${shop.effectivePriceInr}/mo`}
            </Button>
          </div>
        </div>

        {isEditing && (
          <form
            onSubmit={handleSaveShopDetails}
            className="mt-4 pt-4 border-t border-white/10 grid grid-cols-1 sm:grid-cols-3 gap-3 items-end"
          >
            <div>
              <label className="text-[11px] text-slate-400 block mb-1">Shop Display Name</label>
              <input
                type="text"
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                required
                minLength={2}
                maxLength={50}
                className="w-full px-3 py-2 rounded-xl bg-black/30 border border-white/10 text-sm text-white focus:outline-none focus:border-[#FF7A00]/60"
              />
            </div>
            <div>
              <label className="text-[11px] text-slate-400 block mb-1">Custom URL Slug (/s/...)</label>
              <input
                type="text"
                value={editSlug}
                onChange={(e) => setEditSlug(e.target.value.toLowerCase())}
                required
                minLength={3}
                maxLength={40}
                className="w-full px-3 py-2 rounded-xl bg-black/30 border border-white/10 text-sm text-white font-mono focus:outline-none focus:border-[#FF7A00]/60"
              />
            </div>
            <div className="flex gap-2">
              <Button type="submit" size="sm" disabled={savingShop} icon={<Check size={14} />}>
                {savingShop ? 'Saving...' : 'Save'}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setIsEditing(false)}
                icon={<X size={14} />}
              >
                Cancel
              </Button>
            </div>
          </form>
        )}
      </GlassCard>

      {/* Main Split: Permanent Counter QR + Today-First Customer Print Queue */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left: Permanent Counter QR */}
        <div className="lg:col-span-4 space-y-5">
          <GlassCard className="p-5 text-center space-y-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                <QrCode size={14} className="text-[#FF7A00]" />
                Counter Standee QR
              </span>
              <span className="text-[11px] text-emerald-400 font-medium">Permanent Link</span>
            </div>

            <div className="mx-auto w-52 h-52 rounded-2xl bg-[#0A0B0E] border border-white/10 p-3 flex items-center justify-center">
              {qrDataUrl ? (
                <img
                  src={qrDataUrl}
                  alt="Print Shop QR Code"
                  className="w-full h-full object-contain rounded-xl"
                />
              ) : (
                <Loader2 size={24} className="animate-spin text-slate-500" />
              )}
            </div>

            <div className="rounded-xl bg-black/30 border border-white/10 px-3 py-2 text-xs text-slate-300 font-mono truncate">
              {shopPublicUrl}
            </div>

            <div className="grid grid-cols-2 gap-2">
              <Button variant="secondary" size="sm" onClick={handleCopyShopUrl} icon={<Copy size={14} />}>
                Copy Link
              </Button>
              <Button variant="secondary" size="sm" onClick={handleDownloadQr} icon={<Download size={14} />}>
                Save QR PNG
              </Button>
            </div>

            <a
              href={shopPublicUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center justify-center gap-1.5 text-xs text-[#FF7A00] hover:underline pt-1"
            >
              Preview customer page
              <ExternalLink size={12} />
            </a>
          </GlassCard>

          {payments.length > 0 && (
            <GlassCard className="p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  Recent Billing
                </h3>
                <span className="text-[11px] text-slate-500">Auto-Webhook</span>
              </div>
              <div className="space-y-2">
                {payments.slice(0, 5).map((p) => (
                  <div
                    key={p.id}
                    className="flex items-center justify-between text-xs rounded-xl bg-black/25 border border-white/5 px-3 py-2"
                  >
                    <div>
                      <div className="font-semibold text-white">
                        ₹{p.payableAmountInr ?? p.amountInr}
                        {p.sourceApp ? (
                          <span className="ml-1.5 text-[10px] font-normal text-slate-400 uppercase">
                            ({p.sourceApp})
                          </span>
                        ) : null}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        {formatIstDate(p.paidAt || p.createdAt)}
                      </div>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                        p.status === 'PAID'
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : 'bg-amber-500/15 text-amber-300'
                      }`}
                    >
                      {p.status}
                    </span>
                  </div>
                ))}
              </div>
            </GlassCard>
          )}
        </div>

        {/* Right: Today-First Queue (IST Asia/Kolkata) + Search + ⋮ History Menu */}
        <div className="lg:col-span-8">
          <GlassCard className="p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-white flex items-center gap-2">
                  Today’s Print Inbox
                  <span className="px-2 py-0.5 rounded-full bg-white/10 text-[10px] font-mono text-slate-300">
                    IST • Newest First
                  </span>
                </h3>
                <p className="text-xs text-slate-400">
                  Shows today’s drops by default. Tap ⋮ on any customer to view past history or clear view.
                </p>
              </div>
              {printedCount > 0 && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={handleClearPrinted}
                  icon={<Trash2 size={14} />}
                >
                  Clear Printed ({printedCount})
                </Button>
              )}
            </div>

            {/* Fast Search Bar (customer_tag, name, 4-digit ID, filename) */}
            <div className="relative">
              <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search customer tag (Ravi-4821), name, 4821, or filename..."
                className="w-full pl-9 pr-9 py-2.5 rounded-2xl bg-black/35 border border-white/10 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-[#FF7A00]/60"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                  title="Clear search"
                >
                  <XCircle size={15} />
                </button>
              )}
            </div>

            {/* Status Filter Pills */}
            <div className="flex flex-wrap gap-2">
              {(
                [
                  { id: 'all', label: `All Today (${activeTodayCount})` },
                  { id: 'pending', label: `Pending (${pendingCount})` },
                  { id: 'printing', label: `Printing (${printingCount})` },
                  { id: 'printed', label: `Printed (${printedCount})` },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilter(tab.id)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-medium transition-colors ${
                    filter === tab.id
                      ? 'bg-[#FF7A00] text-white'
                      : 'bg-white/5 text-slate-300 hover:bg-white/10'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {customerEntries.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-white/10 py-14 px-6 text-center space-y-2">
                <FileText size={28} className="mx-auto text-slate-500" />
                <p className="text-sm font-medium text-slate-300">
                  {searchQuery ? 'No matching customer or file found' : 'No print drops today (IST)'}
                </p>
                <p className="text-xs text-slate-500">
                  {searchQuery
                    ? 'Try searching a 4-digit ID (e.g. 4821), customer name, or file name.'
                    : 'Place your Counter QR at your desk so walk-in customers can upload immediately.'}
                </p>
              </div>
            ) : (
              <div className="space-y-3.5">
                {customerEntries.map((entry) => {
                  const historyGroups = expandedHistory[entry.customerKey];
                  const isMenuOpen = openMenuKey === entry.customerKey;
                  const isLoadingHist = loadingHistoryKey === entry.customerKey;

                  return (
                    <div
                      key={entry.customerKey}
                      className="rounded-2xl bg-black/25 border border-white/10 p-4 space-y-3 relative"
                    >
                      {/* Customer Entry Header + Compact ⋮ Menu */}
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2 min-w-0">
                          <span className="px-2.5 py-1 rounded-xl bg-[#FF7A00]/15 border border-[#FF7A00]/30 text-[#FF7A00] text-xs font-bold font-mono">
                            {entry.customerTag}
                          </span>
                          <span className="text-[11px] text-slate-400">
                            {entry.jobs.length} {entry.jobs.length === 1 ? 'file' : 'files'} • Latest{' '}
                            {formatIstTime(entry.latestAt)}
                          </span>
                          {entry.isSearchMatchOnly && (
                            <span className="px-2 py-0.5 rounded-full bg-white/10 text-[10px] text-slate-300">
                              Past Match
                            </span>
                          )}
                        </div>

                        <div className="relative shrink-0">
                          <button
                            type="button"
                            aria-label={`Customer actions for ${entry.customerTag}`}
                            onClick={() =>
                              setOpenMenuKey((prev) =>
                                prev === entry.customerKey ? null : entry.customerKey
                              )
                            }
                            className="p-1.5 rounded-xl bg-white/5 hover:bg-white/15 text-slate-300 hover:text-white transition-colors"
                          >
                            {isLoadingHist ? (
                              <Loader2 size={16} className="animate-spin text-[#FF7A00]" />
                            ) : (
                              <MoreVertical size={16} />
                            )}
                          </button>

                          {isMenuOpen && (
                            <div className="absolute right-0 mt-1.5 w-48 rounded-2xl bg-[#161922] border border-white/15 shadow-2xl py-1.5 z-30">
                              <button
                                type="button"
                                onClick={() => handleToggleHistory(entry.customerKey)}
                                className="w-full px-3.5 py-2 text-left text-xs text-slate-200 hover:bg-white/10 flex items-center gap-2"
                              >
                                <History size={13} className="text-[#FF7A00]" />
                                {historyGroups ? 'Hide History' : 'Show History'}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleClearCustomerView(entry)}
                                className="w-full px-3.5 py-2 text-left text-xs text-slate-200 hover:bg-white/10 flex items-center gap-2"
                              >
                                <X size={13} className="text-slate-400" />
                                Clear Customer View
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteCustomerForEveryone(entry.customerKey)}
                                className="w-full px-3.5 py-2 text-left text-xs text-rose-300 hover:bg-rose-500/15 flex items-center gap-2"
                              >
                                <Trash2 size={13} />
                                Delete for Everyone
                              </button>
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Customer's Jobs */}
                      <div className="space-y-2">
                        {entry.jobs.map((job) => renderJobRow(job, Boolean(entry.isSearchMatchOnly)))}
                      </div>

                      {/* Inline Past History Accordion (Yesterday, Last 7 Days, Previous Months — excludes Ghost Mode) */}
                      {historyGroups && (
                        <div className="pt-3 border-t border-white/10 space-y-3">
                          <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                            <span className="flex items-center gap-1.5">
                              <History size={12} className="text-[#FF7A00]" />
                              Past Non-Ghost History (IST)
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedHistory((prev) => ({
                                  ...prev,
                                  [entry.customerKey]: null,
                                }))
                              }
                              className="text-slate-400 hover:text-white"
                            >
                              Close
                            </button>
                          </div>

                          {[
                            { label: 'Yesterday', items: historyGroups.yesterday },
                            { label: 'Last 7 Days', items: historyGroups.last7Days },
                            { label: 'Previous Months', items: historyGroups.previousMonths },
                          ]
                            .filter((section) => section.items.length > 0)
                            .map((section) => (
                              <div key={section.label} className="space-y-1.5">
                                <div className="text-[11px] font-semibold text-[#FF7A00]/90">
                                  {section.label} ({section.items.length})
                                </div>
                                <div className="space-y-2">
                                  {section.items.map((hJob) => renderJobRow(hJob, true))}
                                </div>
                              </div>
                            ))}

                          {historyGroups.yesterday.length === 0 &&
                            historyGroups.last7Days.length === 0 &&
                            historyGroups.previousMonths.length === 0 && (
                              <p className="text-xs text-slate-500">
                                No previous non-Ghost files saved for {entry.customerTag}.
                              </p>
                            )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </GlassCard>
        </div>
      </div>

      <ShopCheckoutModal
        isOpen={isCheckoutOpen}
        onClose={() => setCheckoutOpen(false)}
        shop={shop}
        onActivated={() => loadShopData(searchQuery)}
      />
    </div>
  );
};
