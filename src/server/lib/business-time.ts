// Business-time arithmetic over a working calendar in an IANA time zone.
// Pure and deterministic: callers pass instants; nothing reads the system clock.

export interface BusinessCalendar {
  timezone: string;
  /** ISO weekdays: 1 = Monday ... 7 = Sunday. */
  workDays: number[];
  /** Minutes after local midnight when the working day starts and ends. */
  startMinute: number;
  endMinute: number;
  /** Local dates (YYYY-MM-DD) that are not working days. */
  holidays: ReadonlySet<string>;
}

const MINUTE = 60_000;
const MAX_DAYS = 3660;
const fmtCache = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = fmtCache.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    fmtCache.set(timeZone, f);
  }
  return f;
}

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

interface LocalParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

export function localParts(instant: number, timeZone: string): LocalParts {
  const parts = formatter(timeZone).formatToParts(new Date(instant));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return { year: get('year'), month: get('month'), day: get('day'), hour: get('hour'), minute: get('minute'), second: get('second') };
}

function offsetAt(instant: number, timeZone: string): number {
  const p = localParts(instant, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(instant / 1000) * 1000;
}

/** UTC instant of a local wall-clock time; nonexistent times (DST gaps) resolve forward. */
export function zonedToInstant(year: number, month: number, day: number, minuteOfDay: number, timeZone: string): number {
  const wall = Date.UTC(year, month - 1, day, 0, minuteOfDay);
  let guess = wall - offsetAt(wall, timeZone);
  guess = wall - offsetAt(guess, timeZone);
  return guess;
}

export function localDateKey(instant: number, timeZone: string): string {
  const p = localParts(instant, timeZone);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

interface DateOnly {
  year: number;
  month: number;
  day: number;
}

function addDays(d: DateOnly, n: number): DateOnly {
  const t = new Date(Date.UTC(d.year, d.month - 1, d.day + n));
  return { year: t.getUTCFullYear(), month: t.getUTCMonth() + 1, day: t.getUTCDate() };
}

function isoWeekday(d: DateOnly): number {
  const w = new Date(Date.UTC(d.year, d.month - 1, d.day)).getUTCDay();
  return w === 0 ? 7 : w;
}

function key(d: DateOnly): string {
  return `${d.year}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`;
}

function workWindow(d: DateOnly, cal: BusinessCalendar): [number, number] | null {
  if (!cal.workDays.includes(isoWeekday(d)) || cal.holidays.has(key(d))) return null;
  return [zonedToInstant(d.year, d.month, d.day, cal.startMinute, cal.timezone), zonedToInstant(d.year, d.month, d.day, cal.endMinute, cal.timezone)];
}

function assertCalendar(cal: BusinessCalendar): void {
  if (!cal.workDays.length || cal.endMinute <= cal.startMinute) throw new Error('Business calendar has no working time');
}

/** The instant reached after consuming `minutes` of working time from `start`. */
export function addBusinessMinutes(start: Date, minutes: number, cal: BusinessCalendar): Date {
  assertCalendar(cal);
  if (!(minutes > 0)) return new Date(start.getTime());
  let remaining = minutes * MINUTE;
  let cursor = start.getTime();
  const p = localParts(cursor, cal.timezone);
  let day: DateOnly = { year: p.year, month: p.month, day: p.day };
  for (let i = 0; i < MAX_DAYS; i++) {
    const w = workWindow(day, cal);
    if (w) {
      const [ws, we] = w;
      if (cursor < ws) cursor = ws;
      if (cursor < we) {
        const available = we - cursor;
        if (remaining <= available) return new Date(cursor + remaining);
        remaining -= available;
        cursor = we;
      }
    }
    day = addDays(day, 1);
  }
  throw new Error('Business time calculation exceeded the supported range');
}

/** Working minutes between two instants (0 when end <= start). */
export function businessMinutesBetween(start: Date, end: Date, cal: BusinessCalendar): number {
  assertCalendar(cal);
  const a = start.getTime();
  const b = end.getTime();
  if (b <= a) return 0;
  const p = localParts(a, cal.timezone);
  let day: DateOnly = { year: p.year, month: p.month, day: p.day };
  const endKey = localDateKey(b, cal.timezone);
  let total = 0;
  for (let i = 0; i < MAX_DAYS; i++) {
    const w = workWindow(day, cal);
    if (w) {
      const s = Math.max(a, w[0]);
      const e = Math.min(b, w[1]);
      if (e > s) total += e - s;
    }
    if (key(day) >= endKey) break;
    day = addDays(day, 1);
  }
  return total / MINUTE;
}

export function workingMinutesPerDay(cal: Pick<BusinessCalendar, 'startMinute' | 'endMinute'>): number {
  return cal.endMinute - cal.startMinute;
}
