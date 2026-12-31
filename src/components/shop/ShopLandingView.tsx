import React, { useState } from 'react';
import { Printer, ArrowRight, CheckCircle2, Lock } from 'lucide-react';
import { Button } from '../common/Button';
import { GlassCard } from '../common/GlassCard';
import { useAuth } from '../../context/AuthContext';
import { useApp } from '../../context/AppContext';
import { apiService } from '../../services/apiService';

interface ShopLandingViewProps {
  onShopReady: () => void;
}

export const ShopLandingView: React.FC<ShopLandingViewProps> = ({ onShopReady }) => {
  const { currentUser, setupUsername, loginWithCredentials } = useAuth();
  const { addToast } = useApp();

  const [mode, setMode] = useState<'overview' | 'create' | 'signin'>('overview');

  // Create shop state
  const [shopName, setShopName] = useState('');
  const [handle, setHandle] = useState('');
  const [pin, setPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');

  // Sign in state
  const [loginHandle, setLoginHandle] = useState('');
  const [loginPin, setLoginPin] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const needsNewAccount = !currentUser;

  const handleCreateShop = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const cleanShopName = shopName.trim();
    const cleanPin = pin.trim();
    if (cleanShopName.length < 2) {
      setError('Enter a shop name (at least 2 characters).');
      return;
    }
    if (!/^\d{6}$/.test(cleanPin)) {
      setError('Owner PIN must be exactly 6 digits.');
      return;
    }
    if (cleanPin !== confirmPin.trim()) {
      setError('PINs do not match.');
      return;
    }

    setSubmitting(true);
    try {
      if (needsNewAccount) {
        const cleanHandle = handle.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
        if (cleanHandle.length < 2) {
          throw new Error('Shop handle must be at least 2 letters or numbers.');
        }
        await setupUsername(cleanHandle, cleanShopName, {
          accountType: 'shop',
          pin: cleanPin,
        });
      }

      await apiService.post('/shop/setup', {
        name: cleanShopName,
        pin: cleanPin,
      });

      addToast({
        type: 'success',
        title: 'Print Shop Created',
        description: 'Your counter QR is ready.',
      });
      onShopReady();
    } catch (err: any) {
      setError(err?.message || 'Could not create your print shop.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleOwnerSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const cleanHandle = loginHandle.trim().toLowerCase().replace(/^@+/, '');
    const cleanPin = loginPin.trim();
    if (!cleanHandle) {
      setError('Enter your shop handle.');
      return;
    }
    if (!/^\d{6}$/.test(cleanPin)) {
      setError('Enter your 6-digit PIN.');
      return;
    }

    setSubmitting(true);
    try {
      await loginWithCredentials({ username: cleanHandle, pin: cleanPin });
      addToast({ type: 'success', title: 'Signed In' });
      onShopReady();
    } catch (err: any) {
      setError(err?.message || 'Sign in failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen w-full bg-[#F2F2F7] text-[#1C1C1E] py-8 px-4">
      <div className="max-w-lg mx-auto space-y-5">
        {/* Clean Brand Header */}
        <div className="flex items-center justify-between px-1">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-[12px] bg-[#007AFF] flex items-center justify-center text-white">
              <Printer size={20} />
            </div>
            <div>
              <h1 className="text-lg font-bold text-[#1C1C1E] leading-tight">FlashLink X</h1>
              <p className="text-xs text-[#6E6E73]">Print Shop Counter</p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              setError(null);
              setMode((m) => (m === 'signin' ? 'overview' : 'signin'));
            }}
            className="min-h-[44px] px-3 text-[15px] font-medium text-[#007AFF]"
          >
            {mode === 'signin' ? 'Back' : 'Owner Sign In'}
          </button>
        </div>

        {/* Main Hero & Headline */}
        {mode === 'overview' && (
          <>
            <GlassCard className="space-y-4">
              <h2 className="text-[26px] font-bold leading-tight text-[#1C1C1E]">
                Customers scan your QR and send files to print.
              </h2>

              <Button
                variant="primary"
                size="lg"
                className="w-full"
                icon={<ArrowRight size={18} />}
                onClick={() => {
                  setError(null);
                  setMode('create');
                }}
              >
                Create my shop
              </Button>
            </GlassCard>

            {/* 3 Simple Steps */}
            <div className="space-y-1.5">
              <div className="px-2 text-xs font-semibold uppercase tracking-wide text-[#6E6E73]">
                How It Works
              </div>
              <GlassCard className="p-0 overflow-hidden divide-y divide-[#E5E5EA]">
                {[
                  {
                    step: '1',
                    title: 'Put your shop QR on the counter',
                    desc: 'Get one permanent shop link and printable QR code.',
                  },
                  {
                    step: '2',
                    title: 'Customers scan and upload',
                    desc: 'They choose copies, B&W or colour, single or double side. No login needed.',
                  },
                  {
                    step: '3',
                    title: 'Open and print from Today’s queue',
                    desc: 'New drops appear at the top with quick Open and Download.',
                  },
                ].map((item) => (
                  <div key={item.step} className="p-4 flex items-start gap-3">
                    <div className="w-7 h-7 rounded-full bg-[#F2F2F7] text-[#007AFF] font-bold text-sm flex items-center justify-center shrink-0 mt-0.5">
                      {item.step}
                    </div>
                    <div>
                      <div className="text-[15px] font-semibold text-[#1C1C1E]">{item.title}</div>
                      <div className="text-xs text-[#6E6E73] mt-0.5">{item.desc}</div>
                    </div>
                  </div>
                ))}
              </GlassCard>
            </div>

            {/* Pricing Card */}
            <div className="space-y-1.5">
              <div className="px-2 text-xs font-semibold uppercase tracking-wide text-[#6E6E73]">
                Simple Pricing
              </div>
              <GlassCard className="p-0 overflow-hidden divide-y divide-[#E5E5EA]">
                <div className="p-4 flex items-center justify-between gap-3">
                  <div>
                    <div className="text-[15px] font-semibold text-[#1C1C1E]">Free</div>
                    <div className="text-xs text-[#6E6E73] mt-0.5">
                      20 files/day, 15 MB per file
                    </div>
                  </div>
                  <div className="text-lg font-bold text-[#1C1C1E]">₹0</div>
                </div>

                <div className="p-4 flex items-center justify-between gap-3">
                  <div>
                    <div className="text-[15px] font-semibold text-[#1C1C1E] flex items-center gap-1.5">
                      Standard
                      <CheckCircle2 size={15} className="text-[#007AFF]" />
                    </div>
                    <div className="text-xs text-[#6E6E73] mt-0.5">
                      Unlimited files and file size
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="text-lg font-bold text-[#1C1C1E]">₹169/month</div>
                  </div>
                </div>
              </GlassCard>
            </div>

            <div className="text-center pt-1">
              <a href="/chat" className="inline-flex items-center min-h-[44px] px-3 text-sm text-[#007AFF]">
                Chat with friends
              </a>
            </div>
          </>
        )}

        {/* Create My Shop Form (Enforces Required 6-digit Owner PIN) */}
        {mode === 'create' && (
          <GlassCard className="space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-[#E5E5EA]">
              <h2 className="text-lg font-bold text-[#1C1C1E]">Create Your Print Shop</h2>
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setMode('overview');
                }}
                className="text-sm font-medium text-[#007AFF] min-h-[44px] px-2"
              >
                Cancel
              </button>
            </div>

            <form onSubmit={handleCreateShop} className="space-y-3.5">
              <div>
                <label className="text-xs font-medium text-[#6E6E73] block mb-1">Shop Name</label>
                <input
                  type="text"
                  value={shopName}
                  onChange={(e) => setShopName(e.target.value)}
                  placeholder="e.g. Metro Xerox & Prints"
                  required
                  minLength={2}
                  maxLength={60}
                  className="w-full ios-input px-3.5 py-2.5 text-[15px]"
                />
              </div>

              {needsNewAccount && (
                <div>
                  <label className="text-xs font-medium text-[#6E6E73] block mb-1">
                    Shop Handle (used for sign-in and link)
                  </label>
                  <input
                    type="text"
                    value={handle}
                    onChange={(e) => setHandle(e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, ''))}
                    placeholder="e.g. metroprints"
                    required
                    minLength={2}
                    maxLength={24}
                    className="w-full ios-input px-3.5 py-2.5 text-[15px]"
                  />
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-medium text-[#6E6E73] block mb-1">
                    6-Digit Owner PIN
                  </label>
                  <input
                    type="password"
                    inputMode="numeric"
                    maxLength={6}
                    value={pin}
                    onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="6 digits"
                    required
                    className="w-full ios-input px-3.5 py-2.5 text-[15px]"
                  />
                </div>
                <div>
                  <label className="text-xs font-medium text-[#6E6E73] block mb-1">
                    Confirm PIN
                  </label>
                  <input
                    type="password"
                    inputMode="numeric"
                    maxLength={6}
                    value={confirmPin}
                    onChange={(e) => setConfirmPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="Repeat 6 digits"
                    required
                    className="w-full ios-input px-3.5 py-2.5 text-[15px]"
                  />
                </div>
              </div>

              <div className="rounded-[12px] bg-[#F2F2F7] px-3.5 py-2.5 text-xs text-[#6E6E73] flex items-center gap-2">
                <Lock size={14} className="text-[#007AFF] shrink-0" />
                <span>Your 6-digit PIN is hashed and protects your shop on new devices.</span>
              </div>

              {error && (
                <div className="rounded-[12px] bg-[#FFF2F2] border border-[#FF3B30]/30 px-3.5 py-2.5 text-xs text-[#FF3B30]">
                  {error}
                </div>
              )}

              <Button type="submit" variant="primary" size="lg" className="w-full" disabled={submitting}>
                {submitting ? 'Creating Shop...' : 'Create my shop'}
              </Button>
            </form>
          </GlassCard>
        )}

        {/* Owner Sign In Form (Handle + 6-digit PIN) */}
        {mode === 'signin' && (
          <GlassCard className="space-y-4">
            <div className="pb-3 border-b border-[#E5E5EA]">
              <h2 className="text-lg font-bold text-[#1C1C1E]">Owner Sign In</h2>
              <p className="text-xs text-[#6E6E73] mt-0.5">
                Enter your shop handle and 6-digit owner PIN.
              </p>
            </div>

            <form onSubmit={handleOwnerSignIn} className="space-y-3.5">
              <div>
                <label className="text-xs font-medium text-[#6E6E73] block mb-1">Shop Handle</label>
                <input
                  type="text"
                  value={loginHandle}
                  onChange={(e) => setLoginHandle(e.target.value.toLowerCase().replace(/^@+/, ''))}
                  placeholder="e.g. metroprints"
                  required
                  className="w-full ios-input px-3.5 py-2.5 text-[15px]"
                />
              </div>

              <div>
                <label className="text-xs font-medium text-[#6E6E73] block mb-1">
                  6-Digit Owner PIN
                </label>
                <input
                  type="password"
                  inputMode="numeric"
                  maxLength={6}
                  value={loginPin}
                  onChange={(e) => setLoginPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="6 digits"
                  required
                  className="w-full ios-input px-3.5 py-2.5 text-[15px]"
                />
              </div>

              {error && (
                <div className="rounded-[12px] bg-[#FFF2F2] border border-[#FF3B30]/30 px-3.5 py-2.5 text-xs text-[#FF3B30]">
                  {error}
                </div>
              )}

              <Button type="submit" variant="primary" size="lg" className="w-full" disabled={submitting}>
                {submitting ? 'Signing In...' : 'Sign In'}
              </Button>
            </form>
          </GlassCard>
        )}
      </div>
    </div>
  );
};
