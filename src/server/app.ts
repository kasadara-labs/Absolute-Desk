import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import type pg from 'pg';
import type { Logger } from 'pino';
import type { AppConfig } from './config.js';
import { OidcService } from './auth/oidc.js';
import { loadSession } from './auth/sessions.js';
import { type Actor, isAdmin, loadActor } from './lib/actor.js';
import type { AuditContext } from './lib/audit.js';
import { AppError } from './lib/errors.js';
import { FileStore } from './modules/files.js';
import { registerAdminRoutes } from './routes/admin.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerCatalogRoutes } from './routes/catalog.js';
import { registerKnowledgeRoutes } from './routes/knowledge.js';
import { registerReportRoutes } from './routes/reports.js';
import { registerSystemRoutes } from './routes/system.js';
import { registerTicketRoutes } from './routes/tickets.js';

declare module 'fastify' {
  interface FastifyRequest {
    actor: Actor | null;
    csrfToken: string | null;
    sessionToken: string | null;
  }
  interface FastifyContextConfig {
    public?: boolean;
  }
}

export interface AppDeps {
  config: AppConfig;
  pool: pg.Pool;
  log: Logger;
  oidc?: OidcService;
  now?: () => Date;
  webRoot?: string | null;
}

export interface AppContext {
  config: AppConfig;
  pool: pg.Pool;
  oidc: OidcService;
  files: FileStore;
  brandFiles: FileStore;
  now: () => Date;
}

export function requireActor(req: FastifyRequest): Actor {
  if (!req.actor) throw new AppError(401, 'unauthenticated', 'Sign in to continue.');
  return req.actor;
}

export function auditCtx(req: FastifyRequest): AuditContext {
  return { actorId: req.actor?.id ?? null, ip: req.ip ?? null, correlationId: String(req.id) };
}

const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { config, pool } = deps;
  const app: FastifyInstance = Fastify({
    loggerInstance: deps.log,
    trustProxy: config.trustedProxies.length ? config.trustedProxies : false,
    bodyLimit: config.bodyLimitBytes,
    requestTimeout: 60_000,
    connectionTimeout: 65_000,
    genReqId: (req) => {
      const h = req.headers['x-request-id'];
      return typeof h === 'string' && /^[A-Za-z0-9._-]{8,80}$/.test(h) && config.trustedProxies.length ? h : randomUUID();
    },
    ajv: { customOptions: { removeAdditional: true, coerceTypes: 'array', useDefaults: true, allErrors: false } },
  }) as unknown as FastifyInstance;

  const ctx: AppContext = {
    config,
    pool,
    oidc: deps.oidc ?? new OidcService(config),
    files: new FileStore(path.join(config.dataDir, 'attachments')),
    brandFiles: new FileStore(path.join(config.dataDir, 'brand')),
    now: deps.now ?? (() => new Date()),
  };

  app.decorateRequest('actor', null);
  app.decorateRequest('csrfToken', null);
  app.decorateRequest('sessionToken', null);

  await app.register(helmet, {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        fontSrc: ["'self'"],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'none'"],
        frameAncestors: ["'none'"],
        formAction: ["'self'"],
        requireTrustedTypesFor: ["'script'"],
        trustedTypes: ['absoluteui'],
        upgradeInsecureRequests: config.publicBaseUrl.protocol === 'https:' ? [] : null,
      },
    },
    strictTransportSecurity: config.publicBaseUrl.protocol === 'https:' ? { maxAge: 31_536_000, includeSubDomains: true } : false,
    referrerPolicy: { policy: 'same-origin' },
    crossOriginEmbedderPolicy: false,
  });
  await app.register(cookie);
  await app.register(rateLimit, { max: config.rateLimitPerMinute, timeWindow: '1 minute', keyGenerator: (req) => req.ip });
  await app.register(multipart, { limits: { fileSize: 26 * 1024 * 1024, files: 10, fields: 10, fieldSize: 4096, parts: 20 } });

  if (config.apiDocs !== 'off') {
    await app.register(swagger, {
      openapi: {
        info: { title: 'Absolute Desk API', version: '1.0.0', description: 'REST API. All endpoints require an authenticated session cookie; state-changing requests require the X-CSRF-Token header.' },
        components: { securitySchemes: { session: { type: 'apiKey', in: 'cookie', name: config.session.cookieName } } },
        security: [{ session: [] }],
      },
    });
    await app.register(swaggerUi, {
      routePrefix: '/api/docs',
      staticCSP: true,
      uiConfig: { docExpansion: 'none' },
      uiHooks: {
        onRequest: async (req, reply) => {
          if (config.apiDocs === 'admin') {
            await authenticate(req, reply);
            if (!req.actor || !isAdmin(req.actor)) {
              reply.code(404).send({ type: 'about:blank', title: 'Not found', status: 404 });
            }
          }
        },
      },
    });
  }

  async function authenticate(req: FastifyRequest, _reply: FastifyReply): Promise<void> {
    const token = req.cookies[config.session.cookieName];
    if (!token) return;
    const session = await loadSession(pool, token, config.session.idleMinutes);
    if (!session) return;
    const actor = await loadActor(pool, session.user_id);
    if (!actor) return;
    req.actor = actor;
    req.csrfToken = session.csrf_token;
    req.sessionToken = token;
  }

  app.addHook('onRequest', async (req, reply) => {
    reply.header('x-correlation-id', String(req.id));
    if (!req.url.startsWith('/api/') && !req.url.startsWith('/auth/')) return;
    reply.header('cache-control', 'no-store');
    await authenticate(req, reply);
    if (UNSAFE.has(req.method) && req.url.startsWith('/api/')) {
      // Same-origin enforcement plus synchronizer token: cookies alone never authorize a state change.
      const origin = req.headers.origin;
      if (origin && origin !== config.publicBaseUrl.origin) throw new AppError(403, 'bad_origin', 'Cross-origin requests are not allowed.');
      if (req.actor) {
        const header = req.headers['x-csrf-token'];
        if (typeof header !== 'string' || header !== req.csrfToken) throw new AppError(403, 'csrf_failed', 'Your session token is missing or stale. Reload the page and try again.');
      }
    }
  });

  app.addHook('preHandler', async (req) => {
    if (!req.url.startsWith('/api/v1/')) return;
    if (req.routeOptions.config?.public) return;
    requireActor(req);
  });

  app.setErrorHandler((err: Error & { statusCode?: number; validation?: Array<{ instancePath?: string; message?: string; params?: Record<string, unknown> }>; code?: string }, req, reply) => {
    const correlationId = String(req.id);
    if (err instanceof AppError) {
      return reply.code(err.status).type('application/problem+json').send({
        type: `urn:absolute-desk:problem:${err.code}`, title: err.message, status: err.status, code: err.code, errors: err.errors, correlationId,
      });
    }
    if (err.validation) {
      const errors: Record<string, string> = {};
      for (const v of err.validation) {
        const field = (v.instancePath || '').replace(/^\//, '').replace(/\//g, '.') || String(v.params?.missingProperty ?? 'request');
        errors[field] = v.message ?? 'Invalid value.';
      }
      return reply.code(400).type('application/problem+json').send({ type: 'urn:absolute-desk:problem:invalid_request', title: 'The request is invalid.', status: 400, code: 'invalid_request', errors, correlationId });
    }
    const status = err.statusCode && err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode : 500;
    if (status === 500) req.log.error({ err: { message: err.message, stack: err.stack, code: err.code } }, 'unhandled error');
    const title = status === 500 ? 'Something went wrong. Try again, and contact support if it continues.' : status === 413 ? 'The upload is too large.' : status === 429 ? 'Too many requests. Wait a moment and try again.' : 'The request could not be processed.';
    return reply.code(status).type('application/problem+json').send({ type: 'about:blank', title, status, correlationId });
  });

  await registerSystemRoutes(app, ctx);
  await registerAuthRoutes(app, ctx);
  await registerTicketRoutes(app, ctx);
  await registerCatalogRoutes(app, ctx);
  await registerKnowledgeRoutes(app, ctx);
  await registerReportRoutes(app, ctx);
  await registerAdminRoutes(app, ctx);

  const webRoot = deps.webRoot === undefined ? path.resolve(process.cwd(), 'build/web') : deps.webRoot;
  const indexPath = webRoot ? path.join(webRoot, 'index.html') : null;
  if (webRoot && indexPath && existsSync(indexPath)) {
    const indexHtml = readFileSync(indexPath, 'utf8');
    await app.register(fastifyStatic, { root: webRoot, prefix: '/', index: false, wildcard: false, maxAge: '1h', immutable: false });
    const sendIndex = (_req: FastifyRequest, reply: FastifyReply) => reply.header('cache-control', 'no-cache').type('text/html; charset=utf-8').send(indexHtml);
    app.get('/', sendIndex);
    app.setNotFoundHandler((req, reply) => {
      if (req.method === 'GET' && !req.url.startsWith('/api/') && !req.url.startsWith('/auth/') && !path.extname(req.url.split('?')[0] ?? '')) return sendIndex(req, reply);
      return reply.code(404).type('application/problem+json').send({ type: 'about:blank', title: 'Not found', status: 404 });
    });
  } else {
    app.setNotFoundHandler((_req, reply) => reply.code(404).type('application/problem+json').send({ type: 'about:blank', title: 'Not found', status: 404 }));
  }
  return app;
}
