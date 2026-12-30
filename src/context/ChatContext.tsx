import React, { createContext, useContext, useEffect, useState, useRef } from 'react';
import { apiService } from '../services/apiService';
import { networkService } from '../services/networkService';
import { useAuth } from './AuthContext';
import { useApp } from './AppContext';
import { audioService } from '../services/audioService';
import { webrtcService } from '../services/webrtcService';
import { ChatConversation, ChatMode, Message, MessageType } from '../types';

export interface SendMessageOptions {
  recipientId?: string;
  fileUrl?: string;
  fileName?: string;
  fileSize?: number;
}

interface ChatContextType {
  conversations: ChatConversation[];
  activeChat: ChatConversation | null;
  setActiveChat: (chat: ChatConversation | null) => void;
  messages: Message[];
  loadingMessages: boolean;
  sendMessage: (type: MessageType, content: string, options?: SendMessageOptions) => Promise<boolean>;
  typingUser: string | null;
  setTyping: (isTyping: boolean) => void;
  startNewChatWithFlashId: (
    identifierOrOptions: string | { code?: string; flashId?: string; user?: string; mode?: ChatMode }
  ) => Promise<boolean>;
  refreshConversations: () => Promise<void>;
  // Multi-user modes (Drop-Box Collector & Open Group Chat)
  createRoom: (mode: 'dropbox' | 'group', name?: string, forceNew?: boolean) => Promise<ChatConversation | null>;
  collectPeerToDropbox: (options: {
    code?: string;
    flashId?: string;
    user?: string;
    chatId?: string;
  }) => Promise<ChatConversation | null>;
  regenerateRoomCode: (chatId: string) => Promise<string | null>;
  // Notifications & Unread Tracking
  unreadCounts: Record<string, number>;
  unreadSenderCounts: Record<string, Record<string, number>>;
  totalUnreadCount: number;
  markChatAsRead: (chatId: string) => void;
  isChatAtBottom: boolean;
  setIsChatAtBottom: (atBottom: boolean) => void;
  targetScrollMessageId: string | null;
  setTargetScrollMessageId: (msgId: string | null) => void;
  // Privacy & Data control features
  disappearingTimer: number; // in seconds (0 = off)
  setDisappearingTimer: (seconds: number) => void;
  isGhostMode: boolean;
  setIsGhostMode: (enabled: boolean) => void;
  deleteMessageForEveryone: (messageId: string, fileUrl?: string) => Promise<boolean>;
  clearChatHistory: () => Promise<boolean>;
  exportChatHistory: () => void;
}

function formatReadableName(raw?: string | null): string {
  if (!raw || !raw.trim()) return 'Peer';
  const t = raw.trim();
  if (/^guest_(\d+)/i.test(t)) {
    const match = t.match(/^guest_(\d+)/i);
    return `Guest #${match?.[1] || ''}`;
  }
  return t;
}

const ChatContext = createContext<ChatContextType | undefined>(undefined);

export const ChatProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { currentUser, socket } = useAuth();
  const { activeTab, setActiveTab, addToast } = useApp();
  const [conversations, setConversations] = useState<ChatConversation[]>([]);
  const [activeChat, setActiveChat] = useState<ChatConversation | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [loadingMessages, setLoadingMessages] = useState<boolean>(false);
  const [typingUser, setTypingUser] = useState<string | null>(null);

  // Unread counts & notification state
  const [unreadCounts, setUnreadCounts] = useState<Record<string, number>>({});
  const [unreadSenderCounts, setUnreadSenderCounts] = useState<Record<string, Record<string, number>>>({});
  const [isChatAtBottom, setIsChatAtBottom] = useState<boolean>(true);
  const [targetScrollMessageId, setTargetScrollMessageId] = useState<string | null>(null);

  const [disappearingTimer, setDisappearingTimerState] = useState<number>(0);
  const [isGhostMode, setIsGhostModeState] = useState<boolean>(false);

  const activeChatRef = useRef<ChatConversation | null>(null);
  activeChatRef.current = activeChat;
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;
  const conversationsRef = useRef<ChatConversation[]>([]);
  conversationsRef.current = conversations;
  const isChatAtBottomRef = useRef<boolean>(isChatAtBottom);
  isChatAtBottomRef.current = isChatAtBottom;
  const seenNotifiedMsgIdsRef = useRef<Set<string>>(new Set());
  const pendingMsgStatusRef = useRef<Record<string, 'delivered' | 'seen'>>({});

  const resolveQueuedStatus = (msg: Message): Message => {
    const queued = pendingMsgStatusRef.current[msg.id];
    if (!queued) return msg;
    if (queued === 'seen' || msg.status === 'sent') {
      return { ...msg, status: queued };
    }
    return msg;
  };

  const totalUnreadCount = Object.values(unreadCounts).reduce((sum, n) => sum + n, 0);

  // Sync browser tab title with live unread count
  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.title =
      totalUnreadCount > 0
        ? `(${totalUnreadCount}) FlashLink X | Instant Share & Chat`
        : 'FlashLink X | Instant Cross-Platform Share & Chat';
  }, [totalUnreadCount]);

  const markChatAsRead = (chatId: string) => {
    if (!chatId) return;
    setUnreadCounts((prev) => {
      if (!prev[chatId]) return prev;
      const next = { ...prev };
      delete next[chatId];
      return next;
    });
    setUnreadSenderCounts((prev) => {
      if (!prev[chatId]) return prev;
      const next = { ...prev };
      delete next[chatId];
      return next;
    });
  };

  // Real-time ticking cleanup for disappearing messages
  useEffect(() => {
    const interval = setInterval(() => {
      const now = Date.now();
      setMessages((prev) => {
        const hasExpired = prev.some((m) => m.expiresAt && m.expiresAt <= now);
        if (!hasExpired) return prev;
        return prev.filter((m) => !m.expiresAt || m.expiresAt > now);
      });
    }, 1000);

    return () => clearInterval(interval);
  }, []);

  const setDisappearingTimer = (seconds: number) => {
    setDisappearingTimerState(seconds);
    if (socket && socket.connected && activeChat && activeChat.mode !== 'dropbox') {
      socket.emit('chat-privacy-sync', {
        chatId: activeChat.id,
        disappearingTimer: seconds,
        isGhostMode,
      });
    }
  };

  const setIsGhostMode = (enabled: boolean) => {
    setIsGhostModeState(enabled);
    if (socket && socket.connected && activeChat && activeChat.mode !== 'dropbox') {
      socket.emit('chat-privacy-sync', {
        chatId: activeChat.id,
        disappearingTimer,
        isGhostMode: enabled,
      });
    }
    if (enabled) {
      addToast({
        type: 'info',
        title: 'Ghost Mode Enabled 👻',
        description: 'Messages will not be saved to disk or database.',
      });
    }
  };

  // Load chat conversations on login / auth change
  const refreshConversations = async () => {
    if (!currentUser) return;
    try {
      const chatList = await apiService.get<ChatConversation[]>('/chat/list');
      setConversations(chatList);

      if (activeChatRef.current) {
        const updated = chatList.find((c) => c.id === activeChatRef.current?.id);
        if (updated) {
          setActiveChat(updated);
        }
      } else if (chatList.length > 0) {
        setActiveChat(chatList[0]);
      }
    } catch (err) {
      console.warn('[Chat] Failed to load conversations list:', err);
    }
  };

  useEffect(() => {
    refreshConversations();
  }, [currentUser]);

  const loadMessagesForChat = async (chatId: string) => {
    try {
      const history = await apiService.get<Message[]>(`/messages/history?chatId=${chatId}`);
      if (activeChatRef.current?.id !== chatId) return;
      const now = Date.now();
      setMessages((prev) => {
        const ghostMsgs = prev.filter(
          (m) => m.isGhost && m.chatId === chatId && (!m.expiresAt || m.expiresAt > now)
        );
        if (ghostMsgs.length === 0) return history;
        const seen = new Set(history.map((m) => m.id));
        const merged = [...history, ...ghostMsgs.filter((g) => !seen.has(g.id))];
        return merged.sort((a, b) => a.createdAt - b.createdAt);
      });
    } catch (err) {
      console.warn('[Chat] Failed to fetch message history:', err);
    }
  };

  // Join socket rooms and load message history when active chat changes
  useEffect(() => {
    if (!activeChat) {
      setMessages([]);
      return;
    }

    if (socket && socket.connected && activeChat.mode !== 'dropbox') {
      socket.emit('join-chat', activeChat.id);
    }

    const loadHistory = async () => {
      setLoadingMessages(true);
      try {
        await loadMessagesForChat(activeChat.id);
      } finally {
        setLoadingMessages(false);
      }
    };
    loadHistory();
  }, [activeChat?.id, socket]);

  // Setup Socket.IO listeners for chat updates
  useEffect(() => {
    if (!socket || !currentUser) return;

    const handleNewMessage = async (msg: Message) => {
      if (seenNotifiedMsgIdsRef.current.has(msg.id)) return;
      seenNotifiedMsgIdsRef.current.add(msg.id);

      const currentActive = activeChatRef.current;

      // Client defense-in-depth for Drop-Box mode isolation
      if (currentActive && msg.chatId === currentActive.id) {
        if (currentActive.mode === 'dropbox' && currentActive.ownerId !== currentUser.id) {
          const isMine = msg.senderId === currentUser.id;
          const isHostReplyToMe =
            msg.senderId === currentActive.ownerId &&
            (msg.recipientId === currentUser.id || msg.recipientId === 'ALL');
          if (!isMine && !isHostReplyToMe) return;
        }

        setMessages((prev) => {
          if (prev.some((m) => m.id === msg.id)) return prev;
          return [...prev, resolveQueuedStatus(msg)];
        });
      }

      if (msg.senderId !== currentUser.id) {
        // Play subtle notification alert sound
        audioService.playReceive();

        const isViewingThisChatLive =
          activeTabRef.current === 'chat' &&
          currentActive?.id === msg.chatId &&
          isChatAtBottomRef.current &&
          (typeof document === 'undefined' || document.visibilityState === 'visible');

        if (!msg.isGhost) {
          socket.emit('message-delivered', {
            messageId: msg.id,
            senderId: msg.senderId,
            chatId: msg.chatId,
          });
          if (isViewingThisChatLive) {
            socket.emit('message-seen', {
              messageId: msg.id,
              senderId: msg.senderId,
              chatId: msg.chatId,
            });
          }
        }

        if (!isViewingThisChatLive) {
          // Increment unread counts for chat and specific sender
          setUnreadCounts((prev) => ({
            ...prev,
            [msg.chatId]: (prev[msg.chatId] || 0) + 1,
          }));
          setUnreadSenderCounts((prev) => ({
            ...prev,
            [msg.chatId]: {
              ...(prev[msg.chatId] || {}),
              [msg.senderId]: ((prev[msg.chatId] || {})[msg.senderId] || 0) + 1,
            },
          }));

          // Show interactive clickable notification banner
          const targetChatObj = conversationsRef.current.find((c) => c.id === msg.chatId);
          const readableSender = formatReadableName(msg.senderName);
          const roomSuffix =
            targetChatObj?.mode === 'dropbox'
              ? ` in ${targetChatObj.name || 'Drop-Box'}`
              : targetChatObj?.mode === 'group'
                ? ` in ${targetChatObj.name || 'Group'}`
                : '';

          const previewText =
            msg.type === 'file'
              ? `📎 Sent file: ${msg.fileName || msg.content}`
              : msg.content;

          addToast({
            type: 'message',
            title: `${readableSender}${roomSuffix}`,
            badge: msg.senderDevice || undefined,
            description: previewText,
            actionLabel: 'Click to open chat',
            onClick: async () => {
              let chatToOpen = conversationsRef.current.find((c) => c.id === msg.chatId);
              if (!chatToOpen) {
                try {
                  const latest = await apiService.get<ChatConversation[]>('/chat/list');
                  setConversations(latest);
                  chatToOpen = latest.find((c) => c.id === msg.chatId);
                } catch {}
              }
              if (chatToOpen) {
                setActiveChat(chatToOpen);
              }
              setActiveTab('chat');
              markChatAsRead(msg.chatId);
              setTargetScrollMessageId(msg.id);
            },
          });
        }
      }

      refreshConversations();
    };

    const handleStatusUpdate = (data: {
      messageId?: string;
      messageIds?: string[];
      chatId: string;
      status: 'delivered' | 'seen';
    }) => {
      const targetIds = data.messageIds || (data.messageId ? [data.messageId] : null);
      if (targetIds) {
        for (const id of targetIds) {
          const prevStatus = pendingMsgStatusRef.current[id];
          if (prevStatus !== 'seen' || data.status === 'seen') {
            pendingMsgStatusRef.current[id] = data.status;
          }
        }
      }

      setMessages((prev) =>
        prev.map((m) => {
          const matchesId = targetIds ? targetIds.includes(m.id) : m.chatId === data.chatId;
          if (!matchesId) return m;
          if (m.status === 'seen' && data.status === 'delivered') return m;
          return { ...m, status: data.status };
        })
      );
    };

    const handleTypingStatus = (data: { chatId: string; userId?: string; displayName: string; isTyping: boolean }) => {
      if (data.userId === currentUser.id) return;
      if (activeChatRef.current && data.chatId === activeChatRef.current.id) {
        setTypingUser(data.isTyping ? data.displayName : null);
      }
    };

    const handlePeerStatus = (data: { userId: string; isOnline: boolean }) => {
      setConversations((prev) =>
        prev.map((c) => {
          if (c.participants.includes(data.userId)) {
            const profiles = { ...c.participantProfiles };
            if (profiles[data.userId]) {
              profiles[data.userId].isOnline = data.isOnline;
            }
            return { ...c, participantProfiles: profiles };
          }
          return c;
        })
      );

      if (activeChatRef.current && activeChatRef.current.participants.includes(data.userId)) {
        setActiveChat((prev) => {
          if (!prev) return null;
          const profiles = { ...prev.participantProfiles };
          if (profiles[data.userId]) {
            profiles[data.userId].isOnline = data.isOnline;
          }
          return { ...prev, participantProfiles: profiles };
        });
      }
    };

    const handleAutoRouteChat = async (data: { chatId: string; chat?: any; peerProfile: any }) => {
      try {
        const chatList = await apiService.get<ChatConversation[]>('/chat/list');
        setConversations(chatList);
        const targetChat =
          chatList.find((c) => c.id === data.chatId) ||
          (data.chat ? chatList.find((c) => c.id === data.chat.id) : null) ||
          chatList[0];

        if (targetChat) {
          setActiveChat(targetChat);
          if (socket.connected && targetChat.mode !== 'dropbox') {
            socket.emit('join-chat', targetChat.id);
          }
        }

        audioService.playFlashcodeSuccess();
        const modeDesc =
          targetChat?.mode === 'dropbox'
            ? 'Connected to Private Drop-Box'
            : targetChat?.mode === 'group'
              ? `Joined Group "${targetChat.name || 'Group'}"`
              : `Paired with ${data.peerProfile?.displayName || 'Peer'}`;
        addToast({
          type: 'success',
          title: 'Devices Connected ⚡',
          description: modeDesc,
        });
      } catch (err) {
        console.warn('[Chat] Auto route chat update failed:', err);
      }
    };

    const handleRoomUpdated = async (data: {
      chatId: string;
      chat?: ChatConversation;
      joinedUser?: { id: string; displayName: string; username: string };
    }) => {
      if (data.joinedUser) {
        addToast({
          type: 'info',
          title: 'New Sender Connected 📥',
          description: `${data.joinedUser.displayName || data.joinedUser.username} can now send files here.`,
        });
      }
      await refreshConversations();
    };

    const handleChatCleared = (data: { chatId: string }) => {
      if (activeChatRef.current && activeChatRef.current.id === data.chatId) {
        setMessages([]);
        audioService.playFlashcodeSuccess();
        addToast({
          type: 'info',
          title: 'Session Wiped 🧹',
          description: 'The conversation was cleared.',
        });
      }
    };

    const handleMessageDeleted = (data: { messageId?: string; id?: string; chatId?: string; fileUrl?: string; itemType?: string }) => {
      const targetId = data.messageId || data.id;
      if (!targetId) return;
      if (data.itemType && data.itemType !== 'message') return;
      if (data.fileUrl && data.fileUrl.startsWith('p2p://')) {
        webrtcService.revokeReceivedBlob(data.fileUrl.slice(6));
      }
      setMessages((prev) => {
        const target = prev.find((m) => m.id === targetId);
        if (target?.fileUrl && target.fileUrl.startsWith('p2p://')) {
          webrtcService.revokeReceivedBlob(target.fileUrl.slice(6));
        }
        return prev.filter((m) => m.id !== targetId);
      });
    };

    const handlePrivacyUpdate = (data: { chatId: string; disappearingTimer: number; isGhostMode: boolean }) => {
      if (activeChatRef.current && activeChatRef.current.id === data.chatId) {
        setDisappearingTimerState(data.disappearingTimer);
        setIsGhostModeState(data.isGhostMode);
      }
    };

    const handleNetworkUpdated = (data: { publicUrl?: string | null }) => {
      networkService.setPublicUrl(data?.publicUrl || null);
    };

    const handleSocketConnect = () => {
      if (activeChatRef.current && activeChatRef.current.mode !== 'dropbox') {
        socket.emit('join-chat', activeChatRef.current.id);
      }
      refreshConversations();
    };

    const handleDeviceRegistered = () => {
      if (activeChatRef.current) {
        if (activeChatRef.current.mode !== 'dropbox') {
          socket.emit('join-chat', activeChatRef.current.id);
        }
        loadMessagesForChat(activeChatRef.current.id);
      }
      refreshConversations();
    };

    socket.on('connect', handleSocketConnect);
    socket.on('device-registered', handleDeviceRegistered);
    socket.on('chat-message', handleNewMessage);
    socket.on('message-status-update', handleStatusUpdate);
    socket.on('typing-status', handleTypingStatus);
    socket.on('peer-status', handlePeerStatus);
    socket.on('auto-route-chat', handleAutoRouteChat);
    socket.on('room-updated', handleRoomUpdated);
    socket.on('chat-cleared', handleChatCleared);
    socket.on('message-deleted', handleMessageDeleted);
    socket.on('item:deleted', handleMessageDeleted);
    socket.on('chat-privacy-update', handlePrivacyUpdate);
    socket.on('network-updated', handleNetworkUpdated);

    return () => {
      socket.off('connect', handleSocketConnect);
      socket.off('device-registered', handleDeviceRegistered);
      socket.off('chat-message', handleNewMessage);
      socket.off('message-status-update', handleStatusUpdate);
      socket.off('typing-status', handleTypingStatus);
      socket.off('peer-status', handlePeerStatus);
      socket.off('auto-route-chat', handleAutoRouteChat);
      socket.off('room-updated', handleRoomUpdated);
      socket.off('chat-cleared', handleChatCleared);
      socket.off('message-deleted', handleMessageDeleted);
      socket.off('item:deleted', handleMessageDeleted);
      socket.off('chat-privacy-update', handlePrivacyUpdate);
      socket.off('network-updated', handleNetworkUpdated);
    };
  }, [socket, currentUser]);

  const sendMessage = async (
    type: MessageType,
    content: string,
    options?: SendMessageOptions
  ): Promise<boolean> => {
    if (!activeChat || !currentUser) {
      addToast({ type: 'error', title: 'Cannot Send', description: 'No active conversation selected.' });
      return false;
    }

    try {
      // Backend POST /messages/send validates privacy & emits Socket.IO cleanly
      const msg = await apiService.post<Message>('/messages/send', {
        chatId: activeChat.id,
        content,
        type,
        isGhost: isGhostMode,
        ttl: disappearingTimer > 0 ? disappearingTimer : undefined,
        recipientId: options?.recipientId,
        fileUrl: options?.fileUrl,
        fileName: options?.fileName,
        fileSize: options?.fileSize,
      });

      setMessages((prev) => {
        if (prev.some((m) => m.id === msg.id)) return prev;
        return [...prev, resolveQueuedStatus(msg)];
      });

      audioService.playSend();
      refreshConversations();
      return true;
    } catch (err: any) {
      console.error('[Chat] Send Message Failed:', err);
      addToast({
        type: 'error',
        title: 'Send Failed',
        description: err.message || 'Could not deliver message to server.',
      });
      return false;
    }
  };

  const createRoom = async (
    mode: 'dropbox' | 'group',
    name?: string,
    forceNew: boolean = false
  ): Promise<ChatConversation | null> => {
    try {
      const res = await apiService.post<{ success: boolean; chat: ChatConversation }>('/rooms/create', {
        mode,
        name,
        forceNew,
      });
      if (res.success && res.chat) {
        const chatList = await apiService.get<ChatConversation[]>('/chat/list');
        setConversations(chatList);
        const matched = chatList.find((c) => c.id === res.chat.id) || res.chat;
        setActiveChat(matched);
        if (socket && socket.connected && mode !== 'dropbox') {
          socket.emit('join-chat', matched.id);
        }
        return matched;
      }
      return null;
    } catch (err: any) {
      addToast({ type: 'error', title: 'Room Creation Failed', description: err.message || 'Could not create room' });
      return null;
    }
  };

  const collectPeerToDropbox = async (options: {
    code?: string;
    flashId?: string;
    user?: string;
    chatId?: string;
  }): Promise<ChatConversation | null> => {
    try {
      const res = await apiService.post<{ success: boolean; message: string; chat: ChatConversation; peerUser?: any }>(
        '/rooms/collect-peer',
        options
      );
      if (res.success && res.chat) {
        const chatList = await apiService.get<ChatConversation[]>('/chat/list');
        setConversations(chatList);
        const matched = chatList.find((c) => c.id === res.chat.id) || res.chat;
        setActiveChat(matched);
        audioService.playFlashcodeSuccess();
        addToast({
          type: 'success',
          title: 'Added to Drop-Box 📥',
          description: res.message || 'Device can now send files directly into your Drop-Box.',
        });
        return matched;
      }
      return null;
    } catch (err: any) {
      addToast({ type: 'error', title: 'Group Scan Failed', description: err.message || 'Unable to collect device' });
      return null;
    }
  };

  const regenerateRoomCode = async (chatId: string): Promise<string | null> => {
    try {
      const res = await apiService.post<{ success: boolean; joinCode: string }>('/rooms/regenerate-code', {
        chatId,
      });
      if (res.success) {
        await refreshConversations();
        addToast({ type: 'success', title: 'New Room Code', description: res.joinCode });
        return res.joinCode;
      }
      return null;
    } catch (err: any) {
      addToast({ type: 'error', title: 'Regenerate Failed', description: err.message || 'Could not update code' });
      return null;
    }
  };

  const deleteMessageForEveryone = async (messageId: string, fileUrl?: string): Promise<boolean> => {
    if (!activeChat) return false;
    try {
      const targetMsg = messages.find((m) => m.id === messageId);
      const effectiveUrl = fileUrl || targetMsg?.fileUrl;
      await apiService.post('/messages/delete', {
        messageId,
        chatId: activeChat.id,
        fileUrl: effectiveUrl,
      });
      if (effectiveUrl && effectiveUrl.startsWith('p2p://')) {
        webrtcService.revokeReceivedBlob(effectiveUrl.slice(6));
      }
      setMessages((prev) => prev.filter((m) => m.id !== messageId));
      refreshConversations();
      addToast({ type: 'info', title: 'Deleted for Everyone', description: 'Removed from all devices & storage.' });
      return true;
    } catch (err: any) {
      addToast({ type: 'error', title: 'Delete Failed', description: err.message || 'Could not delete item.' });
      return false;
    }
  };

  const clearChatHistory = async (): Promise<boolean> => {
    if (!activeChat) return false;
    try {
      await apiService.post('/messages/clear', { chatId: activeChat.id });
      setMessages([]);
      audioService.playFlashcodeSuccess();
      addToast({
        type: 'success',
        title: 'Session Cleared 🧹',
        description: 'Messages wiped from screen and database.',
      });
      await refreshConversations();
      return true;
    } catch (err: any) {
      addToast({ type: 'error', title: 'Clear Failed', description: err.message || 'Could not wipe chat.' });
      return false;
    }
  };

  const exportChatHistory = () => {
    if (!activeChat || messages.length === 0) {
      addToast({ type: 'warn', title: 'No Messages to Export', description: 'The chat is currently empty.' });
      return;
    }

    const peerEntries = Object.entries(activeChat.participantProfiles).filter(([id]) => id !== currentUser?.id);
    const peer = peerEntries[0]?.[1] || Object.values(activeChat.participantProfiles)[0];
    const roomLabel = activeChat.name || peer?.displayName || 'Peer';

    const exportData = {
      app: 'FlashLink X',
      exportedAt: new Date().toISOString(),
      chatId: activeChat.id,
      mode: activeChat.mode || 'direct',
      chatWith: roomLabel,
      totalMessages: messages.length,
      messages: messages.map((m) => ({
        sender: m.senderName,
        time: new Date(m.createdAt).toLocaleString(),
        type: m.type,
        content: m.content,
        fileUrl: m.fileUrl,
        isGhost: Boolean(m.isGhost),
      })),
    };

    const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `flashlink-${roomLabel.toLowerCase().replace(/\s+/g, '-')}-${Date.now()}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);

    addToast({
      type: 'success',
      title: 'Chat Exported 📥',
      description: 'Saved your chat backup as a JSON file.',
    });
  };

  const setTyping = (isTyping: boolean) => {
    if (socket && socket.connected && activeChat && currentUser) {
      socket.emit('typing', {
        chatId: activeChat.id,
        userId: currentUser.id,
        displayName: currentUser.displayName,
        isTyping,
      });
    }
  };

  const startNewChatWithFlashId = async (
    identifierOrOptions: string | { code?: string; flashId?: string; user?: string; mode?: ChatMode }
  ): Promise<boolean> => {
    try {
      const payload =
        typeof identifierOrOptions === 'string'
          ? { flashId: identifierOrOptions, code: identifierOrOptions }
          : identifierOrOptions;

      const res = await apiService.post<{ success: boolean; message: string; chat?: any; peerUser?: any }>(
        '/pair/qr-scan',
        payload
      );
      if (res.success) {
        const chatList = await apiService.get<ChatConversation[]>('/chat/list');
        setConversations(chatList);

        const targetChat =
          (res.chat ? chatList.find((c) => c.id === res.chat.id) : null) ||
          (res.peerUser ? chatList.find((c) => c.mode !== 'dropbox' && c.participants.includes(res.peerUser.id)) : null) ||
          (res.chat ? res.chat : null) ||
          chatList[0];

        if (targetChat) {
          setActiveChat(targetChat);
          if (socket && socket.connected && targetChat.mode !== 'dropbox') {
            socket.emit('join-chat', targetChat.id);
          }
        }

        audioService.playFlashcodeSuccess();
        const toastMsg =
          targetChat?.mode === 'dropbox'
            ? 'Private Drop-Box Ready 📥 — Only host sees your files!'
            : targetChat?.mode === 'group'
              ? `Joined Group "${targetChat.name || 'Group'}" 👥`
              : 'Ready to chat and share files!';
        addToast({ type: 'success', title: 'Connected ⚡', description: toastMsg });
        return true;
      }
      return false;
    } catch (err: any) {
      addToast({ type: 'error', title: 'Pairing Failed', description: err.message || 'Unable to connect' });
      return false;
    }
  };

  return (
    <ChatContext.Provider
      value={{
        conversations,
        activeChat,
        setActiveChat,
        messages,
        loadingMessages,
        sendMessage,
        typingUser,
        setTyping,
        startNewChatWithFlashId,
        refreshConversations,
        createRoom,
        collectPeerToDropbox,
        regenerateRoomCode,
        unreadCounts,
        unreadSenderCounts,
        totalUnreadCount,
        markChatAsRead,
        isChatAtBottom,
        setIsChatAtBottom,
        targetScrollMessageId,
        setTargetScrollMessageId,
        disappearingTimer,
        setDisappearingTimer,
        isGhostMode,
        setIsGhostMode,
        deleteMessageForEveryone,
        clearChatHistory,
        exportChatHistory,
      }}
    >
      {children}
    </ChatContext.Provider>
  );
};

export const useChat = () => {
  const context = useContext(ChatContext);
  if (!context) throw new Error('useChat must be used within a ChatProvider');
  return context;
};
