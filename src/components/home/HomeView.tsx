import React, { useState, useEffect, useRef } from 'react';
import { GlassCard } from '../common/GlassCard';
import { Button } from '../common/Button';
import { useAuth } from '../../context/AuthContext';
import { useApp } from '../../context/AppContext';
import { useTransfer } from '../../context/TransferContext';
import { useChat } from '../../context/ChatContext';
import { qrService } from '../../services/qrService';
import { clipboardService } from '../../services/clipboardService';
import { getCleanDisplayName } from '../chat/ChatContainer';
import {
  Send,
  QrCode,
  Copy,
  RefreshCw,
  UploadCloud,
  Download,
  Smartphone,
  Laptop,
  Tablet,
  Monitor,
  ExternalLink,
  Check,
  Globe,
  Inbox,
  Users,
  Lock,
  User,
  ArrowRight,
  Plus,
} from 'lucide-react';
import { networkService } from '../../services/networkService';
import { ChatConversation, ChatMode } from '../../types';

export const HomeView: React.FC = () => {
  const { setActiveTab, addToast } = useApp();
  const { currentUser, linkedDevices } = useAuth();
  const {
    currentFlashCode,
    generateNewFlashCode,
    redeemFlashCode,
    setQRScanModalOpen,
    initiateFileSend,
    activeTransfers,
    attachDiskStream,
  } = useTransfer();
  const {
    conversations,
    activeChat,
    setActiveChat,
    sendMessage,
    createRoom,
    regenerateRoomCode,
    unreadCounts,
    markChatAsRead,
  } = useChat();

  const [shareMode, setShareMode] = useState<ChatMode>('direct');
  const [roomNameInput, setRoomNameInput] = useState<string>('');
  const [activeRoomForShare, setActiveRoomForShare] = useState<ChatConversation | null>(null);
  const [creatingRoom, setCreatingRoom] = useState<boolean>(false);

  const [receiveCode, setReceiveCode] = useState<string>('');
  const [connecting, setConnecting] = useState<boolean>(false);
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copiedCode, setCopiedCode] = useState<boolean>(false);
  const [copiedLink, setCopiedLink] = useState<boolean>(false);
  const [broadcastText, setBroadcastText] = useState<string>('');
  const [dragOver, setDragOver] = useState<boolean>(false);
  const [publicUrl, setPublicUrl] = useState<string | null>(() => networkService.getCachedPublicUrl());
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!currentFlashCode) {
      generateNewFlashCode();
    }

    const unsubscribe = networkService.subscribe((url) => {
      setPublicUrl(url);
    });

    networkService.fetchNetworkInfo().then(() => {
      setPublicUrl(networkService.getCachedPublicUrl());
    });

    const pollInterval = setInterval(() => {
      if (!networkService.getReachableAppUrl()) {
        networkService.fetchNetworkInfo().then(() => {
          setPublicUrl(networkService.getCachedPublicUrl());
        });
      }
    }, 3000);

    return () => {
      unsubscribe();
      clearInterval(pollInterval);
    };
  }, []);

  // Keep activeRoomForShare synced with latest conversations
  useEffect(() => {
    if (shareMode === 'dropbox') {
      const existingDropbox = conversations.find(
        (c) => c.mode === 'dropbox' && c.ownerId === currentUser?.id
      );
      if (existingDropbox) {
        setActiveRoomForShare(existingDropbox);
      }
    } else if (shareMode === 'group' && activeRoomForShare?.mode === 'group') {
      const updated = conversations.find((c) => c.id === activeRoomForShare.id);
      if (updated) {
        setActiveRoomForShare(updated);
      }
    }
  }, [conversations, shareMode, currentUser?.id]);

  const handleSelectShareMode = async (mode: ChatMode) => {
    setShareMode(mode);
    if (mode === 'direct') {
      setActiveRoomForShare(null);
      return;
    }

    if (mode === 'dropbox') {
      const existingDropbox = conversations.find(
        (c) => c.mode === 'dropbox' && c.ownerId === currentUser?.id
      );
      if (existingDropbox) {
        setActiveRoomForShare(existingDropbox);
        setRoomNameInput(existingDropbox.name || 'Print Shop Drop-Box');
        return;
      }
      setCreatingRoom(true);
      const created = await createRoom('dropbox', roomNameInput.trim() || 'Print Shop Drop-Box');
      setCreatingRoom(false);
      if (created) {
        setActiveRoomForShare(created);
        setRoomNameInput(created.name || 'Print Shop Drop-Box');
      }
      return;
    }

    if (mode === 'group') {
      const existingOwnedGroup = conversations.find(
        (c) => c.mode === 'group' && c.ownerId === currentUser?.id
      );
      if (existingOwnedGroup) {
        setActiveRoomForShare(existingOwnedGroup);
        setRoomNameInput(existingOwnedGroup.name || 'Group Discussion');
        return;
      }
      setCreatingRoom(true);
      const created = await createRoom('group', roomNameInput.trim() || 'Group Discussion', true);
      setCreatingRoom(false);
      if (created) {
        setActiveRoomForShare(created);
        setRoomNameInput(created.name || 'Group Discussion');
      }
    }
  };

  const handleCreateNewRoom = async () => {
    if (shareMode === 'direct') return;
    setCreatingRoom(true);
    const defaultTitle = shareMode === 'dropbox' ? 'Print Shop Drop-Box' : 'Group Discussion';
    const created = await createRoom(shareMode, roomNameInput.trim() || defaultTitle, true);
    setCreatingRoom(false);
    if (created) {
      setActiveRoomForShare(created);
      addToast({
        type: 'success',
        title: shareMode === 'dropbox' ? 'Drop-Box Ready 📥' : 'Group Created 👥',
        description: `Code: ${created.joinCode}`,
      });
    }
  };

  const handleRegenerateActiveCode = async () => {
    if (shareMode === 'direct') {
      await generateNewFlashCode();
      return;
    }
    if (activeRoomForShare) {
      const newCode = await regenerateRoomCode(activeRoomForShare.id);
      if (newCode) {
        setActiveRoomForShare((prev) => (prev ? { ...prev, joinCode: newCode } : prev));
      }
    }
  };

  const myUniqueUserId = currentUser?.username || currentUser?.flashId || '';
  const displayedCode =
    shareMode === 'direct'
      ? currentFlashCode || '......'
      : activeRoomForShare?.joinCode || '......';

  const qrPairingUrl =
    displayedCode !== '......'
      ? networkService.generateQRPayload(
          displayedCode,
          myUniqueUserId,
          shareMode,
          shareMode !== 'direct' ? activeRoomForShare?.name : undefined
        )
      : '';

  useEffect(() => {
    if (qrPairingUrl && displayedCode !== '......') {
      qrService.generateQRCodeDataUrl(qrPairingUrl).then((url) => {
        setQrDataUrl(url);
      });
    } else {
      setQrDataUrl('');
    }
  }, [qrPairingUrl, publicUrl, displayedCode, currentUser]);

  const handleCopyCode = async () => {
    if (!displayedCode || displayedCode === '......') return;
    await clipboardService.copyToClipboard(displayedCode);
    setCopiedCode(true);
    addToast({ type: 'success', title: 'Code Copied', description: displayedCode });
    setTimeout(() => setCopiedCode(false), 2000);
  };

  const handleCopyLink = async () => {
    if (!qrPairingUrl) {
      addToast({
        type: 'warn',
        title: 'Tunnel Starting...',
        description: 'Waiting for the live public tunnel URL to become ready.',
      });
      return;
    }
    await clipboardService.copyToClipboard(qrPairingUrl);
    setCopiedLink(true);
    addToast({ type: 'success', title: 'Public Pairing Link Copied 🔗', description: qrPairingUrl });
    setTimeout(() => setCopiedLink(false), 2000);
  };

  const handleConnectByCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!receiveCode.trim()) return;
    setConnecting(true);
    const success = await redeemFlashCode(receiveCode.trim().toUpperCase());
    setConnecting(false);
    if (success) {
      setReceiveCode('');
      setActiveTab('chat');
    }
  };

  const formatSize = (bytes: number) => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  };

  const handleSendFileFromHome = async (file: File) => {
    if (!activeChat) {
      addToast({
        type: 'warn',
        title: 'No Active Chat',
        description: 'Pair a device or open a Drop-Box / Group first before sending files.',
      });
      return;
    }
    const uploaded = await initiateFileSend(file, {
      chatId: activeChat.id,
      forceRelay: activeChat.mode !== 'direct',
    });
    if (uploaded && activeChat) {
      await sendMessage('file', `${uploaded.fileName} (${formatSize(uploaded.fileSize)})`, {
        fileUrl: uploaded.url,
        fileName: uploaded.fileName,
        fileSize: uploaded.fileSize,
      });
    }
  };

  const handleFileDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      await handleSendFileFromHome(file);
    }
  };

  const handleFileInputChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      await handleSendFileFromHome(file);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleBroadcastText = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!broadcastText.trim()) return;
    const text = broadcastText;
    setBroadcastText('');
    const ok = await sendMessage('text', text);
    if (ok) {
      addToast({ type: 'success', title: 'Message Sent', description: 'Dispatched to active chat' });
    }
  };

  const getDeviceIcon = (type: string) => {
    switch (type) {
      case 'phone':
        return <Smartphone className="text-[#FF7A00]" size={18} />;
      case 'laptop':
        return <Laptop className="text-sky-400" size={18} />;
      case 'tablet':
        return <Tablet className="text-purple-400" size={18} />;
      default:
        return <Monitor className="text-emerald-400" size={18} />;
    }
  };

  const getRoomDisplay = (chat: ChatConversation) => {
    const peerEntries = Object.entries(chat.participantProfiles || {}).filter(([id]) => id !== currentUser?.id);
    const peer = peerEntries[0]?.[1] || Object.values(chat.participantProfiles || {})[0];
    const peerName = getCleanDisplayName(peer?.displayName);

    if (chat.mode === 'dropbox') {
      if (chat.ownerId === currentUser?.id) {
        return {
          title: chat.name || 'Print Shop Drop-Box',
          subtitle: `${chat.memberCount || 0} Senders • Inbox`,
          badge: 'Drop-Box',
          badgeColor: 'text-amber-300 bg-amber-500/15 border-amber-500/30',
          icon: <Inbox size={14} className="text-amber-400 flex-shrink-0" />,
        };
      }
      return {
        title: `${peerName} (Drop-Box)`,
        subtitle: 'Private Send Only',
        badge: 'Private Send',
        badgeColor: 'text-purple-300 bg-purple-500/15 border-purple-500/30',
        icon: <Lock size={14} className="text-purple-400 flex-shrink-0" />,
      };
    }

    if (chat.mode === 'group') {
      return {
        title: chat.name || 'Group Discussion',
        subtitle: `${chat.memberCount || chat.participants.length} Members`,
        badge: 'Group',
        badgeColor: 'text-emerald-300 bg-emerald-500/15 border-emerald-500/30',
        icon: <Users size={14} className="text-emerald-400 flex-shrink-0" />,
      };
    }

    return {
      title: peerName,
      subtitle: peer?.flashId || 'Direct Chat',
      badge: 'Connected',
      badgeColor: 'text-[#FF7A00] bg-[#FF7A00]/10 border-[#FF7A00]/20',
      icon: <span className="w-2 h-2 rounded-full bg-emerald-500 flex-shrink-0" />,
    };
  };

  return (
    <div className="p-4 sm:p-6 max-w-7xl mx-auto space-y-6 pb-20">
      {/* Top Welcome Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-2 border-b border-white/10">
        <div>
          <h2 className="text-2xl sm:text-3xl font-extrabold text-white tracking-tight flex items-center gap-2">
            <span>
              FlashLink <span className="text-[#FF7A00]">X</span>
            </span>
            <span className="text-xs font-mono px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
              Global P2P Ready
            </span>
          </h2>
          <p className="text-xs text-slate-400 mt-1 font-mono">
            Your Handle: <strong className="text-[#FF7A00]">@{currentUser?.username || 'user'}</strong>
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            icon={copiedLink ? <Check size={14} /> : <ExternalLink size={14} />}
            onClick={handleCopyLink}
          >
            {copiedLink ? 'Link Copied' : 'Share Pairing Link'}
          </Button>
        </div>
      </div>

      {/* Connect Another Device (Internet-Wide Global Banner) */}
      <div className="p-4 rounded-2xl bg-white/5 border border-white/10 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-[#FF7A00]/15 border border-[#FF7A00]/30 flex items-center justify-center text-[#FF7A00] flex-shrink-0">
            <Globe size={20} />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-xs sm:text-sm font-bold text-white">Connect Another Device</h3>
              <span className="text-[9px] font-mono px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-400 font-bold">
                1-to-1 • Drop-Box • Group
              </span>
            </div>
            <p className="text-[11px] text-slate-400 mt-0.5 font-mono">
              Choose Direct Chat, Print Shop Drop-Box, or Open Group Discussion
            </p>
          </div>
        </div>

        <Button
          size="sm"
          variant="secondary"
          icon={copiedLink ? <Check size={14} /> : <Copy size={14} />}
          onClick={handleCopyLink}
        >
          {copiedLink ? 'Link Copied' : 'Copy Pairing Link'}
        </Button>
      </div>

      {/* Primary Two-Panel Layout (Sender & Receiver) */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* ================= SENDER / HOST HUB ================= */}
        <GlassCard glow className="flex flex-col justify-between space-y-5 border-t-4 border-t-[#FF7A00]">
          <div>
            <div className="flex items-center justify-between pb-3 border-b border-white/10">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-xl bg-[#FF7A00]/20 text-[#FF7A00]">
                  <Send size={20} />
                </div>
                <div>
                  <h3 className="font-bold text-white text-base">Sender & Room Hub</h3>
                  <p className="text-[11px] text-slate-400">Pick how others connect to your QR/Code</p>
                </div>
              </div>
              <span className="text-[10px] font-mono uppercase tracking-wider text-[#FF7A00] bg-[#FF7A00]/10 px-2 py-0.5 rounded-full border border-[#FF7A00]/20">
                Host / QR
              </span>
            </div>

            {/* 3-Mode QR / Scanner Selector Box */}
            <div className="mt-4 p-1.5 rounded-2xl bg-black/40 border border-white/10 grid grid-cols-3 gap-1.5">
              <button
                type="button"
                onClick={() => handleSelectShareMode('direct')}
                className={`py-2 px-2 rounded-xl text-[11px] font-semibold flex items-center justify-center gap-1.5 transition-all ${
                  shareMode === 'direct'
                    ? 'bg-[#FF7A00] text-white shadow-flash-glow'
                    : 'text-slate-400 hover:text-white hover:bg-white/5'
                }`}
              >
                <User size={13} />
                <span>1-to-1 Chat</span>
              </button>

              <button
                type="button"
                onClick={() => handleSelectShareMode('dropbox')}
                className={`py-2 px-2 rounded-xl text-[11px] font-semibold flex items-center justify-center gap-1.5 transition-all ${
                  shareMode === 'dropbox'
                    ? 'bg-amber-500 text-black font-bold shadow-lg shadow-amber-500/20'
                    : 'text-slate-400 hover:text-white hover:bg-white/5'
                }`}
                title="Print Shop Mode: Collect all people's files in 1 inbox; senders cannot see each other"
              >
                <Inbox size={13} />
                <span className="truncate">Group Scanner</span>
              </button>

              <button
                type="button"
                onClick={() => handleSelectShareMode('group')}
                className={`py-2 px-2 rounded-xl text-[11px] font-semibold flex items-center justify-center gap-1.5 transition-all ${
                  shareMode === 'group'
                    ? 'bg-emerald-500 text-black font-bold shadow-lg shadow-emerald-500/20'
                    : 'text-slate-400 hover:text-white hover:bg-white/5'
                }`}
                title="Open Group Chat: Everyone sees all messages and discusses together"
              >
                <Users size={13} />
                <span>Open Group</span>
              </button>
            </div>

            {/* Mode Explanation & Optional Room Name */}
            {shareMode === 'dropbox' && (
              <div className="mt-3 p-3 rounded-2xl bg-amber-500/10 border border-amber-500/30 space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="text-[11px] text-amber-200 leading-relaxed">
                    <strong className="text-amber-400 block">📥 Print Shop / Drop-Box Mode</strong>
                    Everyone who scans this QR sends files into <strong>one single inbox</strong> for you.
                    <span className="block text-amber-300/80 mt-0.5">
                      🔒 Privacy: Customers only see their own files and cannot see each other!
                    </span>
                  </div>
                </div>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="text"
                    placeholder="Drop-Box Name (e.g. Print Shop)"
                    value={roomNameInput}
                    onChange={(e) => setRoomNameInput(e.target.value)}
                    className="flex-1 min-w-0 bg-black/40 border border-amber-500/30 rounded-xl px-3 py-1.5 text-xs text-white placeholder-slate-400 focus:outline-none focus:border-amber-400"
                  />
                  <div className="flex gap-2 flex-shrink-0">
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={creatingRoom}
                      icon={<Plus size={13} />}
                      onClick={handleCreateNewRoom}
                    >
                      New Box
                    </Button>
                    {activeRoomForShare && (
                      <Button
                        size="sm"
                        icon={<ArrowRight size={13} />}
                        onClick={() => {
                          setActiveChat(activeRoomForShare);
                          setActiveTab('chat');
                        }}
                      >
                        Open Inbox
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            )}

            {shareMode === 'group' && (
              <div className="mt-3 p-3 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 space-y-2.5">
                <div className="text-[11px] text-emerald-200 leading-relaxed">
                  <strong className="text-emerald-400 block">👥 Open Group Discussion Mode</strong>
                  Everyone who scans this QR joins the shared group chat where all members see all messages & files and discuss together.
                </div>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="text"
                    placeholder="Group Name (e.g. Study Group)"
                    value={roomNameInput}
                    onChange={(e) => setRoomNameInput(e.target.value)}
                    className="flex-1 min-w-0 bg-black/40 border border-emerald-500/30 rounded-xl px-3 py-1.5 text-xs text-white placeholder-slate-400 focus:outline-none focus:border-emerald-400"
                  />
                  <div className="flex gap-2 flex-shrink-0">
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={creatingRoom}
                      icon={<Plus size={13} />}
                      onClick={handleCreateNewRoom}
                    >
                      New Group
                    </Button>
                    {activeRoomForShare && (
                      <Button
                        size="sm"
                        className="!bg-emerald-500 hover:!bg-emerald-600"
                        icon={<ArrowRight size={13} />}
                        onClick={() => {
                          setActiveChat(activeRoomForShare);
                          setActiveTab('chat');
                        }}
                      >
                        Open Group
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* 6-Digit Send Code Section */}
            <div className="mt-4 p-4 rounded-2xl bg-black/40 border border-white/10 text-center relative overflow-hidden">
              <span className="text-[11px] font-mono text-slate-400 uppercase tracking-widest block">
                {shareMode === 'dropbox'
                  ? 'Drop-Box 6-Digit Collect Code'
                  : shareMode === 'group'
                    ? 'Open Group Join Code'
                    : 'Your Active 6-Digit Send Code'}
              </span>

              <div className="flex items-center justify-center gap-3 my-2">
                <span className="text-4xl sm:text-5xl font-mono font-extrabold text-white tracking-widest select-all text-glow-flash">
                  {displayedCode}
                </span>
              </div>

              <div className="flex items-center justify-center gap-2 mt-3">
                <Button
                  size="sm"
                  variant="secondary"
                  icon={copiedCode ? <Check size={14} /> : <Copy size={14} />}
                  onClick={handleCopyCode}
                >
                  {copiedCode ? 'Copied' : 'Copy Code'}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<RefreshCw size={14} />}
                  onClick={handleRegenerateActiveCode}
                >
                  Regenerate
                </Button>
              </div>
            </div>

            {/* Personal / Room QR Code Section */}
            <div className="mt-4 flex flex-col sm:flex-row items-center gap-4 p-4 rounded-2xl bg-white/5 border border-white/10">
              <div className="w-28 h-28 bg-[#0A0B0E] p-1.5 rounded-2xl border border-white/20 flex-shrink-0 flex items-center justify-center">
                {qrDataUrl ? (
                  <img src={qrDataUrl} alt="FlashLink Pairing QR Code" className="w-full h-full object-contain rounded-xl" />
                ) : (
                  <div className="flex flex-col items-center justify-center text-center p-1">
                    <QrCode className="text-amber-400 animate-pulse" size={34} />
                    <span className="text-[9px] font-mono text-slate-400 mt-1">Generating QR...</span>
                  </div>
                )}
              </div>

              <div className="space-y-1 text-center sm:text-left min-w-0 flex-1">
                <h4 className="text-xs font-bold text-white flex items-center justify-center sm:justify-start gap-1.5">
                  <QrCode size={14} className="text-[#FF7A00]" />
                  {shareMode === 'dropbox'
                    ? 'Drop-Box Collector QR'
                    : shareMode === 'group'
                      ? 'Group Chat Join QR'
                      : 'Universal Public QR'}
                </h4>
                <p className="text-[11px] text-slate-400 leading-relaxed">
                  Scan with <strong>Google Lens</strong>, <strong>iPhone Camera</strong>, or <strong>In-App Scanner</strong> to{' '}
                  {shareMode === 'dropbox'
                    ? 'send files privately into this Drop-Box.'
                    : shareMode === 'group'
                      ? 'join this open group discussion.'
                      : 'connect from any network.'}
                </p>
                <button
                  onClick={handleCopyLink}
                  className="text-[10px] text-[#FF7A00] hover:underline font-mono truncate block max-w-full text-center sm:text-left pt-1"
                >
                  {qrPairingUrl || 'Generating shareable pairing link...'}
                </button>
              </div>
            </div>

            {/* File Drop Zone */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={handleFileDrop}
              onClick={() => fileInputRef.current?.click()}
              className={`mt-4 p-4 rounded-2xl border-2 border-dashed transition-all text-center cursor-pointer ${
                dragOver
                  ? 'border-[#FF7A00] bg-[#FF7A00]/10 scale-[1.01]'
                  : 'border-white/15 bg-white/5 hover:border-white/30 hover:bg-white/10'
              }`}
            >
              <input type="file" ref={fileInputRef} onChange={handleFileInputChange} className="hidden" />
              <UploadCloud size={24} className="mx-auto text-[#FF7A00] mb-1" />
              <p className="text-xs font-semibold text-white">Drag & drop unlimited files here, or click to browse</p>
              <p className="text-[10px] text-slate-400 mt-0.5">Zero-RAM 128 KB Direct P2P • Safe Chunked Relay Fallback</p>
            </div>

            {activeTransfers.some((t) => Date.now() - t.startedAt < 120000) && (
              <div className="mt-3 space-y-2">
                {activeTransfers
                  .filter((t) => Date.now() - t.startedAt < 120000)
                  .slice(0, 2)
                  .map((t) => {
                    const transferredMb = ((t.bytesTransferred ?? 0) / (1024 * 1024)).toFixed(1);
                    const totalMb = (t.fileSize / (1024 * 1024)).toFixed(1);
                    return (
                      <div key={t.id} className="rounded-xl bg-black/35 border border-white/10 p-2.5 text-[11px] space-y-1.5">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <span className="text-white font-semibold truncate max-w-[160px]">{t.fileName}</span>
                          <div className="flex items-center gap-2 font-mono text-slate-300">
                            <span>{transferredMb}/{totalMb} MB</span>
                            <span>• {t.progressPercent}%</span>
                            {t.transferSpeedMBs > 0 && <span>• {t.transferSpeedMBs} MB/s</span>}
                            {t.status === 'transferring' && t.etaSeconds !== undefined && (
                              <span className="text-amber-300">• ~{t.etaSeconds}s left</span>
                            )}
                            {t.canSaveToDisk && !t.savedToDisk && (
                              <button
                                type="button"
                                onClick={() => attachDiskStream(t.id)}
                                className="px-2 py-0.5 rounded bg-sky-500/20 text-sky-300 font-semibold"
                              >
                                Stream to Disk
                              </button>
                            )}
                          </div>
                        </div>
                        <div className="w-full h-1 rounded-full bg-white/10 overflow-hidden">
                          <div className="h-full bg-[#FF7A00] transition-all" style={{ width: `${t.progressPercent}%` }} />
                        </div>
                      </div>
                    );
                  })}
              </div>
            )}
          </div>

          {/* Broadcast / Fast Text Message */}
          <form onSubmit={handleBroadcastText} className="pt-2 flex gap-2">
            <input
              type="text"
              placeholder="Send quick text or clipboard note..."
              value={broadcastText}
              onChange={(e) => setBroadcastText(e.target.value)}
              className="flex-1 min-w-0 bg-white/5 border border-white/10 rounded-2xl px-4 py-2.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-[#FF7A00]"
            />
            <Button type="submit" size="sm" icon={<Send size={14} />}>
              Send
            </Button>
          </form>
        </GlassCard>

        {/* ================= RECEIVER & SCANNER CARD ================= */}
        <GlassCard glow className="flex flex-col justify-between space-y-5 border-t-4 border-t-emerald-500">
          <div>
            <div className="flex items-center justify-between pb-3 border-b border-white/10">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-xl bg-emerald-500/20 text-emerald-400">
                  <Download size={20} />
                </div>
                <div>
                  <h3 className="font-bold text-white text-base">Receiver & Scanner Hub</h3>
                  <p className="text-[11px] text-slate-400">Join a 1-to-1 chat, Drop-Box, or Open Group</p>
                </div>
              </div>
              <span className="text-[10px] font-mono uppercase tracking-wider text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded-full border border-emerald-500/20">
                Join / Scan
              </span>
            </div>

            {/* Manual Code Input Connect Form */}
            <form onSubmit={handleConnectByCode} className="mt-5 space-y-3">
              <label className="text-xs font-semibold text-slate-300 block">
                Enter 6-Digit Pairing, Drop-Box, or Group Code
              </label>

              <div className="flex gap-2">
                <input
                  type="text"
                  maxLength={8}
                  placeholder="e.g. CNBZ2L"
                  value={receiveCode}
                  onChange={(e) => setReceiveCode(e.target.value.toUpperCase())}
                  className="flex-1 min-w-0 bg-black/40 border border-white/10 rounded-2xl px-4 py-3.5 text-center text-lg font-mono tracking-widest uppercase text-white focus:outline-none focus:border-emerald-500"
                />
                <Button
                  type="submit"
                  size="lg"
                  disabled={connecting || receiveCode.length < 4}
                  className="!bg-emerald-500 hover:!bg-emerald-600 shadow-emerald-500/20"
                >
                  {connecting ? 'Joining...' : 'Connect'}
                </Button>
              </div>
            </form>

            <div className="relative my-6">
              <div className="absolute inset-0 flex items-center">
                <div className="w-full border-t border-white/10" />
              </div>
              <div className="relative flex justify-center text-xs uppercase">
                <span className="bg-[#12141A] px-3 text-slate-500 font-mono">OR</span>
              </div>
            </div>

            {/* In-App Camera QR Scanner Trigger */}
            <div className="p-5 rounded-2xl bg-white/5 border border-white/10 text-center space-y-3">
              <div className="w-12 h-12 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center mx-auto text-emerald-400">
                <QrCode size={24} />
              </div>
              <div>
                <h4 className="text-sm font-bold text-white">Scan QR Code</h4>
                <p className="text-xs text-slate-400 mt-0.5">
                  Includes built-in <strong>Group Scanner</strong> checkbox to collect multiple senders into 1 Drop-Box chat.
                </p>
              </div>
              <Button
                variant="secondary"
                size="md"
                className="w-full sm:w-auto"
                icon={<QrCode size={16} />}
                onClick={() => setQRScanModalOpen(true)}
              >
                Launch In-App QR Scanner
              </Button>
            </div>
          </div>

          {/* Quick Active Conversations Preview */}
          <div className="pt-4 border-t border-white/10">
            <div className="flex items-center justify-between mb-2.5">
              <span className="text-xs font-semibold text-slate-300">Active Paired Rooms</span>
              <button onClick={() => setActiveTab('chat')} className="text-xs text-[#FF7A00] hover:underline">
                Open Chat View →
              </button>
            </div>

            {conversations.length > 0 ? (
              <div className="space-y-2 max-h-40 overflow-y-auto pr-1">
                {conversations.map((chat) => {
                  const info = getRoomDisplay(chat);
                  const unread = unreadCounts[chat.id] || 0;
                  return (
                    <div
                      key={chat.id}
                      onClick={() => {
                        setActiveChat(chat);
                        markChatAsRead(chat.id);
                        setActiveTab('chat');
                      }}
                      className="p-2.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 cursor-pointer flex items-center justify-between text-xs transition-all"
                    >
                      <div className="flex items-center gap-2.5 truncate min-w-0">
                        {info.icon}
                        <div className="truncate">
                          <span className="font-semibold text-white truncate block">{info.title}</span>
                          <span className="font-mono text-[10px] text-slate-400 truncate block">{info.subtitle}</span>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 flex-shrink-0">
                        {unread > 0 && (
                          <span className="min-w-[20px] h-5 px-1.5 rounded-full bg-[#FF7A00] text-white text-[10px] font-mono font-bold flex items-center justify-center shadow-flash-glow animate-pulse">
                            {unread}
                          </span>
                        )}
                        <span className={`text-[10px] font-mono px-2 py-0.5 rounded-full border ${info.badgeColor}`}>
                          {info.badge}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="p-3 rounded-xl bg-white/5 text-center text-xs text-slate-500">
                No active pairing. Enter a code or scan a QR to pair.
              </div>
            )}
          </div>
        </GlassCard>
      </div>

      {/* Linked Devices Section */}
      <GlassCard className="p-5">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h3 className="text-sm font-bold text-white">Linked & Trusted Devices</h3>
            <p className="text-[11px] text-slate-400">Devices paired with this account session across all networks</p>
          </div>
          <span className="text-xs font-mono text-slate-400 bg-white/5 px-2.5 py-1 rounded-xl border border-white/10">
            {linkedDevices.length} Device{linkedDevices.length === 1 ? '' : 's'}
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {linkedDevices.map((device) => (
            <div
              key={device.id}
              className="p-3 rounded-xl bg-white/5 border border-white/10 flex items-center justify-between text-xs"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                {getDeviceIcon(device.deviceType)}
                <div className="min-w-0">
                  <h4 className="font-semibold text-white truncate">{device.deviceName}</h4>
                  <p className="text-[10px] text-slate-400 font-mono">
                    {device.isCurrentDevice ? 'This Device' : 'Paired Device'}
                  </p>
                </div>
              </div>
              <span className={`w-2 h-2 rounded-full ${device.isOnline ? 'bg-emerald-500' : 'bg-slate-600'}`} />
            </div>
          ))}
        </div>
      </GlassCard>
    </div>
  );
};
