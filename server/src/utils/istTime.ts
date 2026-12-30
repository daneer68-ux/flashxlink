const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export type HistoryBucket = 'today' | 'yesterday' | 'last_7_days' | 'previous_months';

/** Returns YYYY-MM-DD in Asia/Kolkata (IST) for any epoch ms or Date. */
export function getIstDateKey(input: number | Date = Date.now()): string {
  const ms = typeof input === 'number' ? input : input.getTime();
  return new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** Returns exact UTC Date representing 00:00:00.000 IST for the day containing reference. */
export function getIstStartOfDayDate(referenceMs: number = Date.now()): Date {
  const shiftedDayNumber = Math.floor((referenceMs + IST_OFFSET_MS) / DAY_MS);
  return new Date(shiftedDayNumber * DAY_MS - IST_OFFSET_MS);
}

/** Returns whole IST calendar day difference (today = 0, yesterday = 1, etc.). */
export function getIstDayDiff(itemMs: number, referenceMs: number = Date.now()): number {
  const itemDay = Math.floor((itemMs + IST_OFFSET_MS) / DAY_MS);
  const todayDay = Math.floor((referenceMs + IST_OFFSET_MS) / DAY_MS);
  return todayDay - itemDay;
}

/** Classifies a timestamp into Today, Yesterday, Last 7 Days, or Previous Months using IST. */
export function getIstHistoryBucket(itemMs: number, referenceMs: number = Date.now()): HistoryBucket {
  const diff = getIstDayDiff(itemMs, referenceMs);
  if (diff <= 0) return 'today';
  if (diff === 1) return 'yesterday';
  if (diff <= 7) return 'last_7_days';
  return 'previous_months';
}
