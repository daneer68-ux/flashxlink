import React, { createContext, useContext, useState, useEffect } from 'react';
import { apiService } from '../services/apiService';
import { webrtcService } from '../services/webrtcService';
import { audioService } from '../services/audioService';
import { useAuth } from './AuthContext';
import { useApp } from './AppContext';
import { useChat } from './ChatContext';
import { ActiveTransfer } from '../types';

export interface UploadedFileResult {
  url: string;
  fileName: string;
  fileSize: number;
  mimeType?: string;
}

interface TransferContextType {
  activeTransfers: ActiveTransfer[];
  isFlashCodeModalOpen: boolean;
  setFlashCodeModalOpen: (open: boolean) => void;
  isQRScanModalOpen: boolean;
  setQRScanModalOpen: (open: boolean) => void;
  currentFlashCode: string | null;
  generateNewFlashCode: () => Promise<string>;
  redeemFlashCode: (code: string) => Promise<boolean>;
  initiateFileSend: (file: File, options?: { forceRelay?: boolean }) => Promise<UploadedFileResult | null>;
  cancelTransfer: (id: string) => void;
}

const TransferContext = createContext<TransferContextType | undefined>(undefined);

export const TransferProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { currentUser, socket } = useAuth();
  const { addToast } = useApp();
  const { refreshConversations, setActiveChat } = useChat();
  const [activeTransfers, setActiveTransfers] = useState<ActiveTransfer[]>([]);
  const [isFlashCodeModalOpen, setFlashCodeModalOpen] = useState<boolean>(false);
  const [isQRScanModalOpen, setQRScanModalOpen] = useState<boolean>(false);
  const [currentFlashCode, setCurrentFlashCode] = useState<string | null>(null);

  // Setup WebRTC connection signaling relay via Socket.IO
  useEffect(() => {
    if (!socket || !currentUser) return;

    webrtcService.init((signal) => {
      const active = activeTransfers.find((t) => t.status === 'connecting' || t.status === 'transferring');
      const peerId = active ? (active.senderId === currentUser.id ? active.receiverId : active.senderId) : null;
      if (peerId) {
        socket.emit('signal-send', {
          targetUserId: peerId,
          signal: { webrtc: signal },
        });
      }
    });

    const handleSignal = async (data: { senderSocketId: string; signal: any }) => {
      if (data.signal && data.signal.webrtc) {
        const webrtc = data.signal.webrtc;
        if (webrtc.offer) {
          const answer = await webrtcService.createReceiverAnswer(webrtc.offer);
          socket.emit('signal-send', {
            targetUserId: data.senderSocketId,
            signal: { webrtc: { answer } },
          });
        } else if (webrtc.answer) {
          await webrtcService.handleAnswer(webrtc.answer);
        } else if (webrtc.candidate) {
          await webrtcService.handleCandidate(webrtc.candidate);
        }
      }
    };

    socket.on('signal-receive', handleSignal);
    return () => {
      socket.off('signal-receive', handleSignal);
    };
  }, [socket, currentUser, activeTransfers]);

  const generateNewFlashCode = async (): Promise<string> => {
    try {
      const res = await apiService.post<{ code: string; expiresAt: number }>('/pair/flash-generate', {});
      setCurrentFlashCode(res.code);
      audioService.playFlashcodeSuccess();
      return res.code;
    } catch (err: any) {
      console.error('[FlashCode] Generate failed:', err);
      addToast({ type: 'error', title: 'Generation Failed', description: err.message || 'Could not generate FlashCode' });
      return '';
    }
  };

  const redeemFlashCode = async (code: string): Promise<boolean> => {
    try {
      const res = await apiService.post<{ success: boolean; message: string; chat?: any; peerUser?: any }>(
        '/pair/flash-connect',
        { code }
      );
      if (res.success) {
        addToast({ type: 'success', title: 'Connected ⚡', description: res.message || 'Device paired successfully' });
        await refreshConversations();

        if (res.chat) {
          setActiveChat(res.chat);
          if (socket && socket.connected && res.chat.mode !== 'dropbox') {
            socket.emit('join-chat', res.chat.id);
          }
        }
        audioService.playFlashcodeSuccess();
        return true;
      }
      return false;
    } catch (err: any) {
      console.error('[FlashCode] Redeem failed:', err);
      addToast({ type: 'error', title: 'Connect Failed', description: err.message || 'Invalid or expired code' });
      return false;
    }
  };

  const initiateFileSend = async (
    file: File,
    options?: { forceRelay?: boolean }
  ): Promise<UploadedFileResult | null> => {
    if (!currentUser) return null;

    const transferId = 'tr_' + Date.now();
    const useDirectP2P = !options?.forceRelay && webrtcService.isP2PConnected();

    const newTransfer: ActiveTransfer = {
      id: transferId,
      senderId: currentUser.id,
      senderName: currentUser.displayName,
      fileName: file.name,
      fileSize: file.size,
      progressPercent: 0,
      transferSpeedMBs: 0,
      status: 'transferring',
      transferMode: useDirectP2P ? 'p2p' : 'flashcode',
      startedAt: Date.now(),
    };

    setActiveTransfers((prev) => [newTransfer, ...prev]);

    try {
      if (useDirectP2P) {
        const buffer = await file.arrayBuffer();
        await webrtcService.sendFile(buffer, (progress) => {
          setActiveTransfers((prev) =>
            prev.map((t) =>
              t.id === transferId
                ? {
                    ...t,
                    progressPercent: progress.progressPercent,
                    transferSpeedMBs: progress.speedMBs,
                    status: progress.progressPercent >= 100 ? 'completed' : 'transferring',
                  }
                : t
            )
          );
        });
        audioService.playFlashcodeSuccess();
        addToast({ type: 'success', title: 'Transfer Complete ⚡', description: `${file.name} sent via Direct P2P!` });
        return { url: '', fileName: file.name, fileSize: file.size, mimeType: file.type };
      }

      // Upload to server relay so recipient(s) can download or preview/print from chat immediately
      const startTime = Date.now();
      const uploadRes = await apiService.uploadFile(file, (percent) => {
        const elapsed = (Date.now() - startTime) / 1000 || 0.01;
        const speed = parseFloat(((file.size * (percent / 100)) / (1024 * 1024) / elapsed).toFixed(1));

        setActiveTransfers((prev) =>
          prev.map((t) =>
            t.id === transferId
              ? {
                  ...t,
                  progressPercent: percent,
                  transferSpeedMBs: speed,
                  status: percent >= 100 ? 'completed' : 'transferring',
                }
              : t
          )
        );
      });

      audioService.playFlashcodeSuccess();
      addToast({ type: 'success', title: 'File Sent ⚡', description: `${file.name} ready in chat!` });

      return {
        url: uploadRes.url,
        fileName: uploadRes.fileName || file.name,
        fileSize: uploadRes.fileSize || file.size,
        mimeType: uploadRes.mimeType || file.type,
      };
    } catch (err: any) {
      console.warn('[Transfer] Transfer failed:', err);
      setActiveTransfers((prev) => prev.map((t) => (t.id === transferId ? { ...t, status: 'failed' } : t)));
      addToast({ type: 'error', title: 'Transfer Failed', description: err.message || 'Could not send file' });
      return null;
    }
  };

  const cancelTransfer = (id: string) => {
    webrtcService.close();
    setActiveTransfers((prev) => prev.map((t) => (t.id === id ? { ...t, status: 'cancelled' } : t)));
    addToast({ type: 'warn', title: 'Transfer Cancelled' });
  };

  return (
    <TransferContext.Provider
      value={{
        activeTransfers,
        isFlashCodeModalOpen,
        setFlashCodeModalOpen,
        isQRScanModalOpen,
        setQRScanModalOpen,
        currentFlashCode,
        generateNewFlashCode,
        redeemFlashCode,
        initiateFileSend,
        cancelTransfer,
      }}
    >
      {children}
    </TransferContext.Provider>
  );
};

export const useTransfer = () => {
  const context = useContext(TransferContext);
  if (!context) throw new Error('useTransfer must be used within a TransferProvider');
  return context;
};
