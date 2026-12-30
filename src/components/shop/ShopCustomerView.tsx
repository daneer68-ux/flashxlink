import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCircle2,
  Clock,
  Edit3,
  EyeOff,
  FileUp,
  Loader2,
  Minus,
  Plus,
  Printer,
  Send,
  ShieldCheck,
  Trash2,
  UserCheck,
  X,
} from 'lucide-react';
import { Button } from '../common/Button';
import { useAuth } from '../../context/AuthContext';
import { useApp } from '../../context/AppContext';
import { apiService } from '../../services/apiService';
import {
  getOrCreateCustomerIdentity,
  updateCustomerIdentityName,
  CustomerIdentity,
} from '../../utils/customerIdentity';
import { formatIstTime } from '../../utils/istTime';
import { PrintJobRecord, PublicShopInfo } from '../../types';

interface ShopCustomerViewProps {
  slug: string;
}

const formatFileSize = (bytes: number): string => {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

export const ShopCustomerView: React.FC<ShopCustomerViewProps> = ({ slug }) => {
  const { currentUser, loading: authLoading, autoAssignGuest, socket } = useAuth();
  const { addToast } = useApp();

  const [identity, setIdentity] = useState<CustomerIdentity>(() => getOrCreateCustomerIdentity());
  const [isEditingName, setIsEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState(() =>
    getOrCreateCustomerIdentity().name === 'Guest' ? '' : getOrCreateCustomerIdentity().name
  );

  const [shopInfo, setShopInfo] = useState<PublicShopInfo | null>(null);
  const [myJobs, setMyJobs] = useState<PrintJobRecord[]>([]);
  const [loadingShop, setLoadingShop] = useState(true);
  const [shopError, setShopError] = useState<string | null>(null);

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [copies, setCopies] = useState(1);
  const [colorMode, setColorMode] = useState<'bw' | 'color'>('bw');
  const [sides, setSides] = useState<'single' | 'double'>('single');
  const [note, setNote] = useState('');
  const [isGhost, setIsGhost] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<{
    percent: number;
    speedMBs: number;
    bytesTransferred: number;
    totalBytes: number;
    etaSeconds?: number;
  } | null>(null);

  const attemptedGuestRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!authLoading && !currentUser && !attemptedGuestRef.current) {
      attemptedGuestRef.current = true;
      autoAssignGuest(identity.customerTag).catch((err) => {
        console.warn('[ShopCustomer] Auto guest failed:', err);
      });
    }
  }, [authLoading, currentUser, autoAssignGuest, identity.customerTag]);

  const fetchShopPublic = useCallback(async () => {
    try {
      const info = await apiService.get<PublicShopInfo>(
        `/shop/public/${encodeURIComponent(slug)}`
      );
      setShopInfo(info);
      setShopError(null);
    } catch (err: any) {
      setShopError(err?.message || 'Print shop not found.');
    } finally {
      setLoadingShop(false);
    }
  }, [slug]);

  const fetchMyJobs = useCallback(async () => {
    if (!currentUser) return;
    try {
      const res = await apiService.get<{ jobs: PrintJobRecord[] }>(
        `/shop/public/${encodeURIComponent(slug)}/my-jobs`
      );
      setMyJobs(res.jobs || []);
    } catch {
      // Non-fatal if empty
    }
  }, [slug, currentUser]);

  useEffect(() => {
    fetchShopPublic();
  }, [fetchShopPublic]);

  useEffect(() => {
    if (currentUser) {
      fetchMyJobs();
    }
  }, [currentUser, fetchMyJobs]);

  useEffect(() => {
    if (!socket || !shopInfo || !currentUser) return;

    const handleJobUpdated = (updated: PrintJobRecord) => {
      if (updated.shopId !== shopInfo.id || updated.customerUserId !== currentUser.id) return;
      setMyJobs((prev) => prev.map((j) => (j.id === updated.id ? updated : j)));
    };

    const handleItemDeleted = (payload: { itemType?: string; id?: string }) => {
      if (!payload?.id) return;
      if (payload.itemType && payload.itemType !== 'print_job') return;
      setMyJobs((prev) => prev.filter((j) => j.id !== payload.id));
    };

    socket.on('shop-job-updated', handleJobUpdated);
    socket.on('item:deleted', handleItemDeleted);
    return () => {
      socket.off('shop-job-updated', handleJobUpdated);
      socket.off('item:deleted', handleItemDeleted);
    };
  }, [socket, shopInfo, currentUser]);

  const handleSaveName = (e: React.FormEvent) => {
    e.preventDefault();
    const updated = updateCustomerIdentityName(nameDraft || 'Guest');
    setIdentity(updated);
    setNameDraft(updated.name === 'Guest' ? '' : updated.name);
    setIsEditingName(false);
    addToast({
      type: 'success',
      title: `Saved ID: ${updated.customerTag}`,
      description: 'This phone is remembered automatically.',
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedFile || !shopInfo) return;

    if (!currentUser) {
      addToast({ type: 'warn', title: 'Preparing session, please wait a moment...' });
      return;
    }

    if (shopInfo.maxFileMb > 0 && selectedFile.size > shopInfo.maxFileMb * 1024 * 1024) {
      addToast({
        type: 'error',
        title: 'File Too Large',
        description: `This shop currently accepts files up to ${shopInfo.maxFileMb} MB.`,
      });
      return;
    }

    setSubmitting(true);
    setUploadProgress({ percent: 0, speedMBs: 0, bytesTransferred: 0, totalBytes: selectedFile.size, etaSeconds: undefined });
    try {
      // Uses parallel 4-worker HTTP chunked streaming for fast low-RAM transfers
      const uploaded = await apiService.uploadFileChunked(selectedFile, (p) => {
        setUploadProgress({
          percent: p.percent,
          speedMBs: p.speedMBs,
          bytesTransferred: p.bytesTransferred,
          totalBytes: selectedFile.size,
          etaSeconds: p.etaSeconds,
        });
      });

      const res = await apiService.post<{ success: boolean; job: PrintJobRecord }>(
        `/shop/public/${encodeURIComponent(slug)}/submit-chunked`,
        {
          uploadedUrl: uploaded.url,
          fileName: uploaded.fileName || selectedFile.name,
          copies,
          colorMode,
          sides,
          note: note.trim() || undefined,
          customerName: identity.name,
          customerTag: identity.customerTag,
          isGhost,
        }
      );

      setMyJobs((prev) => [res.job, ...prev]);
      setSelectedFile(null);
      setNote('');
      setCopies(1);
      if (fileInputRef.current) fileInputRef.current.value = '';
      addToast({
        type: 'success',
        title: 'Sent to Print Shop!',
        description: `${res.job.fileName} (${identity.customerTag}) queued.`,
      });
      fetchShopPublic();
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Send Failed',
        description: err?.message || 'Could not send file to print shop.',
      });
    } finally {
      setSubmitting(false);
      setUploadProgress(null);
    }
  };

  const handleDeleteForEveryone = async (jobId: string) => {
    try {
      await apiService.delete(`/shop/jobs/${encodeURIComponent(jobId)}`);
      setMyJobs((prev) => prev.filter((j) => j.id !== jobId));
      addToast({
        type: 'info',
        title: 'Deleted for Everyone',
        description: 'Removed from shop screen and server storage.',
      });
      fetchShopPublic();
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Delete Failed',
        description: err?.message || 'Could not delete file.',
      });
    }
  };

  if (loadingShop) {
    return (
      <div className="min-h-screen w-full bg-[#0A0B0E] text-white flex flex-col items-center justify-center gap-3 p-6">
        <Loader2 size={28} className="animate-spin text-[#FF7A00]" />
        <p className="text-sm text-slate-400">Connecting to Print Shop...</p>
      </div>
    );
  }

  if (shopError || !shopInfo) {
    return (
      <div className="min-h-screen w-full bg-[#0A0B0E] text-white flex flex-col items-center justify-center gap-4 p-6 text-center">
        <div className="w-14 h-14 rounded-2xl bg-rose-500/15 border border-rose-500/30 flex items-center justify-center text-rose-400">
          <AlertTriangle size={26} />
        </div>
        <h1 className="text-lg font-bold">Print Shop Not Found</h1>
        <p className="text-xs text-slate-400 max-w-xs">{shopError}</p>
        <a
          href="/"
          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-white/10 hover:bg-white/15 text-xs font-semibold"
        >
          <ArrowLeft size={14} />
          Back to FlashLink X
        </a>
      </div>
    );
  }

  return (
    <div className="min-h-screen w-full bg-[#0A0B0E] text-slate-100 py-6 px-4">
      <div className="max-w-lg mx-auto space-y-5">
        {/* Top Bar */}
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-2xl bg-[#FF7A00]/20 border border-[#FF7A00]/30 flex items-center justify-center text-[#FF7A00]">
              <Printer size={20} />
            </div>
            <div>
              <h1 className="text-lg font-bold text-white leading-tight">{shopInfo.name}</h1>
              <p className="text-[11px] text-slate-400">FlashLink X Instant Print</p>
            </div>
          </div>
          <a
            href="/"
            className="text-xs text-slate-400 hover:text-white flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-white/5 border border-white/10"
          >
            <ArrowLeft size={13} />
            Home
          </a>
        </div>

        {/* Returning Phone Identity Tag Bar (Name-XXXX without any login) */}
        <div className="rounded-2xl bg-[#12141A]/90 border border-white/10 px-4 py-3 flex items-center justify-between gap-2">
          {!isEditingName ? (
            <>
              <div className="flex items-center gap-2 min-w-0">
                <UserCheck size={16} className="text-[#FF7A00] shrink-0" />
                <div className="min-w-0">
                  <div className="text-xs font-bold text-white font-mono truncate">
                    {identity.customerTag}
                  </div>
                  <div className="text-[10px] text-slate-400">
                    Remembered automatically on this phone
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setNameDraft(identity.name === 'Guest' ? '' : identity.name);
                  setIsEditingName(true);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-white/10 hover:bg-white/15 text-[11px] font-medium text-white shrink-0"
              >
                <Edit3 size={12} />
                Set Name
              </button>
            </>
          ) : (
            <form onSubmit={handleSaveName} className="flex items-center gap-2 w-full">
              <input
                type="text"
                value={nameDraft}
                onChange={(e) => setNameDraft(e.target.value)}
                placeholder="Your name e.g. Ravi"
                maxLength={20}
                autoFocus
                className="flex-1 min-w-0 px-3 py-1.5 rounded-xl bg-black/40 border border-white/15 text-xs text-white focus:outline-none focus:border-[#FF7A00]"
              />
              <span className="text-xs font-mono text-slate-400 shrink-0">-{identity.code4}</span>
              <button
                type="submit"
                className="p-1.5 rounded-xl bg-[#FF7A00] text-white hover:bg-orange-600"
                title="Save Name"
              >
                <Check size={14} />
              </button>
              <button
                type="button"
                onClick={() => setIsEditingName(false)}
                className="p-1.5 rounded-xl bg-white/10 text-slate-300 hover:text-white"
              >
                <X size={14} />
              </button>
            </form>
          )}
        </div>

        {/* Upload Form Card */}
        <form
          onSubmit={handleSubmit}
          className="rounded-3xl bg-[#12141A]/90 border border-white/10 p-5 space-y-4 shadow-2xl"
        >
          {!shopInfo.isAcceptingJobs && (
            <div className="rounded-2xl bg-amber-500/15 border border-amber-500/30 px-3.5 py-2.5 text-xs text-amber-200">
              This shop reached today’s Free limit ({shopInfo.dailyFileLimit} files). Ask the shopkeeper to renew Standard for unlimited uploads.
            </div>
          )}

          {/* File Selector */}
          <div>
            <input
              ref={fileInputRef}
              type="file"
              onChange={(e) => setSelectedFile(e.target.files?.[0] || null)}
              className="hidden"
              id="customer-print-file"
            />
            <label
              htmlFor="customer-print-file"
              className="block rounded-2xl border-2 border-dashed border-white/15 hover:border-[#FF7A00]/60 bg-black/30 p-6 text-center cursor-pointer transition-colors"
            >
              <FileUp size={28} className="mx-auto text-[#FF7A00] mb-2" />
              {selectedFile ? (
                <div className="space-y-1">
                  <div className="text-sm font-semibold text-white truncate max-w-full">
                    {selectedFile.name}
                  </div>
                  <div className="text-xs text-emerald-400">
                    {formatFileSize(selectedFile.size)} • Tap to change file
                  </div>
                </div>
              ) : (
                <div className="space-y-1">
                  <div className="text-sm font-semibold text-white">
                    Tap to choose PDF, Photo or Document
                  </div>
                  <div className="text-xs text-slate-400">
                    {shopInfo.maxFileMb < 0 ? 'Unlimited (Direct P2P / Chunked Stream)' : `Max ${shopInfo.maxFileMb} MB • 4x Fast Stream`}
                  </div>
                </div>
              )}
            </label>
          </div>

          {/* Print Options */}
          <div className="grid grid-cols-3 gap-2.5">
            <div className="rounded-2xl bg-black/30 border border-white/10 p-2.5 text-center space-y-1.5">
              <div className="text-[11px] text-slate-400">Copies</div>
              <div className="flex items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => setCopies((c) => Math.max(1, c - 1))}
                  className="w-7 h-7 rounded-lg bg-white/10 hover:bg-white/15 flex items-center justify-center"
                >
                  <Minus size={13} />
                </button>
                <span className="text-sm font-bold text-white w-5">{copies}</span>
                <button
                  type="button"
                  onClick={() => setCopies((c) => Math.min(99, c + 1))}
                  className="w-7 h-7 rounded-lg bg-white/10 hover:bg-white/15 flex items-center justify-center"
                >
                  <Plus size={13} />
                </button>
              </div>
            </div>

            <div className="rounded-2xl bg-black/30 border border-white/10 p-2.5 text-center space-y-1.5">
              <div className="text-[11px] text-slate-400">Color</div>
              <div className="grid grid-cols-2 gap-1">
                {(['bw', 'color'] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => setColorMode(mode)}
                    className={`py-1 rounded-lg text-[11px] font-semibold transition-colors ${
                      colorMode === mode
                        ? 'bg-[#FF7A00] text-white'
                        : 'bg-white/5 text-slate-300'
                    }`}
                  >
                    {mode === 'bw' ? 'B&W' : 'Color'}
                  </button>
                ))}
              </div>
            </div>

            <div className="rounded-2xl bg-black/30 border border-white/10 p-2.5 text-center space-y-1.5">
              <div className="text-[11px] text-slate-400">Sides</div>
              <div className="grid grid-cols-2 gap-1">
                {(['single', 'double'] as const).map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => setSides(s)}
                    className={`py-1 rounded-lg text-[11px] font-semibold transition-colors ${
                      sides === s ? 'bg-[#FF7A00] text-white' : 'bg-white/5 text-slate-300'
                    }`}
                  >
                    {s === 'single' ? '1-Side' : '2-Side'}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <input
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Print note e.g. bind pages 1–5 (optional)"
            maxLength={120}
            className="w-full px-3.5 py-2.5 rounded-xl bg-black/30 border border-white/10 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-[#FF7A00]/60"
          />

          {/* Ghost Mode Toggle (Never saved to shopkeeper's Show History) */}
          <button
            type="button"
            onClick={() => setIsGhost((v) => !v)}
            className={`w-full rounded-2xl px-3.5 py-2.5 border flex items-center justify-between text-xs transition-colors ${
              isGhost
                ? 'bg-purple-500/15 border-purple-400/40 text-purple-200'
                : 'bg-black/25 border-white/10 text-slate-400 hover:text-slate-200'
            }`}
          >
            <span className="flex items-center gap-2 font-medium">
              <EyeOff size={14} className={isGhost ? 'text-purple-300' : 'text-slate-400'} />
              Ghost Print (never saved to history)
            </span>
            <span className="font-mono text-[10px] font-bold uppercase">
              {isGhost ? 'ON' : 'OFF'}
            </span>
          </button>

          {uploadProgress && (
            <div className="rounded-xl bg-black/35 border border-white/10 p-3 space-y-1.5">
              <div className="flex items-center justify-between text-[11px] font-mono text-slate-300">
                <span>
                  {(uploadProgress.bytesTransferred / (1024 * 1024)).toFixed(1)} MB /{' '}
                  {(uploadProgress.totalBytes / (1024 * 1024)).toFixed(1)} MB
                </span>
                <span>
                  {uploadProgress.percent}%
                  {uploadProgress.speedMBs > 0 ? ` • ${uploadProgress.speedMBs} MB/s` : ''}
                  {uploadProgress.etaSeconds !== undefined ? ` • ~${uploadProgress.etaSeconds}s left` : ''}
                </span>
              </div>
              <div className="w-full h-1.5 rounded-full bg-white/10 overflow-hidden">
                <div
                  className="h-full bg-[#FF7A00] transition-all duration-150"
                  style={{ width: `${uploadProgress.percent}%` }}
                />
              </div>
            </div>
          )}

          <Button
            type="submit"
            variant="primary"
            className="w-full"
            disabled={!selectedFile || submitting || !shopInfo.isAcceptingJobs}
            icon={submitting ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />}
          >
            {submitting
              ? `Sending (${uploadProgress?.percent ?? 0}%)...`
              : `Send as ${identity.customerTag}`}
          </Button>

          <div className="flex items-center justify-center gap-1.5 text-[11px] text-slate-400">
            <ShieldCheck size={13} className="text-emerald-400" />
            Private queue — only {shopInfo.name} sees your file; delete anytime
          </div>
        </form>

        {/* Customer's Own Sent Jobs with Anytime Delete for Everyone */}
        {myJobs.length > 0 && (
          <div className="rounded-3xl bg-[#12141A]/90 border border-white/10 p-4 space-y-3">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Your Sent Files ({myJobs.length})
            </h2>
            <div className="space-y-2">
              {myJobs.map((job) => (
                <div
                  key={job.id}
                  className="rounded-2xl bg-black/30 border border-white/5 px-3.5 py-2.5 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-white truncate flex items-center gap-1.5">
                      <span className="truncate">{job.fileName}</span>
                      {job.isGhost && (
                        <span className="px-1.5 py-0.2 rounded bg-purple-500/20 text-purple-300 text-[9px] font-mono shrink-0">
                          Ghost
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-400 flex items-center gap-1.5 flex-wrap">
                      <Clock size={11} />
                      <span>{formatIstTime(job.createdAt)}</span>
                      <span>•</span>
                      <span>
                        {job.copies}x • {job.colorMode === 'color' ? 'Color' : 'B&W'} •{' '}
                        {job.sides === 'double' ? '2-Side' : '1-Side'}
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <span
                      className={`px-2.5 py-1 rounded-full text-[10px] font-semibold inline-flex items-center gap-1 ${
                        job.status === 'printed'
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : job.status === 'printing'
                            ? 'bg-amber-500/15 text-amber-300'
                            : 'bg-white/10 text-slate-300'
                      }`}
                    >
                      {job.status === 'printed' && <CheckCircle2 size={11} />}
                      {job.status === 'printed'
                        ? 'Printed'
                        : job.status === 'printing'
                          ? 'Printing...'
                          : 'In Queue'}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleDeleteForEveryone(job.id)}
                      className="p-1.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/30 text-rose-300 transition-colors"
                      title="Delete for Everyone (removes from shop too)"
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
