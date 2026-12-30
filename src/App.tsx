import React, { useState, useEffect, useRef } from 'react';
import { AppProvider, useApp } from './context/AppContext';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ChatProvider, useChat } from './context/ChatContext';
import { TransferProvider } from './context/TransferContext';
import { ClipboardProvider } from './context/ClipboardContext';
import { Sidebar } from './components/layout/Sidebar';
import { Header } from './components/layout/Header';
import { CommandPalette } from './components/layout/CommandPalette';
import { ToastContainer } from './components/layout/ToastContainer';
import { UsernameSetupView } from './components/auth/UsernameSetupView';
import { ProfileModal } from './components/auth/ProfileModal';
import { HomeView } from './components/home/HomeView';
import { ChatContainer } from './components/chat/ChatContainer';
import { FlashCodeModal } from './components/transfer/FlashCodeModal';
import { QRScanModal } from './components/transfer/QRScanModal';
import { ClipboardView } from './components/clipboard/ClipboardView';
import { SettingsView } from './components/settings/SettingsView';
import { ShopDashboardView } from './components/shop/ShopDashboardView';
import { ShopCustomerView } from './components/shop/ShopCustomerView';
import { AdminView } from './components/admin/AdminView';
import { ErrorBoundary } from './components/common/ErrorBoundary';
import { useTransfer } from './context/TransferContext';
import {
  Loader2,
  Zap,
  AlertTriangle,
  RefreshCw,
  MessageSquare,
  QrCode,
  Clipboard,
  Settings,
  Printer,
} from 'lucide-react';

const MainLayout: React.FC = () => {
  const { activeTab, setActiveTab, addToast } = useApp();
  const { currentUser, socket } = useAuth();
  const { startNewChatWithFlashId, totalUnreadCount } = useChat();
  const { setQRScanModalOpen } = useTransfer();
  const [isProfileModalOpen, setProfileModalOpen] = useState<boolean>(false);
  const hasExecutedPairingRef = useRef<boolean>(false);

  // Auto-route to chat tab when peer connects over Socket.IO
  useEffect(() => {
    if (!socket) return;
    const handleAutoRoute = () => {
      setActiveTab('chat');
    };
    socket.on('auto-route-chat', handleAutoRoute);
    return () => {
      socket.off('auto-route-chat', handleAutoRoute);
    };
  }, [socket, setActiveTab]);

  // Universal /pair Route & Direct Link Handler (Phone Camera, Google Lens, or Web Link)
  useEffect(() => {
    if (!currentUser || hasExecutedPairingRef.current) return;

    const urlParams = new URLSearchParams(window.location.search);
    const code = urlParams.get('code') || urlParams.get('pairCode');
    const targetUser = urlParams.get('with') || urlParams.get('connectTo') || urlParams.get('to') || urlParams.get('user');
    const modeParam = urlParams.get('mode') as 'direct' | 'dropbox' | 'group' | null;
    const isPairRoute = window.location.pathname === '/pair' || code || targetUser;

    if (!isPairRoute || (!code && !targetUser)) return;

    hasExecutedPairingRef.current = true;

    const executePairing = async () => {
      addToast({
        type: 'info',
        title: modeParam === 'dropbox' ? 'Joining Drop-Box 📥' : modeParam === 'group' ? 'Joining Group Chat 👥' : 'Pairing with Device ⚡',
        description: `Connecting devices...`,
      });

      const success = await startNewChatWithFlashId({
        code: code || undefined,
        flashId: targetUser || code || undefined,
        user: targetUser || undefined,
        mode: modeParam || undefined,
      });

      if (success) {
        setActiveTab('chat');
        try {
          window.history.replaceState({}, '', '/');
        } catch (e) {}
      }
    };

    executePairing();
  }, [currentUser]);

  const renderActiveTab = () => {
    switch (activeTab) {
      case 'home': return <HomeView />;
      case 'chat': return <ChatContainer />;
      case 'shop': return <ShopDashboardView />;
      case 'transfer': return <HomeView />;
      case 'clipboard': return <ClipboardView />;
      case 'admin': return <AdminView />;
      case 'settings': return <SettingsView />;
      default: return <HomeView />;
    }
  };

  return (
    <div className="flex h-[100dvh] w-screen overflow-hidden bg-[#0A0B0E] text-slate-100 font-sans">
      <Sidebar onOpenProfile={() => setProfileModalOpen(true)} />

      <div className="flex-1 flex flex-col h-full overflow-hidden relative">
        <Header onOpenProfile={() => setProfileModalOpen(true)} />

        <main className="flex-1 overflow-y-auto pb-16 md:pb-0">
          {renderActiveTab()}
        </main>

        {/* Mobile Bottom Navigation Bar */}
        <nav
          aria-label="Mobile Navigation"
          className="md:hidden fixed bottom-0 left-0 right-0 z-30 h-16 bg-[#0E1015]/95 border-t border-white/10 backdrop-blur-2xl flex items-center justify-between px-1"
        >
          <button
            type="button"
            onClick={() => setActiveTab('home')}
            className={`flex-1 min-w-0 flex flex-col items-center justify-center gap-0.5 px-1 py-1.5 rounded-xl text-[10px] font-medium transition-colors ${
              activeTab === 'home' || activeTab === 'transfer' ? 'text-[#FF7A00]' : 'text-slate-400 hover:text-white'
            }`}
          >
            <Zap size={17} />
            <span className="truncate">Home</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('chat')}
            className={`flex-1 min-w-0 relative flex flex-col items-center justify-center gap-0.5 px-1 py-1.5 rounded-xl text-[10px] font-medium transition-colors ${
              activeTab === 'chat' ? 'text-[#FF7A00]' : 'text-slate-400 hover:text-white'
            }`}
          >
            <MessageSquare size={17} />
            <span className="truncate">Chat</span>
            {totalUnreadCount > 0 && (
              <span className="absolute -top-0.5 right-1 min-w-[16px] h-4 px-1 rounded-full bg-[#FF7A00] text-white text-[9px] font-mono font-bold flex items-center justify-center">
                {totalUnreadCount > 99 ? '99+' : totalUnreadCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('shop')}
            className={`flex-1 min-w-0 flex flex-col items-center justify-center gap-0.5 px-1 py-1.5 rounded-xl text-[10px] font-medium transition-colors ${
              activeTab === 'shop' ? 'text-[#FF7A00]' : 'text-slate-400 hover:text-white'
            }`}
          >
            <Printer size={17} />
            <span className="truncate">Shop</span>
          </button>

          <button
            type="button"
            onClick={() => setQRScanModalOpen(true)}
            className="flex-1 min-w-0 flex flex-col items-center justify-center gap-0.5 px-1 py-1.5 rounded-xl text-[10px] font-medium text-emerald-400 hover:text-emerald-300 transition-colors"
          >
            <QrCode size={17} />
            <span className="truncate">Scan</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('clipboard')}
            className={`flex-1 min-w-0 flex flex-col items-center justify-center gap-0.5 px-1 py-1.5 rounded-xl text-[10px] font-medium transition-colors ${
              activeTab === 'clipboard' ? 'text-[#FF7A00]' : 'text-slate-400 hover:text-white'
            }`}
          >
            <Clipboard size={17} />
            <span className="truncate">Clips</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('settings')}
            className={`flex-1 min-w-0 flex flex-col items-center justify-center gap-0.5 px-1 py-1.5 rounded-xl text-[10px] font-medium transition-colors ${
              activeTab === 'settings' ? 'text-[#FF7A00]' : 'text-slate-400 hover:text-white'
            }`}
          >
            <Settings size={17} />
            <span className="truncate">Settings</span>
          </button>
        </nav>
      </div>

      <CommandPalette />
      <ToastContainer />
      <FlashCodeModal />
      <QRScanModal />
      <ProfileModal isOpen={isProfileModalOpen} onClose={() => setProfileModalOpen(false)} />
    </div>
  );
};

const RootView: React.FC = () => {
  const { currentUser, loading, autoAssignGuest } = useAuth();
  const [isAutoJoining, setIsAutoJoining] = useState<boolean>(false);
  const [joinError, setJoinError] = useState<string | null>(null);
  const [skipPairLoading, setSkipPairLoading] = useState<boolean>(false);
  const attemptedAutoJoinRef = useRef<boolean>(false);

  const cleanPath = window.location.pathname.replace(/\/+$/, '') || '/';
  const shopMatch = cleanPath.match(/^\/s\/([^/]+)$/);
  const isAdminRoute = cleanPath === '/admin';

  if (shopMatch) {
    return (
      <>
        <ShopCustomerView slug={decodeURIComponent(shopMatch[1])} />
        <ToastContainer />
      </>
    );
  }

  if (isAdminRoute) {
    return (
      <>
        <AdminView />
        <ToastContainer />
      </>
    );
  }

  const urlParams = new URLSearchParams(window.location.search);
  const code = urlParams.get('code') || urlParams.get('pairCode');
  const targetUser = urlParams.get('with') || urlParams.get('connectTo') || urlParams.get('to') || urlParams.get('user');
  const isPairRoute = !skipPairLoading && (window.location.pathname === '/pair' || Boolean(code) || Boolean(targetUser));

  const attemptGuestJoin = async () => {
    setJoinError(null);
    setIsAutoJoining(true);
    try {
      await autoAssignGuest('Mobile Device');
    } catch (err: any) {
      console.warn('[Pair] Auto guest assignment failed:', err);
      setJoinError(err?.message || 'Could not reach the FlashLink server. Make sure both devices are on the same Wi-Fi/hotspot and the server is running.');
    } finally {
      setIsAutoJoining(false);
    }
  };

  useEffect(() => {
    if (isPairRoute && !currentUser && !loading && !attemptedAutoJoinRef.current) {
      attemptedAutoJoinRef.current = true;
      attemptGuestJoin();
    }
  }, [currentUser, loading, isPairRoute]);

  if (loading || (isPairRoute && !currentUser)) {
    if (joinError) {
      return (
        <div className="h-screen w-screen bg-[#0A0B0E] flex flex-col items-center justify-center text-slate-300 gap-4 p-6 text-center">
          <div className="w-16 h-16 rounded-3xl bg-rose-500/15 border border-rose-500/30 flex items-center justify-center text-rose-400">
            <AlertTriangle size={32} />
          </div>
          <div className="space-y-1.5 max-w-sm">
            <h2 className="text-base sm:text-lg font-bold text-white">Connection Failed</h2>
            <p className="text-xs text-slate-400 leading-relaxed">{joinError}</p>
          </div>
          <div className="flex gap-3 pt-2">
            <button
              onClick={attemptGuestJoin}
              disabled={isAutoJoining}
              className="px-4 py-2.5 rounded-2xl bg-[#FF7A00] hover:bg-orange-600 text-white text-xs font-semibold flex items-center gap-2 transition-all"
            >
              <RefreshCw size={14} className={isAutoJoining ? 'animate-spin' : ''} />
              {isAutoJoining ? 'Retrying...' : 'Retry Connection'}
            </button>
            <button
              onClick={() => setSkipPairLoading(true)}
              className="px-4 py-2.5 rounded-2xl bg-white/10 hover:bg-white/15 text-slate-200 text-xs font-semibold transition-all"
            >
              Open Setup Manually
            </button>
          </div>
        </div>
      );
    }

    return (
      <div className="h-screen w-screen bg-[#0A0B0E] flex flex-col items-center justify-center text-slate-400 gap-4 select-none p-6 text-center">
        <div className="w-16 h-16 rounded-3xl bg-[#FF7A00]/20 border border-[#FF7A00]/30 flex items-center justify-center text-[#FF7A00] shadow-flash-glow animate-pulse">
          <Zap size={32} />
        </div>
        <div className="space-y-1">
          <h2 className="text-base sm:text-lg font-bold text-white tracking-wide">
            {code ? `Connecting to Pair Code ${code}...` : targetUser ? `Connecting to @${targetUser}...` : 'Initializing FlashLink Session...'}
          </h2>
          <p className="text-xs text-slate-400 font-mono">
            Direct Instant P2P Sync
          </p>
        </div>
        <Loader2 className="animate-spin text-[#FF7A00]" size={24} />
      </div>
    );
  }

  if (!currentUser) {
    return <UsernameSetupView />;
  }

  return <MainLayout />;
};

export const App: React.FC = () => {
  return (
    <ErrorBoundary>
      <AppProvider>
        <AuthProvider>
          <ChatProvider>
            <TransferProvider>
              <ClipboardProvider>
                <RootView />
              </ClipboardProvider>
            </TransferProvider>
          </ChatProvider>
        </AuthProvider>
      </AppProvider>
    </ErrorBoundary>
  );
};

export default App;
