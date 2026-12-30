import React, { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useApp } from '../../context/AppContext';
import { useTransfer } from '../../context/TransferContext';
import { useChat } from '../../context/ChatContext';
import { Search, Send, QrCode, Clipboard, MessageSquare, Zap } from 'lucide-react';

export const CommandPalette: React.FC = () => {
  const { isCommandPaletteOpen, setCommandPaletteOpen, setActiveTab } = useApp();
  const { setFlashCodeModalOpen, setQRScanModalOpen } = useTransfer();
  const { startNewChatWithFlashId } = useChat();
  const [query, setQuery] = useState<string>('');

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault();
        setCommandPaletteOpen(true);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [setCommandPaletteOpen]);

  if (!isCommandPaletteOpen) return null;

  const actions = [
    {
      id: 'cmd_flashcode',
      title: 'Generate 6-digit FlashCode Transfer',
      category: 'Transfer',
      icon: <Send size={18} className="text-[#FF7A00]" />,
      perform: () => {
        setCommandPaletteOpen(false);
        setFlashCodeModalOpen(true);
      },
    },
    {
      id: 'cmd_scan_qr',
      title: 'Scan QR Code with Camera',
      category: 'Scanner',
      icon: <QrCode size={18} className="text-emerald-400" />,
      perform: () => {
        setCommandPaletteOpen(false);
        setQRScanModalOpen(true);
      },
    },
    {
      id: 'cmd_nav_chat',
      title: 'Open Realtime Encrypted Chat',
      category: 'Navigation',
      icon: <MessageSquare size={18} className="text-sky-400" />,
      perform: () => {
        setActiveTab('chat');
        setCommandPaletteOpen(false);
      },
    },
    {
      id: 'cmd_nav_clipboard',
      title: 'Open Smart Clipboard Hub',
      category: 'Navigation',
      icon: <Clipboard size={18} className="text-amber-400" />,
      perform: () => {
        setActiveTab('clipboard');
        setCommandPaletteOpen(false);
      },
    },
  ];

  const filteredActions = actions.filter((a) =>
    a.title.toLowerCase().includes(query.toLowerCase()) || a.category.toLowerCase().includes(query.toLowerCase())
  );

  return (
    <AnimatePresence>
      <div className="fixed inset-0 z-50 flex items-start justify-center pt-20 px-4">
        {/* Backdrop */}
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={() => setCommandPaletteOpen(false)}
          className="fixed inset-0 bg-black/70 backdrop-blur-md"
        />

        {/* Command Box */}
        <motion.div
          initial={{ opacity: 0, scale: 0.95, y: -10 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.95, y: -10 }}
          className="relative w-full max-w-xl bg-[#12141A]/95 border border-white/15 backdrop-blur-2xl rounded-3xl overflow-hidden shadow-2xl z-10"
        >
          {/* Input Header */}
          <div className="flex items-center gap-3 px-5 py-4 border-b border-white/10">
            <Search className="text-[#FF7A00]" size={20} />
            <input
              type="text"
              autoFocus
              placeholder="Type @username, 6-digit code, or Esc to close..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setCommandPaletteOpen(false);
                  return;
                }
                const clean = query.trim();
                if (e.key === 'Enter' && (clean.startsWith('@') || /^[A-Z0-9]{6}$/i.test(clean))) {
                  startNewChatWithFlashId(clean).then((ok) => {
                    if (ok) setActiveTab('chat');
                  });
                  setCommandPaletteOpen(false);
                }
              }}
              className="w-full bg-transparent text-white text-base focus:outline-none placeholder:text-slate-500 font-medium"
            />
            <kbd className="bg-white/10 text-[10px] font-mono px-2 py-1 rounded-lg text-slate-400">ESC</kbd>
          </div>

          {/* Action Results */}
          <div className="p-3 max-h-80 overflow-y-auto space-y-1">
            {query.startsWith('@Flash-') && (
              <button
                onClick={() => {
                  startNewChatWithFlashId(query);
                  setCommandPaletteOpen(false);
                }}
                className="w-full flex items-center justify-between p-3.5 rounded-2xl bg-[#FF7A00]/15 border border-[#FF7A00]/30 text-white hover:bg-[#FF7A00]/25 transition-all text-left"
              >
                <div className="flex items-center gap-3">
                  <Zap className="text-[#FF7A00]" size={18} />
                  <div>
                    <span className="font-semibold text-sm">Instant Chat with {query}</span>
                    <span className="text-xs text-slate-400 block">Open direct E2EE conversation room</span>
                  </div>
                </div>
                <span className="text-xs font-mono text-[#FF7A00] font-semibold">Press Enter ↵</span>
              </button>
            )}

            {filteredActions.map((action) => (
              <button
                key={action.id}
                onClick={action.perform}
                className="w-full flex items-center justify-between p-3.5 rounded-2xl text-left hover:bg-white/10 text-slate-300 hover:text-white transition-all group"
              >
                <div className="flex items-center gap-3">
                  {action.icon}
                  <span className="text-sm font-medium">{action.title}</span>
                </div>
                <span className="text-[11px] font-mono text-slate-500 group-hover:text-slate-300">
                  {action.category}
                </span>
              </button>
            ))}

            {filteredActions.length === 0 && !query.startsWith('@Flash-') && (
              <div className="p-8 text-center text-slate-500 text-sm">
                No matching command or Flash ID found.
              </div>
            )}
          </div>
        </motion.div>
      </div>
    </AnimatePresence>
  );
};
