import React, { useState, useRef, useEffect } from 'react';
import { useChat } from '../../context/ChatContext';
import { useAuth } from '../../context/AuthContext';
import { useApp } from '../../context/AppContext';
import { useTransfer } from '../../context/TransferContext';
import { GlassCard } from '../common/GlassCard';
import { Button } from '../common/Button';
import { apiService } from '../../services/apiService';
import { qrService } from '../../services/qrService';
import { clipboardService } from '../../services/clipboardService';
import { networkService } from '../../services/networkService';
import { webrtcService } from '../../services/webrtcService';
import { ChatConversation } from '../../types';
import {
  Send,
  Paperclip,
  Lock,
  Check,
  CheckCheck,
  FileText,
  Download,
  Copy,
  MessageSquare,
  UploadCloud,
  Zap,
  ArrowLeft,
  Shield,
  EyeOff,
  Trash2,
  Clock,
  X,
  Inbox,
  Users,
  QrCode,
  ExternalLink,
  Reply,
  Plus,
  Smartphone,
  ArrowDown,
} from 'lucide-react';

export const getCleanDisplayName = (rawName?: string | null): string => {
  if (!rawName || !rawName.trim()) return 'Peer';
  const trimmed = rawName.trim();
  if (trimmed.toLowerCase() === 'me') return 'Me';
  if (trimmed.toLowerCase() === 'unknown') return 'Peer';
  const guestMatch = trimmed.match(/^guest_(\d+)/i);
  if (guestMatch) {
    return `Guest #${guestMatch[1]}`;
  }
  return trimmed;
};

const SENDER_BADGE_COLORS = [
  'bg-sky-500/20 text-sky-300 border-sky-500/30',
  'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
  'bg-amber-500/20 text-amber-300 border-amber-500/30',
  'bg-purple-500/20 text-purple-300 border-purple-500/30',
  'bg-pink-500/20 text-pink-300 border-pink-500/30',
  'bg-teal-500/20 text-teal-300 border-teal-500/30',
];

function getSenderBadgeClass(senderId: string): string {
  let hash = 0;
  for (let i = 0; i < senderId.length; i++) {
    hash = (hash * 31 + senderId.charCodeAt(i)) | 0;
  }
  return SENDER_BADGE_COLORS[Math.abs(hash) % SENDER_BADGE_COLORS.length];
}

export const ChatContainer: React.FC = () => {
  const {
    conversations,
    activeChat,
    setActiveChat,
    messages,
    sendMessage,
    typingUser,
    setTyping,
    createRoom,
    unreadCounts,
    unreadSenderCounts,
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
  } = useChat();

  const { currentUser } = useAuth();
  const { setActiveTab, addToast } = useApp();
  const { activeTransfers, initiateFileSend, setQRScanModalOpen, attachDiskStream } = useTransfer();

  const [inputContent, setInputContent] = useState<string>('');
  const [isSending, setIsSending] = useState<boolean>(false);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [isDragOver, setIsDragOver] = useState<boolean>(false);
  const [isP2PDirect, setIsP2PDirect] = useState<boolean>(webrtcService.isP2PConnected());

  // Privacy feature states
  const [isPrivacyModalOpen, setIsPrivacyModalOpen] = useState<boolean>(false);
  const [autoBlurEnabled, setAutoBlurEnabled] = useState<boolean>(() => {
    return localStorage.getItem('flashlink_auto_blur') === 'true';
  });
  const [isTabHidden, setIsTabHidden] = useState<boolean>(false);
  const [isConfirmWipeOpen, setIsConfirmWipeOpen] = useState<boolean>(false);

  // Room Share QR & Drop-Box Reply targeting states
  const [isShareRoomModalOpen, setIsShareRoomModalOpen] = useState<boolean>(false);
  const [roomQrDataUrl, setRoomQrDataUrl] = useState<string>('');
  const [publicUrl, setPublicUrl] = useState<string | null>(() => networkService.getCachedPublicUrl());
  const [selectedDropboxRecipient, setSelectedDropboxRecipient] = useState<string>('');
  const [isCreateRoomModalOpen, setIsCreateRoomModalOpen] = useState<'dropbox' | 'group' | null>(null);
  const [newRoomName, setNewRoomName] = useState<string>('');

  useEffect(() => {
    const unsubscribe = networkService.subscribe((url) => setPublicUrl(url));
    if (!networkService.getReachableAppUrl()) {
      networkService.fetchNetworkInfo().then(() => setPublicUrl(networkService.getCachedPublicUrl()));
    }
    return unsubscribe;
  }, []);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const streamContainerRef = useRef<HTMLDivElement>(null);
  const typingTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const [highlightedMsgId, setHighlightedMsgId] = useState<string | null>(null);

  // Non-intrusive Tab Switch Blur:
  // ONLY blurs when switching away to another tab/app; instantly unblurs upon return with ZERO clicks.
  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        setIsTabHidden(true);
      } else {
        setIsTabHidden(false);
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  useEffect(() => {
    const checkP2P = () => {
      setIsP2PDirect(webrtcService.isP2PConnected());
    };
    const interval = setInterval(checkP2P, 2000);
    return () => clearInterval(interval);
  }, []);

  // Reset scroll state & mark active chat as read when switching chats
  useEffect(() => {
    if (!activeChat) return;
    if (!targetScrollMessageId) {
      setIsChatAtBottom(true);
    }
    markChatAsRead(activeChat.id);
  }, [activeChat?.id]);

  // Mark active chat as read when returning to bottom
  useEffect(() => {
    if (activeChat && isChatAtBottom) {
      markChatAsRead(activeChat.id);
    }
  }, [isChatAtBottom]);

  // Handle jump-to-message when clicking a notification banner
  useEffect(() => {
    if (!targetScrollMessageId) return;
    const el = document.getElementById(`msg-${targetScrollMessageId}`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setHighlightedMsgId(targetScrollMessageId);
      setTargetScrollMessageId(null);
      const timer = setTimeout(() => setHighlightedMsgId(null), 2500);
      return () => clearTimeout(timer);
    }
  }, [targetScrollMessageId, messages]);

  useEffect(() => {
    if (isChatAtBottom && !targetScrollMessageId) {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, isChatAtBottom]);

  const handleStreamScroll = () => {
    const el = streamContainerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const atBottom = distanceFromBottom < 60;
    setIsChatAtBottom(atBottom);
    if (atBottom && activeChat) {
      markChatAsRead(activeChat.id);
    }
  };

  // Reset Drop-Box target when switching active chat
  useEffect(() => {
    if (!activeChat || activeChat.mode !== 'dropbox') {
      setSelectedDropboxRecipient('');
      return;
    }
    const senders = activeChat.participants.filter((id) => id !== currentUser?.id);
    if (senders.length === 1) {
      setSelectedDropboxRecipient(senders[0]);
    } else if (selectedDropboxRecipient && !senders.includes(selectedDropboxRecipient) && selectedDropboxRecipient !== 'ALL') {
      setSelectedDropboxRecipient('');
    }
  }, [activeChat?.id, activeChat?.participants?.length]);

  // Generate QR code when Share Room QR Modal opens
  const activeShareUrl =
    activeChat && activeChat.joinCode
      ? networkService.generateQRPayload(
          activeChat.joinCode,
          currentUser?.username || currentUser?.flashId,
          activeChat.mode || 'group',
          activeChat.name
        )
      : '';

  useEffect(() => {
    if (isShareRoomModalOpen && activeShareUrl) {
      qrService.generateQRCodeDataUrl(activeShareUrl).then((url) => {
        setRoomQrDataUrl(url);
      });
    } else if (!activeShareUrl) {
      setRoomQrDataUrl('');
    }
  }, [isShareRoomModalOpen, activeShareUrl, publicUrl]);

  const activeMode = activeChat?.mode || 'direct';
  const isDropboxHost = activeMode === 'dropbox' && activeChat?.ownerId === currentUser?.id;
  const isDropboxCustomer = activeMode === 'dropbox' && activeChat?.ownerId !== currentUser?.id;
  const isGroupChat = activeMode === 'group';

  const handleSendText = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inputContent.trim() || isSending) return;
    const content = inputContent.trim();
    setIsSending(true);
    const success = await sendMessage('text', content, {
      recipientId: isDropboxHost ? selectedDropboxRecipient || undefined : undefined,
    });
    setIsSending(false);
    if (success) {
      setInputContent('');
    }
  };

  const formatFileSize = (bytes?: number) => {
    if (!bytes) return 'Document Ready';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  };

  const uploadAndSendFile = async (file: File) => {
    const uploaded = await initiateFileSend(file, {
      chatId: activeChat?.id,
      forceRelay: activeMode !== 'direct',
    });
    if (uploaded) {
      await sendMessage(
        'file',
        `${uploaded.fileName} (${formatFileSize(uploaded.fileSize)})`,
        {
          recipientId: isDropboxHost ? selectedDropboxRecipient || undefined : undefined,
          fileUrl: uploaded.url,
          fileName: uploaded.fileName,
          fileSize: uploaded.fileSize,
        }
      );
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await uploadAndSendFile(file);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleDropFiles = async (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      await uploadAndSendFile(file);
    }
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setInputContent(e.target.value);
    setTyping(true);

    if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
    typingTimeoutRef.current = setTimeout(() => {
      setTyping(false);
    }, 2000);
  };

  const handleCopyMessage = async (msgId: string, text: string) => {
    await clipboardService.copyToClipboard(text);
    setCopiedMsgId(msgId);
    addToast({ type: 'success', title: 'Text Copied to Clipboard' });
    setTimeout(() => setCopiedMsgId(null), 2000);
  };

  const getPeerProfile = (chat: ChatConversation | null) => {
    if (!chat || !chat.participantProfiles) return null;
    const peerEntries = Object.entries(chat.participantProfiles).filter(([id]) => id !== currentUser?.id);
    return peerEntries[0]?.[1] || Object.values(chat.participantProfiles)[0] || null;
  };

  const getConversationMeta = (chat: ChatConversation) => {
    const peer = getPeerProfile(chat);
    const peerName = getCleanDisplayName(peer?.displayName);
    const mode = chat.mode || 'direct';

    if (mode === 'dropbox') {
      if (chat.ownerId === currentUser?.id) {
        return {
          title: chat.name || 'Print Shop Drop-Box',
          subtitle: `${chat.memberCount || 0} Senders • Collector`,
          avatar: <Inbox size={18} className="text-white" />,
          avatarBg: 'from-amber-400 to-orange-600',
          isOnline: true,
        };
      }
      return {
        title: `${peerName} (Drop-Box)`,
        subtitle: '🔒 Private Send Only',
        avatar: <Lock size={16} className="text-white" />,
        avatarBg: 'from-purple-500 to-indigo-600',
        isOnline: Boolean(peer?.isOnline),
      };
    }

    if (mode === 'group') {
      return {
        title: chat.name || 'Group Discussion',
        subtitle: `${chat.memberCount || chat.participants.length} Members`,
        avatar: <Users size={18} className="text-white" />,
        avatarBg: 'from-emerald-400 to-teal-600',
        isOnline: true,
      };
    }

    return {
      title: peerName,
      subtitle: chat.lastMessage?.content || (peer?.isOnline ? 'Online' : 'Connected'),
      avatar: peerName.charAt(0).toUpperCase(),
      avatarBg: 'from-amber-400 to-[#FF7A00]',
      isOnline: Boolean(peer?.isOnline),
    };
  };

  const peerProfile = getPeerProfile(activeChat);
  const partnerName = getCleanDisplayName(peerProfile?.displayName);
  const activeHeaderInfo = activeChat ? getConversationMeta(activeChat) : null;

  const dropboxSenders = isDropboxHost && activeChat
    ? activeChat.participants
        .filter((id) => id !== currentUser?.id)
        .map((id) => ({
          id,
          name: getCleanDisplayName(activeChat.participantProfiles[id]?.displayName || 'Sender'),
          isOnline: Boolean(activeChat.participantProfiles[id]?.isOnline),
        }))
    : [];

  const renderStatusIcon = (status: string) => {
    if (status === 'seen') {
      return (
        <span title="Seen">
          <CheckCheck size={14} className="text-[#FF7A00]" />
        </span>
      );
    }
    if (status === 'delivered') {
      return (
        <span title="Delivered">
          <CheckCheck size={14} className="text-slate-300" />
        </span>
      );
    }
    return (
      <span title="Sent">
        <Check size={14} className="text-orange-200/80" />
      </span>
    );
  };

  const formatRemainingSeconds = (expiresAt?: number): string | null => {
    if (!expiresAt) return null;
    const remaining = Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
    if (remaining <= 0) return '0s';
    if (remaining < 60) return `${remaining}s`;
    if (remaining < 3600) return `${Math.ceil(remaining / 60)}m`;
    return `${Math.ceil(remaining / 3600)}h`;
  };

  const timerOptions = [
    { label: 'Off', seconds: 0 },
    { label: '30s', seconds: 30 },
    { label: '5m', seconds: 300 },
    { label: '1h', seconds: 3600 },
    { label: '24h', seconds: 86400 },
  ];

  const handleConfirmCreateRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isCreateRoomModalOpen) return;
    const mode = isCreateRoomModalOpen;
    const defaultTitle = mode === 'dropbox' ? 'Print Shop Drop-Box' : 'Group Discussion';
    const created = await createRoom(mode, newRoomName.trim() || defaultTitle, true);
    setIsCreateRoomModalOpen(null);
    setNewRoomName('');
    if (created) {
      setIsShareRoomModalOpen(true);
    }
  };

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragOver(true);
      }}
      onDragLeave={() => setIsDragOver(false)}
      onDrop={handleDropFiles}
      className="h-[calc(100dvh-8.25rem)] md:h-[calc(100vh-4.5rem)] flex p-2 sm:p-6 gap-6 max-w-7xl mx-auto overflow-hidden relative"
    >
      {/* Drag overlay feedback */}
      {isDragOver && (
        <div className="absolute inset-2 sm:inset-6 z-50 bg-[#FF7A00]/20 border-2 border-dashed border-[#FF7A00] rounded-3xl backdrop-blur-md flex flex-col items-center justify-center pointer-events-none">
          <UploadCloud size={48} className="text-[#FF7A00] animate-bounce mb-2" />
          <h3 className="text-lg font-bold text-white">Drop File to Send Instantly</h3>
          <p className="text-xs text-slate-300">Send to {activeHeaderInfo?.title || partnerName}</p>
        </div>
      )}

      {/* Conversations List Drawer (Desktop) */}
      <GlassCard className="w-72 h-full hidden lg:flex flex-col p-4 flex-shrink-0">
        <div className="flex items-center justify-between mb-3 px-1">
          <h3 className="font-bold text-white text-base">Rooms & Chats</h3>
          <span className="text-[10px] font-mono text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded-full border border-emerald-500/20">
            Realtime
          </span>
        </div>

        {/* Quick Create Buttons for Drop-Box & Open Group */}
        <div className="grid grid-cols-2 gap-2 mb-4">
          <button
            type="button"
            onClick={() => {
              setNewRoomName('Print Shop Drop-Box');
              setIsCreateRoomModalOpen('dropbox');
            }}
            className="p-2 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-[11px] font-semibold text-amber-300 flex items-center justify-center gap-1 transition-all"
            title="Create Print Shop Drop-Box Collector"
          >
            <Plus size={12} />
            <Inbox size={12} />
            <span>Drop-Box</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setNewRoomName('Group Discussion');
              setIsCreateRoomModalOpen('group');
            }}
            className="p-2 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-[11px] font-semibold text-emerald-300 flex items-center justify-center gap-1 transition-all"
            title="Create Open Group Chat"
          >
            <Plus size={12} />
            <Users size={12} />
            <span>Group</span>
          </button>
        </div>

        <div className="flex-1 overflow-y-auto space-y-2 pr-1">
          {conversations.map((chat) => {
            const isActive = activeChat?.id === chat.id;
            const meta = getConversationMeta(chat);
            const unread = unreadCounts[chat.id] || 0;

            return (
              <div
                key={chat.id}
                onClick={() => {
                  setActiveChat(chat);
                  markChatAsRead(chat.id);
                }}
                className={`p-3 rounded-2xl cursor-pointer transition-all duration-200 ${
                  isActive ? 'bg-[#FF7A00] text-white shadow-flash-glow' : 'bg-white/5 hover:bg-white/10 text-slate-300'
                }`}
              >
                <div className="flex items-center gap-3">
                  <div className="relative flex-shrink-0">
                    <div
                      className={`w-10 h-10 rounded-xl bg-gradient-to-br ${meta.avatarBg} flex items-center justify-center font-bold text-white`}
                    >
                      {meta.avatar}
                    </div>
                    {meta.isOnline && (
                      <span className="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 bg-emerald-500 rounded-full border-2 border-[#12141A]" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1.5">
                      <h4 className="text-sm font-semibold truncate">{meta.title}</h4>
                      {unread > 0 && !isActive && (
                        <span className="min-w-[20px] h-5 px-1.5 rounded-full bg-[#FF7A00] text-white text-[10px] font-mono font-bold flex items-center justify-center shadow-flash-glow animate-pulse flex-shrink-0">
                          {unread}
                        </span>
                      )}
                    </div>
                    <p className={`text-[11px] truncate font-mono ${isActive ? 'text-orange-100' : 'text-slate-400'}`}>
                      {meta.subtitle}
                    </p>
                  </div>
                </div>
              </div>
            );
          })}

          {conversations.length === 0 && (
            <div className="text-center py-10 px-4 text-xs text-slate-500">
              No conversations yet. Scan a QR code or create a Drop-Box / Group above.
            </div>
          )}
        </div>
      </GlassCard>

      {/* Active Conversation Main Panel */}
      <GlassCard className="flex-1 h-full flex flex-col p-0 overflow-hidden relative">
        {activeChat && activeHeaderInfo ? (
          <>
            {/* Top Bar */}
            <div className="px-4 sm:px-6 py-3.5 border-b border-white/10 flex items-center justify-between bg-[#0A0B0E]/60 backdrop-blur-md">
              <div className="flex items-center gap-3 min-w-0">
                <button
                  onClick={() => setActiveTab('home')}
                  className="lg:hidden p-2 rounded-xl bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white transition-colors flex-shrink-0"
                  title="Back to Command Center"
                >
                  <ArrowLeft size={18} />
                </button>

                <div className="relative flex-shrink-0">
                  <div
                    className={`w-10 h-10 rounded-2xl bg-gradient-to-br ${activeHeaderInfo.avatarBg} flex items-center justify-center font-bold text-white shadow-sm`}
                  >
                    {activeHeaderInfo.avatar}
                  </div>
                  <span
                    className={`absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full border-2 border-[#0A0B0E] ${
                      activeHeaderInfo.isOnline ? 'bg-emerald-500' : 'bg-slate-500'
                    }`}
                  />
                </div>

                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="font-bold text-white text-sm sm:text-base truncate">
                      {isDropboxHost || isGroupChat ? activeHeaderInfo.title : `Chatting with ${activeHeaderInfo.title}`}
                    </h3>
                    {isDropboxHost && (
                      <span className="text-[10px] bg-amber-500/20 text-amber-300 border border-amber-500/30 px-2 py-0.5 rounded-full font-mono">
                        📥 {activeChat.memberCount || 0} Senders
                      </span>
                    )}
                    {isDropboxCustomer && (
                      <span className="text-[10px] bg-purple-500/20 text-purple-300 border border-purple-500/30 px-2 py-0.5 rounded-full font-mono">
                        🔒 Private Send
                      </span>
                    )}
                    {isGroupChat && (
                      <span className="text-[10px] bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 px-2 py-0.5 rounded-full font-mono">
                        👥 {activeChat.memberCount || activeChat.participants.length} Members
                      </span>
                    )}
                    {isGhostMode && (
                      <span className="text-[10px] bg-purple-500/20 text-purple-300 border border-purple-500/30 px-2 py-0.5 rounded-full font-mono flex items-center gap-1 animate-pulse">
                        👻 Ghost
                      </span>
                    )}
                    {disappearingTimer > 0 && (
                      <span className="text-[10px] bg-amber-500/20 text-amber-300 border border-amber-500/30 px-2 py-0.5 rounded-full font-mono flex items-center gap-1">
                        <Clock size={10} />{' '}
                        {disappearingTimer >= 3600
                          ? `${disappearingTimer / 3600}h`
                          : disappearingTimer >= 60
                            ? `${disappearingTimer / 60}m`
                            : `${disappearingTimer}s`}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-2 mt-0.5">
                    {activeHeaderInfo.isOnline ? (
                      <span className="inline-flex items-center gap-1.5 text-[11px] font-mono text-emerald-400">
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                        {isDropboxHost
                          ? 'Drop-Box Open • Only you see all incoming files'
                          : isGroupChat
                            ? 'Group Active • All members see messages'
                            : 'Online'}
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 text-[11px] font-mono text-slate-400">
                        <span className="w-1.5 h-1.5 rounded-full bg-slate-500" />
                        Offline • Session Saved
                      </span>
                    )}
                    {!isDropboxHost && !isGroupChat && (
                      <span className="hidden sm:inline-flex items-center gap-1 text-[10px] text-amber-400 font-mono bg-amber-500/10 px-2 py-0.5 rounded-full border border-amber-500/20">
                        <Lock size={10} className="text-amber-400" /> {isP2PDirect ? 'Direct P2P E2EE' : 'Direct Sync'}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {/* Action Toolbar */}
              <div className="flex items-center gap-2 flex-shrink-0">
                {(isDropboxHost || isGroupChat) && activeChat.joinCode && (
                  <button
                    type="button"
                    onClick={() => setIsShareRoomModalOpen(true)}
                    className="p-2 rounded-xl border bg-[#FF7A00]/15 text-[#FF7A00] hover:bg-[#FF7A00]/25 border-[#FF7A00]/30 transition-all text-xs flex items-center gap-1.5"
                    title="Show Room QR & Invite Code"
                  >
                    <QrCode size={16} />
                    <span className="hidden md:inline font-mono text-[11px] font-bold">{activeChat.joinCode}</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => setIsPrivacyModalOpen(true)}
                  className={`p-2 rounded-xl border transition-all text-xs flex items-center gap-1.5 ${
                    isGhostMode || disappearingTimer > 0 || autoBlurEnabled
                      ? 'bg-[#FF7A00]/20 text-[#FF7A00] border-[#FF7A00]/40'
                      : 'bg-white/5 text-slate-400 hover:text-white border-white/10'
                  }`}
                  title="Privacy & Data Controls"
                >
                  <Shield size={16} />
                  <span className="hidden md:inline font-mono text-[11px]">Privacy</span>
                </button>

                <Button
                  size="sm"
                  variant="secondary"
                  icon={<UploadCloud size={16} className="text-[#FF7A00]" />}
                  onClick={() => fileInputRef.current?.click()}
                  className="hidden sm:flex"
                >
                  Send File
                </Button>
              </div>
            </div>

            {/* Mobile / Tablet Compact Room Switcher & Room Creators */}
            <div className="lg:hidden px-3 py-2 border-b border-white/10 bg-[#0E1015]/70 flex items-center gap-1.5 overflow-x-auto flex-shrink-0">
              <button
                type="button"
                onClick={() => {
                  setNewRoomName('Print Shop Drop-Box');
                  setIsCreateRoomModalOpen('dropbox');
                }}
                className="px-2.5 py-1 rounded-xl bg-amber-500/15 border border-amber-500/30 text-[10px] font-semibold text-amber-300 flex items-center gap-1 flex-shrink-0"
              >
                <Plus size={11} />
                <span>Drop-Box</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setNewRoomName('Group Discussion');
                  setIsCreateRoomModalOpen('group');
                }}
                className="px-2.5 py-1 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-[10px] font-semibold text-emerald-300 flex items-center gap-1 flex-shrink-0"
              >
                <Plus size={11} />
                <span>Group</span>
              </button>
              {conversations.map((c) => {
                const meta = getConversationMeta(c);
                const unread = unreadCounts[c.id] || 0;
                const isSelected = activeChat?.id === c.id;
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => {
                      setActiveChat(c);
                      markChatAsRead(c.id);
                    }}
                    className={`px-2.5 py-1 rounded-xl text-[11px] font-medium flex items-center gap-1.5 flex-shrink-0 transition-all ${
                      isSelected
                        ? 'bg-[#FF7A00] text-white font-semibold'
                        : 'bg-white/5 text-slate-300 border border-white/10'
                    }`}
                  >
                    <span className="truncate max-w-[110px]">{meta.title}</span>
                    {unread > 0 && !isSelected && (
                      <span className="min-w-[16px] h-4 px-1 rounded-full bg-[#FF7A00] text-white text-[9px] font-mono font-bold flex items-center justify-center">
                        {unread}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {/* Privacy Reassurance Banner for Drop-Box Customers */}
            {isDropboxCustomer && (
              <div className="px-4 py-2 bg-purple-500/10 border-b border-purple-500/20 text-[11px] text-purple-200 flex items-center justify-center gap-2 font-mono">
                <Lock size={12} className="text-purple-400 flex-shrink-0" />
                <span>
                  Private Drop-Box: Files & messages you send go directly to <strong>{partnerName}</strong>. Other customers cannot see them.
                </span>
              </div>
            )}

            {/* Realtime Message Stream - Seamlessly blurs ONLY when user switches to another tab/app */}
            <div
              ref={streamContainerRef}
              onScroll={handleStreamScroll}
              className={`flex-1 p-4 sm:p-6 overflow-y-auto space-y-4 relative transition-all duration-200 ${
                autoBlurEnabled && isTabHidden ? 'filter blur-2xl opacity-15 pointer-events-none select-none' : ''
              }`}
            >
              {messages.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center text-center p-6 text-slate-400 space-y-3">
                  <div className="w-12 h-12 rounded-2xl bg-[#FF7A00]/15 border border-[#FF7A00]/30 flex items-center justify-center text-[#FF7A00]">
                    {isDropboxHost ? <Inbox size={24} /> : isGroupChat ? <Users size={24} /> : <Zap size={24} />}
                  </div>
                  <div>
                    <h4 className="text-sm font-bold text-white">
                      {isDropboxHost
                        ? `Drop-Box Ready (Code: ${activeChat.joinCode})`
                        : isGroupChat
                          ? `${activeChat.name} (Code: ${activeChat.joinCode})`
                          : `Connected with ${partnerName}`}
                    </h4>
                    <p className="text-xs text-slate-400 mt-1 max-w-sm">
                      {isDropboxHost
                        ? 'Customers who scan your QR or enter your code can send documents straight here into this single inbox.'
                        : isDropboxCustomer
                          ? `Send your documents or message directly to ${partnerName}. Nobody else can view your submission.`
                          : 'Start typing below to send a message or click Send File to share files.'}
                    </p>
                  </div>
                  <div className="flex gap-2">
                    {(isDropboxHost || isGroupChat) && (
                      <Button
                        size="sm"
                        icon={<QrCode size={16} />}
                        onClick={() => setIsShareRoomModalOpen(true)}
                      >
                        Show QR / Code
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={<UploadCloud size={16} />}
                      onClick={() => fileInputRef.current?.click()}
                    >
                      Transfer a File
                    </Button>
                  </div>
                </div>
              ) : (
                messages.map((msg) => {
                  const isMe = msg.senderId === currentUser?.id;
                  const isCopied = copiedMsgId === msg.id;
                  const isHighlighted = highlightedMsgId === msg.id;
                  const senderDisplayName = isMe
                    ? `${getCleanDisplayName(currentUser?.displayName || currentUser?.username)} (You)`
                    : getCleanDisplayName(msg.senderName);
                  const senderBadgeColor = isMe
                    ? 'bg-[#FF7A00]/20 text-[#FF7A00] border-[#FF7A00]/30'
                    : getSenderBadgeClass(msg.senderId);
                  const timeLeft = formatRemainingSeconds(msg.expiresAt);
                  const isP2pFile = Boolean(msg.fileUrl && msg.fileUrl.startsWith('p2p://'));
                  const p2pBlobUrl = isP2pFile && msg.fileUrl
                    ? webrtcService.getReceivedBlobUrl(msg.fileUrl.slice(6)) ||
                      activeTransfers.find((t) => t.fileUrl === msg.fileUrl)?.blobUrl ||
                      ''
                    : '';
                  const resolvedDownloadUrl = isP2pFile
                    ? p2pBlobUrl
                    : msg.fileUrl
                      ? apiService.resolveFileUrl(msg.fileUrl)
                      : '';

                  return (
                    <div
                      key={msg.id}
                      id={`msg-${msg.id}`}
                      className={`flex flex-col ${isMe ? 'items-end' : 'items-start'} space-y-1 group rounded-2xl p-1 transition-all duration-500 ${
                        isHighlighted ? 'bg-[#FF7A00]/15 ring-2 ring-[#FF7A00]/60' : ''
                      }`}
                    >
                      {/* Clear Sender Name + Device Tag + Timestamp above every bubble */}
                      <div className="flex items-center gap-1.5 px-1 flex-wrap">
                        <span
                          className={`text-[10px] font-mono font-bold px-2 py-0.5 rounded-full border ${senderBadgeColor}`}
                        >
                          {senderDisplayName}
                        </span>
                        {msg.senderDevice && (
                          <span className="text-[9px] font-mono text-slate-300 bg-white/5 px-1.5 py-0.5 rounded border border-white/10 inline-flex items-center gap-1">
                            <Smartphone size={9} className="text-slate-400" />
                            {msg.senderDevice}
                          </span>
                        )}
                        <span className="text-[10px] text-slate-500 font-mono">
                          {new Date(msg.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </span>
                        {isMe && isDropboxHost && msg.recipientName && (
                          <span className="text-[9px] text-purple-300 bg-purple-500/15 px-1.5 py-0.5 rounded font-mono border border-purple-500/20">
                            to {msg.recipientName}
                          </span>
                        )}
                        {msg.isGhost && (
                          <span className="text-[9px] text-purple-400 font-mono flex items-center gap-0.5">👻 Ghost</span>
                        )}
                        {timeLeft && (
                          <span className="text-[9px] text-amber-400 font-mono bg-amber-500/10 px-1.5 py-0.2 rounded border border-amber-500/20 flex items-center gap-0.5">
                            <Clock size={8} /> {timeLeft}
                          </span>
                        )}
                      </div>

                      <div className="relative flex items-center gap-1.5">
                        {isMe && (
                          <div className="opacity-80 sm:opacity-0 sm:group-hover:opacity-100 flex items-center gap-1 transition-all">
                            <button
                              type="button"
                              onClick={() => handleCopyMessage(msg.id, msg.content)}
                              className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-slate-300 text-xs"
                              title="Copy text"
                            >
                              {isCopied ? <Check size={12} className="text-emerald-400" /> : <Copy size={12} />}
                            </button>
                            <button
                              type="button"
                              onClick={() => deleteMessageForEveryone(msg.id, msg.fileUrl)}
                              className="p-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/30 text-rose-300 text-xs"
                              title="Delete for Everyone (anytime)"
                            >
                              <Trash2 size={12} />
                            </button>
                          </div>
                        )}

                        <div
                          className={`max-w-md p-3.5 sm:p-4 rounded-3xl relative text-sm shadow-md ${
                            isMe
                              ? msg.isGhost
                                ? 'bg-gradient-to-tr from-purple-700 to-indigo-600 text-white rounded-tr-none border border-purple-400/30'
                                : 'bg-gradient-to-tr from-[#FF7A00] to-orange-500 text-white rounded-tr-none'
                              : msg.isGhost
                                ? 'bg-purple-950/40 backdrop-blur-md text-purple-100 rounded-tl-none border border-purple-500/30'
                                : 'bg-white/10 backdrop-blur-md text-slate-100 rounded-tl-none border border-white/10'
                          }`}
                        >
                          {/* Text Message */}
                          {msg.type === 'text' && (
                            <p className="leading-relaxed select-text whitespace-pre-wrap break-words">
                              {msg.content.split(/(https?:\/\/[^\s]+)/g).map((part, idx) => {
                                if (/^https?:\/\/[^\s]+$/.test(part)) {
                                  return (
                                    <a
                                      key={idx}
                                      href={part}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="text-amber-300 hover:text-amber-200 underline font-medium break-all inline-flex items-center gap-0.5"
                                    >
                                      {part}
                                    </a>
                                  );
                                }
                                return part;
                              })}
                            </p>
                          )}

                          {/* File Message with Real Download & Open/Print Buttons */}
                          {msg.type === 'file' && (
                            <div className="flex flex-col gap-2 p-3 bg-black/25 rounded-2xl mb-1 min-w-[230px]">
                              <div className="flex items-center gap-3">
                                <FileText size={24} className="text-white flex-shrink-0" />
                                <div className="min-w-0 flex-1">
                                  <p className="font-semibold text-xs truncate">{msg.fileName || msg.content || 'Shared File'}</p>
                                  <span className="text-[10px] text-slate-300">
                                    {formatFileSize(msg.fileSize)}
                                  </span>
                                </div>
                              </div>

                              {resolvedDownloadUrl && (
                                <div className="flex items-center gap-2 pt-1 border-t border-white/10">
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      try {
                                        const href = isP2pFile
                                          ? resolvedDownloadUrl
                                          : await apiService.getAuthorizedDownloadUrl(msg.fileUrl!, false);
                                        const a = document.createElement('a');
                                        a.href = href;
                                        if (msg.fileName) a.download = msg.fileName;
                                        document.body.appendChild(a);
                                        a.click();
                                        document.body.removeChild(a);
                                      } catch (err: any) {
                                        addToast({ type: 'error', title: 'Download Failed', description: err?.message });
                                      }
                                    }}
                                    className="flex-1 py-1.5 px-2.5 rounded-xl bg-white/15 hover:bg-white/25 text-[11px] font-semibold text-white flex items-center justify-center gap-1.5 transition-all"
                                  >
                                    <Download size={13} /> Download
                                  </button>
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      try {
                                        const href = isP2pFile
                                          ? resolvedDownloadUrl
                                          : await apiService.getAuthorizedDownloadUrl(msg.fileUrl!, true);
                                        window.open(href, '_blank', 'noopener,noreferrer');
                                      } catch (err: any) {
                                        addToast({ type: 'error', title: 'Open Failed', description: err?.message });
                                      }
                                    }}
                                    className="flex-1 py-1.5 px-2.5 rounded-xl bg-[#FF7A00]/80 hover:bg-[#FF7A00] text-[11px] font-semibold text-white flex items-center justify-center gap-1.5 transition-all"
                                  >
                                    <ExternalLink size={13} /> Open / Print
                                  </button>
                                </div>
                              )}
                            </div>
                          )}

                          {/* Clipboard Message */}
                          {msg.type === 'clipboard' && (
                            <div className="p-3 bg-black/30 rounded-2xl border border-white/5 font-mono text-xs">
                              <span className="text-[9px] text-[#FF7A00] block mb-1">📋 CLIPBOARD SYNC</span>
                              <p className="break-all">{msg.content}</p>
                            </div>
                          )}

                          {/* Live Delivery Status Checkmark */}
                          {isMe && (
                            <div className="flex justify-end items-center gap-1 mt-1">{renderStatusIcon(msg.status)}</div>
                          )}
                        </div>

                        {!isMe && (
                          <div className="flex items-center gap-1">
                            {isDropboxHost && (
                              <button
                                onClick={() => setSelectedDropboxRecipient(msg.senderId)}
                                className="opacity-80 group-hover:opacity-100 px-2 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/30 border border-amber-500/30 text-amber-300 transition-all text-[10px] font-mono flex items-center gap-1"
                                title={`Reply privately to ${senderDisplayName}`}
                              >
                                <Reply size={11} /> Reply
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => handleCopyMessage(msg.id, msg.content)}
                              className="opacity-80 sm:opacity-0 sm:group-hover:opacity-100 p-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-slate-300 transition-all text-xs"
                              title="Copy text"
                            >
                              {isCopied ? <Check size={12} className="text-emerald-400" /> : <Copy size={12} />}
                            </button>
                            <button
                              type="button"
                              onClick={() => deleteMessageForEveryone(msg.id, msg.fileUrl)}
                              className="opacity-80 sm:opacity-0 sm:group-hover:opacity-100 p-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/30 text-rose-300 transition-all text-xs"
                              title="Delete for Everyone (anytime)"
                            >
                              <Trash2 size={12} />
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })
              )}

              {typingUser && (
                <div className="text-xs text-slate-400 italic font-mono px-2">
                  {getCleanDisplayName(typingUser)} is typing...
                </div>
              )}
              <div ref={messagesEndRef} />
            </div>

            {/* Jump to Latest / Unread Pill when user is scrolled up */}
            {!isChatAtBottom && (
              <div className="flex justify-center -mt-10 mb-2 relative z-20 pointer-events-none">
                <button
                  type="button"
                  onClick={() => {
                    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
                    setIsChatAtBottom(true);
                    if (activeChat) markChatAsRead(activeChat.id);
                  }}
                  className="pointer-events-auto px-3.5 py-1.5 rounded-full bg-[#FF7A00] hover:bg-orange-600 text-white text-xs font-semibold shadow-flash-glow flex items-center gap-1.5 transition-all"
                >
                  <ArrowDown size={13} />
                  {(unreadCounts[activeChat.id] || 0) > 0
                    ? `${unreadCounts[activeChat.id]} new message${unreadCounts[activeChat.id] === 1 ? '' : 's'}`
                    : 'Jump to latest'}
                </button>
              </div>
            )}

            {/* Drop-Box Host Target Selector Bar (Ensures replies stay private to chosen sender) */}
            {isDropboxHost && dropboxSenders.length > 0 && (
              <div className="px-3 sm:px-4 py-2 border-t border-white/10 bg-black/30 flex items-center gap-2 overflow-x-auto text-[11px]">
                <span className="text-slate-400 font-mono flex-shrink-0">Reply privately to:</span>
                {dropboxSenders.map((sender) => {
                  const senderUnread = unreadSenderCounts[activeChat.id]?.[sender.id] || 0;
                  return (
                    <button
                      key={sender.id}
                      type="button"
                      onClick={() => setSelectedDropboxRecipient(sender.id)}
                      className={`px-2.5 py-1 rounded-lg font-mono flex items-center gap-1.5 flex-shrink-0 transition-all ${
                        selectedDropboxRecipient === sender.id
                          ? 'bg-[#FF7A00] text-white font-bold'
                          : 'bg-white/5 hover:bg-white/10 text-slate-300 border border-white/10'
                      }`}
                    >
                      <span className={`w-1.5 h-1.5 rounded-full ${sender.isOnline ? 'bg-emerald-400' : 'bg-slate-500'}`} />
                      <span>{sender.name}</span>
                      {senderUnread > 0 && (
                        <span className="min-w-[16px] h-4 px-1 rounded-full bg-emerald-500 text-black text-[9px] font-bold flex items-center justify-center">
                          {senderUnread}
                        </span>
                      )}
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => setSelectedDropboxRecipient('ALL')}
                  className={`px-2.5 py-1 rounded-lg font-mono flex-shrink-0 transition-all ${
                    selectedDropboxRecipient === 'ALL'
                      ? 'bg-amber-500 text-black font-bold'
                      : 'bg-white/5 hover:bg-white/10 text-slate-400 border border-white/10'
                  }`}
                >
                  Everyone (Notice)
                </button>
              </div>
            )}

            {/* Live Chunked Transfer Stream Progress Bar */}
            {activeTransfers.some(
              (t) =>
                (t.status === 'transferring' || t.status === 'completed') &&
                Date.now() - t.startedAt < 120000 &&
                (!t.chatId || t.chatId === activeChat.id)
            ) && (
              <div className="px-3 sm:px-4 py-2 border-t border-white/10 bg-[#0E1015]/80 space-y-1.5">
                {activeTransfers
                  .filter(
                    (t) =>
                      (t.status === 'transferring' || t.status === 'completed') &&
                      Date.now() - t.startedAt < 120000 &&
                      (!t.chatId || t.chatId === activeChat.id)
                  )
                  .slice(0, 2)
                  .map((t) => {
                    const readyUrl =
                      t.blobUrl ||
                      (t.fileUrl && !t.fileUrl.startsWith('p2p://')
                        ? apiService.resolveFileUrl(t.fileUrl)
                        : '');
                    const transferredMb = ((t.bytesTransferred ?? 0) / (1024 * 1024)).toFixed(1);
                    const totalMb = (t.fileSize / (1024 * 1024)).toFixed(1);
                    return (
                      <div key={t.id} className="text-[11px] space-y-1">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="px-1.5 py-0.5 rounded bg-[#FF7A00]/20 text-[#FF7A00] font-mono text-[9px] font-bold shrink-0">
                              {t.transferMode === 'p2p' ? 'Direct P2P 128KB' : 'Chunked Relay'}
                            </span>
                            <span className="text-white font-medium truncate max-w-[160px] sm:max-w-xs">{t.fileName}</span>
                          </div>
                          <div className="flex items-center gap-2 shrink-0 font-mono text-slate-300">
                            <span>{transferredMb} MB / {totalMb} MB</span>
                            <span>({t.progressPercent}%)</span>
                            {t.transferSpeedMBs > 0 && <span>• {t.transferSpeedMBs} MB/s</span>}
                            {t.status === 'transferring' && t.etaSeconds !== undefined && (
                              <span className="text-amber-300">• ~{t.etaSeconds}s left</span>
                            )}
                            {t.canSaveToDisk && !t.savedToDisk && (
                              <button
                                type="button"
                                onClick={() => attachDiskStream(t.id)}
                                className="px-2 py-0.5 rounded bg-sky-500/20 text-sky-300 hover:bg-sky-500/30 font-semibold"
                              >
                                Stream to Disk
                              </button>
                            )}
                            {t.savedToDisk && (
                              <span className="px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 font-semibold">
                                Saved to Disk ✓
                              </span>
                            )}
                            {t.status === 'completed' && !t.savedToDisk && (t.blobUrl || t.fileUrl) && (
                              <button
                                type="button"
                                onClick={async () => {
                                  try {
                                    const href =
                                      t.blobUrl ||
                                      (t.fileUrl ? await apiService.getAuthorizedDownloadUrl(t.fileUrl, false) : '');
                                    if (!href) return;
                                    const a = document.createElement('a');
                                    a.href = href;
                                    a.download = t.fileName;
                                    document.body.appendChild(a);
                                    a.click();
                                    document.body.removeChild(a);
                                  } catch (err: any) {
                                    addToast({ type: 'error', title: 'Download Failed', description: err?.message });
                                  }
                                }}
                                className="px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 hover:bg-emerald-500/30 font-semibold"
                              >
                                Download
                              </button>
                            )}
                          </div>
                        </div>
                        <div className="w-full h-1 rounded-full bg-white/10 overflow-hidden">
                          <div
                            className="h-full bg-[#FF7A00] transition-all duration-150"
                            style={{ width: `${t.progressPercent}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
              </div>
            )}

            {/* Input Bar */}
            <div className="p-3 sm:p-4 border-t border-white/10 bg-[#0A0B0E]/60 backdrop-blur-md">
              <form onSubmit={handleSendText} className="flex items-center gap-2">
                <input type="file" ref={fileInputRef} onChange={handleFileUpload} className="hidden" />

                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="p-3 text-slate-400 hover:text-[#FF7A00] bg-white/5 hover:bg-white/10 border border-white/10 rounded-2xl transition-all flex items-center gap-1.5 flex-shrink-0"
                  title="Send File"
                >
                  <Paperclip size={18} />
                  <span className="text-xs font-semibold hidden md:inline">File</span>
                </button>

                <input
                  type="text"
                  placeholder={
                    isDropboxHost
                      ? selectedDropboxRecipient === 'ALL'
                        ? 'Send announcement to all Drop-Box senders...'
                        : selectedDropboxRecipient
                          ? `Reply privately to ${dropboxSenders.find((s) => s.id === selectedDropboxRecipient)?.name || 'sender'}...`
                          : 'Click "Reply" on any sender above to message them privately...'
                      : isDropboxCustomer
                        ? `Send message or file privately to ${partnerName}...`
                        : isGroupChat
                          ? `Message ${activeChat.name || 'group'}...`
                          : isGhostMode
                            ? `Ghost message to ${partnerName} (Zero logs)...`
                            : `Message ${partnerName}...`
                  }
                  value={inputContent}
                  onChange={handleInputChange}
                  className={`flex-1 min-w-0 bg-white/5 border rounded-2xl px-3.5 sm:px-4 py-3 text-sm text-white placeholder-slate-500 focus:outline-none transition-colors ${
                    isGhostMode ? 'border-purple-500/40 focus:border-purple-400' : 'border-white/10 focus:border-[#FF7A00]'
                  }`}
                />

                <Button type="submit" icon={<Send size={18} />} disabled={!inputContent.trim() || isSending}>
                  <span className="hidden sm:inline">{isSending ? 'Sending...' : 'Send'}</span>
                  <span className="sm:hidden">{isSending ? '...' : 'Send'}</span>
                </Button>
              </form>
            </div>
          </>
        ) : (
          <div className="flex-1 flex flex-col items-center justify-center text-center p-8 space-y-3">
            <MessageSquare size={48} className="text-slate-500 mb-1" />
            <h3 className="font-bold text-white text-lg">No Active Chat Selected</h3>
            <p className="text-xs text-slate-400 max-w-sm">
              Scan a device QR code, start a Print Shop Drop-Box, or create an Open Group Chat.
            </p>
            <Button size="sm" onClick={() => setActiveTab('home')}>
              Go to Command Center
            </Button>
          </div>
        )}
      </GlassCard>

      {/* ================= SHARE ROOM QR / CODE MODAL ================= */}
      {isShareRoomModalOpen && activeChat && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-md flex items-center justify-center p-4">
          <div className="w-full max-w-sm bg-[#12141A] border border-white/15 rounded-3xl p-6 shadow-2xl space-y-4 text-center">
            <div className="flex items-center justify-between border-b border-white/10 pb-3">
              <div className="flex items-center gap-2 text-left">
                {isDropboxHost ? (
                  <Inbox size={20} className="text-amber-400" />
                ) : (
                  <Users size={20} className="text-emerald-400" />
                )}
                <div>
                  <h3 className="font-bold text-white text-sm">{activeChat.name || 'Room QR & Code'}</h3>
                  <p className="text-[10px] text-slate-400">
                    {isDropboxHost ? 'Print Shop Drop-Box (Private Send)' : 'Open Group Discussion'}
                  </p>
                </div>
              </div>
              <button
                onClick={() => setIsShareRoomModalOpen(false)}
                className="p-1.5 rounded-xl bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white"
              >
                <X size={16} />
              </button>
            </div>

            <div className="w-48 h-48 mx-auto bg-[#0A0B0E] p-2 rounded-2xl border border-white/20 flex items-center justify-center">
              {roomQrDataUrl ? (
                <img src={roomQrDataUrl} alt="Room QR Code" className="w-full h-full object-contain rounded-xl" />
              ) : (
                <QrCode className="text-slate-600 animate-pulse" size={56} />
              )}
            </div>

            <div className="p-3 rounded-2xl bg-black/40 border border-white/10">
              <span className="text-[10px] font-mono text-slate-400 uppercase block">6-Digit Join Code</span>
              <span className="text-3xl font-mono font-extrabold text-white tracking-widest select-all">
                {activeChat.joinCode}
              </span>
            </div>

            <div className="flex gap-2">
              <Button
                size="sm"
                variant="secondary"
                className="flex-1"
                icon={<Copy size={14} />}
                onClick={async () => {
                  if (!activeShareUrl) {
                    addToast({ type: 'warn', title: 'Tunnel Starting...', description: 'Waiting for public tunnel URL.' });
                    return;
                  }
                  await clipboardService.copyToClipboard(activeShareUrl);
                  addToast({ type: 'success', title: 'Public Invite Link Copied' });
                }}
              >
                Copy Link
              </Button>
              {isDropboxHost && (
                <Button
                  size="sm"
                  className="flex-1"
                  icon={<QrCode size={14} />}
                  onClick={() => {
                    setIsShareRoomModalOpen(false);
                    setQRScanModalOpen(true);
                  }}
                >
                  Scan Sender
                </Button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ================= CREATE DROP-BOX / GROUP MODAL ================= */}
      {isCreateRoomModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-md flex items-center justify-center p-4">
          <form
            onSubmit={handleConfirmCreateRoom}
            className="w-full max-w-sm bg-[#12141A] border border-white/15 rounded-3xl p-6 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-white text-base flex items-center gap-2">
                {isCreateRoomModalOpen === 'dropbox' ? (
                  <>
                    <Inbox size={18} className="text-amber-400" /> New Print Shop Drop-Box
                  </>
                ) : (
                  <>
                    <Users size={18} className="text-emerald-400" /> New Open Group Chat
                  </>
                )}
              </h3>
              <button
                type="button"
                onClick={() => setIsCreateRoomModalOpen(null)}
                className="p-1.5 rounded-xl bg-white/5 text-slate-400 hover:text-white"
              >
                <X size={16} />
              </button>
            </div>
            <p className="text-xs text-slate-400">
              {isCreateRoomModalOpen === 'dropbox'
                ? 'Everyone who scans your Drop-Box QR sends files into this single inbox without seeing each other.'
                : 'Everyone who joins this Group QR can see all messages and discuss together.'}
            </p>
            <input
              type="text"
              placeholder={isCreateRoomModalOpen === 'dropbox' ? 'e.g. Print Shop Counter' : 'e.g. Study Group'}
              value={newRoomName}
              onChange={(e) => setNewRoomName(e.target.value)}
              className="w-full bg-white/5 border border-white/15 rounded-2xl px-4 py-2.5 text-sm text-white focus:outline-none focus:border-[#FF7A00]"
            />
            <div className="flex gap-2">
              <Button type="button" variant="secondary" className="flex-1" onClick={() => setIsCreateRoomModalOpen(null)}>
                Cancel
              </Button>
              <Button type="submit" className="flex-1">
                Create & Show QR
              </Button>
            </div>
          </form>
        </div>
      )}

      {/* ================= PRIVACY & DATA CONTROLS MODAL ================= */}
      {isPrivacyModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-md flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-[#12141A] border border-white/15 rounded-3xl p-6 shadow-2xl space-y-5 animate-scale-up">
            <div className="flex items-center justify-between border-b border-white/10 pb-4">
              <div className="flex items-center gap-2">
                <div className="p-2 rounded-xl bg-[#FF7A00]/20 text-[#FF7A00]">
                  <Shield size={20} />
                </div>
                <div>
                  <h3 className="font-bold text-white text-base">Privacy & Data Controls</h3>
                  <p className="text-[11px] text-slate-400">Choose your security preferences</p>
                </div>
              </div>
              <button
                onClick={() => setIsPrivacyModalOpen(false)}
                className="p-2 rounded-xl bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white"
              >
                <X size={18} />
              </button>
            </div>

            {/* Disappearing Messages Timer */}
            <div className="space-y-2">
              <label className="text-xs font-semibold text-slate-300 flex items-center gap-1.5">
                <Clock size={14} className="text-amber-400" /> Disappearing Messages
              </label>
              <p className="text-[11px] text-slate-400">Messages automatically delete after the chosen duration.</p>
              <div className="grid grid-cols-5 gap-1.5 pt-1">
                {timerOptions.map((opt) => (
                  <button
                    key={opt.seconds}
                    type="button"
                    onClick={() => setDisappearingTimer(opt.seconds)}
                    className={`py-2 px-1 rounded-xl text-xs font-mono font-medium transition-all ${
                      disappearingTimer === opt.seconds
                        ? 'bg-[#FF7A00] text-white shadow-flash-glow'
                        : 'bg-white/5 hover:bg-white/10 text-slate-300 border border-white/10'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Ghost Mode Toggle */}
            <div className="p-3.5 rounded-2xl bg-white/5 border border-white/10 flex items-center justify-between">
              <div>
                <h4 className="text-xs font-bold text-white flex items-center gap-1.5">
                  <span>👻</span> Ghost Mode (Zero Logs)
                </h4>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  Messages live only in RAM; nothing saved to database.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsGhostMode(!isGhostMode)}
                className={`w-12 h-6 rounded-full transition-colors relative flex items-center px-1 ${
                  isGhostMode ? 'bg-purple-600' : 'bg-white/20'
                }`}
              >
                <div
                  className={`w-4 h-4 rounded-full bg-white transition-transform ${
                    isGhostMode ? 'translate-x-6' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>

            {/* App / Tab Switch Privacy Blur Toggle */}
            <div className="p-3.5 rounded-2xl bg-white/5 border border-white/10 flex items-center justify-between">
              <div>
                <h4 className="text-xs font-bold text-white flex items-center gap-1.5">
                  <EyeOff size={14} className="text-amber-400" /> Tab Switch Privacy Blur
                </h4>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  Blurs only when switching away to another tab/app; instantly unblurs when you return.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  const next = !autoBlurEnabled;
                  setAutoBlurEnabled(next);
                  localStorage.setItem('flashlink_auto_blur', String(next));
                }}
                className={`w-12 h-6 rounded-full transition-colors relative flex items-center px-1 flex-shrink-0 ${
                  autoBlurEnabled ? 'bg-emerald-600' : 'bg-white/20'
                }`}
              >
                <div
                  className={`w-4 h-4 rounded-full bg-white transition-transform ${
                    autoBlurEnabled ? 'translate-x-6' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>

            {/* Export / Wipe Actions */}
            <div className="space-y-2 pt-2 border-t border-white/10">
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={exportChatHistory}
                  className="flex-1 p-2.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-semibold text-white flex items-center justify-center gap-2 transition-all"
                >
                  <Download size={14} className="text-[#FF7A00]" />
                  Export Data (JSON)
                </button>

                <button
                  type="button"
                  onClick={() => setIsConfirmWipeOpen(true)}
                  className="p-2.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-xs font-semibold text-rose-300 flex items-center justify-center gap-1.5 transition-all"
                  title="Wipe Session Data"
                >
                  <Trash2 size={14} />
                  Clear Chat
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Confirmation Dialog for Clear Chat / Instant Wipe */}
      {isConfirmWipeOpen && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4">
          <div className="w-full max-w-sm bg-[#12141A] border border-rose-500/30 rounded-3xl p-6 shadow-2xl space-y-4 text-center">
            <div className="w-12 h-12 rounded-2xl bg-rose-500/20 text-rose-400 flex items-center justify-center mx-auto">
              <Trash2 size={24} />
            </div>
            <div>
              <h3 className="font-bold text-white text-base">
                {isDropboxCustomer ? 'Clear Your Messages?' : 'Wipe Chat Session?'}
              </h3>
              <p className="text-xs text-slate-400 mt-1">
                {isDropboxCustomer
                  ? 'This will delete only your own messages and files from this Drop-Box.'
                  : 'This will instantly delete all messages from memory and database. This action cannot be undone.'}
              </p>
            </div>
            <div className="flex gap-2 pt-2">
              <button
                type="button"
                onClick={() => setIsConfirmWipeOpen(false)}
                className="flex-1 p-2.5 rounded-xl bg-white/10 text-slate-300 text-xs font-semibold hover:bg-white/15"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={async () => {
                  await clearChatHistory();
                  setIsConfirmWipeOpen(false);
                  setIsPrivacyModalOpen(false);
                }}
                className="flex-1 p-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold shadow-lg shadow-rose-600/30"
              >
                Wipe Now
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
