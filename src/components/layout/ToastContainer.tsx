import React from 'react';
import { useApp } from '../../context/AppContext';
import { CheckCircle2, AlertCircle, Info, XCircle, X, MessageSquare } from 'lucide-react';

export const ToastContainer: React.FC = () => {
  const { toasts, removeToast } = useApp();

  const icons = {
    success: <CheckCircle2 className="text-[#34C759] flex-shrink-0" size={18} />,
    info: <Info className="text-[#007AFF] flex-shrink-0" size={18} />,
    warn: <AlertCircle className="text-[#FF9500] flex-shrink-0" size={18} />,
    error: <XCircle className="text-[#FF3B30] flex-shrink-0" size={18} />,
    message: <MessageSquare className="text-[#007AFF] flex-shrink-0" size={18} />,
  };

  if (toasts.length === 0) return null;

  return (
    <div className="fixed top-4 right-4 left-4 sm:left-auto sm:right-5 z-50 flex flex-col gap-2 sm:max-w-sm w-auto sm:w-full pointer-events-none">
      {toasts.map((toast) => {
        const isClickable = Boolean(toast.onClick);
        return (
          <div
            key={toast.id}
            onClick={() => {
              if (toast.onClick) {
                toast.onClick();
                removeToast(toast.id);
              }
            }}
            className={`pointer-events-auto bg-white border border-[#E5E5EA] rounded-[12px] p-3.5 flex items-start gap-3 text-[#1C1C1E] ${
              isClickable ? 'cursor-pointer' : ''
            }`}
          >
            <div className="mt-0.5">{icons[toast.type]}</div>
            <div className="flex-1 min-w-0">
              <h4 className="text-sm font-semibold text-[#1C1C1E] truncate">{toast.title}</h4>
              {toast.description && (
                <p className="text-xs text-[#6E6E73] line-clamp-2 mt-0.5 break-words">{toast.description}</p>
              )}
            </div>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                removeToast(toast.id);
              }}
              aria-label="Dismiss notification"
              className="text-[#6E6E73] hover:text-[#1C1C1E] min-w-[32px] min-h-[32px] flex items-center justify-center rounded-[8px] flex-shrink-0"
            >
              <X size={16} />
            </button>
          </div>
        );
      })}
    </div>
  );
};
