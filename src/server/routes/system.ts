import { createReadStream } from 'node:fs';
import { Type } from '@sinclair/typebox';
import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../app.js';
import { getBrandAsset, getPublished, toPublic } from '../modules/branding.js';

export async function registerSystemRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const { pool } = ctx;

  // Liveness: the process is serving. Discloses nothing.
  app.get('/health/live', { config: { public: true }, schema: { hide: true } }, async () => ({ status: 'ok' }));

  // Readiness: database reachable and schema migrated.
  app.get('/health/ready', { config: { public: true }, schema: { hide: true } }, async (_req, reply) => {
    try {
      await pool.query('SELECT 1 FROM schema_migrations LIMIT 1');
      return { status: 'ready' };
    } catch {
      return reply.code(503).send({ status: 'unavailable' });
    }
  });

  app.get('/api/v1/branding', { config: { public: true }, schema: { tags: ['branding'], summary: 'Published public branding (no authentication required)' } }, async (req, reply) => {
    const pub = toPublic(await getPublished(pool));
    const etag = `"brand-${pub.version}"`;
    reply.header('etag', etag).header('cache-control', 'no-cache');
    if (req.headers['if-none-match'] === etag) return reply.code(304).send();
    return pub;
  });

  app.get('/api/v1/branding/assets/:id', { config: { public: true }, schema: { tags: ['branding'], params: Type.Object({ id: Type.String({ format: 'uuid' }) }) } }, async (req, reply) => {
    const a = await getBrandAsset(pool, (req.params as { id: string }).id);
    reply
      .header('content-type', a.content_type)
      .header('x-content-type-options', 'nosniff')
      .header('content-security-policy', "default-src 'none'; sandbox")
      .header('cache-control', 'public, max-age=300')
      .header('etag', `"${a.sha256.slice(0, 32)}"`);
    return reply.send(createReadStream(ctx.brandFiles.pathOf(a.storage_key)));
  });
}
