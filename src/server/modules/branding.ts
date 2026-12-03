import { readFile } from 'node:fs/promises';
import { assessCompliance, deriveFamily } from '@absoluteui/theme/designer';
import type pg from 'pg';
import type { Queryable } from '../db/pool.js';
import { withTx } from '../db/pool.js';
import { audit, type AuditContext } from '../lib/audit.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import {
  BRAND_ASSET_SLOTS, BRAND_SEED_NAMES, DEFAULT_BRANDING, PRODUCT_ASSETS, type BrandingConfig, type PublicBranding,
} from '../../shared/branding.js';
import { detectContentType, type FileStore } from './files.js';

const HEX = /^#[0-9a-f]{6}$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BRAND_IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'ico'];
export const MAX_BRAND_ASSET_BYTES = 1024 * 1024;

type Errors = Record<string, string>;

function text(v: unknown, field: string, max: number, errors: Errors, fallback = ''): string {
  if (v === undefined || v === null) return fallback;
  if (typeof v !== 'string') {
    errors[field] = 'Must be text.';
    return fallback;
  }
  // Plain text only: control characters and angle brackets are rejected rather than escaped,
  // because branding strings are rendered in HTML pages, emails and printable documents.
  // eslint-disable-next-line no-control-regex -- stripping control characters is the intent
  const s = v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
  if (/[<>]/.test(s)) errors[field] = 'Angle brackets are not allowed.';
  if (s.length > max) errors[field] = `At most ${max} characters.`;
  return s.slice(0, max);
}

function httpsUrl(v: unknown, field: string, errors: Errors): string {
  const s = text(v, field, 500, errors);
  if (!s) return '';
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:') errors[field] = 'Use an https:// address.';
  } catch {
    errors[field] = 'Enter a valid URL.';
  }
  return s;
}

function pick<T extends string>(v: unknown, allowed: readonly T[], fallback: T, field: string, errors: Errors): T {
  if (v === undefined) return fallback;
  if (typeof v === 'string' && (allowed as readonly string[]).includes(v)) return v as T;
  errors[field] = `Must be one of: ${allowed.join(', ')}.`;
  return fallback;
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** Validates and normalizes untrusted branding input. Throws 400 with field errors. */
export function validateBranding(input: unknown): BrandingConfig {
  const errors: Errors = {};
  const root = obj(input);
  const d = DEFAULT_BRANDING;
  const id = obj(root.identity);
  const th = obj(root.theme);
  const seedsIn = obj(th.seeds);
  const sh = obj(root.shell);
  const em = obj(root.email);
  const doc = obj(root.documents);
  const meta = obj(root.metadata);
  const assetsIn = obj(root.assets);

  const seeds = {} as BrandingConfig['theme']['seeds'];
  for (const name of BRAND_SEED_NAMES) {
    const v = seedsIn[name] ?? d.theme.seeds[name];
    if (typeof v !== 'string' || !HEX.test(v)) errors[`theme.seeds.${name}`] = 'Use a #RRGGBB color.';
    seeds[name] = typeof v === 'string' && HEX.test(v) ? v.toUpperCase() : d.theme.seeds[name];
  }
  const assets: BrandingConfig['assets'] = {};
  for (const [k, v] of Object.entries(assetsIn)) {
    if (!(BRAND_ASSET_SLOTS as readonly string[]).includes(k)) {
      errors[`assets.${k}`] = 'Unknown asset slot.';
      continue;
    }
    if (v === null || v === '') continue;
    if (typeof v !== 'string' || !UUID.test(v)) errors[`assets.${k}`] = 'Invalid asset reference.';
    else assets[k as keyof BrandingConfig['assets']] = v;
  }
  const appName = text(id.appName, 'identity.appName', 80, errors, d.identity.appName);
  if (!appName) errors['identity.appName'] = 'An application name is required.';
  const supportEmail = text(sh.supportEmail, 'shell.supportEmail', 254, errors);
  if (supportEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(supportEmail)) errors['shell.supportEmail'] = 'Enter a valid email address.';

  const cfg: BrandingConfig = {
    schemaVersion: 1,
    identity: {
      appName,
      shortName: text(id.shortName, 'identity.shortName', 24, errors, d.identity.shortName) || appName.slice(0, 24),
      organizationName: text(id.organizationName, 'identity.organizationName', 120, errors),
      tagline: text(id.tagline, 'identity.tagline', 120, errors, d.identity.tagline),
      description: text(id.description, 'identity.description', 300, errors, d.identity.description),
      copyright: text(id.copyright, 'identity.copyright', 200, errors),
      footerText: text(id.footerText, 'identity.footerText', 300, errors),
    },
    assets,
    theme: {
      seeds,
      radius: pick(th.radius, ['sm', 'md', 'lg'] as const, d.theme.radius, 'theme.radius', errors),
      density: pick(th.density, ['compact', 'comfortable', 'spacious'] as const, d.theme.density, 'theme.density', errors),
      fontStack: pick(th.fontStack, ['noto-sans', 'system'] as const, d.theme.fontStack, 'theme.fontStack', errors),
      defaultMode: pick(th.defaultMode, ['system', 'light', 'dark'] as const, d.theme.defaultMode, 'theme.defaultMode', errors),
    },
    shell: {
      loginWelcome: text(sh.loginWelcome, 'shell.loginWelcome', 400, errors, d.shell.loginWelcome),
      showFooter: typeof sh.showFooter === 'boolean' ? sh.showFooter : d.shell.showFooter,
      supportUrl: httpsUrl(sh.supportUrl, 'shell.supportUrl', errors),
      supportEmail,
      helpText: text(sh.helpText, 'shell.helpText', 400, errors),
      showPoweredBy: typeof sh.showPoweredBy === 'boolean' ? sh.showPoweredBy : d.shell.showPoweredBy,
    },
    email: {
      senderName: text(em.senderName, 'email.senderName', 80, errors, d.email.senderName).replace(/["\r\n]/g, ''),
      header: text(em.header, 'email.header', 300, errors),
      footer: text(em.footer, 'email.footer', 500, errors, d.email.footer),
      signature: text(em.signature, 'email.signature', 200, errors, d.email.signature),
    },
    documents: {
      printHeader: text(doc.printHeader, 'documents.printHeader', 200, errors),
      printFooter: text(doc.printFooter, 'documents.printFooter', 300, errors),
    },
    metadata: {
      title: text(meta.title, 'metadata.title', 80, errors, appName) || appName,
      description: text(meta.description, 'metadata.description', 300, errors, d.metadata.description),
    },
  };
  if (Object.keys(errors).length === 0) {
    const report = assessCompliance(deriveFamily({ name: 'brand', seeds: { ...cfg.theme.seeds } }));
    if (!report.compliant) {
      errors['theme.seeds'] = 'These colors do not meet WCAG 2.2 AA contrast in every theme mode. Adjust the primary, background or surface colors.';
    }
  }
  if (Object.keys(errors).length) throw badRequest('The branding configuration is invalid.', errors);
  return cfg;
}

interface VersionRow {
  id: string;
  version: number;
  config: BrandingConfig;
  status: string;
  source: string;
  created_at: Date;
  published_at: Date | null;
}

async function nextVersion(db: Queryable): Promise<number> {
  const { rows } = await db.query<{ v: number }>('SELECT coalesce(max(version), 0) + 1 AS v FROM branding_versions');
  return rows[0]!.v;
}

async function assertAssetsExist(db: Queryable, cfg: BrandingConfig): Promise<void> {
  const ids = Object.values(cfg.assets);
  if (!ids.length) return;
  const { rows } = await db.query<{ id: string }>('SELECT id FROM brand_assets WHERE id = ANY($1::uuid[])', [ids]);
  const found = new Set(rows.map((r) => r.id));
  const missing = Object.entries(cfg.assets).filter(([, v]) => !found.has(v!)).map(([k]) => k);
  if (missing.length) throw badRequest('Some referenced brand assets do not exist.', Object.fromEntries(missing.map((m) => [`assets.${m}`, 'Upload the asset again.'])));
}

/**
 * Seeds the first published branding at startup. Precedence: an existing published version always wins
 * (never overwritten on restart or upgrade); otherwise the deployment branding file; otherwise neutral defaults.
 */
export async function ensureBranding(pool: pg.Pool, brandingFile: string | null, log: (m: string) => void): Promise<void> {
  await withTx(pool, async (db) => {
    await db.query('LOCK TABLE branding_versions IN EXCLUSIVE MODE');
    const { rows } = await db.query("SELECT 1 FROM branding_versions WHERE status = 'published'");
    if (rows.length) return;
    let cfg = DEFAULT_BRANDING;
    let source = 'default';
    if (brandingFile) {
      const raw = JSON.parse(await readFile(brandingFile, 'utf8')) as Record<string, unknown>;
      const fileCfg = { ...raw, assets: {} };
      cfg = validateBranding(fileCfg);
      source = 'deployment';
      log(`initial branding loaded from ${brandingFile}`);
    }
    await db.query(`INSERT INTO branding_versions (version, config, status, source, published_at) VALUES ($1, $2, 'published', $3, now())`, [
      await nextVersion(db), JSON.stringify(cfg), source,
    ]);
  });
}

export async function getPublished(db: Queryable): Promise<VersionRow> {
  const { rows } = await db.query<VersionRow>("SELECT * FROM branding_versions WHERE status = 'published'");
  if (!rows[0]) return { id: '', version: 0, config: DEFAULT_BRANDING, status: 'published', source: 'default', created_at: new Date(0), published_at: null };
  return rows[0];
}

export function toPublic(row: VersionRow): PublicBranding {
  const c = row.config;
  const assets: PublicBranding['assets'] = {};
  for (const [k, v] of Object.entries(c.assets)) assets[k as keyof typeof assets] = `/api/v1/branding/assets/${v}`;
  if (Object.keys(c.assets).length === 0 && c.identity.appName === DEFAULT_BRANDING.identity.appName) Object.assign(assets, PRODUCT_ASSETS);
  return { version: row.version, identity: c.identity, theme: c.theme, shell: c.shell, documents: c.documents, metadata: c.metadata, assets };
}

export async function adminView(db: Queryable) {
  const { rows } = await db.query<VersionRow>('SELECT * FROM branding_versions ORDER BY version DESC LIMIT 20');
  return {
    published: rows.find((r) => r.status === 'published') ?? null,
    draft: rows.find((r) => r.status === 'draft') ?? null,
    history: rows.map((r) => ({ id: r.id, version: r.version, status: r.status, source: r.source, createdAt: r.created_at, publishedAt: r.published_at })),
  };
}

export async function saveDraft(db: Queryable, ctx: AuditContext, input: unknown): Promise<BrandingConfig> {
  const cfg = validateBranding(input);
  await assertAssetsExist(db, cfg);
  await db.query('LOCK TABLE branding_versions IN EXCLUSIVE MODE');
  const { rowCount } = await db.query(`UPDATE branding_versions SET config = $1, created_by = $2, created_at = now() WHERE status = 'draft'`, [JSON.stringify(cfg), ctx.actorId]);
  if (!rowCount) {
    await db.query(`INSERT INTO branding_versions (version, config, status, source, created_by) VALUES ($1, $2, 'draft', 'admin', $3)`, [await nextVersion(db), JSON.stringify(cfg), ctx.actorId]);
  }
  await audit(db, ctx, 'branding.save_draft', 'branding', null, undefined, cfg);
  return cfg;
}

async function publishConfig(db: Queryable, ctx: AuditContext, cfg: BrandingConfig, source: string, action: string): Promise<number> {
  await db.query('LOCK TABLE branding_versions IN EXCLUSIVE MODE');
  const before = await getPublished(db);
  await db.query(`UPDATE branding_versions SET status = 'archived' WHERE status = 'published'`);
  const v = await nextVersion(db);
  await db.query(`INSERT INTO branding_versions (version, config, status, source, created_by, published_at) VALUES ($1, $2, 'published', $3, $4, now())`, [v, JSON.stringify(cfg), source, ctx.actorId]);
  await audit(db, ctx, action, 'branding', String(v), { version: before.version }, { version: v, source });
  return v;
}

export async function publishDraft(db: Queryable, ctx: AuditContext): Promise<number> {
  await db.query('LOCK TABLE branding_versions IN EXCLUSIVE MODE');
  const { rows } = await db.query<VersionRow>(`SELECT * FROM branding_versions WHERE status = 'draft'`);
  const draft = rows[0];
  if (!draft) throw conflict('There is no draft to publish.', 'no_draft');
  const cfg = validateBranding(draft.config);
  await assertAssetsExist(db, cfg);
  await db.query(`DELETE FROM branding_versions WHERE id = $1`, [draft.id]);
  return publishConfig(db, ctx, cfg, 'admin', 'branding.publish');
}

export async function rollback(db: Queryable, ctx: AuditContext): Promise<number> {
  await db.query('LOCK TABLE branding_versions IN EXCLUSIVE MODE');
  const { rows } = await db.query<VersionRow>(`SELECT * FROM branding_versions WHERE status = 'archived' ORDER BY version DESC LIMIT 1`);
  if (!rows[0]) throw conflict('There is no previous published version to roll back to.', 'no_previous_version');
  return publishConfig(db, ctx, rows[0].config, 'rollback', 'branding.rollback');
}

export async function resetToDefaults(db: Queryable, ctx: AuditContext): Promise<number> {
  return publishConfig(db, ctx, DEFAULT_BRANDING, 'reset', 'branding.reset');
}

export async function storeBrandAsset(db: Queryable, store: FileStore, ctx: AuditContext, buf: Buffer, fileName: string): Promise<{ id: string; contentType: string }> {
  if (buf.length > MAX_BRAND_ASSET_BYTES) throw badRequest('Brand images must be 1 MiB or smaller.');
  // SVG is rejected outright (scriptable); only raster formats are accepted.
  const contentType = detectContentType(buf, fileName, BRAND_IMAGE_EXTENSIONS);
  const saved = await store.save(buf);
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO brand_assets (storage_key, content_type, size_bytes, sha256, uploaded_by) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [saved.key, contentType, buf.length, saved.sha256, ctx.actorId],
  );
  await audit(db, ctx, 'branding.asset_upload', 'brand_asset', rows[0]!.id, undefined, { contentType, size: buf.length });
  return { id: rows[0]!.id, contentType };
}

export async function getBrandAsset(db: Queryable, id: string): Promise<{ storage_key: string; content_type: string; sha256: string }> {
  if (!UUID.test(id)) throw notFound('Asset');
  const { rows } = await db.query<{ storage_key: string; content_type: string; sha256: string }>('SELECT storage_key, content_type, sha256 FROM brand_assets WHERE id = $1', [id]);
  if (!rows[0]) throw notFound('Asset');
  return rows[0];
}

export interface BrandingExport {
  format: 'absolute-desk-branding';
  schemaVersion: 1;
  exportedAt: string;
  config: BrandingConfig;
  assets: Record<string, { contentType: string; fileName: string; dataBase64: string }>;
}

export async function exportBranding(db: Queryable, store: FileStore): Promise<BrandingExport> {
  const pub = await getPublished(db);
  const assets: BrandingExport['assets'] = {};
  for (const [slot, id] of Object.entries(pub.config.assets)) {
    const a = await getBrandAsset(db, id!);
    const ext = a.content_type.split('/')[1]?.replace('x-icon', 'ico').replace('jpeg', 'jpg') ?? 'bin';
    assets[slot] = { contentType: a.content_type, fileName: `${slot}.${ext}`, dataBase64: (await readFile(store.pathOf(a.storage_key))).toString('base64') };
  }
  return { format: 'absolute-desk-branding', schemaVersion: 1, exportedAt: new Date().toISOString(), config: pub.config, assets };
}

/** Imports a branding package atomically into the draft. Assets are revalidated as untrusted uploads. */
export async function importBranding(db: Queryable, store: FileStore, ctx: AuditContext, input: unknown): Promise<BrandingConfig> {
  const pkg = obj(input);
  if (pkg.format !== 'absolute-desk-branding' || pkg.schemaVersion !== 1) throw badRequest('This file is not an Absolute Desk branding export.');
  const cfgIn = obj(pkg.config);
  const assetsIn = obj(pkg.assets);
  const newAssets: Record<string, string> = {};
  for (const [slot, raw] of Object.entries(assetsIn)) {
    if (!(BRAND_ASSET_SLOTS as readonly string[]).includes(slot)) throw badRequest(`Unknown asset slot ${slot}.`);
    const a = obj(raw);
    if (typeof a.dataBase64 !== 'string' || typeof a.fileName !== 'string') throw badRequest(`Asset ${slot} is malformed.`);
    const buf = Buffer.from(a.dataBase64, 'base64');
    const stored = await storeBrandAsset(db, store, ctx, buf, a.fileName);
    newAssets[slot] = stored.id;
  }
  const cfg = await saveDraft(db, ctx, { ...cfgIn, assets: newAssets });
  await audit(db, ctx, 'branding.import', 'branding', null, undefined, { assets: Object.keys(newAssets) });
  return cfg;
}
