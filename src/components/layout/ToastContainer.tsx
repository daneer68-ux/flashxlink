import React from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useApp } from '../../context/AppContext';
import { CheckCircle2, AlertCircle, Info, XCircle, X, MessageSquare, ArrowRight } from 'lucide-react';

export const ToastContainer: React.FC = () => {
  const { toasts, removeToast } = useApp();

  const icons = {
    success: <CheckCircle2 className="text-emerald-400 flex-shrink-0" size={20} />,
    info: <Info className="text-sky-400 flex-shrink-0" size={20} />,
    warn: <AlertCircle className="text-amber-400 flex-shrink-0" size={20} />,
    error: <XCircle className="text-rose-400 flex-shrink-0" size={20} />,
    message: <MessageSquare className="text-[#FF7A00] flex-shrink-0" size={20} />,
  };

  return (
    <div className="fixed top-20 right-4 left-4 sm:left-auto sm:right-6 z-50 flex flex-col gap-3 sm:max-w-sm w-auto sm:w-full pointer-events-none">
      <AnimatePresence>
        {toasts.map((toast) => {
          const isClickable = Boolean(toast.onClick);
          return (
            <motion.div
              key={toast.id}
              initial={{ opacity: 0, y: -16, scale: 0.95 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, scale: 0.9, y: -10 }}
              onClick={() => {
                if (toast.onClick) {
                  toast.onClick();
                  removeToast(toast.id);
                }
              }}
              className={`pointer-events-auto backdrop-blur-2xl rounded-2xl p-4 shadow-2xl flex items-start gap-3 transition-all ${
                toast.type === 'message'
                  ? 'bg-[#171A23]/95 border border-[#FF7A00]/50 shadow-flash-glow'
                  : 'bg-[#12141A]/95 border border-white/10'
              } ${isClickable ? 'cursor-pointer hover:border-[#FF7A00] hover:scale-[1.01]' : ''}`}
            >
              <div className="mt-0.5">{icons[toast.type]}</div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h4 className="text-sm font-semibold text-white tracking-tight truncate">{toast.title}</h4>
                  {toast.badge && (
                    <span className="text-[10px] font-mono px-1.5 py-0.5 rounded-md bg-white/10 text-amber-300 border border-white/10">
                      {toast.badge}
                    </span>
                  )}
                </div>
                {toast.description && (
                  <p className="text-xs text-slate-300 line-clamp-2 mt-0.5 break-words">{toast.description}</p>
                )}
                {toast.actionLabel && (
                  <span className="inline-flex items-center gap-1 text-[11px] font-mono text-[#FF7A00] font-semibold mt-1.5">
                    {toast.actionLabel} <ArrowRight size={12} />
                  </span>
                )}
              </div>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  removeToast(toast.id);
                }}
                className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-white/10 flex-shrink-0"
              >
                <X size={16} />
              </button>
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
};
