import React, { useEffect, useState } from 'react';
import { Modal } from '../common/Modal';
import { Button } from '../common/Button';
import { useTransfer } from '../../context/TransferContext';
import { useApp } from '../../context/AppContext';
import { clipboardService } from '../../services/clipboardService';
import { Download, Clock, RefreshCw, Copy, Check } from 'lucide-react';

export const FlashCodeModal: React.FC = () => {
  const { isFlashCodeModalOpen, setFlashCodeModalOpen, currentFlashCode, generateNewFlashCode, redeemFlashCode } = useTransfer();
  const { setActiveTab, addToast } = useApp();
  const [inputCode, setInputCode] = useState<string>('');
  const [isRedeeming, setIsRedeeming] = useState<boolean>(false);
  const [copied, setCopied] = useState<boolean>(false);

  useEffect(() => {
    if (isFlashCodeModalOpen && !currentFlashCode) {
      generateNewFlashCode();
    }
  }, [isFlashCodeModalOpen, currentFlashCode]);

  const handleGenerate = async () => {
    await generateNewFlashCode();
  };

  const handleCopyCode = async () => {
    if (!currentFlashCode) return;
    await clipboardService.copyToClipboard(currentFlashCode);
    setCopied(true);
    addToast({ type: 'success', title: 'Code Copied', description: currentFlashCode });
    setTimeout(() => setCopied(false), 2000);
  };

  const handleRedeem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inputCode.trim()) return;
    setIsRedeeming(true);
    const success = await redeemFlashCode(inputCode.trim().toUpperCase());
    setIsRedeeming(false);
    if (success) {
      setInputCode('');
      setFlashCodeModalOpen(false);
      setActiveTab('chat');
    }
  };

  return (
    <Modal
      isOpen={isFlashCodeModalOpen}
      onClose={() => setFlashCodeModalOpen(false)}
      title="FlashCode Transfer Room"
    >
      <div className="space-y-6">
        {/* Generated 6-digit FlashCode Display */}
        <div className="p-6 bg-gradient-to-br from-white/10 to-white/5 border border-white/10 rounded-3xl text-center relative overflow-hidden">
          <span className="text-xs font-mono text-[#FF7A00] font-bold uppercase tracking-widest block mb-2">
            Active 6-Digit Transfer Code
          </span>

          <div className="text-4xl sm:text-5xl font-mono font-extrabold text-white tracking-widest my-2 select-all text-glow-flash">
            {currentFlashCode || '......'}
          </div>

          <div className="flex items-center justify-center gap-2 text-xs text-slate-400 mt-3 font-mono">
            <Clock size={14} className="text-amber-400" />
            <span>Valid for 10 minutes • Instant direct connect</span>
          </div>

          <div className="mt-4 flex justify-center gap-2">
            <Button
              size="sm"
              variant="secondary"
              disabled={!currentFlashCode}
              icon={copied ? <Check size={14} /> : <Copy size={14} />}
              onClick={handleCopyCode}
            >
              {copied ? 'Copied' : 'Copy Code'}
            </Button>
            <Button size="sm" variant="ghost" icon={<RefreshCw size={14} />} onClick={handleGenerate}>
              New Code
            </Button>
          </div>
        </div>

        {/* Enter Code Form for Receiver */}
        <form onSubmit={handleRedeem} className="space-y-3 pt-2">
          <label className="text-xs font-semibold text-slate-300 block">
            Enter Sender's 6-Digit Code
          </label>

          <div className="flex gap-2">
            <input
              type="text"
              maxLength={8}
              placeholder="e.g. AB29KD"
              value={inputCode}
              onChange={(e) => setInputCode(e.target.value.toUpperCase())}
              className="flex-1 min-w-0 glass-input rounded-2xl px-4 py-3 text-center text-lg font-mono tracking-widest uppercase focus:outline-none"
            />
            <Button
              type="submit"
              size="lg"
              icon={<Download size={18} />}
              disabled={isRedeeming || inputCode.length < 4}
            >
              {isRedeeming ? 'Connecting...' : 'Connect'}
            </Button>
          </div>
        </form>
      </div>
    </Modal>
  );
};
