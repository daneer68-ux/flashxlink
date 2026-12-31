export type AuthProvider = 'google' | 'apple' | 'email' | 'guest';

export interface UserProfile {
  id: string;
  flashId: string; // e.g. @Flash-72AXQ
  username: string;
  displayName: string;
  isOnline: boolean;
  lastSeen: number;
  createdAt: number;
  hasPin?: boolean;
  hasPassword?: boolean;
  hasShop?: boolean;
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
  bytesTransferred?: number;
  progressPercent: number; // 0 to 100
  transferSpeedMBs: number; // e.g. 45.2
  etaSeconds?: number;
  status: 'connecting' | 'transferring' | 'completed' | 'failed' | 'cancelled';
  transferMode: TransferMode;
  direction?: 'send' | 'receive';
  fileUrl?: string;
  blobUrl?: string;
  savedToDisk?: boolean;
  canSaveToDisk?: boolean;
  chatId?: string;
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

export interface PrintShopProfile {
  id: string;
  ownerUserId: string;
  slug: string;
  name: string;
  chatId: string;
  planCode: 'free' | 'standard';
  planName: string;
  dailyFileLimit: number;
  maxFileMb: number;
  standardPriceInr: number;
  customPriceInr: number | null;
  effectivePriceInr: number;
  subscriptionStatus: 'active' | 'expired';
  subscriptionExpiresAt: number | null;
  todayFileCount: number;
  requiresPinSetup?: boolean;
  createdAt: number;
}

export interface PrintJobRecord {
  id: string;
  shopId: string;
  customerUserId: string;
  customerName: string;
  customerTag: string;
  fileName: string;
  fileUrl: string;
  fileSize: number;
  copies: number;
  colorMode: 'bw' | 'color';
  sides: 'single' | 'double';
  note?: string;
  status: 'pending' | 'printing' | 'printed';
  isGhost?: boolean;
  createdAt: number;
  expiresAt: number;
}

export interface ShopPaymentRecord {
  id: string;
  planCode: string;
  baseAmountInr: number;
  discountInr: number;
  amountInr: number;
  payableAmountInr?: number;
  couponCode: string | null;
  status: 'PENDING' | 'CREATED' | 'PAID' | 'FAILED' | 'EXPIRED';
  sourceApp?: string | null;
  razorpayOrderId: string;
  razorpayPaymentId: string | null;
  expiresAt?: number | null;
  createdAt: number;
  paidAt: number | null;
}

export interface BillingCheckoutOrder {
  instantActivated?: boolean;
  paymentId?: string;
  status: 'PENDING' | 'CREATED' | 'PAID' | 'EXPIRED';
  orderRef?: string;
  razorpayOrderId: string;
  keyId?: string;
  gatewayAmountSubunits?: number;
  baseAmountInr: number;
  discountInr: number;
  amountInr: number;
  payableAmountInr?: number;
  upiUrl?: string;
  ownerUpiId?: string;
  ownerUpiName?: string;
  expiresAt?: number;
  couponCode: string | null;
  currency?: 'INR';
  testMode?: boolean;
  isCustomPrice?: boolean;
  subscriptionExpiresAt?: number;
}

export interface PublicShopInfo {
  id: string;
  slug: string;
  name: string;
  planCode: 'free' | 'standard';
  maxFileMb: number;
  dailyFileLimit: number;
  todayFileCount: number;
  isAcceptingJobs: boolean;
}

