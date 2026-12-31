import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  ExternalLink,
  FileUp,
  Loader2,
  Minus,
  Plus,
  Printer,
  Trash2,
} from 'lucide-react';
import { Button } from '../common/Button';
import { GlassCard } from '../common/GlassCard';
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
  const [nameInput, setNameInput] = useState(() =>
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
  const [submitting, setSubmitting] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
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
      // Non-fatal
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

  const handleNameChange = (val: string) => {
    setNameInput(val);
    const updated = updateCustomerIdentityName(val || 'Guest');
    setIdentity(updated);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedFile || !shopInfo) return;

    if (!currentUser) {
      addToast({ type: 'warn', title: 'Preparing session, try again in a moment.' });
      return;
    }

    if (shopInfo.maxFileMb > 0 && selectedFile.size > shopInfo.maxFileMb * 1024 * 1024) {
      addToast({
        type: 'error',
        title: 'File Too Large',
        description: `This shop accepts files up to ${shopInfo.maxFileMb} MB.`,
      });
      return;
    }

    const savedIdentity = updateCustomerIdentityName(nameInput || 'Guest');
    setIdentity(savedIdentity);

    setSubmitting(true);
    setUploadProgress({
      percent: 0,
      speedMBs: 0,
      bytesTransferred: 0,
      totalBytes: selectedFile.size,
    });
    try {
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
          customerName: savedIdentity.name,
          customerTag: savedIdentity.customerTag,
        }
      );

      setMyJobs((prev) => [res.job, ...prev]);
      setSelectedFile(null);
      setNote('');
      setCopies(1);
      if (fileInputRef.current) fileInputRef.current.value = '';
      addToast({
        type: 'success',
        title: 'Sent to print shop',
        description: `${res.job.fileName} is in the queue.`,
      });
      fetchShopPublic();
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Send failed',
        description: err?.message || 'Could not send file.',
      });
    } finally {
      setSubmitting(false);
      setUploadProgress(null);
    }
  };

  const handleOpenMyFile = async (job: PrintJobRecord) => {
    try {
      const url = await apiService.getAuthorizedDownloadUrl(job.fileUrl, true);
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch (err: any) {
      addToast({ type: 'error', title: 'Could not open file', description: err?.message });
    }
  };

  const handleDeleteJob = async (jobId: string) => {
    try {
      await apiService.delete(`/shop/jobs/${encodeURIComponent(jobId)}`);
      setMyJobs((prev) => prev.filter((j) => j.id !== jobId));
      setConfirmDeleteId(null);
      addToast({ type: 'info', title: 'File deleted' });
      fetchShopPublic();
    } catch (err: any) {
      addToast({ type: 'error', title: 'Delete failed', description: err?.message || 'Try again.' });
    }
  };

  if (loadingShop) {
    return (
      <div className="min-h-screen w-full bg-[#F2F2F7] text-[#1C1C1E] flex flex-col items-center justify-center gap-2 p-6">
        <Loader2 size={24} className="animate-spin text-[#007AFF]" />
        <p className="text-sm text-[#6E6E73]">Loading print shop...</p>
      </div>
    );
  }

  if (shopError || !shopInfo) {
    return (
      <div className="min-h-screen w-full bg-[#F2F2F7] text-[#1C1C1E] flex flex-col items-center justify-center gap-3 p-6 text-center">
        <h1 className="text-lg font-bold">Print Shop Not Found</h1>
        <p className="text-sm text-[#6E6E73] max-w-xs">{shopError}</p>
        <a href="/" className="min-h-[44px] inline-flex items-center px-4 text-sm font-semibold text-[#007AFF]">
          Back to Home
        </a>
      </div>
    );
  }

  return (
    <div className="min-h-screen w-full bg-[#F2F2F7] text-[#1C1C1E] py-6 px-4">
      <div className="max-w-lg mx-auto space-y-4">
        {/* 1. Shop Name Header */}
        <GlassCard className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-[12px] bg-[#007AFF] text-white flex items-center justify-center shrink-0">
            <Printer size={20} />
          </div>
          <div className="min-w-0">
            <h1 className="text-lg font-bold text-[#1C1C1E] truncate">{shopInfo.name}</h1>
            <p className="text-xs text-[#6E6E73]">Tag: {identity.customerTag}</p>
          </div>
        </GlassCard>

        {!shopInfo.isAcceptingJobs && (
          <GlassCard className="border-[#FF9500]/40 bg-white text-sm text-[#1C1C1E]">
            This shop reached today’s free limit ({shopInfo.dailyFileLimit} files). Ask the shopkeeper to upgrade.
          </GlassCard>
        )}

        {/* Upload Form */}
        <form onSubmit={handleSubmit} className="space-y-4">
          {/* 2. Name Field */}
          <GlassCard className="space-y-2">
            <label className="text-xs font-semibold text-[#6E6E73] block">Your Name</label>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={nameInput}
                onChange={(e) => handleNameChange(e.target.value)}
                placeholder="Enter your name (optional)"
                maxLength={20}
                className="flex-1 min-w-0 ios-input px-3.5 py-2.5 text-[15px]"
              />
              <span className="text-xs text-[#6E6E73] shrink-0">-{identity.code4}</span>
            </div>
          </GlassCard>

          {/* 3. File Picker */}
          <GlassCard className="p-0 overflow-hidden">
            <input
              ref={fileInputRef}
              type="file"
              onChange={(e) => setSelectedFile(e.target.files?.[0] || null)}
              className="hidden"
              id="customer-print-file"
            />
            <label
              htmlFor="customer-print-file"
              className="block p-5 text-center cursor-pointer active:bg-[#F2F2F7] min-h-[88px]"
            >
              <FileUp size={24} className="mx-auto text-[#007AFF] mb-1.5" />
              {selectedFile ? (
                <div className="space-y-0.5">
                  <div className="text-[15px] font-semibold text-[#1C1C1E] truncate">
                    {selectedFile.name}
                  </div>
                  <div className="text-xs text-[#007AFF]">
                    {formatFileSize(selectedFile.size)} • Tap to change
                  </div>
                </div>
              ) : (
                <div className="space-y-0.5">
                  <div className="text-[15px] font-semibold text-[#1C1C1E]">
                    Choose file to print
                  </div>
                  <div className="text-xs text-[#6E6E73]">
                    {shopInfo.maxFileMb > 0 ? `Up to ${shopInfo.maxFileMb} MB per file` : 'Any file size'}
                  </div>
                </div>
              )}
            </label>
          </GlassCard>

          {/* 4. Options: Copies, B&W/Colour, Single/Double Side, Note */}
          <GlassCard className="p-0 divide-y divide-[#E5E5EA]">
            {/* Copies */}
            <div className="px-4 py-3 flex items-center justify-between min-h-[54px]">
              <span className="text-[15px] font-medium text-[#1C1C1E]">Copies</span>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setCopies((c) => Math.max(1, c - 1))}
                  aria-label="Decrease copies"
                  className="w-11 h-11 rounded-[12px] bg-[#F2F2F7] border border-[#E5E5EA] flex items-center justify-center text-[#007AFF]"
                >
                  <Minus size={16} />
                </button>
                <span className="text-base font-semibold w-6 text-center">{copies}</span>
                <button
                  type="button"
                  onClick={() => setCopies((c) => Math.min(99, c + 1))}
                  aria-label="Increase copies"
                  className="w-11 h-11 rounded-[12px] bg-[#F2F2F7] border border-[#E5E5EA] flex items-center justify-center text-[#007AFF]"
                >
                  <Plus size={16} />
                </button>
              </div>
            </div>

            {/* B&W / Colour */}
            <div className="px-4 py-3 flex items-center justify-between gap-3 min-h-[54px]">
              <span className="text-[15px] font-medium text-[#1C1C1E]">Colour</span>
              <div className="flex rounded-[12px] bg-[#F2F2F7] p-1 border border-[#E5E5EA]">
                {(['bw', 'color'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setColorMode(m)}
                    className={`min-h-[36px] px-4 rounded-[9px] text-sm font-medium ${
                      colorMode === m ? 'bg-white text-[#1C1C1E] border border-[#E5E5EA]' : 'text-[#6E6E73]'
                    }`}
                  >
                    {m === 'bw' ? 'B&W' : 'Colour'}
                  </button>
                ))}
              </div>
            </div>

            {/* Single / Double Side */}
            <div className="px-4 py-3 flex items-center justify-between gap-3 min-h-[54px]">
              <span className="text-[15px] font-medium text-[#1C1C1E]">Sides</span>
              <div className="flex rounded-[12px] bg-[#F2F2F7] p-1 border border-[#E5E5EA]">
                {(['single', 'double'] as const).map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => setSides(s)}
                    className={`min-h-[36px] px-4 rounded-[9px] text-sm font-medium ${
                      sides === s ? 'bg-white text-[#1C1C1E] border border-[#E5E5EA]' : 'text-[#6E6E73]'
                    }`}
                  >
                    {s === 'single' ? 'Single' : 'Double'}
                  </button>
                ))}
              </div>
            </div>

            {/* Note */}
            <div className="p-4">
              <input
                type="text"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Note for print shop (optional)"
                maxLength={120}
                className="w-full ios-input px-3.5 py-2.5 text-[15px]"
              />
            </div>
          </GlassCard>

          {/* 5. Flat Progress Bar */}
          {uploadProgress && (
            <GlassCard className="space-y-2">
              <div className="flex items-center justify-between text-xs text-[#6E6E73]">
                <span>
                  {(uploadProgress.bytesTransferred / (1024 * 1024)).toFixed(1)} MB /{' '}
                  {(uploadProgress.totalBytes / (1024 * 1024)).toFixed(1)} MB
                </span>
                <span>
                  {uploadProgress.percent}%
                  {uploadProgress.speedMBs > 0 ? ` • ${uploadProgress.speedMBs} MB/s` : ''}
                  {uploadProgress.etaSeconds !== undefined ? ` • ${uploadProgress.etaSeconds}s left` : ''}
                </span>
              </div>
              <div className="w-full h-2 rounded-full bg-[#E5E5EA] overflow-hidden">
                <div
                  className="h-full bg-[#007AFF]"
                  style={{ width: `${uploadProgress.percent}%` }}
                />
              </div>
            </GlassCard>
          )}

          {/* 6. Primary Send Button */}
          <Button
            type="submit"
            variant="primary"
            size="lg"
            className="w-full"
            disabled={!selectedFile || submitting || !shopInfo.isAcceptingJobs}
          >
            {submitting ? `Sending (${uploadProgress?.percent ?? 0}%)...` : 'Send'}
          </Button>
        </form>

        {/* 7. List of My Sent Files with Open + Delete (with confirmation) */}
        {myJobs.length > 0 && (
          <div className="space-y-1.5 pt-2">
            <div className="px-2 text-xs font-semibold uppercase tracking-wide text-[#6E6E73]">
              My Sent Files ({myJobs.length})
            </div>
            <GlassCard className="p-0 divide-y divide-[#E5E5EA]">
              {myJobs.map((job) => (
                <div key={job.id} className="p-4 space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-[15px] font-semibold text-[#1C1C1E] truncate">
                        {job.fileName}
                      </div>
                      <div className="text-xs text-[#6E6E73] mt-0.5">
                        {formatIstTime(job.createdAt)} • {job.copies}x •{' '}
                        {job.colorMode === 'color' ? 'Colour' : 'B&W'} •{' '}
                        {job.sides === 'double' ? 'Double' : 'Single'}
                      </div>
                    </div>

                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#F2F2F7] border border-[#E5E5EA] text-xs font-medium text-[#1C1C1E] shrink-0">
                      {job.status === 'printed' && <CheckCircle2 size={12} className="text-[#34C759]" />}
                      {job.status === 'printed'
                        ? 'Printed'
                        : job.status === 'printing'
                          ? 'Printing'
                          : 'In queue'}
                    </span>
                  </div>

                  {confirmDeleteId === job.id ? (
                    <div className="flex items-center justify-end gap-2">
                      <span className="text-xs text-[#6E6E73] mr-auto">Delete this file?</span>
                      <Button size="sm" variant="secondary" onClick={() => setConfirmDeleteId(null)}>
                        Cancel
                      </Button>
                      <Button size="sm" variant="danger" onClick={() => handleDeleteJob(job.id)}>
                        Confirm Delete
                      </Button>
                    </div>
                  ) : (
                    <div className="flex items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => handleOpenMyFile(job)}
                        className="min-h-[44px] px-3 rounded-[12px] bg-[#F2F2F7] border border-[#E5E5EA] text-sm font-medium text-[#007AFF] inline-flex items-center gap-1.5"
                      >
                        <ExternalLink size={14} />
                        Open
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(job.id)}
                        className="min-h-[44px] px-3 rounded-[12px] bg-[#F2F2F7] border border-[#E5E5EA] text-sm font-medium text-[#FF3B30] inline-flex items-center gap-1.5"
                      >
                        <Trash2 size={14} />
                        Delete
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </GlassCard>
          </div>
        )}

        {/* 8. Single small footer link */}
        <div className="text-center pt-2 pb-4">
          <a href="/chat" className="inline-flex items-center min-h-[44px] px-3 text-sm text-[#007AFF]">
            Chat with friends
          </a>
        </div>
      </div>
    </div>
  );
};
