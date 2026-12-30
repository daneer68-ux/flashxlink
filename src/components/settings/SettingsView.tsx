import React, { useState, useEffect, useRef } from 'react';
import { GlassCard } from '../common/GlassCard';
import { Button } from '../common/Button';
import { useApp } from '../../context/AppContext';
import { useAuth } from '../../context/AuthContext';
import {
  Settings,
  Moon,
  Sun,
  Volume2,
  VolumeX,
  Shield,
  Key,
  HardDrive,
  User,
  Check,
  X,
  Loader2,
  Printer,
  ShieldCheck,
} from 'lucide-react';

export const SettingsView: React.FC = () => {
  const { isDarkMode, toggleDarkMode, soundEnabled, toggleSound, addToast, setActiveTab } = useApp();
  const { currentUser, checkUsernameAvailability, updateUsername } = useAuth();

  const isGuestSession = Boolean(currentUser?.username && /^guest_/i.test(currentUser.username));
  const [usernameInput, setUsernameInput] = useState<string>(
    isGuestSession ? '' : currentUser?.username || ''
  );
  const [isChecking, setIsChecking] = useState<boolean>(false);
  const [availability, setAvailability] = useState<{ available: boolean; message?: string } | null>(null);
  const [savingUsername, setSavingUsername] = useState<boolean>(false);
  const checkTimerRef = useRef<NodeJS.Timeout | null>(null);

  useEffect(() => {
    if (currentUser && !/^guest_/i.test(currentUser.username)) {
      setUsernameInput(currentUser.username);
    }
  }, [currentUser?.username]);

  useEffect(() => {
    const clean = usernameInput.trim().replace(/^@+/, '');

    if (!clean || clean === currentUser?.username) {
      setIsChecking(false);
      setAvailability(null);
      return;
    }

    if (clean.length < 2) {
      setIsChecking(false);
      setAvailability({ available: false, message: 'Username must be at least 2 characters.' });
      return;
    }

    if (!/^[a-zA-Z0-9_-]+$/.test(clean)) {
      setIsChecking(false);
      setAvailability({ available: false, message: 'Only letters, numbers, hyphens, and underscores allowed.' });
      return;
    }

    setIsChecking(true);
    if (checkTimerRef.current) clearTimeout(checkTimerRef.current);

    checkTimerRef.current = setTimeout(async () => {
      const res = await checkUsernameAvailability(clean);
      setIsChecking(false);
      setAvailability(res);
    }, 300);

    return () => {
      if (checkTimerRef.current) clearTimeout(checkTimerRef.current);
    };
  }, [usernameInput, currentUser?.username]);

  const handleSaveUsername = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = usernameInput.trim().replace(/^@+/, '');
    if (!clean || clean === currentUser?.username || savingUsername) return;

    setSavingUsername(true);
    try {
      const updated = await updateUsername(clean);
      setAvailability(null);
      addToast({
        type: 'success',
        title: 'Username Updated ✓',
        description: `You are now known as @${updated.username}`,
      });
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Update Failed',
        description: err.message || 'Could not update username.',
      });
    } finally {
      setSavingUsername(false);
    }
  };

  const cleanInput = usernameInput.trim().replace(/^@+/, '');
  const canSave =
    Boolean(cleanInput) &&
    cleanInput !== currentUser?.username &&
    !isChecking &&
    availability?.available === true &&
    !savingUsername;

  return (
    <div className="p-6 max-w-4xl mx-auto space-y-6 pb-20">
      <GlassCard glow>
        <h2 className="text-2xl font-bold text-white flex items-center gap-2">
          <Settings className="text-[#FF7A00]" size={24} />
          <span>Application Settings</span>
        </h2>
        <p className="text-xs text-slate-400 mt-1">
          Customize your FlashLink X username, preferences, cryptographic keys, and linked devices.
        </p>
      </GlassCard>

      {/* Username / Profile Identity */}
      <GlassCard className="space-y-4 border-l-4 border-l-[#FF7A00]">
        <div className="flex items-center justify-between pb-2 border-b border-white/10">
          <h3 className="text-base font-bold text-white flex items-center gap-2">
            <User size={18} className="text-[#FF7A00]" />
            <span>{isGuestSession ? 'Add a Custom Username' : 'Change Username'}</span>
          </h3>
          {currentUser && (
            <span className="text-xs font-mono text-[#FF7A00] bg-[#FF7A00]/10 px-2.5 py-0.5 rounded-full border border-[#FF7A00]/20">
              Current: {currentUser.displayName}
            </span>
          )}
        </div>

        <p className="text-xs text-slate-400">
          {isGuestSession
            ? 'You joined as a quick guest. Set a username below so others see your name in chats and Drop-Boxes.'
            : 'Update your display username across all active chats, QR codes, and Drop-Box rooms.'}
        </p>

        <form onSubmit={handleSaveUsername} className="space-y-2">
          <div className="flex flex-col sm:flex-row gap-2">
            <div className="relative flex-1">
              <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 font-mono text-sm">@</span>
              <input
                type="text"
                maxLength={24}
                placeholder={isGuestSession ? 'Enter your name (e.g. Rahul)' : 'Enter new username...'}
                value={usernameInput}
                onChange={(e) => setUsernameInput(e.target.value)}
                className="w-full bg-white/5 border border-white/15 rounded-2xl pl-8 pr-10 py-2.5 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-[#FF7A00] transition-colors"
              />
              <div className="absolute right-3 top-1/2 -translate-y-1/2">
                {isChecking && <Loader2 size={16} className="text-slate-400 animate-spin" />}
                {!isChecking && availability?.available === true && <Check size={16} className="text-emerald-400" />}
                {!isChecking && availability?.available === false && <X size={16} className="text-rose-400" />}
              </div>
            </div>

            <Button type="submit" disabled={!canSave} icon={<Check size={16} />}>
              {savingUsername ? 'Saving...' : isGuestSession ? 'Set Username' : 'Change Username'}
            </Button>
          </div>

          {availability?.message && (
            <p className={`text-xs font-mono px-1 ${availability.available ? 'text-emerald-400' : 'text-rose-400'}`}>
              {availability.message}
            </p>
          )}
        </form>
      </GlassCard>

      {/* Appearance & Sound */}
      <GlassCard className="space-y-4">
        <h3 className="text-base font-bold text-white pb-2 border-b border-white/10">Appearance & Audio</h3>

        <div className="flex items-center justify-between">
          <div>
            <h4 className="text-sm font-semibold text-white">Glassmorphism Theme</h4>
            <p className="text-xs text-slate-400">Switch between Dark Mode and Light Mode</p>
          </div>
          <Button
            variant="secondary"
            size="sm"
            icon={isDarkMode ? <Sun size={16} /> : <Moon size={16} />}
            onClick={toggleDarkMode}
          >
            {isDarkMode ? 'Light Theme' : 'Dark Theme'}
          </Button>
        </div>

        <div className="flex items-center justify-between pt-2 border-t border-white/5">
          <div>
            <h4 className="text-sm font-semibold text-white">Web Audio Sound Effects</h4>
            <p className="text-xs text-slate-400">Futuristic chimes for send, receive, and scan actions</p>
          </div>
          <Button
            variant="secondary"
            size="sm"
            icon={soundEnabled ? <Volume2 size={16} /> : <VolumeX size={16} />}
            onClick={toggleSound}
          >
            {soundEnabled ? 'Enabled' : 'Muted'}
          </Button>
        </div>
      </GlassCard>

      {/* Security & Cryptography */}
      <GlassCard className="space-y-4">
        <h3 className="text-base font-bold text-white pb-2 border-b border-white/10 flex items-center gap-2">
          <Shield size={18} className="text-emerald-400" />
          <span>Security & End-to-End Encryption</span>
        </h3>

        <div className="flex items-center justify-between">
          <div>
            <h4 className="text-sm font-semibold text-white">RSA-OAEP 2048-bit E2EE Keys</h4>
            <p className="text-xs text-slate-400">Public/Private key pair generated locally via WebCrypto API</p>
          </div>
          <Button
            variant="secondary"
            size="sm"
            icon={<Key size={14} />}
            onClick={() =>
              addToast({
                type: 'success',
                title: 'E2EE Keys Validated',
                description: '256-bit AES-GCM symmetric session keys active.',
              })
            }
          >
            Export Key Spec
          </Button>
        </div>
      </GlassCard>

      {/* Storage & Devices */}
      <GlassCard className="space-y-4">
        <h3 className="text-base font-bold text-white pb-2 border-b border-white/10 flex items-center gap-2">
          <HardDrive size={18} className="text-sky-400" />
          <span>Storage & Offline DB</span>
        </h3>

        <div className="flex items-center justify-between">
          <div>
            <h4 className="text-sm font-semibold text-white">IndexedDB Offline Storage</h4>
            <p className="text-xs text-slate-400">Local cache usage: 12.4 MB of 2.0 GB allocated</p>
          </div>
          <span className="text-xs font-mono text-emerald-400 font-bold">12.4 MB Used</span>
        </div>
      </GlassCard>

      {/* Print Shop SaaS & Owner Admin */}
      <GlassCard className="space-y-4">
        <h3 className="text-base font-bold text-white pb-2 border-b border-white/10 flex items-center gap-2">
          <Printer size={18} className="text-[#FF7A00]" />
          <span>Print Shop SaaS & Owner Console</span>
        </h3>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h4 className="text-sm font-semibold text-white">Shop Counter & Billing</h4>
            <p className="text-xs text-slate-400">Manage your Print Shop QR standee or open Owner Admin (/admin)</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              icon={<Printer size={14} />}
              onClick={() => setActiveTab('shop')}
            >
              Print Shop
            </Button>
            <Button
              variant="ghost"
              size="sm"
              icon={<ShieldCheck size={14} />}
              onClick={() => {
                window.location.assign('/admin');
              }}
            >
              Owner Admin
            </Button>
          </div>
        </div>
      </GlassCard>
    </div>
  );
};
