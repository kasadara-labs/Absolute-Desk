import { Type } from '@sinclair/typebox';
import type { FastifyInstance } from 'fastify';
import { type AppContext, auditCtx, requireActor } from '../app.js';
import { withTx } from '../db/pool.js';
import { isStaff } from '../lib/actor.js';
import { audit } from '../lib/audit.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { getSetting } from '../lib/settings.js';
import { detectContentType, safeFileName } from '../modules/files.js';

const Uuid = Type.String({ format: 'uuid' });
const Status = Type.Union([Type.Literal('draft'), Type.Literal('published'), Type.Literal('archived')]);
const ArticleBody = Type.Object({
  title: Type.String({ minLength: 3, maxLength: 200 }), body: Type.String({ maxLength: 100000 }),
  categoryId: Type.Optional(Type.Union([Uuid, Type.Null()])), status: Status, version: Type.Optional(Type.Integer({ minimum: 1 })),
}, { additionalProperties: false });

export async function registerKnowledgeRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const { pool } = ctx;

  app.get('/api/v1/kb/articles', { schema: { tags: ['knowledge'], querystring: Type.Object({ q: Type.Optional(Type.String({ maxLength: 200 })), categoryId: Type.Optional(Uuid), status: Type.Optional(Status), page: Type.Optional(Type.Integer({ minimum: 1 })), pageSize: Type.Optional(Type.Integer({ minimum: 1, maximum: 50 })) }) } }, async (req) => {
    const actor = requireActor(req);
    const { q, categoryId, status, page = 1, pageSize = 20 } = req.query as { q?: string; categoryId?: string; status?: string; page?: number; pageSize?: number };
    const staff = isStaff(actor);
    const effectiveStatus = staff ? (status ?? null) : 'published';
    const { rows } = await pool.query(
      `SELECT a.id, a.title, a.status, a.updated_at, a.published_at, c.name AS category_name, u.display_name AS author_name,
              left(a.body, 240) AS excerpt, count(*) OVER () AS total,
              CASE WHEN $1::text IS NULL THEN 0 ELSE ts_rank(a.search, websearch_to_tsquery('english', $1)) END AS rank
       FROM knowledge_articles a LEFT JOIN ticket_categories c ON c.id = a.category_id JOIN users u ON u.id = a.author_id
       WHERE ($1::text IS NULL OR a.search @@ websearch_to_tsquery('english', $1) OR a.title ILIKE '%' || $1 || '%')
         AND ($2::uuid IS NULL OR a.category_id = $2) AND ($3::text IS NULL OR a.status = $3)
       ORDER BY rank DESC, a.updated_at DESC LIMIT $4 OFFSET $5`,
      [q?.trim() || null, categoryId ?? null, effectiveStatus, pageSize, (page - 1) * pageSize],
    );
    return { items: rows.map((r) => ({ id: r.id, title: r.title, status: r.status, updatedAt: r.updated_at, publishedAt: r.published_at, categoryName: r.category_name, authorName: r.author_name, excerpt: r.excerpt })), total: Number(rows[0]?.total ?? 0), page, pageSize };
  });

  app.get('/api/v1/kb/articles/:id', { schema: { tags: ['knowledge'], params: Type.Object({ id: Uuid }) } }, async (req) => {
    const actor = requireActor(req);
    const { rows } = await pool.query(
      `SELECT a.*, c.name AS category_name, u.display_name AS author_name, e.display_name AS editor_name
       FROM knowledge_articles a LEFT JOIN ticket_categories c ON c.id = a.category_id JOIN users u ON u.id = a.author_id JOIN users e ON e.id = a.updated_by WHERE a.id = $1`,
      [(req.params as { id: string }).id],
    );
    const a = rows[0];
    if (!a || (a.status !== 'published' && !isStaff(actor))) throw notFound('Article');
    const { rows: related } = await pool.query(
      `SELECT id, title FROM knowledge_articles WHERE status = 'published' AND id <> $1 AND (category_id = $2 OR ($2::uuid IS NULL AND false))
       ORDER BY published_at DESC LIMIT 5`,
      [a.id, a.category_id],
    );
    const { rows: files } = await pool.query('SELECT id, file_name, content_type, size_bytes FROM ticket_attachments WHERE article_id = $1 ORDER BY created_at', [a.id]);
    return {
      id: a.id, title: a.title, body: a.body, status: a.status, categoryId: a.category_id, categoryName: a.category_name, authorName: a.author_name,
      updatedByName: a.editor_name, version: a.version, createdAt: a.created_at, updatedAt: a.updated_at, publishedAt: a.published_at,
      related, attachments: files.map((f) => ({ id: f.id, fileName: f.file_name, contentType: f.content_type, size: Number(f.size_bytes) })), canEdit: isStaff(actor),
    };
  });

  app.post('/api/v1/kb/articles', { schema: { tags: ['knowledge'], body: ArticleBody } }, async (req, reply) => {
    const actor = requireActor(req);
    if (!isStaff(actor)) throw forbidden();
    const b = req.body as { title: string; body: string; categoryId?: string | null; status: string };
    const id = await withTx(pool, async (db) => {
      const { rows } = await db.query<{ id: string }>(
        `INSERT INTO knowledge_articles (title, body, category_id, status, author_id, updated_by, published_at) VALUES ($1, $2, $3, $4, $5, $5, CASE WHEN $4 = 'published' THEN now() END) RETURNING id`,
        [b.title.trim(), b.body, b.categoryId ?? null, b.status, actor.id],
      );
      await db.query('INSERT INTO knowledge_article_revisions (article_id, version, title, body, status, edited_by) VALUES ($1, 1, $2, $3, $4, $5)', [rows[0]!.id, b.title.trim(), b.body, b.status, actor.id]);
      await audit(db, auditCtx(req), 'kb.create', 'knowledge_article', rows[0]!.id, undefined, { title: b.title, status: b.status });
      return rows[0]!.id;
    });
    return reply.code(201).send({ id });
  });

  app.put('/api/v1/kb/articles/:id', { schema: { tags: ['knowledge'], params: Type.Object({ id: Uuid }), body: ArticleBody } }, async (req) => {
    const actor = requireActor(req);
    if (!isStaff(actor)) throw forbidden();
    const b = req.body as { title: string; body: string; categoryId?: string | null; status: string; version?: number };
    await withTx(pool, async (db) => {
      const { rows } = await db.query<{ version: number; status: string; title: string }>('SELECT version, status, title FROM knowledge_articles WHERE id = $1 FOR UPDATE', [(req.params as { id: string }).id]);
      const cur = rows[0];
      if (!cur) throw notFound('Article');
      if (b.version !== undefined && b.version !== cur.version) throw conflict('This article was changed by someone else. Reload it and try again.', 'version_conflict');
      const v = cur.version + 1;
      await db.query(
        `UPDATE knowledge_articles SET title = $2, body = $3, category_id = $4, status = $5, updated_by = $6, version = $7, updated_at = now(),
           published_at = CASE WHEN $5 = 'published' AND published_at IS NULL THEN now() ELSE published_at END WHERE id = $1`,
        [(req.params as { id: string }).id, b.title.trim(), b.body, b.categoryId ?? null, b.status, actor.id, v],
      );
      await db.query('INSERT INTO knowledge_article_revisions (article_id, version, title, body, status, edited_by) VALUES ($1, $2, $3, $4, $5, $6)', [(req.params as { id: string }).id, v, b.title.trim(), b.body, b.status, actor.id]);
      await audit(db, auditCtx(req), 'kb.update', 'knowledge_article', (req.params as { id: string }).id, { status: cur.status, title: cur.title }, { status: b.status, title: b.title, version: v });
    });
    return { ok: true };
  });

  app.get('/api/v1/kb/articles/:id/revisions', { schema: { tags: ['knowledge'], params: Type.Object({ id: Uuid }) } }, async (req) => {
    if (!isStaff(requireActor(req))) throw forbidden();
    const { rows } = await pool.query(
      `SELECT r.version, r.title, r.status, r.created_at, u.display_name AS editor FROM knowledge_article_revisions r JOIN users u ON u.id = r.edited_by WHERE r.article_id = $1 ORDER BY r.version DESC`,
      [(req.params as { id: string }).id],
    );
    return { items: rows.map((r) => ({ version: r.version, title: r.title, status: r.status, createdAt: r.created_at, editor: r.editor })) };
  });

  app.post('/api/v1/kb/articles/:id/attachments', { schema: { tags: ['knowledge'], params: Type.Object({ id: Uuid }), consumes: ['multipart/form-data'] } }, async (req, reply) => {
    const actor = requireActor(req);
    if (!isStaff(actor)) throw forbidden();
    const id = (req.params as { id: string }).id;
    const { rows } = await pool.query('SELECT 1 FROM knowledge_articles WHERE id = $1', [id]);
    if (!rows.length) throw notFound('Article');
    const settings = await getSetting(pool, 'attachments');
    const ids: string[] = [];
    for await (const part of req.parts({ limits: { fileSize: settings.maxFileBytes, files: settings.maxFilesPerSubmission } })) {
      if (part.type !== 'file') continue;
      const buf = await part.toBuffer();
      if (part.file.truncated) throw badRequest('The file is too large.');
      const name = safeFileName(part.filename);
      const type = detectContentType(buf, name, settings.allowedExtensions);
      const saved = await ctx.files.save(buf);
      const { rows: r } = await pool.query<{ id: string }>(
        `INSERT INTO ticket_attachments (article_id, uploaded_by, storage_key, file_name, content_type, size_bytes, sha256) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [id, actor.id, saved.key, name, type, buf.length, saved.sha256],
      );
      ids.push(r[0]!.id);
    }
    await audit(pool, auditCtx(req), 'kb.attachment_upload', 'knowledge_article', id, undefined, { count: ids.length });
    return reply.code(201).send({ ids });
  });
}
