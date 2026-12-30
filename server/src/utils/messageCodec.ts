export interface MessageMetaPayload {
  exp?: number;
  to?: string;
  toName?: string;
  dev?: string;
  fileUrl?: string;
  fileName?: string;
  fileSize?: number;
}

export interface DecodedMessage {
  content: string;
  expiresAt?: number;
  recipientId?: string;
  recipientName?: string;
  senderDevice?: string;
  fileUrl?: string;
  fileName?: string;
  fileSize?: number;
}

const META_PREFIX = '__META:';
const META_SUFFIX = '__';

export function encodeMessageContent(
  plainContent: string,
  meta?: {
    expiresAt?: number;
    recipientId?: string;
    recipientName?: string;
    senderDevice?: string;
    fileUrl?: string;
    fileName?: string;
    fileSize?: number;
  }
): string {
  const cleanMeta: MessageMetaPayload = {};
  if (meta?.expiresAt) cleanMeta.exp = meta.expiresAt;
  if (meta?.recipientId) cleanMeta.to = meta.recipientId;
  if (meta?.recipientName) cleanMeta.toName = meta.recipientName;
  if (meta?.senderDevice) cleanMeta.dev = meta.senderDevice;
  if (meta?.fileUrl) cleanMeta.fileUrl = meta.fileUrl;
  if (meta?.fileName) cleanMeta.fileName = meta.fileName;
  if (meta?.fileSize !== undefined) cleanMeta.fileSize = meta.fileSize;

  if (Object.keys(cleanMeta).length === 0) {
    return plainContent;
  }

  return `${META_PREFIX}${JSON.stringify(cleanMeta)}${META_SUFFIX}${plainContent}`;
}

export function decodeMessageContent(rawContent: string): DecodedMessage {
  if (!rawContent) {
    return { content: '' };
  }

  if (rawContent.startsWith(META_PREFIX)) {
    const endIdx = rawContent.indexOf(META_SUFFIX, META_PREFIX.length);
    if (endIdx !== -1) {
      const jsonStr = rawContent.slice(META_PREFIX.length, endIdx);
      const body = rawContent.slice(endIdx + META_SUFFIX.length);
      try {
        const parsed = JSON.parse(jsonStr) as MessageMetaPayload;
        return {
          content: body,
          expiresAt: parsed.exp,
          recipientId: parsed.to,
          recipientName: parsed.toName,
          senderDevice: parsed.dev,
          fileUrl: parsed.fileUrl,
          fileName: parsed.fileName,
          fileSize: parsed.fileSize,
        };
      } catch {
        // Fallback to raw content if JSON parse fails
      }
    }
  }

  const expMatch = rawContent.match(/^__EXP:(\d+)__(.*)$/s);
  if (expMatch) {
    return {
      content: expMatch[2],
      expiresAt: Number(expMatch[1]),
    };
  }

  return { content: rawContent };
}
