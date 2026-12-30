const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export type HistoryBucket = 'today' | 'yesterday' | 'last_7_days' | 'previous_months';

export function getIstDateKey(ms: number = Date.now()): string {
  return new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 10);
}

export function getIstDayDiff(itemMs: number, referenceMs: number = Date.now()): number {
  const itemDay = Math.floor((itemMs + IST_OFFSET_MS) / DAY_MS);
  const todayDay = Math.floor((referenceMs + IST_OFFSET_MS) / DAY_MS);
  return todayDay - itemDay;
}

export function getIstHistoryBucket(itemMs: number, referenceMs: number = Date.now()): HistoryBucket {
  const diff = getIstDayDiff(itemMs, referenceMs);
  if (diff <= 0) return 'today';
  if (diff === 1) return 'yesterday';
  if (diff <= 7) return 'last_7_days';
  return 'previous_months';
}

export function formatIstTime(ms: number): string {
  return new Date(ms).toLocaleTimeString('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatIstDate(ms: number): string {
  return new Date(ms).toLocaleDateString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}
