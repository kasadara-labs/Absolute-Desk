import nodemailer from 'nodemailer';
import type pg from 'pg';
import type { AppConfig } from '../config.js';
import { getPublished } from './branding.js';

export interface MailSender {
  send(msg: { to: string; subject: string; text: string; html: string; fromName: string }): Promise<void>;
}

export function createSmtpSender(cfg: AppConfig['email']): MailSender {
  const transport = nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    requireTLS: cfg.requireTls,
    auth: cfg.user ? { user: cfg.user, pass: cfg.password } : undefined,
    connectionTimeout: 15_000,
    greetingTimeout: 10_000,
    socketTimeout: 30_000,
  });
  const fromAddress = cfg.from;
  return {
    async send(msg) {
      await transport.sendMail({ from: { name: msg.fromName, address: fromAddress }, to: msg.to, subject: msg.subject, text: msg.text, html: msg.html });
    },
  };
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export function renderTemplate(tpl: string, payload: Record<string, unknown>, html: boolean): string {
  return tpl.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_, k: string) => {
    const v = payload[k];
    const s = v === undefined || v === null ? '' : String(v).replace(/[\r\n]+/g, ' ').slice(0, 300);
    return html ? escapeHtml(s) : s;
  });
}

interface OutboxRow {
  id: string;
  user_id: string;
  template_code: string;
  payload: Record<string, string>;
  attempts: number;
}

const MAX_ATTEMPTS = 8;

/**
 * Delivers pending email intents. At-least-once: a crash after the SMTP server accepts a message but
 * before the row is marked sent causes one duplicate on retry. Leases (locked_until) make concurrent
 * workers safe; FOR UPDATE SKIP LOCKED prevents double claiming.
 */
export async function dispatchOutbox(pool: pg.Pool, cfg: AppConfig, sender: MailSender | null, now = new Date(), batch = 20): Promise<{ sent: number; failed: number; skipped: number }> {
  const result = { sent: 0, failed: 0, skipped: 0 };
  const { rows } = await pool.query<OutboxRow>(
    `UPDATE notification_outbox SET status = 'sending', attempts = attempts + 1, locked_until = $1::timestamptz + interval '5 minutes'
     WHERE id IN (
       SELECT id FROM notification_outbox
       WHERE (status = 'pending' AND next_attempt_at <= $1) OR (status = 'sending' AND locked_until < $1)
       ORDER BY next_attempt_at LIMIT $2 FOR UPDATE SKIP LOCKED)
     RETURNING id, user_id, template_code, payload, attempts`,
    [now, batch],
  );
  if (!rows.length) return result;
  const brand = (await getPublished(pool)).config;
  for (const r of rows) {
    if (!cfg.email.enabled || !sender) {
      await pool.query(`UPDATE notification_outbox SET status = 'skipped', last_error = 'Email delivery is disabled', locked_until = NULL WHERE id = $1`, [r.id]);
      result.skipped++;
      continue;
    }
    const { rows: u } = await pool.query<{ email: string | null; is_active: boolean; display_name: string }>('SELECT email, is_active, display_name FROM users WHERE id = $1', [r.user_id]);
    const { rows: t } = await pool.query<{ subject: string; body: string }>('SELECT subject, body FROM notification_templates WHERE code = $1', [r.template_code]);
    const user = u[0];
    const tpl = t[0];
    if (!user?.email || !user.is_active || !tpl) {
      await pool.query(`UPDATE notification_outbox SET status = 'skipped', last_error = 'Recipient unavailable', locked_until = NULL WHERE id = $1`, [r.id]);
      result.skipped++;
      continue;
    }
    const link = new URL(r.payload.link ?? '/', cfg.publicBaseUrl).toString();
    const payload = { ...r.payload, recipientName: user.display_name, appName: brand.identity.appName };
    const subject = renderTemplate(tpl.subject, payload, false);
    const bodyText = renderTemplate(tpl.body, payload, false);
    const text = [brand.email.header, `Hello ${user.display_name},`, '', bodyText, '', `Open: ${link}`, '', brand.email.signature, brand.email.footer].filter((l) => l !== undefined).join('\n').trim();
    const html = `<!doctype html><html><body style="font-family:Arial,sans-serif;color:#0f172a">
      ${brand.email.header ? `<p style="font-weight:bold">${escapeHtml(brand.email.header)}</p>` : ''}
      <p>Hello ${escapeHtml(user.display_name)},</p><p>${renderTemplate(tpl.body, payload, true)}</p>
      <p><a href="${escapeHtml(link)}">Open in ${escapeHtml(brand.identity.appName)}</a></p>
      <p>${escapeHtml(brand.email.signature)}</p><p style="color:#64748b;font-size:12px">${escapeHtml(brand.email.footer)}</p></body></html>`;
    try {
      await sender.send({ to: user.email, subject, text, html, fromName: brand.email.senderName || brand.identity.appName });
      await pool.query(`UPDATE notification_outbox SET status = 'sent', sent_at = now(), locked_until = NULL, last_error = NULL WHERE id = $1`, [r.id]);
      result.sent++;
    } catch (err) {
      const msg = (err as Error).message.slice(0, 300);
      const terminal = r.attempts >= MAX_ATTEMPTS;
      await pool.query(
        `UPDATE notification_outbox SET status = $2, last_error = $3, locked_until = NULL,
           next_attempt_at = now() + make_interval(mins => $4) WHERE id = $1`,
        [r.id, terminal ? 'failed' : 'pending', msg, Math.min(2 ** r.attempts, 240)],
      );
      result.failed++;
    }
  }
  return result;
}
