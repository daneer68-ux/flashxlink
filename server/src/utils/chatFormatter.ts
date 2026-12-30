import { Chat, Message, User } from '@prisma/client';
import { ChatMode, RoomMetaRecord } from './roomMeta';
import { decodeMessageContent } from './messageCodec';

export function formatChatForUser(
  chat: Chat & { messages?: Message[] },
  meta: RoomMetaRecord | null | undefined,
  viewerUserId: string,
  userMap: Map<string, User>
) {
  const mode: ChatMode = (meta?.mode as ChatMode) || 'direct';
  const ownerId = meta?.ownerId || null;
  const allParticipantIds = Array.from(new Set(chat.participants.split(',').filter(Boolean)));
  const isOwner = ownerId === viewerUserId;

  // Enforce strict Drop-Box isolation for non-owners:
  // A sender in a Drop-Box MUST NEVER see other senders' identities or messages.
  const visibleParticipantIds =
    mode === 'dropbox' && !isOwner
      ? Array.from(new Set([ownerId, viewerUserId].filter(Boolean) as string[]))
      : allParticipantIds;

  const participantProfiles: Record<string, any> = {};
  for (const pid of visibleParticipantIds) {
    const u = userMap.get(pid);
    participantProfiles[pid] = {
      id: pid,
      displayName: pid === viewerUserId ? (u?.displayName || u?.username || 'Me') : (u?.displayName || u?.username || 'Unknown'),
      username: u?.username,
      flashId: u?.flashId,
      isOnline: pid === viewerUserId ? true : (u?.isOnline ?? false),
    };
  }

  // Pick last visible message respecting expiration and Drop-Box privacy
  let lastVisibleMsg: any = undefined;
  const rawMessages = chat.messages || [];
  const now = Date.now();

  for (let i = rawMessages.length - 1; i >= 0; i--) {
    const m = rawMessages[i];
    const decoded = decodeMessageContent(m.content);
    if (decoded.expiresAt && now >= decoded.expiresAt) continue;

    if (mode === 'dropbox' && !isOwner) {
      const isMine = m.senderId === viewerUserId;
      const isHostReplyToMe =
        m.senderId === ownerId && (decoded.recipientId === viewerUserId || decoded.recipientId === 'ALL');
      if (!isMine && !isHostReplyToMe) continue;
    }

    lastVisibleMsg = {
      id: m.id,
      chatId: m.chatId,
      senderId: m.senderId,
      senderName: m.senderName,
      content: decoded.content,
      type: m.type,
      status: m.status,
      createdAt: m.createdAt.getTime(),
      expiresAt: decoded.expiresAt,
      recipientId: decoded.recipientId,
      recipientName: decoded.recipientName,
      senderDevice: decoded.senderDevice,
      fileUrl: decoded.fileUrl,
      fileName: decoded.fileName,
      fileSize: decoded.fileSize,
    };
    break;
  }

  const senderCount = ownerId ? allParticipantIds.filter((id) => id !== ownerId).length : allParticipantIds.length;

  return {
    id: chat.id,
    isGroup: mode === 'group' || mode === 'dropbox',
    mode,
    name: meta?.name || undefined,
    ownerId: ownerId || undefined,
    joinCode: (mode === 'group' || mode === 'dropbox') ? (meta?.joinCode || undefined) : undefined,
    memberCount: mode === 'dropbox' ? (isOwner ? senderCount : 1) : allParticipantIds.length,
    participants: visibleParticipantIds,
    participantProfiles,
    lastMessage: lastVisibleMsg,
    updatedAt: lastVisibleMsg ? lastVisibleMsg.createdAt : chat.createdAt.getTime(),
  };
}
