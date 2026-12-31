import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Camera,
  Check,
  CheckCheck,
  Copy,
  Download,
  ExternalLink,
  Flag,
  KeyRound,
  LogOut,
  MessageSquare,
  Paperclip,
  QrCode,
  RefreshCw,
  Send,
  Settings,
  Smartphone,
  Trash2,
  UserMinus,
  Users,
  X,
} from 'lucide-react';
import { Button } from '../common/Button';
import { GlassCard } from '../common/GlassCard';
import { Modal } from '../common/Modal';
import { useAuth } from '../../context/AuthContext';
import { useApp } from '../../context/AppContext';
import { useChat } from '../../context/ChatContext';
import { useTransfer } from '../../context/TransferContext';
import { apiService } from '../../services/apiService';
import { qrService } from '../../services/qrService';
import { qrDecoder } from '../../services/qrDecoder';
import { clipboardService } from '../../services/clipboardService';
import { networkService } from '../../services/networkService';
import { formatIstTime } from '../../utils/istTime';
import { ChatConversation, Message } from '../../types';

const formatBytes = (bytes?: number): string => {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
};

const parsePairingTarget = (
  rawInput: string
): { code?: string; flashId?: string; user?: string; mode?: string } | null => {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  try {
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://') || trimmed.startsWith('/')) {
      const parsed = new URL(trimmed, window.location.origin);
      const code = parsed.searchParams.get('code')?.trim();
      const user = parsed.searchParams.get('user')?.trim() || parsed.searchParams.get('to')?.trim();
      const flashId = parsed.searchParams.get('flashId')?.trim();
      const mode = parsed.searchParams.get('mode')?.trim() || undefined;
      if (mode === 'dropbox') return null;
      if (code || user || flashId) {
        return { code: code || undefined, user: user || undefined, flashId: flashId || undefined, mode };
      }
    }
  } catch {
    // Plain code / username input
  }

  const clean = trimmed.replace(/^@+/, '');
  return { code: clean, flashId: clean, user: clean };
};

export const SimpleChatPage: React.FC = () => {
  const {
    currentUser,
    loading: authLoading,
    linkedDevices,
    setupUsername,
    loginWithCredentials,
    setChatPassword,
    removeTrustedDevice,
    signOut,
    socket,
  } = useAuth();
  const { addToast } = useApp();
  const {
    conversations,
    activeChat,
    setActiveChat,
    messages,
    loadingMessages,
    sendMessage,
    deleteMessageForEveryone,
    typingUser,
    setTyping,
    startNewChatWithFlashId,
    refreshConversations,
    createRoom,
    regenerateRoomCode,
    unreadCounts,
    markChatAsRead,
  } = useChat();
  const {
    activeTransfers,
    currentFlashCode,
    generateNewFlashCode,
    initiateFileSend,
    attachDiskStream,
  } = useTransfer();

  // Signed-out auth state
  const [authMode, setAuthMode] = useState<'create' | 'signin'>('create');
  const [authUsername, setAuthUsername] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  // Mobile pane state
  const [mobileShowThread, setMobileShowThread] = useState(false);

  // Composer state
  const [messageText, setMessageText] = useState('');
  const [sendingMsg, setSendingMsg] = useState(false);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [confirmDeleteMsgId, setConfirmDeleteMsgId] = useState<string | null>(null);

  // Modals: Friend Connect, Create Group, Group Info/Members, Settings
  const [showFriendModal, setShowFriendModal] = useState(false);
  const [showGroupModal, setShowGroupModal] = useState(false);
  const [showGroupMembersModal, setShowGroupMembersModal] = useState(false);
  const [showGroupShareModal, setShowGroupShareModal] = useState(false);
  const [showSettingsModal, setShowSettingsModal] = useState(false);

  // Friend connect / QR state
  const [friendCodeInput, setFriendCodeInput] = useState('');
  const [connectingFriend, setConnectingFriend] = useState(false);
  const [myQrDataUrl, setMyQrDataUrl] = useState('');
  const [copiedFriendLink, setCopiedFriendLink] = useState(false);
  const [scannerActive, setScannerActive] = useState(false);
  const [scannerError, setScannerError] = useState<string | null>(null);

  // Create group state
  const [newGroupName, setNewGroupName] = useState('');
  const [creatingGroup, setCreatingGroup] = useState(false);
  const [groupQrDataUrl, setGroupQrDataUrl] = useState('');
  const [copiedGroupLink, setCopiedGroupLink] = useState(false);

  // Moderation & reporting inside groups
  const [confirmRemoveUserId, setConfirmRemoveUserId] = useState<string | null>(null);
  const [removingUserId, setRemovingUserId] = useState<string | null>(null);
  const [reportTargetUserId, setReportTargetUserId] = useState<string | null>(null);
  const [reportReason, setReportReason] = useState('');
  const [submittingReport, setSubmittingReport] = useState(false);

  // Settings password & devices
  const [currPwd, setCurrPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');
  const [savingPwd, setSavingPwd] = useState(false);
  const [confirmRemoveDeviceId, setConfirmRemoveDeviceId] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const qrImageInputRef = useRef<HTMLInputElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const handledUrlConnectRef = useRef(false);

  // Filter out Print Shop Drop-Boxes so shop files NEVER appear in /chat
  const chatConversations = useMemo(
    () => conversations.filter((c) => c.mode !== 'dropbox'),
    [conversations]
  );

  // Prevent a dropbox room from ever becoming active in /chat
  useEffect(() => {
    if (activeChat?.mode === 'dropbox') {
      setActiveChat(chatConversations[0] || null);
    }
  }, [activeChat?.id, activeChat?.mode, chatConversations, setActiveChat]);

  // Mark active chat read when viewing messages
  useEffect(() => {
    if (activeChat && activeChat.mode !== 'dropbox') {
      markChatAsRead(activeChat.id);
    }
  }, [activeChat?.id, messages.length]);

  // Scroll to newest message
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'auto' });
  }, [messages.length, activeChat?.id]);

  // Handle removal from group event in real time
  useEffect(() => {
    if (!socket) return;
    const handleRemoved = (payload: { chatId?: string; message?: string }) => {
      if (activeChat?.id && payload?.chatId === activeChat.id) {
        setActiveChat(null);
        setShowGroupMembersModal(false);
        setMobileShowThread(false);
      }
      refreshConversations();
      addToast({
        type: 'warn',
        title: 'Removed From Group',
        description: payload?.message || 'You were removed by the group creator.',
      });
    };
    socket.on('removed-from-room', handleRemoved);
    return () => {
      socket.off('removed-from-room', handleRemoved);
    };
  }, [socket, activeChat?.id, refreshConversations, setActiveChat, addToast]);

  // Auto-connect if URL has ?to=, ?user=, ?code=, ?flashId= (never dropbox)
  useEffect(() => {
    if (!currentUser || handledUrlConnectRef.current) return;
    const params = new URLSearchParams(window.location.search);
    const mode = params.get('mode');
    if (mode === 'dropbox') {
      handledUrlConnectRef.current = true;
      return;
    }
    const code = params.get('code')?.trim();
    const user = (params.get('to') || params.get('user'))?.trim();
    const flashId = params.get('flashId')?.trim();

    if (!code && !user && !flashId) return;
    handledUrlConnectRef.current = true;

    startNewChatWithFlashId({
      code: code || undefined,
      user: user || undefined,
      flashId: flashId || undefined,
      mode: mode === 'group' ? 'group' : 'direct',
    }).then((ok) => {
      if (ok) {
        setMobileShowThread(true);
      }
      window.history.replaceState({}, '', '/chat');
    });
  }, [currentUser, startNewChatWithFlashId]);

  // Build personal friend QR + 6-digit code when Friend modal opens
  const friendShareUrl = useMemo(() => {
    if (!currentUser) return '';
    return `${networkService.getReachableAppUrl()}/chat?to=${encodeURIComponent(currentUser.username)}`;
  }, [currentUser]);

  useEffect(() => {
    if (!showFriendModal || !currentUser) return;
    if (!currentFlashCode) {
      generateNewFlashCode();
    }
    qrService
      .generateQRCodeDataUrl(friendShareUrl, { dark: '#1C1C1E', light: '#FFFFFF' })
      .then(setMyQrDataUrl);
  }, [showFriendModal, currentUser, currentFlashCode, friendShareUrl]);

  // Build group share QR when Group Share modal opens
  const groupShareUrl = useMemo(() => {
    if (!activeChat?.joinCode) return '';
    return `${networkService.getReachableAppUrl()}/chat?code=${encodeURIComponent(activeChat.joinCode)}&mode=group`;
  }, [activeChat?.joinCode]);

  useEffect(() => {
    if (!showGroupShareModal || !groupShareUrl) {
      setGroupQrDataUrl('');
      return;
    }
    qrService
      .generateQRCodeDataUrl(groupShareUrl, { dark: '#1C1C1E', light: '#FFFFFF' })
      .then(setGroupQrDataUrl);
  }, [showGroupShareModal, groupShareUrl]);

  // Cleanup camera QR scanner when closing Friend modal or toggling scanner off
  const stopQrScanner = () => {
    qrService.stopCameraStream(streamRef.current);
    streamRef.current = null;
    setScannerActive(false);
  };

  useEffect(() => {
    if (!showFriendModal) {
      stopQrScanner();
    }
    return () => stopQrScanner();
  }, [showFriendModal]);

  useEffect(() => {
    if (!scannerActive || !videoRef.current) return;
    let active = true;
    let rafTimer: number | null = null;

    qrService.startCameraStream(videoRef.current).then((stream) => {
      if (!active) {
        qrService.stopCameraStream(stream);
        return;
      }
      if (!stream) {
        setScannerError('Camera access unavailable. Use 6-digit code or upload a QR image.');
        setScannerActive(false);
        return;
      }
      streamRef.current = stream;

      const tick = async () => {
        if (!active || !videoRef.current) return;
        const decoded = await qrDecoder.decodeVideoFrame(videoRef.current);
        if (decoded && active) {
          stopQrScanner();
          const target = parsePairingTarget(decoded);
          if (!target) {
            setScannerError('This QR cannot be opened in chat.');
            return;
          }
          const ok = await startNewChatWithFlashId(target as any);
          if (ok) {
            setShowFriendModal(false);
            setMobileShowThread(true);
          }
          return;
        }
        rafTimer = window.setTimeout(tick, 300);
      };
      tick();
    });

    return () => {
      active = false;
      if (rafTimer !== null) window.clearTimeout(rafTimer);
      qrService.stopCameraStream(streamRef.current);
      streamRef.current = null;
    };
  }, [scannerActive, startNewChatWithFlashId]);

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    const cleanUser = authUsername.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
    if (cleanUser.length < 2) {
      setAuthError('Enter a name or chat ID with at least 2 characters.');
      return;
    }

    setAuthSubmitting(true);
    try {
      if (authMode === 'create') {
        await setupUsername(cleanUser, undefined, {
          accountType: 'chat',
          password: authPassword.trim() || undefined,
        });
      } else {
        await loginWithCredentials({
          username: cleanUser,
          password: authPassword.trim() || undefined,
        });
      }
      setAuthUsername('');
      setAuthPassword('');
    } catch (err: any) {
      setAuthError(err?.message || 'Unable to sign in.');
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleConnectByCode = async (e: React.FormEvent) => {
    e.preventDefault();
    const target = parsePairingTarget(friendCodeInput);
    if (!target) {
      addToast({ type: 'error', title: 'Enter a valid 6-digit code or link.' });
      return;
    }
    setConnectingFriend(true);
    try {
      const ok = await startNewChatWithFlashId(target as any);
      if (ok) {
        setFriendCodeInput('');
        setShowFriendModal(false);
        setShowGroupModal(false);
        setMobileShowThread(true);
      }
    } finally {
      setConnectingFriend(false);
    }
  };

  const handleQrImagePick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const decoded = await qrDecoder.decodeImageFile(file);
      if (!decoded) {
        setScannerError('Could not read a QR code from that image.');
        return;
      }
      const target = parsePairingTarget(decoded);
      if (!target) {
        setScannerError('That QR code is not a chat or group invite.');
        return;
      }
      const ok = await startNewChatWithFlashId(target as any);
      if (ok) {
        setShowFriendModal(false);
        setMobileShowThread(true);
      }
    } catch (err: any) {
      setScannerError(err?.message || 'Could not decode QR image.');
    }
  };

  const handleCreateGroupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newGroupName.trim()) return;
    setCreatingGroup(true);
    try {
      const created = await createRoom('group', newGroupName.trim(), true);
      if (created) {
        setNewGroupName('');
        setShowGroupModal(false);
        setMobileShowThread(true);
      }
    } finally {
      setCreatingGroup(false);
    }
  };

  const handleSendText = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeChat || !messageText.trim() || sendingMsg) return;
    const textToSend = messageText.trim();
    setMessageText('');
    setTyping(false);
    setSendingMsg(true);
    try {
      await sendMessage('text', textToSend);
    } finally {
      setSendingMsg(false);
    }
  };

  const handleAttachFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !activeChat) return;

    const uploaded = await initiateFileSend(file, {
      chatId: activeChat.id,
      preserveOnServer: true,
    });
    if (uploaded) {
      await sendMessage('file', uploaded.fileName, {
        fileUrl: uploaded.url,
        fileName: uploaded.fileName,
        fileSize: uploaded.fileSize,
      });
    }
  };

  const handleOpenOrDownloadMsgFile = async (msg: Message, mode: 'open' | 'download') => {
    if (!msg.fileUrl) return;
    try {
      if (msg.fileUrl.startsWith('p2p://')) {
        const local = activeTransfers.find((t) => t.fileUrl === msg.fileUrl || t.id === msg.fileUrl?.slice(6));
        if (local?.blobUrl) {
          if (mode === 'open') {
            window.open(local.blobUrl, '_blank', 'noopener,noreferrer');
          } else {
            const a = document.createElement('a');
            a.href = local.blobUrl;
            a.download = msg.fileName || 'file';
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
          }
          return;
        }
        throw new Error('This peer-to-peer file is no longer in local browser memory.');
      }

      const url = await apiService.getAuthorizedDownloadUrl(msg.fileUrl, mode === 'open');
      if (mode === 'open') {
        window.open(url, '_blank', 'noopener,noreferrer');
      } else {
        const a = document.createElement('a');
        a.href = url;
        a.download = msg.fileName || 'file';
        a.rel = 'noopener noreferrer';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
      }
    } catch (err: any) {
      addToast({
        type: 'error',
        title: mode === 'open' ? 'Open Failed' : 'Download Failed',
        description: err?.message || 'Unable to access file.',
      });
    }
  };

  const handleCopyMessageText = async (msg: Message) => {
    await clipboardService.copyToClipboard(msg.content);
    setCopiedMsgId(msg.id);
    window.setTimeout(() => setCopiedMsgId(null), 1500);
  };

  const handleRemoveGroupMember = async (targetUserId: string) => {
    if (!activeChat) return;
    setRemovingUserId(targetUserId);
    try {
      await apiService.post(`/rooms/${encodeURIComponent(activeChat.id)}/remove-member`, {
        targetUserId,
      });
      setConfirmRemoveUserId(null);
      await refreshConversations();
      addToast({ type: 'success', title: 'Member Removed' });
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Remove Failed',
        description: err?.message || 'Could not remove member.',
      });
    } finally {
      setRemovingUserId(null);
    }
  };

  const handleSubmitReport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeChat || !reportReason.trim()) return;
    setSubmittingReport(true);
    try {
      await apiService.post(`/rooms/${encodeURIComponent(activeChat.id)}/report`, {
        targetUserId: reportTargetUserId || undefined,
        reason: reportReason.trim(),
      });
      setReportTargetUserId(null);
      setReportReason('');
      setShowGroupMembersModal(false);
      addToast({
        type: 'success',
        title: 'Report Sent',
        description: 'Sent to admin review.',
      });
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Report Failed',
        description: err?.message || 'Could not submit report.',
      });
    } finally {
      setSubmittingReport(false);
    }
  };

  const handleSavePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPwd.trim().length < 4) {
      addToast({ type: 'error', title: 'Password must be at least 4 characters.' });
      return;
    }
    setSavingPwd(true);
    try {
      await setChatPassword({
        currentPassword: currentUser?.hasPassword ? currPwd.trim() : undefined,
        newPassword: newPwd.trim(),
      });
      setCurrPwd('');
      setNewPwd('');
      addToast({ type: 'success', title: 'Chat Password Saved' });
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Password Update Failed',
        description: err?.message || 'Could not update password.',
      });
    } finally {
      setSavingPwd(false);
    }
  };

  const getConversationTitle = (chat: ChatConversation): string => {
    if (chat.isGroup) return chat.name || 'Group Chat';
    const otherEntry = Object.entries(chat.participantProfiles || {}).find(
      ([id]) => id !== currentUser?.id
    );
    const other = otherEntry?.[1];
    return other?.displayName || other?.username || 'Unknown';
  };

  const isDirectPeerOnline = (chat: ChatConversation): boolean => {
    if (chat.isGroup) return false;
    const otherEntry = Object.entries(chat.participantProfiles || {}).find(
      ([id]) => id !== currentUser?.id
    );
    return Boolean(otherEntry?.[1]?.isOnline);
  };

  const activeTransfersForChat = useMemo(
    () =>
      activeTransfers.filter(
        (t) =>
          (t.status === 'connecting' || t.status === 'transferring') &&
          (!activeChat || !t.chatId || t.chatId === activeChat.id)
      ),
    [activeTransfers, activeChat]
  );

  if (authLoading) {
    return (
      <div className="min-h-screen w-full bg-[#F2F2F7] text-[#1C1C1E] flex items-center justify-center p-6">
        <div className="text-sm text-[#6E6E73]">Loading chat...</div>
      </div>
    );
  }

  // SIGNED OUT SCREEN ON /chat
  if (!currentUser) {
    return (
      <div className="min-h-screen w-full bg-[#F2F2F7] text-[#1C1C1E] py-10 px-4">
        <div className="max-w-md mx-auto space-y-5">
          <div className="flex items-center justify-between px-1">
            <div className="flex items-center gap-2.5">
              <div className="w-10 h-10 rounded-[12px] bg-[#007AFF] text-white flex items-center justify-center">
                <MessageSquare size={20} />
              </div>
              <div>
                <h1 className="text-lg font-bold text-[#1C1C1E]">FlashLink X Chat</h1>
                <p className="text-xs text-[#6E6E73]">1-to-1 and group messaging</p>
              </div>
            </div>
            <a href="/" className="min-h-[44px] px-3 inline-flex items-center text-sm font-medium text-[#007AFF]">
              Print Shops
            </a>
          </div>

          <GlassCard className="space-y-4">
            <div className="grid grid-cols-2 gap-2 p-1 rounded-[12px] bg-[#F2F2F7]">
              <button
                type="button"
                onClick={() => {
                  setAuthError(null);
                  setAuthMode('create');
                }}
                className={`min-h-[40px] rounded-[10px] text-sm font-semibold ${
                  authMode === 'create' ? 'bg-white text-[#1C1C1E]' : 'text-[#6E6E73]'
                }`}
              >
                New Chat ID
              </button>
              <button
                type="button"
                onClick={() => {
                  setAuthError(null);
                  setAuthMode('signin');
                }}
                className={`min-h-[40px] rounded-[10px] text-sm font-semibold ${
                  authMode === 'signin' ? 'bg-white text-[#1C1C1E]' : 'text-[#6E6E73]'
                }`}
              >
                Sign In
              </button>
            </div>

            {authError && (
              <div className="p-3 rounded-[12px] bg-[#FF3B30]/10 text-[#FF3B30] text-sm">
                {authError}
              </div>
            )}

            <form onSubmit={handleAuthSubmit} className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-[#6E6E73] mb-1">
                  Username
                </label>
                <input
                  type="text"
                  value={authUsername}
                  onChange={(e) => setAuthUsername(e.target.value)}
                  placeholder="e.g. aarav"
                  required
                  className="w-full min-h-[44px] px-3.5 rounded-[12px] bg-[#F2F2F7] border border-[#E5E5EA] text-[15px] text-[#1C1C1E] focus:outline-none focus:border-[#007AFF]"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#6E6E73] mb-1">
                  {authMode === 'create' ? 'Password (optional)' : 'Password'}
                </label>
                <input
                  type="password"
                  value={authPassword}
                  onChange={(e) => setAuthPassword(e.target.value)}
                  placeholder={authMode === 'create' ? 'Leave blank for this device only' : 'Enter your password'}
                  required={authMode === 'signin'}
                  className="w-full min-h-[44px] px-3.5 rounded-[12px] bg-[#F2F2F7] border border-[#E5E5EA] text-[15px] text-[#1C1C1E] focus:outline-none focus:border-[#007AFF]"
                />
                {authMode === 'create' && (
                  <p className="text-xs text-[#6E6E73] mt-1">
                    An ID without a password works only on this signed-in device. Add a password in Settings anytime.
                  </p>
                )}
              </div>

              <Button type="submit" className="w-full" disabled={authSubmitting}>
                {authSubmitting
                  ? 'Please wait...'
                  : authMode === 'create'
                    ? 'Start Chatting'
                    : 'Sign In'}
              </Button>
            </form>
          </GlassCard>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen w-full bg-[#F2F2F7] text-[#1C1C1E] flex flex-col">
      {/* Header */}
      <header className="bg-white border-b border-[#E5E5EA] sticky top-0 z-20">
        <div className="max-w-5xl mx-auto px-4 py-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            {mobileShowThread && (
              <button
                type="button"
                onClick={() => setMobileShowThread(false)}
                className="md:hidden min-h-[44px] min-w-[44px] -ml-2 rounded-[12px] text-[#007AFF] flex items-center justify-center"
                aria-label="Back to chats"
              >
                <ArrowLeft size={20} />
              </button>
            )}
            <div className="w-9 h-9 rounded-[12px] bg-[#007AFF] text-white flex items-center justify-center shrink-0">
              <MessageSquare size={18} />
            </div>
            <div className="min-w-0">
              <h1 className="text-base font-bold text-[#1C1C1E] truncate">FlashLink X Chat</h1>
              <p className="text-xs text-[#6E6E73] truncate">@{currentUser.username}</p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {currentUser.hasShop && (
              <a
                href="/"
                className="min-h-[44px] px-3 rounded-[12px] bg-[#F2F2F7] text-xs font-semibold text-[#007AFF] inline-flex items-center"
              >
                My Shop
              </a>
            )}
            <button
              type="button"
              onClick={() => setShowSettingsModal(true)}
              className="min-h-[44px] px-3 rounded-[12px] bg-[#F2F2F7] hover:bg-[#E5E5EA] text-sm font-semibold text-[#1C1C1E] inline-flex items-center gap-1.5"
            >
              <Settings size={16} />
              <span>Settings</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <div className="flex-1 max-w-5xl w-full mx-auto px-4 py-4 grid grid-cols-1 md:grid-cols-12 gap-4">
        {/* Left Sidebar: Two Options Only + Conversation List */}
        <div className={`md:col-span-5 lg:col-span-4 space-y-4 ${mobileShowThread ? 'hidden md:block' : 'block'}`}>
          {/* Two Options Only */}
          <div className="grid grid-cols-1 gap-2.5">
            <GlassCard className="p-0 overflow-hidden divide-y divide-[#E5E5EA]">
              <button
                type="button"
                onClick={() => setShowFriendModal(true)}
                className="w-full min-h-[56px] px-4 py-3 text-left flex items-center justify-between hover:bg-[#F2F2F7]"
              >
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-[10px] bg-[#007AFF]/10 text-[#007AFF] flex items-center justify-center shrink-0">
                    <QrCode size={18} />
                  </div>
                  <div>
                    <div className="text-[15px] font-semibold text-[#1C1C1E]">Chat with a friend</div>
                    <div className="text-xs text-[#6E6E73]">Use QR code or 6-digit code</div>
                  </div>
                </div>
              </button>

              <button
                type="button"
                onClick={() => setShowGroupModal(true)}
                className="w-full min-h-[56px] px-4 py-3 text-left flex items-center justify-between hover:bg-[#F2F2F7]"
              >
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-[10px] bg-[#007AFF]/10 text-[#007AFF] flex items-center justify-center shrink-0">
                    <Users size={18} />
                  </div>
                  <div>
                    <div className="text-[15px] font-semibold text-[#1C1C1E]">Create a group</div>
                    <div className="text-xs text-[#6E6E73]">Share QR or code with multiple people</div>
                  </div>
                </div>
              </button>
            </GlassCard>
          </div>

          {/* Conversations List */}
          <div className="space-y-1.5">
            <div className="px-1 text-xs font-semibold uppercase text-[#6E6E73]">
              Conversations
            </div>
            <GlassCard className="p-0 overflow-hidden divide-y divide-[#E5E5EA]">
              {chatConversations.length === 0 ? (
                <div className="p-5 text-center text-xs text-[#6E6E73]">
                  No chats yet. Tap "Chat with a friend" or "Create a group" to start.
                </div>
              ) : (
                chatConversations.map((chat) => {
                  const isActive = activeChat?.id === chat.id;
                  const unread = unreadCounts[chat.id] || 0;
                  const title = getConversationTitle(chat);

                  return (
                    <button
                      key={chat.id}
                      type="button"
                      onClick={() => {
                        setActiveChat(chat);
                        setMobileShowThread(true);
                      }}
                      className={`w-full min-h-[60px] px-4 py-3 text-left flex items-center justify-between gap-3 ${
                        isActive ? 'bg-[#007AFF]/10' : 'hover:bg-[#F2F2F7]'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="text-[15px] font-semibold text-[#1C1C1E] truncate">
                          {title}
                        </div>
                        <div className="text-xs text-[#6E6E73] truncate mt-0.5">
                          {chat.lastMessage
                            ? chat.lastMessage.content
                            : chat.isGroup
                              ? `Group • Code ${chat.joinCode || ''}`
                              : 'Direct chat'}
                        </div>
                      </div>
                      {unread > 0 && (
                        <span className="min-w-[24px] h-6 px-2 rounded-full bg-[#007AFF] text-white text-xs font-bold inline-flex items-center justify-center shrink-0">
                          {unread}
                        </span>
                      )}
                    </button>
                  );
                })
              )}
            </GlassCard>
          </div>
        </div>

        {/* Right Area: Active Thread */}
        <div className={`md:col-span-7 lg:col-span-8 flex flex-col ${mobileShowThread ? 'block' : 'hidden md:flex'}`}>
          {!activeChat || activeChat.mode === 'dropbox' ? (
            <GlassCard className="flex-1 flex flex-col items-center justify-center text-center py-16 space-y-2">
              <MessageSquare size={28} className="text-[#007AFF]" />
              <div className="text-base font-semibold text-[#1C1C1E]">Select or start a chat</div>
              <p className="text-xs text-[#6E6E73] max-w-xs">
                Use "Chat with a friend" for 1-to-1 messaging or "Create a group" to chat with multiple people.
              </p>
            </GlassCard>
          ) : (
            <GlassCard className="p-0 overflow-hidden flex flex-col min-h-[70vh] max-h-[80vh]">
              {/* Thread Header */}
              <div className="px-4 py-3 border-b border-[#E5E5EA] bg-white flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[15px] font-bold text-[#1C1C1E] truncate">
                    {getConversationTitle(activeChat)}
                  </div>
                  <div className="text-xs text-[#6E6E73]">
                    {typingUser
                      ? `${typingUser} is typing...`
                      : activeChat.isGroup
                        ? `${activeChat.participants.length} members`
                        : isDirectPeerOnline(activeChat)
                          ? 'Online'
                          : 'Offline'}
                  </div>
                </div>

                {activeChat.isGroup && (
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => setShowGroupShareModal(true)}
                      className="min-h-[40px] px-3 rounded-[10px] bg-[#F2F2F7] text-xs font-semibold text-[#007AFF] inline-flex items-center gap-1"
                    >
                      <QrCode size={14} />
                      Invite
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setReportTargetUserId(null);
                        setConfirmRemoveUserId(null);
                        setShowGroupMembersModal(true);
                      }}
                      className="min-h-[40px] px-3 rounded-[10px] bg-[#F2F2F7] text-xs font-semibold text-[#1C1C1E] inline-flex items-center gap-1"
                    >
                      <Users size={14} />
                      Members
                    </button>
                  </div>
                )}
              </div>

              {/* Message List */}
              <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-[#F2F2F7]">
                {loadingMessages ? (
                  <div className="text-center text-xs text-[#6E6E73] py-6">Loading messages...</div>
                ) : messages.length === 0 ? (
                  <div className="text-center text-xs text-[#6E6E73] py-10">
                    No messages yet. Say hello or attach a file.
                  </div>
                ) : (
                  messages.map((msg) => {
                    const isMine = msg.senderId === currentUser.id;
                    const isConfirmingDel = confirmDeleteMsgId === msg.id;

                    return (
                      <div
                        key={msg.id}
                        className={`flex flex-col ${isMine ? 'items-end' : 'items-start'}`}
                      >
                        <span className="text-[11px] font-medium text-[#6E6E73] mb-1 px-1">
                          {isMine ? 'You' : msg.senderName} • {formatIstTime(msg.createdAt)}
                        </span>

                        <div
                          className={`max-w-[85%] rounded-[12px] px-3.5 py-2.5 space-y-2 ${
                            isMine
                              ? 'bg-[#007AFF] text-white'
                              : 'bg-white text-[#1C1C1E] border border-[#E5E5EA]'
                          }`}
                        >
                          {msg.type === 'file' ? (
                            <div className="space-y-2">
                              <div className="text-sm font-semibold break-all">
                                {msg.fileName || msg.content}
                              </div>
                              <div
                                className={`text-xs ${isMine ? 'text-white/80' : 'text-[#6E6E73]'}`}
                              >
                                {formatBytes(msg.fileSize)}
                              </div>
                              <div className="flex flex-wrap gap-2">
                                <button
                                  type="button"
                                  onClick={() => handleOpenOrDownloadMsgFile(msg, 'open')}
                                  className={`min-h-[36px] px-3 rounded-[10px] text-xs font-semibold inline-flex items-center gap-1 ${
                                    isMine
                                      ? 'bg-white text-[#007AFF]'
                                      : 'bg-[#007AFF] text-white'
                                  }`}
                                >
                                  <ExternalLink size={13} />
                                  Open
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleOpenOrDownloadMsgFile(msg, 'download')}
                                  className={`min-h-[36px] px-3 rounded-[10px] text-xs font-semibold inline-flex items-center gap-1 ${
                                    isMine
                                      ? 'bg-white/20 text-white'
                                      : 'bg-[#F2F2F7] text-[#1C1C1E]'
                                  }`}
                                >
                                  <Download size={13} />
                                  Download
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div className="text-[15px] whitespace-pre-wrap break-words">
                              {msg.content}
                            </div>
                          )}

                          {/* Message Utility Actions */}
                          <div className="flex items-center justify-end gap-2 pt-0.5 text-[11px]">
                            {msg.type === 'text' && (
                              <button
                                type="button"
                                onClick={() => handleCopyMessageText(msg)}
                                className={isMine ? 'text-white/85' : 'text-[#007AFF]'}
                              >
                                {copiedMsgId === msg.id ? 'Copied' : 'Copy'}
                              </button>
                            )}

                            {isMine && !isConfirmingDel && (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteMsgId(msg.id)}
                                className="text-white/85 underline"
                              >
                                Delete
                              </button>
                            )}

                            {isMine && isConfirmingDel && (
                              <span className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={async () => {
                                    await deleteMessageForEveryone(msg.id, msg.fileUrl);
                                    setConfirmDeleteMsgId(null);
                                  }}
                                  className="px-2 py-0.5 rounded-[8px] bg-[#FF3B30] text-white font-semibold"
                                >
                                  Confirm
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteMsgId(null)}
                                  className="text-white/85"
                                >
                                  Cancel
                                </button>
                              </span>
                            )}

                            {isMine && (
                              <span className="inline-flex items-center gap-0.5 text-white/85">
                                {msg.status === 'seen' || msg.status === 'delivered' ? (
                                  <CheckCheck size={12} />
                                ) : (
                                  <Check size={12} />
                                )}
                                <span>{msg.status}</span>
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
                <div ref={messagesEndRef} />
              </div>

              {/* Active File Progress */}
              {activeTransfersForChat.length > 0 && (
                <div className="px-4 py-2.5 bg-white border-t border-[#E5E5EA] space-y-2">
                  {activeTransfersForChat.map((tr) => (
                    <div key={tr.id} className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-[#1C1C1E] truncate">
                          {tr.fileName}
                        </span>
                        <span className="text-[#007AFF] font-semibold shrink-0">
                          {tr.progressPercent}% ({formatBytes(tr.bytesTransferred)} /{' '}
                          {formatBytes(tr.fileSize)})
                        </span>
                      </div>
                      <div className="w-full h-1.5 bg-[#E5E5EA] rounded-full overflow-hidden">
                        <div
                          className="h-full bg-[#007AFF]"
                          style={{ width: `${tr.progressPercent}%` }}
                        />
                      </div>
                      {tr.canSaveToDisk && (
                        <button
                          type="button"
                          onClick={() => attachDiskStream(tr.id)}
                          className="text-xs font-semibold text-[#007AFF]"
                        >
                          Save directly to disk
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {/* Composer */}
              <form
                onSubmit={handleSendText}
                className="p-3 bg-white border-t border-[#E5E5EA] flex items-center gap-2"
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  className="hidden"
                  onChange={handleAttachFile}
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  aria-label="Send file"
                  className="min-h-[44px] min-w-[44px] rounded-[12px] bg-[#F2F2F7] text-[#007AFF] flex items-center justify-center shrink-0"
                >
                  <Paperclip size={18} />
                </button>
                <input
                  type="text"
                  value={messageText}
                  onChange={(e) => {
                    setMessageText(e.target.value);
                    setTyping(Boolean(e.target.value.trim()));
                  }}
                  placeholder="Message..."
                  className="flex-1 min-h-[44px] px-3.5 rounded-[12px] bg-[#F2F2F7] text-[15px] text-[#1C1C1E] placeholder-[#8E8E93] focus:outline-none focus:ring-2 focus:ring-[#007AFF]/20"
                />
                <Button
                  type="submit"
                  disabled={!messageText.trim() || sendingMsg}
                  icon={<Send size={16} />}
                >
                  Send
                </Button>
              </form>
            </GlassCard>
          )}
        </div>
      </div>

      {/* Modal 1: Chat With a Friend (QR & 6-Digit Code) */}
      <Modal
        isOpen={showFriendModal}
        onClose={() => setShowFriendModal(false)}
        title="Chat with a friend"
      >
        <div className="space-y-4">
          <div className="rounded-[12px] bg-[#F2F2F7] p-4 text-center space-y-3">
            <div className="text-xs font-semibold text-[#6E6E73] uppercase">
              Your 6-Digit Connect Code
            </div>
            <div className="text-3xl font-bold tracking-widest text-[#1C1C1E]">
              {currentFlashCode || '------'}
            </div>
            {myQrDataUrl && (
              <div className="inline-flex p-2.5 bg-white rounded-[12px] border border-[#E5E5EA]">
                <img src={myQrDataUrl} alt="Your friend chat QR" className="w-40 h-40 object-contain" />
              </div>
            )}
            <div className="flex gap-2">
              <Button
                variant="secondary"
                className="flex-1"
                icon={copiedFriendLink ? <Check size={15} /> : <Copy size={15} />}
                onClick={async () => {
                  await clipboardService.copyToClipboard(friendShareUrl);
                  setCopiedFriendLink(true);
                  window.setTimeout(() => setCopiedFriendLink(false), 1800);
                }}
              >
                {copiedFriendLink ? 'Copied' : 'Copy Link'}
              </Button>
              <Button
                variant="secondary"
                icon={<RefreshCw size={15} />}
                onClick={() => generateNewFlashCode()}
              >
                New Code
              </Button>
            </div>
          </div>

          <form onSubmit={handleConnectByCode} className="space-y-2.5">
            <label className="block text-xs font-semibold text-[#6E6E73]">
              Enter friend’s or group’s 6-digit code
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={friendCodeInput}
                onChange={(e) => setFriendCodeInput(e.target.value)}
                placeholder="e.g. AB12CD"
                className="flex-1 min-h-[44px] px-3.5 rounded-[12px] bg-[#F2F2F7] border border-[#E5E5EA] text-[15px] text-[#1C1C1E] uppercase focus:outline-none focus:border-[#007AFF]"
              />
              <Button type="submit" disabled={connectingFriend}>
                {connectingFriend ? 'Connecting...' : 'Connect'}
              </Button>
            </div>
          </form>

          <div className="border-t border-[#E5E5EA] pt-3 space-y-2.5">
            <input
              ref={qrImageInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={handleQrImagePick}
            />
            {scannerError && <div className="text-xs text-[#FF3B30]">{scannerError}</div>}
            {!scannerActive ? (
              <div className="flex gap-2">
                <Button
                  variant="secondary"
                  className="flex-1"
                  icon={<Camera size={16} />}
                  onClick={() => {
                    setScannerError(null);
                    setScannerActive(true);
                  }}
                >
                  Scan QR Camera
                </Button>
                <Button
                  variant="secondary"
                  className="flex-1"
                  onClick={() => qrImageInputRef.current?.click()}
                >
                  Upload QR Image
                </Button>
              </div>
            ) : (
              <div className="space-y-2">
                <video
                  ref={videoRef}
                  playsInline
                  muted
                  className="w-full rounded-[12px] bg-black max-h-56 object-cover"
                />
                <Button variant="secondary" className="w-full" onClick={stopQrScanner}>
                  Stop Camera
                </Button>
              </div>
            )}
          </div>
        </div>
      </Modal>

      {/* Modal 2: Create a Group */}
      <Modal
        isOpen={showGroupModal}
        onClose={() => setShowGroupModal(false)}
        title="Create a group"
      >
        <div className="space-y-5">
          <form onSubmit={handleCreateGroupSubmit} className="space-y-3">
            <div>
              <label className="block text-xs font-semibold text-[#6E6E73] mb-1">
                Group Name
              </label>
              <input
                type="text"
                value={newGroupName}
                onChange={(e) => setNewGroupName(e.target.value)}
                placeholder="e.g. Study Notes Group"
                required
                className="w-full min-h-[44px] px-3.5 rounded-[12px] bg-[#F2F2F7] border border-[#E5E5EA] text-[15px] text-[#1C1C1E] focus:outline-none focus:border-[#007AFF]"
              />
            </div>
            <Button type="submit" className="w-full" disabled={creatingGroup}>
              {creatingGroup ? 'Creating...' : 'Create Group'}
            </Button>
          </form>

          <form onSubmit={handleConnectByCode} className="border-t border-[#E5E5EA] pt-4 space-y-2">
            <label className="block text-xs font-semibold text-[#6E6E73]">
              Or join an existing group by 6-digit code
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={friendCodeInput}
                onChange={(e) => setFriendCodeInput(e.target.value)}
                placeholder="Group 6-digit code"
                className="flex-1 min-h-[44px] px-3.5 rounded-[12px] bg-[#F2F2F7] border border-[#E5E5EA] text-[15px] text-[#1C1C1E] uppercase focus:outline-none focus:border-[#007AFF]"
              />
              <Button type="submit" variant="secondary" disabled={connectingFriend}>
                Join
              </Button>
            </div>
          </form>
        </div>
      </Modal>

      {/* Modal 3: Group Invite QR & Code */}
      <Modal
        isOpen={showGroupShareModal}
        onClose={() => setShowGroupShareModal(false)}
        title={activeChat?.name || 'Group Invite'}
      >
        {activeChat && (
          <div className="text-center space-y-4">
            <div className="rounded-[12px] bg-[#F2F2F7] p-4 space-y-3">
              <div className="text-xs font-semibold uppercase text-[#6E6E73]">Group Join Code</div>
              <div className="text-3xl font-bold tracking-widest text-[#1C1C1E]">
                {activeChat.joinCode || '------'}
              </div>
              {groupQrDataUrl && (
                <div className="inline-flex p-2.5 bg-white rounded-[12px] border border-[#E5E5EA]">
                  <img src={groupQrDataUrl} alt="Group QR" className="w-44 h-44 object-contain" />
                </div>
              )}
              <div className="text-xs text-[#6E6E73] break-all">{groupShareUrl}</div>
            </div>

            <div className="flex gap-2">
              <Button
                variant="primary"
                className="flex-1"
                icon={copiedGroupLink ? <Check size={15} /> : <Copy size={15} />}
                onClick={async () => {
                  await clipboardService.copyToClipboard(groupShareUrl);
                  setCopiedGroupLink(true);
                  window.setTimeout(() => setCopiedGroupLink(false), 1800);
                }}
              >
                {copiedGroupLink ? 'Copied' : 'Copy Invite Link'}
              </Button>
              {activeChat.ownerId === currentUser.id && (
                <Button
                  variant="secondary"
                  icon={<RefreshCw size={15} />}
                  onClick={() => regenerateRoomCode(activeChat.id)}
                >
                  New Code
                </Button>
              )}
            </div>
          </div>
        )}
      </Modal>

      {/* Modal 4: Group Members, Remove Member & Report */}
      <Modal
        isOpen={showGroupMembersModal}
        onClose={() => setShowGroupMembersModal(false)}
        title="Group Members"
      >
        {activeChat && (
          <div className="space-y-4">
            <div className="rounded-[12px] border border-[#E5E5EA] divide-y divide-[#E5E5EA]">
              {activeChat.participants.map((pid) => {
                const profile = activeChat.participantProfiles[pid];
                const label = profile?.displayName || profile?.username || 'Member';
                const isSelf = pid === currentUser.id;
                const isCreator = activeChat.ownerId === currentUser.id;
                const isOwnerRow = activeChat.ownerId === pid;
                const isConfirmingRemove = confirmRemoveUserId === pid;

                return (
                  <div key={pid} className="p-3 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-[#1C1C1E] truncate">
                        {label} {isSelf ? '(You)' : ''}
                      </div>
                      <div className="text-xs text-[#6E6E73]">
                        {isOwnerRow ? 'Creator' : 'Member'}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {!isSelf && (
                        <button
                          type="button"
                          onClick={() => {
                            setReportTargetUserId(pid);
                            setReportReason('');
                          }}
                          className="min-h-[36px] px-2.5 rounded-[10px] bg-[#F2F2F7] text-xs font-semibold text-[#1C1C1E] inline-flex items-center gap-1"
                        >
                          <Flag size={13} className="text-[#FF3B30]" />
                          Report
                        </button>
                      )}

                      {isCreator && !isSelf && !isConfirmingRemove && (
                        <button
                          type="button"
                          onClick={() => setConfirmRemoveUserId(pid)}
                          className="min-h-[36px] px-2.5 rounded-[10px] bg-[#FF3B30]/10 text-xs font-semibold text-[#FF3B30] inline-flex items-center gap-1"
                        >
                          <UserMinus size={13} />
                          Remove
                        </button>
                      )}

                      {isCreator && !isSelf && isConfirmingRemove && (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            disabled={removingUserId === pid}
                            onClick={() => handleRemoveGroupMember(pid)}
                            className="min-h-[36px] px-2.5 rounded-[10px] bg-[#FF3B30] text-white text-xs font-semibold"
                          >
                            Confirm
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmRemoveUserId(null)}
                            className="min-h-[36px] px-2.5 rounded-[10px] bg-[#F2F2F7] text-[#1C1C1E] text-xs font-semibold"
                          >
                            Cancel
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            {reportTargetUserId !== null ? (
              <form onSubmit={handleSubmitReport} className="p-3 rounded-[12px] bg-[#F2F2F7] space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-[#1C1C1E]">
                    Report reason
                  </span>
                  <button
                    type="button"
                    onClick={() => setReportTargetUserId(null)}
                    className="text-xs text-[#6E6E73]"
                  >
                    <X size={14} />
                  </button>
                </div>
                <textarea
                  value={reportReason}
                  onChange={(e) => setReportReason(e.target.value)}
                  rows={2}
                  required
                  placeholder="Describe the issue..."
                  className="w-full p-2.5 rounded-[10px] bg-white border border-[#E5E5EA] text-sm text-[#1C1C1E] focus:outline-none focus:border-[#007AFF]"
                />
                <Button type="submit" variant="danger" className="w-full" disabled={submittingReport}>
                  {submittingReport ? 'Sending...' : 'Submit Report'}
                </Button>
              </form>
            ) : (
              <Button
                variant="secondary"
                className="w-full"
                icon={<Flag size={15} className="text-[#FF3B30]" />}
                onClick={() => {
                  setReportTargetUserId('');
                  setReportReason('');
                }}
              >
                Report this group
              </Button>
            )}
          </div>
        )}
      </Modal>

      {/* Modal 5: Chat Settings (Password + Devices + Sign Out) */}
      <Modal
        isOpen={showSettingsModal}
        onClose={() => setShowSettingsModal(false)}
        title="Chat Settings"
      >
        <div className="space-y-5">
          <form onSubmit={handleSavePassword} className="space-y-2.5">
            <div className="flex items-center gap-2 text-sm font-bold text-[#1C1C1E]">
              <KeyRound size={16} className="text-[#007AFF]" />
              {currentUser.hasPassword ? 'Change Chat Password' : 'Add Optional Password'}
            </div>
            <p className="text-xs text-[#6E6E73]">
              An ID without a password can only be used on a device that is already signed in.
            </p>
            {currentUser.hasPassword && (
              <input
                type="password"
                value={currPwd}
                onChange={(e) => setCurrPwd(e.target.value)}
                placeholder="Current password"
                required
                className="w-full min-h-[44px] px-3.5 rounded-[12px] bg-[#F2F2F7] border border-[#E5E5EA] text-[15px] text-[#1C1C1E] focus:outline-none focus:border-[#007AFF]"
              />
            )}
            <input
              type="password"
              value={newPwd}
              onChange={(e) => setNewPwd(e.target.value)}
              placeholder="New password (min 4 chars)"
              required
              className="w-full min-h-[44px] px-3.5 rounded-[12px] bg-[#F2F2F7] border border-[#E5E5EA] text-[15px] text-[#1C1C1E] focus:outline-none focus:border-[#007AFF]"
            />
            <Button type="submit" variant="secondary" disabled={savingPwd}>
              {savingPwd ? 'Saving...' : 'Save Password'}
            </Button>
          </form>

          <div className="border-t border-[#E5E5EA] pt-4 space-y-2">
            <div className="flex items-center gap-2 text-sm font-bold text-[#1C1C1E]">
              <Smartphone size={16} className="text-[#007AFF]" />
              Signed-In Devices
            </div>
            <div className="rounded-[12px] border border-[#E5E5EA] divide-y divide-[#E5E5EA]">
              {linkedDevices.map((dev) => (
                <div key={dev.id} className="p-3 flex items-center justify-between gap-2 text-xs">
                  <div className="min-w-0">
                    <div className="font-semibold text-[#1C1C1E] truncate">
                      {dev.deviceName} {dev.isCurrentDevice ? '(This device)' : ''}
                    </div>
                    <div className="text-[#6E6E73]">{dev.platform}</div>
                  </div>
                  {confirmRemoveDeviceId === dev.id ? (
                    <div className="flex gap-1">
                      <button
                        type="button"
                        onClick={async () => {
                          await removeTrustedDevice(dev.id);
                          setConfirmRemoveDeviceId(null);
                        }}
                        className="px-2.5 py-1.5 rounded-[8px] bg-[#FF3B30] text-white font-semibold"
                      >
                        Confirm
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmRemoveDeviceId(null)}
                        className="px-2.5 py-1.5 rounded-[8px] bg-[#F2F2F7] text-[#1C1C1E] font-semibold"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmRemoveDeviceId(dev.id)}
                      className="text-[#FF3B30] font-semibold px-2 py-1"
                    >
                      Remove
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>

          <div className="border-t border-[#E5E5EA] pt-4 flex items-center justify-between">
            <span className="text-xs text-[#6E6E73]">Signed in as @{currentUser.username}</span>
            <Button
              variant="danger"
              size="sm"
              icon={<LogOut size={15} />}
              onClick={async () => {
                setShowSettingsModal(false);
                await signOut();
              }}
            >
              Sign Out
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
};
