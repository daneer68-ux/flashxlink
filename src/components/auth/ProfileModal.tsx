import React, { useState, useEffect } from 'react';
import { Modal } from '../common/Modal';
import { Button } from '../common/Button';
import { useAuth } from '../../context/AuthContext';
import { useApp } from '../../context/AppContext';
import { qrService } from '../../services/qrService';
import { networkService } from '../../services/networkService';
import { clipboardService } from '../../services/clipboardService';
import { Copy, LogOut, ShieldCheck, Check, QrCode, Pencil, X } from 'lucide-react';

export const ProfileModal: React.FC<{ isOpen: boolean; onClose: () => void }> = ({ isOpen, onClose }) => {
  const { currentUser, signOut, updateUsername } = useAuth();
  const { addToast } = useApp();
  const [copied, setCopied] = useState<boolean>(false);
  const [qrUrl, setQrUrl] = useState<string>('');

  // Inline pencil edit states
  const [isEditingName, setIsEditingName] = useState<boolean>(false);
  const [editedName, setEditedName] = useState<string>('');
  const [editError, setEditError] = useState<string | null>(null);
  const [savingName, setSavingName] = useState<boolean>(false);

  const myUniqueUserId = currentUser?.username || currentUser?.flashId || '';
  const sharePayload = networkService.generateQRPayload('PAIR', myUniqueUserId);

  useEffect(() => {
    if (isOpen) {
      setIsEditingName(false);
      setEditError(null);
      setEditedName(currentUser?.displayName || currentUser?.username || '');
      networkService.fetchNetworkInfo().then(() => {
        const payload = networkService.generateQRPayload('PAIR', myUniqueUserId);
        if (payload) {
          qrService.generateQRCodeDataUrl(payload).then((data) => setQrUrl(data));
        }
      });
    }
  }, [isOpen, currentUser, myUniqueUserId]);

  if (!currentUser) return null;

  const handleCopyLink = async () => {
    if (!sharePayload) {
      addToast({ type: 'warn', title: 'Tunnel Starting...', description: 'Waiting for public link.' });
      return;
    }
    await clipboardService.copyToClipboard(sharePayload);
    setCopied(true);
    addToast({ type: 'success', title: 'Pairing Payload Copied 🔗', description: sharePayload });
    setTimeout(() => setCopied(false), 2000);
  };

  const handleStartEdit = () => {
    const isGuest = /^guest_/i.test(currentUser.username || '');
    setEditedName(isGuest ? '' : currentUser.displayName || currentUser.username);
    setEditError(null);
    setIsEditingName(true);
  };

  const handleSaveName = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = editedName.trim().replace(/^@+/, '');
    if (!clean || clean.length < 2 || clean.length > 24 || !/^[a-zA-Z0-9_-]+$/.test(clean)) {
      setEditError('Use 2-24 letters, numbers, hyphens, or underscores.');
      return;
    }
    if (clean === currentUser.username) {
      setIsEditingName(false);
      return;
    }

    setSavingName(true);
    setEditError(null);
    try {
      const updated = await updateUsername(clean);
      setIsEditingName(false);
      addToast({
        type: 'success',
        title: 'Name Updated ✓',
        description: `Your username is now @${updated.username}`,
      });
    } catch (err: any) {
      setEditError(err.message || 'Could not update username.');
    } finally {
      setSavingName(false);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="My Profile & Flash ID">
      <div className="space-y-6 text-center">
        {/* Avatar & Flash ID */}
        <div className="relative inline-block">
          <div className="w-24 h-24 rounded-3xl bg-gradient-to-br from-amber-400 to-[#FF7A00] flex items-center justify-center font-bold text-white text-3xl shadow-flash-glow mx-auto">
            {currentUser.displayName.charAt(0).toUpperCase()}
          </div>
          <span className="absolute bottom-0 right-0 w-6 h-6 bg-emerald-500 rounded-full border-4 border-[#12141A]" />
        </div>

        <div>
          {isEditingName ? (
            <form onSubmit={handleSaveName} className="space-y-2 max-w-xs mx-auto">
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  autoFocus
                  maxLength={24}
                  placeholder="Enter new name..."
                  value={editedName}
                  onChange={(e) => setEditedName(e.target.value)}
                  className="flex-1 bg-white/10 border border-[#FF7A00]/60 rounded-xl px-3 py-1.5 text-sm text-white text-center font-semibold focus:outline-none focus:border-[#FF7A00]"
                />
                <button
                  type="submit"
                  disabled={savingName}
                  className="p-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white transition-colors"
                  title="Save"
                >
                  <Check size={14} />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setIsEditingName(false);
                    setEditError(null);
                  }}
                  className="p-2 rounded-xl bg-white/10 hover:bg-white/20 text-slate-300 transition-colors"
                  title="Cancel"
                >
                  <X size={14} />
                </button>
              </div>
              {editError && <p className="text-[11px] font-mono text-rose-400">{editError}</p>}
            </form>
          ) : (
            <div className="inline-flex items-center justify-center gap-2">
              <h3 className="text-xl font-bold text-white">{currentUser.displayName}</h3>
              <button
                type="button"
                onClick={handleStartEdit}
                className="p-1.5 rounded-lg bg-white/5 hover:bg-[#FF7A00]/20 text-slate-400 hover:text-[#FF7A00] border border-white/10 hover:border-[#FF7A00]/30 transition-all"
                title="Change username"
              >
                <Pencil size={14} />
              </button>
            </div>
          )}

          <p className="text-base font-mono text-[#FF7A00] font-semibold mt-0.5">{currentUser.flashId}</p>
          <span className="text-xs text-slate-400 block mt-1">Instant P2P Connection Active</span>
        </div>

        {/* Personal QR Code Canvas */}
        <div className="p-4 bg-[#0A0B0E] rounded-3xl inline-block shadow-2xl border border-white/20">
          {qrUrl ? (
            <img src={qrUrl} alt="Flash QR Code" className="w-48 h-48 mx-auto object-contain rounded-2xl" />
          ) : (
            <div className="w-48 h-48 flex items-center justify-center">
              <QrCode size={48} className="text-slate-600 animate-pulse" />
            </div>
          )}
          <span className="text-[11px] font-mono text-[#FF7A00] font-bold block mt-2">
            UNIVERSAL DIRECT CHAT QR CODE
          </span>
        </div>

        {/* Share Link Actions */}
        <div className="flex items-center gap-2 p-2 bg-white/5 border border-white/10 rounded-2xl">
          <input
            type="text"
            readOnly
            value={sharePayload || 'Waiting for live tunnel URL...'}
            className="w-full bg-transparent text-xs font-mono text-slate-300 px-3 focus:outline-none"
          />
          <Button size="sm" onClick={handleCopyLink} icon={copied ? <Check size={14} /> : <Copy size={14} />}>
            {copied ? 'Copied' : 'Copy'}
          </Button>
        </div>

        {/* Sign Out Button */}
        <div className="pt-2 border-t border-white/10 flex justify-between items-center">
          <div className="flex items-center gap-2 text-xs text-emerald-400 font-mono">
            <ShieldCheck size={16} />
            <span>P2P Session Verified</span>
          </div>
          <Button
            variant="danger"
            size="sm"
            icon={<LogOut size={16} />}
            onClick={async () => {
              await signOut();
              onClose();
            }}
          >
            Sign Out / Reset
          </Button>
        </div>
      </div>
    </Modal>
  );
};
