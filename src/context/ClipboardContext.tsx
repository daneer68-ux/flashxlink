import React, { createContext, useContext, useEffect, useState } from 'react';
import { clipboardService } from '../services/clipboardService';
import { apiService } from '../services/apiService';
import { useAuth } from './AuthContext';
import { useApp } from './AppContext';
import { ClipboardItem } from '../types';

interface ClipboardContextType {
  clipboardItems: ClipboardItem[];
  addClipboardText: (content: string) => Promise<void>;
  copyItemToSystemClipboard: (item: ClipboardItem) => Promise<void>;
  syncClipboard: () => Promise<void>;
}

const ClipboardContext = createContext<ClipboardContextType | undefined>(undefined);

export const ClipboardProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { currentUser, socket } = useAuth();
  const { addToast } = useApp();
  const [clipboardItems, setClipboardItems] = useState<ClipboardItem[]>([]);

  // Sync clipboard on login or socket message
  const syncClipboard = async () => {
    if (!currentUser) return;
    try {
      const data = await apiService.get<{ content: string; updatedAt: number }>('/clipboard/sync');
      if (data.content) {
        const item = clipboardService.createClipboardItem(currentUser.id, data.content);
        setClipboardItems((prev) => {
          if (prev.find(p => p.content === item.content)) return prev;
          return [item, ...prev];
        });
      }
    } catch (err) {
      console.warn('Failed to sync clipboard:', err);
    }
  };

  useEffect(() => {
    syncClipboard();
  }, [currentUser]);

  useEffect(() => {
    if (!socket) return;
    socket.on('clipboard-receive', (data: { content: string }) => {
      if (currentUser) {
        const item = clipboardService.createClipboardItem(currentUser.id, data.content);
        setClipboardItems((prev) => [item, ...prev]);
        addToast({ type: 'info', title: 'Clipboard Synced 📋', description: 'Received content from paired device' });
      }
    });

    return () => {
      socket.off('clipboard-receive');
    };
  }, [socket, currentUser]);

  const addClipboardText = async (content: string) => {
    if (!content.trim() || !currentUser) return;
    try {
      await apiService.post('/clipboard/sync', { content });
      const item = clipboardService.createClipboardItem(currentUser.id, content);
      setClipboardItems((prev) => [item, ...prev]);

      if (socket) {
        socket.emit('clipboard-sync', { userId: currentUser.id, content });
      }
      addToast({ type: 'success', title: 'Synced to Smart Clipboard 📋' });
    } catch (err) {
      addToast({ type: 'error', title: 'Sync Failed' });
    }
  };

  const copyItemToSystemClipboard = async (item: ClipboardItem) => {
    const success = await clipboardService.copyToClipboard(item.content);
    if (success) {
      addToast({ type: 'success', title: 'Copied to Clipboard!', description: item.content.substring(0, 30) + '...' });
    }
  };

  return (
    <ClipboardContext.Provider
      value={{
        clipboardItems,
        addClipboardText,
        copyItemToSystemClipboard,
        syncClipboard,
      }}
    >
      {children}
    </ClipboardContext.Provider>
  );
};

export const useClipboard = () => {
  const context = useContext(ClipboardContext);
  if (!context) throw new Error('useClipboard must be used within a ClipboardProvider');
  return context;
};
