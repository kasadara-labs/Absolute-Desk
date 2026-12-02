import { describe, expect, it } from 'vitest';
import { addBusinessMinutes, businessMinutesBetween, isValidTimeZone, zonedToInstant } from '../../src/server/lib/business-time.js';

const IST = { timezone: 'Asia/Kolkata', workDays: [1, 2, 3, 4, 5], startMinute: 540, endMinute: 1080, holidays: new Set<string>() };
const at = (iso: string) => new Date(iso);

describe('business time', () => {
  it('adds minutes within the same working day', () => {
    // Monday 2026-03-02 10:00 IST = 04:30Z
    expect(addBusinessMinutes(at('2026-03-02T04:30:00Z'), 30, IST).toISOString()).toBe('2026-03-02T05:00:00.000Z');
  });

  it('rolls over the end of the day into the next working day', () => {
    // Monday 17:30 IST + 60 min -> Tuesday 09:30 IST (04:00Z)
    expect(addBusinessMinutes(at('2026-03-02T12:00:00Z'), 60, IST).toISOString()).toBe('2026-03-03T04:00:00.000Z');
  });

  it('skips weekends', () => {
    // Friday 2026-03-06 17:00 IST + 120 min -> Monday 10:00 IST
    expect(addBusinessMinutes(at('2026-03-06T11:30:00Z'), 120, IST).toISOString()).toBe('2026-03-09T04:30:00.000Z');
  });

  it('starts counting at opening time when created outside business hours', () => {
    // Saturday 23:00 IST + 30 -> Monday 09:30 IST
    expect(addBusinessMinutes(at('2026-03-07T17:30:00Z'), 30, IST).toISOString()).toBe('2026-03-09T04:00:00.000Z');
    // Monday 06:00 IST + 30 -> Monday 09:30 IST
    expect(addBusinessMinutes(at('2026-03-02T00:30:00Z'), 30, IST).toISOString()).toBe('2026-03-02T04:00:00.000Z');
  });

  it('skips holidays', () => {
    const cal = { ...IST, holidays: new Set(['2026-03-03']) };
    expect(addBusinessMinutes(at('2026-03-02T12:00:00Z'), 60, cal).toISOString()).toBe('2026-03-04T04:00:00.000Z');
  });

  it('converts business days at 9 working hours per day (P3 = 2 business days)', () => {
    // Monday 10:00 IST + 1080 min -> Wednesday 10:00 IST
    expect(addBusinessMinutes(at('2026-03-02T04:30:00Z'), 1080, IST).toISOString()).toBe('2026-03-04T04:30:00.000Z');
  });

  it('is exact at boundaries', () => {
    // Exactly at close: the due time is the closing instant, not the next morning.
    expect(addBusinessMinutes(at('2026-03-02T11:30:00Z'), 60, IST).toISOString()).toBe('2026-03-02T12:30:00.000Z');
    expect(businessMinutesBetween(at('2026-03-02T03:30:00Z'), at('2026-03-02T12:30:00Z'), IST)).toBe(540);
    expect(businessMinutesBetween(at('2026-03-02T12:30:00Z'), at('2026-03-03T03:30:00Z'), IST)).toBe(0);
    expect(addBusinessMinutes(at('2026-03-02T05:00:00Z'), 0, IST).toISOString()).toBe('2026-03-02T05:00:00.000Z');
  });

  it('measures working time across weekends and is consistent with addition', () => {
    const start = at('2026-03-06T10:00:00Z');
    const end = addBusinessMinutes(start, 777, IST);
    expect(businessMinutesBetween(start, end, IST)).toBeCloseTo(777, 6);
    expect(businessMinutesBetween(end, start, IST)).toBe(0);
  });

  it('handles daylight saving time zones', () => {
    // New York DST starts 2026-03-08 02:00 local. Friday 16:00 EST + 180 min -> Monday 10:00 EDT.
    const ny = { ...IST, timezone: 'America/New_York' };
    expect(addBusinessMinutes(at('2026-03-06T21:00:00Z'), 180, ny).toISOString()).toBe('2026-03-09T14:00:00.000Z');
    expect(zonedToInstant(2026, 3, 9, 540, 'America/New_York')).toBe(Date.parse('2026-03-09T13:00:00Z'));
  });

  it('supports a 24x7 calendar for P1', () => {
    const always = { timezone: 'UTC', workDays: [1, 2, 3, 4, 5, 6, 7], startMinute: 0, endMinute: 1440, holidays: new Set<string>() };
    expect(addBusinessMinutes(at('2026-03-07T23:00:00Z'), 240, always).toISOString()).toBe('2026-03-08T03:00:00.000Z');
  });

  it('validates time zones', () => {
    expect(isValidTimeZone('Asia/Kolkata')).toBe(true);
    expect(isValidTimeZone('Mars/Olympus')).toBe(false);
  });
});
