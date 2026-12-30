import React, { useState } from 'react';
import { GlassCard } from '../common/GlassCard';
import { Button } from '../common/Button';
import { useClipboard } from '../../context/ClipboardContext';
import { Clipboard, Copy, Plus, Code, Link, Lock, FileText } from 'lucide-react';

export const ClipboardView: React.FC = () => {
  const { clipboardItems, addClipboardText, copyItemToSystemClipboard } = useClipboard();
  const [newText, setNewText] = useState<string>('');

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newText.trim()) return;
    await addClipboardText(newText);
    setNewText('');
  };

  const getCategoryBadge = (category: string) => {
    switch (category) {
      case 'url':
        return <span className="text-xs font-mono text-sky-400 bg-sky-500/10 px-2 py-0.5 rounded-full border border-sky-500/20 flex items-center gap-1"><Link size={12} /> URL</span>;
      case 'code':
        return <span className="text-xs font-mono text-purple-400 bg-purple-500/10 px-2 py-0.5 rounded-full border border-purple-500/20 flex items-center gap-1"><Code size={12} /> Code Snippet</span>;
      case 'otp':
      case 'password':
        return <span className="text-xs font-mono text-amber-400 bg-amber-500/10 px-2 py-0.5 rounded-full border border-amber-500/20 flex items-center gap-1"><Lock size={12} /> Confidential / OTP</span>;
      default:
        return <span className="text-xs font-mono text-slate-400 bg-white/5 px-2 py-0.5 rounded-full border border-white/10 flex items-center gap-1"><FileText size={12} /> Text</span>;
    }
  };

  return (
    <div className="p-6 max-w-6xl mx-auto space-y-6">
      {/* Header Banner */}
      <GlassCard glow>
        <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
          <div>
            <h2 className="text-2xl font-bold text-white flex items-center gap-2">
              <Clipboard className="text-[#FF7A00]" size={24} />
              <span>Smart Clipboard Sync</span>
            </h2>
            <p className="text-xs text-slate-400 mt-1">
              Cross-device instant sync for Text, URLs, Code, OTPs, and Passwords.
            </p>
          </div>

          <form onSubmit={handleAdd} className="flex gap-2 w-full md:w-auto">
            <input
              type="text"
              placeholder="Paste text or URL to sync..."
              value={newText}
              onChange={(e) => setNewText(e.target.value)}
              className="glass-input rounded-2xl px-4 py-2.5 text-sm w-full md:w-80 focus:outline-none"
            />
            <Button type="submit" icon={<Plus size={18} />}>
              Add Item
            </Button>
          </form>
        </div>
      </GlassCard>

      {/* Clipboard Items Feed */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {clipboardItems.map((item) => {
          return (
            <GlassCard hoverable key={item.id} className="flex flex-col justify-between space-y-4">
              <div className="flex items-center justify-between">
                {getCategoryBadge(item.category)}
                <span className="text-[10px] font-mono text-slate-400">
                  {new Date(item.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                </span>
              </div>

              <div className="p-3.5 bg-black/40 rounded-2xl border border-white/10 font-mono text-xs text-slate-200 break-all overflow-hidden max-h-32">
                {item.category === 'code' ? (
                  <pre className="whitespace-pre-wrap">{item.content}</pre>
                ) : (
                  <p>{item.content}</p>
                )}
              </div>

              <div className="flex items-center justify-between pt-2 border-t border-white/5 text-xs text-slate-400">
                <span className="font-mono text-[10px] text-emerald-400">
                  ● Synced to Paired Devices
                </span>

                <Button
                  size="sm"
                  variant="secondary"
                  icon={<Copy size={14} />}
                  onClick={() => copyItemToSystemClipboard(item)}
                >
                  Copy
                </Button>
              </div>
            </GlassCard>
          );
        })}

        {clipboardItems.length === 0 && (
          <div className="md:col-span-2 text-center py-12 text-slate-500 text-xs">
            No clipboard items yet. Add text above or copy text on a paired device to sync instantly.
          </div>
        )}
      </div>
    </div>
  );
};
