import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Queryable } from '../db/pool.js';
import { badRequest } from '../lib/errors.js';

const MAGIC: Array<{ type: string; ext: string[]; test: (b: Buffer) => boolean }> = [
  { type: 'image/png', ext: ['png'], test: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { type: 'image/jpeg', ext: ['jpg', 'jpeg'], test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { type: 'image/gif', ext: ['gif'], test: (b) => ['GIF87a', 'GIF89a'].includes(b.subarray(0, 6).toString('latin1')) },
  { type: 'image/webp', ext: ['webp'], test: (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP' },
  { type: 'image/x-icon', ext: ['ico'], test: (b) => b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0 },
  { type: 'application/pdf', ext: ['pdf'], test: (b) => b.subarray(0, 5).toString('latin1') === '%PDF-' },
  {
    type: 'application/vnd.openxmlformats-officedocument',
    ext: ['docx', 'xlsx', 'pptx'],
    test: (b) => b.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04])) && b.subarray(0, 4096).includes('[Content_Types].xml'),
  },
];

const OFFICE_TYPES: Record<string, string> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

const TEXT_TYPES: Record<string, string> = { txt: 'text/plain', log: 'text/plain', csv: 'text/csv' };

export const INLINE_SAFE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/x-icon']);

/** Strips directories, control and reserved characters; keeps a readable, bounded name. */
export function safeFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  const cleaned = base
    .normalize('NFC')
    // eslint-disable-next-line no-control-regex -- stripping control characters is the intent
    .replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '_')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 180);
  return cleaned || 'file';
}

export function extensionOf(name: string): string {
  const m = /\.([a-z0-9]{1,8})$/i.exec(name);
  return m ? m[1]!.toLowerCase() : '';
}

/**
 * Validates actual content against the extension. Returns the trusted content type.
 * Executables, scripts, HTML and SVG are never accepted: they are not in any allow-list here.
 */
export function detectContentType(buf: Buffer, fileName: string, allowedExtensions: readonly string[]): string {
  const ext = extensionOf(fileName);
  if (!ext || !allowedExtensions.includes(ext)) throw badRequest(`Files of type .${ext || '?'} are not allowed.`);
  if (TEXT_TYPES[ext]) {
    if (buf.includes(0)) throw badRequest(`${fileName} is not a plain text file.`);
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(buf);
    } catch {
      throw badRequest(`${fileName} is not valid UTF-8 text.`);
    }
    return TEXT_TYPES[ext]!;
  }
  const match = MAGIC.find((m) => m.ext.includes(ext));
  if (!match || !match.test(buf)) throw badRequest(`The content of ${fileName} does not match its file type.`);
  return OFFICE_TYPES[ext] ?? match.type;
}

export class FileStore {
  constructor(private readonly root: string) {}

  private resolve(key: string): string {
    const full = path.resolve(this.root, key);
    if (!full.startsWith(path.resolve(this.root) + path.sep)) throw new Error('Invalid storage key');
    return full;
  }

  async save(buf: Buffer): Promise<{ key: string; sha256: string }> {
    const now = new Date();
    const key = `${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, '0')}/${randomUUID()}`;
    const full = this.resolve(key);
    await mkdir(path.dirname(full), { recursive: true, mode: 0o750 });
    await writeFile(full, buf, { flag: 'wx', mode: 0o640 });
    return { key, sha256: createHash('sha256').update(buf).digest('hex') };
  }

  pathOf(key: string): string {
    return this.resolve(key);
  }

  async remove(key: string): Promise<void> {
    await rm(this.resolve(key), { force: true });
  }

  /** Lists stored keys older than the given age (for orphan cleanup). */
  async listOlderThan(ms: number): Promise<string[]> {
    const out: string[] = [];
    const cutoff = Date.now() - ms;
    const walk = async (dir: string, prefix: string) => {
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        const rel = prefix ? `${prefix}/${e.name}` : e.name;
        if (e.isDirectory()) await walk(path.join(dir, e.name), rel);
        else if (e.isFile() && (await stat(path.join(dir, e.name))).mtimeMs < cutoff) out.push(rel);
      }
    };
    await walk(this.root, '');
    return out;
  }
}

/** Deletes stored files with no database record (e.g. failed transactions). Returns the count removed. */
export async function cleanupOrphanFiles(db: Queryable, store: FileStore, brandStore: FileStore): Promise<number> {
  let removed = 0;
  for (const [s, table] of [[store, 'ticket_attachments'], [brandStore, 'brand_assets']] as const) {
    const keys = await s.listOlderThan(24 * 3600_000);
    for (let i = 0; i < keys.length; i += 500) {
      const chunk = keys.slice(i, i + 500);
      const { rows } = await db.query<{ storage_key: string }>(`SELECT storage_key FROM ${table} WHERE storage_key = ANY($1::text[])`, [chunk]);
      const known = new Set(rows.map((r) => r.storage_key));
      for (const k of chunk) {
        if (!known.has(k)) {
          await s.remove(k);
          removed++;
        }
      }
    }
  }
  return removed;
}

/** RFC 6266 Content-Disposition with an ASCII fallback and UTF-8 filename*. */
export function contentDisposition(kind: 'attachment' | 'inline', fileName: string): string {
  const ascii = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}
