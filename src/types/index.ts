export type AuthProvider = 'google' | 'apple' | 'email' | 'guest';

export interface UserProfile {
  id: string;
  flashId: string; // e.g. @Flash-72AXQ
  username: string;
  displayName: string;
  isOnline: boolean;
  lastSeen: number;
  createdAt: number;
}

export type MessageType = 'text' | 'file' | 'clipboard';
export type MessageStatus = 'sending' | 'sent' | 'delivered' | 'seen';
export type ChatMode = 'direct' | 'dropbox' | 'group';

export interface Message {
  id: string;
  chatId: string;
  senderId: string;
  senderName: string;
  senderDevice?: string;
  type: MessageType;
  content: string;
  createdAt: number;
  status: MessageStatus;
  isGhost?: boolean;
  expiresAt?: number;
  recipientId?: string;
  recipientName?: string;
  fileUrl?: string;
  fileName?: string;
  fileSize?: number;
}

export interface ChatConversation {
  id: string;
  isGroup: boolean;
  mode?: ChatMode;
  name?: string;
  ownerId?: string;
  joinCode?: string;
  memberCount?: number;
  participants: string[];
  participantProfiles: Record<string, Partial<UserProfile>>;
  lastMessage?: Message;
  updatedAt: number;
}

export type DeviceType = 'phone' | 'laptop' | 'desktop' | 'tablet';
export type DevicePlatform = 'android' | 'ios' | 'windows' | 'mac' | 'linux';

export interface LinkedDevice {
  id: string;
  userId: string;
  deviceName: string;
  deviceType: DeviceType;
  platform: DevicePlatform;
  ipAddress?: string;
  isCurrentDevice: boolean;
  isOnline: boolean;
  lastSyncAt: number;
  linkedAt: number;
}

export type ClipboardCategory = 'text' | 'url' | 'code' | 'password' | 'otp';

export interface ClipboardItem {
  id: string;
  userId: string;
  content: string;
  category: ClipboardCategory;
  createdAt: number;
}

export type TransferMode = 'p2p' | 'flashcode';

export interface ActiveTransfer {
  id: string;
  code?: string; // 6-digit FlashCode if applicable
  senderId: string;
  senderName: string;
  receiverId?: string;
  receiverName?: string;
  fileName: string;
  fileSize: number;
  progressPercent: number; // 0 to 100
  transferSpeedMBs: number; // e.g. 45.2
  status: 'connecting' | 'transferring' | 'completed' | 'failed' | 'cancelled';
  transferMode: TransferMode;
  startedAt: number;
}

export interface FlashCodeSession {
  code: string; // 6-character unique code e.g. AB29KD
  senderId: string;
  senderName: string;
  fileName: string;
  fileSize: number;
  status: 'active' | 'paired' | 'expired' | 'completed';
  createdAt: number;
  expiresAt: number;
}
