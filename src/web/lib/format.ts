import { PRIORITY_LABELS, STATUS_LABELS, TYPE_LABELS, type Priority, type TicketStatus, type TicketType } from '../../shared/domain.js';

let tz = 'Asia/Kolkata';
export const setTimezone = (z: string) => {
  tz = z;
};
export const getTimezone = () => tz;

export function dateTime(v: string | Date | null | undefined): string {
  if (!v) return '-';
  return new Intl.DateTimeFormat('en-IN', { timeZone: tz, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(v));
}

export function dateOnly(v: string | Date | null | undefined): string {
  if (!v) return '-';
  return new Intl.DateTimeFormat('en-IN', { timeZone: tz, dateStyle: 'medium' }).format(new Date(v));
}

export function relative(v: string | Date | null | undefined, now = Date.now()): string {
  if (!v) return '-';
  const diff = new Date(v).getTime() - now;
  const abs = Math.abs(diff);
  const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  if (abs < 60_000) return rtf.format(Math.round(diff / 1000), 'second');
  if (abs < 3_600_000) return rtf.format(Math.round(diff / 60_000), 'minute');
  if (abs < 86_400_000) return rtf.format(Math.round(diff / 3_600_000), 'hour');
  return rtf.format(Math.round(diff / 86_400_000), 'day');
}

export const statusLabel = (s: string) => STATUS_LABELS[s as TicketStatus] ?? s;
export const priorityLabel = (p: string) => PRIORITY_LABELS[p as Priority] ?? p;
export const typeLabel = (t: string) => TYPE_LABELS[t as TicketType] ?? t;

export function statusTone(s: string): 'neutral' | 'info' | 'success' | 'warning' | 'error' {
  if (['resolved', 'closed'].includes(s)) return 'success';
  if (['rejected', 'cancelled'].includes(s)) return 'neutral';
  if (['pending_approval', 'on_hold', 'awaiting_employee'].includes(s)) return 'warning';
  if (s === 'reopened') return 'error';
  return 'info';
}

export function priorityTone(p: string): 'neutral' | 'info' | 'success' | 'warning' | 'error' {
  return p === 'P1' ? 'error' : p === 'P2' ? 'warning' : p === 'P3' ? 'info' : 'neutral';
}

export function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1048576).toFixed(1)} MB`;
}

export function minutes(m: number): string {
  if (m < 60) return `${Math.round(m)} min`;
  const h = m / 60;
  return h < 24 ? `${h.toFixed(1)} h` : `${(h / 9).toFixed(1)} business days`;
}
