import React from 'react';
import { useApp, ActiveTab } from '../../context/AppContext';
import { useAuth } from '../../context/AuthContext';
import { useChat } from '../../context/ChatContext';
import { 
  Zap, 
  MessageSquare, 
  Send, 
  Clipboard, 
  Settings,
  QrCode,
  Sparkles,
  Printer
} from 'lucide-react';

export const Sidebar: React.FC<{ onOpenProfile: () => void }> = ({
  onOpenProfile,
}) => {
  const { activeTab, setActiveTab } = useApp();
  const { currentUser } = useAuth();
  const { totalUnreadCount } = useChat();

  const navItems: { id: ActiveTab; label: string; icon: React.ReactNode; badge?: string }[] = [
    { id: 'home', label: 'Command Center', icon: <Zap size={20} /> },
    { id: 'chat', label: 'Realtime Chat', icon: <MessageSquare size={20} />, badge: 'E2EE' },
    { id: 'shop', label: 'Print Shop', icon: <Printer size={20} />, badge: 'QR' },
    { id: 'transfer', label: 'FlashCode P2P', icon: <Send size={20} /> },
    { id: 'clipboard', label: 'Smart Clipboard', icon: <Clipboard size={20} /> },
    { id: 'settings', label: 'Settings', icon: <Settings size={20} /> },
  ];

  return (
    <aside className="w-64 h-screen bg-[#0E1015]/90 border-r border-white/10 flex flex-col justify-between p-4 flex-shrink-0 backdrop-blur-2xl z-30 select-none hidden md:flex">
      {/* Brand Header */}
      <div>
        <div className="flex items-center gap-3 px-3 py-3 mb-6">
          <div className="w-10 h-10 bg-gradient-to-tr from-[#FF7A00] to-amber-400 rounded-2xl flex items-center justify-center shadow-flash-glow">
            <Zap className="text-white fill-white" size={22} />
          </div>
          <div>
            <h1 className="font-extrabold text-lg text-white tracking-tight flex items-center gap-1.5">
              FlashLink <span className="text-[#FF7A00]">X</span>
            </h1>
            <span className="text-[10px] text-slate-400 font-mono uppercase tracking-widest block -mt-1">
              Sub-2s Direct Share
            </span>
          </div>
        </div>

        {/* Navigation List */}
        <nav className="space-y-1.5">
          {navItems.map((item) => {
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => setActiveTab(item.id)}
                className={`w-full flex items-center justify-between px-3.5 py-3 rounded-2xl font-medium text-sm transition-all duration-200 ${
                  isActive
                    ? 'bg-[#FF7A00] text-white shadow-flash-glow font-semibold'
                    : 'text-slate-400 hover:text-white hover:bg-white/5'
                }`}
              >
                <div className="flex items-center gap-3">
                  <span className={isActive ? 'text-white' : 'text-slate-400'}>{item.icon}</span>
                  <span>{item.label}</span>
                </div>
                {item.id === 'chat' && totalUnreadCount > 0 ? (
                  <span className="text-[11px] font-mono font-bold px-2 py-0.5 rounded-full bg-[#FF7A00] text-white shadow-flash-glow animate-pulse">
                    {totalUnreadCount}
                  </span>
                ) : item.badge ? (
                  <span
                    className={`text-[10px] font-mono px-2 py-0.5 rounded-full ${
                      isActive
                        ? 'bg-white/20 text-white'
                        : 'bg-white/10 text-slate-400'
                    }`}
                  >
                    {item.badge}
                  </span>
                ) : null}
              </button>
            );
          })}
        </nav>
      </div>

      {/* User Profile Badge */}
      <div className="pt-4 border-t border-white/10">
        {currentUser && (
          <div
            onClick={onOpenProfile}
            className="flex items-center justify-between p-3 rounded-2xl bg-white/5 hover:bg-white/10 border border-white/10 cursor-pointer transition-all duration-200"
          >
            <div className="flex items-center gap-3 min-w-0">
              <div className="relative">
                <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-amber-400 to-[#FF7A00] flex items-center justify-center font-bold text-white">
                  {(currentUser.displayName || currentUser.username).charAt(0).toUpperCase()}
                </div>
                <span className="absolute -bottom-0.5 -right-0.5 w-3 h-3 bg-emerald-500 rounded-full border-2 border-[#0E1015]" />
              </div>
              <div className="min-w-0">
                <h4 className="text-xs font-semibold text-white truncate">
                  {currentUser.displayName || currentUser.username}
                </h4>
                <p className="text-[11px] font-mono text-[#FF7A00] truncate">
                  @{currentUser.username}
                </p>
              </div>
            </div>
            <QrCode size={18} className="text-slate-400 hover:text-white flex-shrink-0" />
          </div>
        )}
      </div>
    </aside>
  );
};
