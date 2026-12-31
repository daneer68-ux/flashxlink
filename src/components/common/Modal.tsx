import React, { useEffect } from 'react';
import { X } from 'lucide-react';

interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  title?: string;
  children: React.ReactNode;
  maxWidth?: string;
}

export const Modal: React.FC<ModalProps> = ({
  isOpen,
  onClose,
  title,
  children,
  maxWidth = 'max-w-lg',
}) => {
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    if (isOpen) {
      window.addEventListener('keydown', handleKeyDown);
    }
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 overflow-y-auto">
      <div onClick={onClose} className="fixed inset-0 bg-black/35" />

      <div
        className={`relative w-full ${maxWidth} bg-white border border-[#E5E5EA] rounded-[12px] p-5 z-10 text-[#1C1C1E]`}
      >
        {title ? (
          <div className="flex items-center justify-between pb-3 border-b border-[#E5E5EA] mb-4">
            <h3 className="text-lg font-semibold text-[#1C1C1E]">{title}</h3>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="min-w-[44px] min-h-[44px] flex items-center justify-center text-[#007AFF] rounded-[12px] hover:bg-[#F2F2F7]"
            >
              <X size={20} />
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="absolute top-2 right-2 min-w-[44px] min-h-[44px] flex items-center justify-center text-[#007AFF] rounded-[12px] hover:bg-[#F2F2F7]"
          >
            <X size={20} />
          </button>
        )}

        {children}
      </div>
    </div>
  );
};
