import React from 'react';
import { useApp } from '../../context/AppContext';
import { useAuth } from '../../context/AuthContext';
import { useTransfer } from '../../context/TransferContext';
import { useChat } from '../../context/ChatContext';
import { Search, QrCode, Send, Moon, Sun, Volume2, VolumeX, MessageSquare, Settings } from 'lucide-react';

export const Header: React.FC<{ onOpenProfile?: () => void }> = ({ onOpenProfile }) => {
  const { activeTab, setActiveTab, setCommandPaletteOpen, isDarkMode, toggleDarkMode, soundEnabled, toggleSound } = useApp();
  const { currentUser } = useAuth();
  const { setFlashCodeModalOpen, setQRScanModalOpen } = useTransfer();
  const { totalUnreadCount } = useChat();

  return (
    <header className="h-16 border-b border-white/10 px-3 sm:px-6 flex items-center justify-between bg-[#0A0B0E]/80 backdrop-blur-xl z-20 gap-2">
      {/* Search trigger (Raycast style) */}
      <button
        onClick={() => setCommandPaletteOpen(true)}
        className="flex items-center gap-2 sm:gap-3 bg-white/5 border border-white/10 hover:border-white/20 text-slate-400 hover:text-slate-200 px-3 sm:px-4 py-2 rounded-2xl text-xs sm:text-sm w-32 sm:w-64 md:w-72 transition-all duration-200"
      >
        <Search size={16} className="text-slate-400 flex-shrink-0" />
        <span className="flex-1 text-left truncate">Search...</span>
        <kbd className="hidden sm:inline-block bg-white/10 text-[10px] font-mono px-2 py-0.5 rounded-lg border border-white/10 text-slate-300">
          ⌘K
        </kbd>
      </button>

      {/* Header Actions */}
      <div className="flex items-center gap-1.5 sm:gap-2.5">
        {/* Live Unread Messages Jump Pill */}
        <button
          onClick={() => setActiveTab('chat')}
          className={`relative flex items-center gap-1.5 px-2.5 sm:px-3 py-2 rounded-2xl text-xs font-semibold transition-all duration-200 border ${
            totalUnreadCount > 0
              ? 'bg-[#FF7A00]/20 text-white border-[#FF7A00]/50 shadow-flash-glow'
              : 'bg-white/5 hover:bg-white/10 text-slate-300 border-white/10'
          }`}
          title="Open Chats"
        >
          <MessageSquare size={16} className={totalUnreadCount > 0 ? 'text-[#FF7A00]' : ''} />
          <span className="hidden md:inline">Chat</span>
          {totalUnreadCount > 0 && (
            <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-[#FF7A00] text-white text-[10px] font-mono font-bold flex items-center justify-center animate-pulse">
              {totalUnreadCount}
            </span>
          )}
        </button>

        <button
          onClick={() => setFlashCodeModalOpen(true)}
          className="flex items-center gap-1.5 px-2.5 sm:px-3.5 py-2 bg-[#FF7A00]/15 hover:bg-[#FF7A00]/25 text-[#FF7A00] border border-[#FF7A00]/30 rounded-2xl text-xs sm:text-sm font-semibold transition-all duration-200"
          title="FlashCode"
        >
          <Send size={16} />
          <span className="hidden sm:inline">FlashCode</span>
        </button>

        <button
          onClick={() => setQRScanModalOpen(true)}
          className="flex items-center gap-1.5 px-2.5 sm:px-3.5 py-2 bg-white/5 hover:bg-white/10 border border-white/10 text-white rounded-2xl text-xs sm:text-sm font-medium transition-all duration-200"
          title="Scan QR"
        >
          <QrCode size={16} />
          <span className="hidden sm:inline">Scan QR</span>
        </button>

        {/* Mobile-accessible Settings button */}
        <button
          onClick={() => setActiveTab('settings')}
          className={`p-2 rounded-2xl transition-colors md:hidden ${
            activeTab === 'settings'
              ? 'bg-[#FF7A00] text-white'
              : 'text-slate-400 hover:text-white hover:bg-white/10'
          }`}
          title="Settings"
        >
          <Settings size={18} />
        </button>

        <div className="h-5 w-px bg-white/10 mx-0.5 hidden sm:block" />

        <button
          onClick={toggleSound}
          className="p-2 text-slate-400 hover:text-white rounded-2xl hover:bg-white/10 transition-colors hidden sm:flex"
          title="Toggle Sound Effects"
        >
          {soundEnabled ? <Volume2 size={18} /> : <VolumeX size={18} />}
        </button>

        <button
          onClick={toggleDarkMode}
          className="p-2 text-slate-400 hover:text-white rounded-2xl hover:bg-white/10 transition-colors hidden sm:flex"
          title="Toggle Theme"
        >
          {isDarkMode ? <Sun size={18} /> : <Moon size={18} />}
        </button>

        {/* Profile quick button (accessible on mobile too!) */}
        {currentUser && onOpenProfile && (
          <button
            onClick={onOpenProfile}
            className="w-8 h-8 rounded-xl bg-gradient-to-br from-amber-400 to-[#FF7A00] flex items-center justify-center font-bold text-white text-xs shadow-sm md:hidden flex-shrink-0"
            title="Profile & QR"
          >
            {(currentUser.displayName || currentUser.username).charAt(0).toUpperCase()}
          </button>
        )}
      </div>
    </header>
  );
};
