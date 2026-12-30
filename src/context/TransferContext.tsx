import React, { createContext, useContext, useState, useEffect, useRef } from 'react';
import { apiService } from '../services/apiService';
import { webrtcService, supportsDirectDiskStream } from '../services/webrtcService';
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
  transferId?: string;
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
  initiateFileSend: (
    file: File,
    options?: {
      forceRelay?: boolean;
      preserveOnServer?: boolean;
      chatId?: string;
      onProgress?: (progress: {
        percent: number;
        speedMBs: number;
        bytesTransferred: number;
        etaSeconds?: number;
      }) => void;
    }
  ) => Promise<UploadedFileResult | null>;
  cancelTransfer: (id: string) => void;
  removeTransfer: (idOrUrl: string) => void;
  attachDiskStream: (transferId: string) => Promise<boolean>;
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

  const activeTransfersRef = useRef<ActiveTransfer[]>([]);
  activeTransfersRef.current = activeTransfers;

  const removeTransfer = (idOrUrl: string) => {
    if (!idOrUrl) return;
    const p2pId = idOrUrl.startsWith('p2p://') ? idOrUrl.slice(6) : idOrUrl;
    webrtcService.revokeReceivedBlob(p2pId);
    setActiveTransfers((prev) =>
      prev.filter((t) => {
        const matches = t.id === idOrUrl || t.id === p2pId || t.fileUrl === idOrUrl || t.blobUrl === idOrUrl;
        if (matches && t.blobUrl) {
          try { URL.revokeObjectURL(t.blobUrl); } catch {}
        }
        return !matches;
      })
    );
  };

  const attachDiskStream = async (transferId: string): Promise<boolean> => {
    const ok = await webrtcService.attachSaveFilePicker(transferId);
    if (ok) {
      setActiveTransfers((prev) =>
        prev.map((t) =>
          t.id === transferId ? { ...t, savedToDisk: true, canSaveToDisk: false } : t
        )
      );
      addToast({
        type: 'success',
        title: 'Streaming Straight to Disk 💾',
        description: 'File chunks are saving directly to your selected file with zero RAM overhead.',
      });
    }
    return ok;
  };

  // Setup WebRTC connection signaling relay + 128 KB chunked receive callbacks via Socket.IO
  useEffect(() => {
    if (!socket || !currentUser) return;

    webrtcService.init(
      (signal) => {
        const active = activeTransfersRef.current.find(
          (t) => t.status === 'connecting' || t.status === 'transferring'
        );
        const peerId = active
          ? active.senderId === currentUser.id
            ? active.receiverId
            : active.senderId
          : null;
        if (peerId) {
          socket.emit('signal-send', {
            targetUserId: peerId,
            signal: { webrtc: signal },
          });
        }
      },
      undefined,
      (receivedFile) => {
        setActiveTransfers((prev) => {
          const exists = prev.some((t) => t.id === receivedFile.transferId);
          const completedItem: ActiveTransfer = {
            id: receivedFile.transferId,
            senderId: 'peer',
            senderName: 'Peer',
            fileName: receivedFile.fileName,
            fileSize: receivedFile.fileSize,
            bytesTransferred: receivedFile.fileSize,
            progressPercent: 100,
            transferSpeedMBs: 0,
            etaSeconds: 0,
            status: 'completed',
            transferMode: 'p2p',
            direction: 'receive',
            blobUrl: receivedFile.blobUrl,
            savedToDisk: Boolean(receivedFile.savedToDisk),
            canSaveToDisk: !receivedFile.savedToDisk && supportsDirectDiskStream(),
            fileUrl: `p2p://${receivedFile.transferId}`,
            chatId: receivedFile.chatId,
            startedAt: Date.now(),
          };
          return exists
            ? prev.map((t) => (t.id === receivedFile.transferId ? completedItem : t))
            : [completedItem, ...prev];
        });
        audioService.playReceive();
        addToast({
          type: 'success',
          title: receivedFile.savedToDisk ? 'Saved Straight to Disk ⚡' : 'P2P File Ready ⚡',
          description: `${receivedFile.fileName} streamed cleanly.`,
        });
      },
      (progress) => {
        const tid = progress.transferId || 'rx_p2p';
        setActiveTransfers((prev) => {
          const exists = prev.some((t) => t.id === tid);
          if (exists) {
            return prev.map((t) =>
              t.id === tid
                ? {
                    ...t,
                    bytesTransferred: progress.bytesTransferred,
                    progressPercent: progress.progressPercent,
                    transferSpeedMBs: progress.speedMBs,
                    etaSeconds: progress.etaSeconds,
                    savedToDisk: progress.savedToDisk,
                    canSaveToDisk: progress.canSaveToDisk,
                  }
                : t
            );
          }
          return [
            {
              id: tid,
              senderId: 'peer',
              senderName: 'Peer',
              fileName: progress.fileName,
              fileSize: progress.totalBytes,
              bytesTransferred: progress.bytesTransferred,
              progressPercent: progress.progressPercent,
              transferSpeedMBs: progress.speedMBs,
              etaSeconds: progress.etaSeconds,
              status: 'transferring',
              transferMode: 'p2p',
              direction: 'receive',
              savedToDisk: progress.savedToDisk,
              canSaveToDisk: progress.canSaveToDisk ?? supportsDirectDiskStream(),
              startedAt: Date.now(),
            },
            ...prev,
          ];
        });
      }
    );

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

    const handleItemDeleted = (payload: { id?: string; fileUrl?: string }) => {
      if (payload?.id) removeTransfer(payload.id);
      if (payload?.fileUrl) removeTransfer(payload.fileUrl);
    };

    socket.on('signal-receive', handleSignal);
    socket.on('item:deleted', handleItemDeleted);
    return () => {
      socket.off('signal-receive', handleSignal);
      socket.off('item:deleted', handleItemDeleted);
    };
  }, [socket, currentUser]);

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
    options?: {
      forceRelay?: boolean;
      preserveOnServer?: boolean;
      chatId?: string;
      onProgress?: (progress: {
        percent: number;
        speedMBs: number;
        bytesTransferred: number;
        etaSeconds?: number;
      }) => void;
    }
  ): Promise<UploadedFileResult | null> => {
    if (!currentUser) return null;

    const transferId = `tr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const canTryP2P = !options?.forceRelay && webrtcService.isP2PConnected();

    const newTransfer: ActiveTransfer = {
      id: transferId,
      senderId: currentUser.id,
      senderName: currentUser.displayName,
      fileName: file.name,
      fileSize: file.size,
      bytesTransferred: 0,
      progressPercent: 0,
      transferSpeedMBs: 0,
      etaSeconds: undefined,
      status: 'transferring',
      transferMode: canTryP2P ? 'p2p' : 'flashcode',
      direction: 'send',
      chatId: options?.chatId,
      startedAt: Date.now(),
    };

    setActiveTransfers((prev) => [newTransfer, ...prev.slice(0, 9)]);

    if (canTryP2P) {
      try {
        await webrtcService.sendFile(
          file,
          (progress) => {
            setActiveTransfers((prev) =>
              prev.map((t) =>
                t.id === transferId
                  ? {
                      ...t,
                      bytesTransferred: progress.bytesTransferred,
                      progressPercent: progress.progressPercent,
                      transferSpeedMBs: progress.speedMBs,
                      etaSeconds: progress.etaSeconds,
                      status: progress.progressPercent >= 100 ? 'completed' : 'transferring',
                    }
                  : t
              )
            );
            options?.onProgress?.({
              percent: progress.progressPercent,
              speedMBs: progress.speedMBs,
              bytesTransferred: progress.bytesTransferred,
              etaSeconds: progress.etaSeconds,
            });
          },
          { transferId, chatId: options?.chatId }
        );
        const localPreviewUrl = URL.createObjectURL(file);
        setActiveTransfers((prev) =>
          prev.map((t) => (t.id === transferId ? { ...t, blobUrl: localPreviewUrl, etaSeconds: 0, status: 'completed' } : t))
        );
        audioService.playFlashcodeSuccess();
        addToast({ type: 'success', title: 'Direct P2P Complete ⚡', description: `${file.name} streamed with 0 MB server RAM.` });
        return {
          url: `p2p://${transferId}`,
          fileName: file.name,
          fileSize: file.size,
          mimeType: file.type,
          transferId,
        };
      } catch (p2pErr) {
        console.warn('[Transfer] WebRTC P2P interrupted, falling back to safe chunked HTTP relay:', p2pErr);
        setActiveTransfers((prev) =>
          prev.map((t) =>
            t.id === transferId ? { ...t, transferMode: 'flashcode', progressPercent: 0 } : t
          )
        );
      }
    }

    try {
      const uploadRes = await apiService.uploadFileChunked(
        file,
        (p) => {
          setActiveTransfers((prev) =>
            prev.map((t) =>
              t.id === transferId
                ? {
                    ...t,
                    bytesTransferred: p.bytesTransferred,
                    progressPercent: p.percent,
                    transferSpeedMBs: p.speedMBs,
                    etaSeconds: p.etaSeconds,
                    status: p.percent >= 100 ? 'completed' : 'transferring',
                  }
                : t
            )
          );
          options?.onProgress?.(p);
        },
        { isRelayTemp: !options?.preserveOnServer }
      );

      setActiveTransfers((prev) =>
        prev.map((t) =>
          t.id === transferId
            ? { ...t, fileUrl: uploadRes.url, progressPercent: 100, etaSeconds: 0, status: 'completed' }
            : t
        )
      );

      audioService.playFlashcodeSuccess();
      addToast({ type: 'success', title: 'File Ready ⚡', description: `${file.name} streamed cleanly!` });

      return {
        url: uploadRes.url,
        fileName: uploadRes.fileName || file.name,
        fileSize: uploadRes.fileSize || file.size,
        mimeType: uploadRes.mimeType || file.type,
        transferId,
      };
    } catch (err: any) {
      console.warn('[Transfer] Chunked relay failed:', err);
      setActiveTransfers((prev) => prev.map((t) => (t.id === transferId ? { ...t, status: 'failed' } : t)));
      addToast({ type: 'error', title: 'Transfer Failed', description: err.message || 'Could not send file' });
      return null;
    }
  };

  const cancelTransfer = (id: string) => {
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
        removeTransfer,
        attachDiskStream,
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
