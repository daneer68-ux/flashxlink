import { prisma } from '../config/db';
import { getAllRoomMetaMap, upsertRoomMeta } from './roomMeta';

// Serialize concurrent direct-chat lookups/creations per sorted user pair
const inFlightDirectChats = new Map<string, Promise<any>>();

export async function findOrCreateDirectChat(userAId: string, userBId: string) {
  const pairKey = [userAId, userBId].sort().join(':');
  const existingPromise = inFlightDirectChats.get(pairKey);
  if (existingPromise) {
    return existingPromise;
  }

  const work = (async () => {
    const metaMap = await getAllRoomMetaMap();
    const allChats = await prisma.chat.findMany({
      orderBy: { createdAt: 'asc' },
    });

    const existingChat = allChats.find((c) => {
      const meta = metaMap.get(c.id);
      const mode = meta?.mode || 'direct';
      if (mode !== 'direct') return false;
      const parts = c.participants.split(',').filter(Boolean);
      return parts.length === 2 && parts.includes(userAId) && parts.includes(userBId);
    });

    if (existingChat) {
      return existingChat;
    }

    const created = await prisma.chat.create({
      data: {
        participants: `${userAId},${userBId}`,
      },
    });
    await upsertRoomMeta({ chatId: created.id, mode: 'direct' });
    return created;
  })();

  inFlightDirectChats.set(pairKey, work);
  try {
    return await work;
  } finally {
    inFlightDirectChats.delete(pairKey);
  }
}
