import React, { useState, useEffect, useRef } from 'react';
import { useAuth } from '../../context/AuthContext';
import { Zap, Check, X, Loader2, ArrowRight, ShieldCheck, User } from 'lucide-react';

interface UsernameSetupViewProps {
  onSuccess?: (username: string) => void;
  targetConnectUser?: string | null;
}

export const UsernameSetupView: React.FC<UsernameSetupViewProps> = ({
  onSuccess,
  targetConnectUser,
}) => {
  const { checkUsernameAvailability, setupUsername } = useAuth();
  const [username, setUsername] = useState<string>('');
  const [isChecking, setIsChecking] = useState<boolean>(false);
  const [isAvailable, setIsAvailable] = useState<boolean | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState<boolean>(false);

  const checkTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  useEffect(() => {
    const trimmed = username.trim().replace(/^@+/, '');

    if (!trimmed) {
      setIsChecking(false);
      setIsAvailable(null);
      setErrorMessage(null);
      return;
    }

    if (trimmed.length < 2) {
      setIsChecking(false);
      setIsAvailable(false);
      setErrorMessage('Username must be at least 2 characters.');
      return;
    }

    if (!/^[a-zA-Z0-9_-]+$/.test(trimmed)) {
      setIsChecking(false);
      setIsAvailable(false);
      setErrorMessage('Only letters, numbers, hyphens, and underscores are allowed.');
      return;
    }

    setIsChecking(true);
    setIsAvailable(null);
    setErrorMessage(null);

    if (checkTimeoutRef.current) clearTimeout(checkTimeoutRef.current);

    checkTimeoutRef.current = setTimeout(async () => {
      try {
        const res = await checkUsernameAvailability(trimmed);
        setIsChecking(false);
        setIsAvailable(res.available);
        if (!res.available) {
          setErrorMessage(res.message || 'Username not available. Please choose another.');
        } else {
          setErrorMessage(null);
        }
      } catch (err: any) {
        setIsChecking(false);
        setIsAvailable(false);
        setErrorMessage('Error checking availability. Please try again.');
      }
    }, 250);

    return () => {
      if (checkTimeoutRef.current) clearTimeout(checkTimeoutRef.current);
    };
  }, [username]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = username.trim().replace(/^@+/, '');
    if (!clean || !isAvailable || isChecking || submitting) return;

    setSubmitting(true);
    try {
      await setupUsername(clean);
      if (onSuccess) {
        onSuccess(clean);
      }
    } catch (err: any) {
      setErrorMessage(err.message || 'Failed to setup username.');
      setIsAvailable(false);
    } finally {
      setSubmitting(false);
    }
  };

  const isButtonDisabled = !username.trim() || isChecking || isAvailable !== true || submitting;

  return (
    <div className="min-h-screen w-screen bg-[#0A0B0E] flex flex-col items-center justify-center p-4 sm:p-6 select-none relative overflow-hidden">
      {/* Subtle Background Glows */}
      <div className="absolute -top-40 -left-40 w-96 h-96 bg-[#FF7A00]/10 rounded-full blur-3xl pointer-events-none" />
      <div className="absolute -bottom-40 -right-40 w-96 h-96 bg-emerald-500/10 rounded-full blur-3xl pointer-events-none" />

      <div className="w-full max-w-md bg-[#12141A]/90 border border-white/10 backdrop-blur-2xl rounded-3xl p-6 sm:p-8 shadow-2xl relative z-10 space-y-6">
        
        {/* Brand Icon */}
        <div className="text-center space-y-3">
          <div className="w-16 h-16 bg-gradient-to-tr from-[#FF7A00] to-amber-400 rounded-3xl flex items-center justify-center mx-auto shadow-flash-glow">
            <Zap className="text-white fill-white" size={32} />
          </div>

          <div>
            <h1 className="text-2xl sm:text-3xl font-extrabold text-white tracking-tight">
              Choose a Username
            </h1>
            <p className="text-xs sm:text-sm text-slate-400 mt-1.5">
              Pick a unique handle to share files and start instant peer-to-peer chats.
            </p>
          </div>

          {targetConnectUser && (
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#FF7A00]/15 border border-[#FF7A00]/30 text-xs font-mono text-[#FF7A00]">
              <Zap size={12} />
              <span>Connecting with <strong>{targetConnectUser}</strong> after entry</span>
            </div>
          )}
        </div>

        {/* Username Input Form */}
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-slate-300 block ml-1">
              Username
            </label>

            <div className="relative flex items-center">
              <span className="absolute left-4 text-slate-500 font-mono text-base font-bold select-none">
                @
              </span>

              <input
                type="text"
                autoFocus
                maxLength={24}
                placeholder="alex"
                value={username}
                onChange={(e) => setUsername(e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, ''))}
                className={`w-full bg-white/5 border rounded-2xl pl-9 pr-11 py-3.5 text-base font-medium text-white placeholder-slate-600 focus:outline-none transition-all ${
                  errorMessage
                    ? 'border-rose-500/80 focus:border-rose-500 shadow-rose-500/10'
                    : isAvailable === true
                    ? 'border-emerald-500/80 focus:border-emerald-500 shadow-emerald-500/10'
                    : 'border-white/10 focus:border-[#FF7A00]'
                }`}
              />

              {/* Real-time Indicator Status Icon */}
              <div className="absolute right-3.5 flex items-center justify-center">
                {isChecking && <Loader2 size={20} className="animate-spin text-slate-400" />}
                {!isChecking && isAvailable === true && (
                  <div className="w-6 h-6 rounded-full bg-emerald-500/20 text-emerald-400 flex items-center justify-center">
                    <Check size={14} className="stroke-[3]" />
                  </div>
                )}
                {!isChecking && errorMessage && (
                  <div className="w-6 h-6 rounded-full bg-rose-500/20 text-rose-400 flex items-center justify-center">
                    <X size={14} className="stroke-[3]" />
                  </div>
                )}
              </div>
            </div>

            {/* Inline Error or Success Status Message */}
            <div className="min-h-[20px] px-1">
              {errorMessage && (
                <p className="text-xs font-semibold text-rose-400 flex items-center gap-1.5 animate-fadeIn">
                  <span>{errorMessage}</span>
                </p>
              )}
              {!errorMessage && isAvailable === true && (
                <p className="text-xs font-semibold text-emerald-400 flex items-center gap-1.5 animate-fadeIn">
                  <span>Username available</span>
                </p>
              )}
            </div>
          </div>

          {/* Continue / Enter Button */}
          <button
            type="submit"
            disabled={isButtonDisabled}
            className={`w-full py-4 px-6 rounded-2xl font-bold text-sm sm:text-base flex items-center justify-center gap-2 transition-all duration-200 ${
              isButtonDisabled
                ? 'bg-white/5 text-slate-500 border border-white/5 cursor-not-allowed'
                : 'bg-gradient-to-r from-[#FF7A00] to-orange-500 hover:from-orange-500 hover:to-[#FF7A00] text-white shadow-flash-glow active:scale-[0.99] cursor-pointer'
            }`}
          >
            {submitting ? (
              <>
                <Loader2 size={18} className="animate-spin" />
                <span>Setting up workspace...</span>
              </>
            ) : (
              <>
                <span>Continue</span>
                <ArrowRight size={18} />
              </>
            )}
          </button>
        </form>

        {/* Minimal Footer Info */}
        <div className="pt-2 border-t border-white/10 flex items-center justify-center gap-2 text-xs text-slate-500 font-mono">
          <ShieldCheck size={14} className="text-emerald-400" />
          <span>No password or email required • Instant P2P</span>
        </div>
      </div>
    </div>
  );
};
