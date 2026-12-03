// Test-only OpenID Connect provider emulating the Microsoft Entra ID v2.0 endpoints used by the app.
// It is never part of the production build or image.
import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';
import { exportJWK, generateKeyPair, SignJWT, type JWK } from 'jose';

export interface MockUser {
  oid: string;
  name: string;
  email: string;
  tid?: string;
  acct?: number;
}

export interface MockOidcOptions {
  port?: number;
  host?: string;
  /** Externally reachable base URL when it differs from the bind address (containers). */
  publicUrl?: string;
  tenantId: string;
  clientId: string;
  clientSecret: string;
  users?: MockUser[];
}

interface PendingCode {
  user: MockUser;
  nonce: string;
  redirectUri: string;
  challenge: string;
  clientId: string;
}

export interface MockOidc {
  issuer: string;
  url: string;
  setNextUser(user: MockUser | null): void;
  setTamper(mode: 'none' | 'expired' | 'bad_nonce' | 'wrong_audience' | 'bad_signature'): void;
  close(): Promise<void>;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export async function startMockOidc(opts: MockOidcOptions): Promise<MockOidc> {
  const { privateKey, publicKey } = await generateKeyPair('RS256', { extractable: true });
  const other = await generateKeyPair('RS256', { extractable: true });
  const jwk: JWK = { ...(await exportJWK(publicKey)), kid: 'mock-key', alg: 'RS256', use: 'sig' };
  const codes = new Map<string, PendingCode>();
  let nextUser: MockUser | null = null;
  let tamper: Parameters<MockOidc['setTamper']>[0] = 'none';
  let base = '';
  const issuer = () => `${base}/${opts.tenantId}/v2.0`;

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', base);
      const p = url.pathname;
      const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
        res.writeHead(status, { 'content-type': 'application/json', ...headers });
        res.end(typeof body === 'string' ? body : JSON.stringify(body));
      };
      if (p === `/${opts.tenantId}/v2.0/.well-known/openid-configuration`) {
        return send(200, {
          issuer: issuer(),
          authorization_endpoint: `${base}/${opts.tenantId}/oauth2/v2.0/authorize`,
          token_endpoint: `${base}/${opts.tenantId}/oauth2/v2.0/token`,
          jwks_uri: `${base}/${opts.tenantId}/discovery/v2.0/keys`,
          end_session_endpoint: `${base}/${opts.tenantId}/oauth2/v2.0/logout`,
          response_types_supported: ['code'],
          subject_types_supported: ['pairwise'],
          id_token_signing_alg_values_supported: ['RS256'],
          code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'],
        });
      }
      if (p === `/${opts.tenantId}/discovery/v2.0/keys`) return send(200, { keys: [jwk] });
      if (p === `/${opts.tenantId}/oauth2/v2.0/logout`) {
        const back = url.searchParams.get('post_logout_redirect_uri');
        res.writeHead(302, { location: back ?? '/' });
        return res.end();
      }
      if (p === '/__mock/next-user' && req.method === 'POST') {
        let raw = '';
        for await (const chunk of req) raw += chunk;
        nextUser = JSON.parse(raw) as MockUser;
        return send(200, { ok: true });
      }
      if (p === `/${opts.tenantId}/oauth2/v2.0/authorize`) {
        const q = url.searchParams;
        if (q.get('client_id') !== opts.clientId || q.get('response_type') !== 'code' || q.get('code_challenge_method') !== 'S256') return send(400, { error: 'invalid_request' });
        let user = nextUser;
        const picked = q.get('mock_user');
        if (picked) user = opts.users?.find((u) => u.oid === picked) ?? null;
        if (!user) {
          // Interactive picker for development and browser tests.
          const links = (opts.users ?? []).map((u) => {
            const next = new URL(url);
            next.searchParams.set('mock_user', u.oid);
            return `<li><a href="${esc(next.pathname + next.search)}">${esc(u.name)} (${esc(u.email)})</a></li>`;
          });
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
          return res.end(`<!doctype html><title>Mock sign-in</title><h1>Mock identity provider (test only)</h1><ul>${links.join('')}</ul>`);
        }
        nextUser = null;
        const code = randomBytes(16).toString('hex');
        codes.set(code, { user, nonce: q.get('nonce') ?? '', redirectUri: q.get('redirect_uri') ?? '', challenge: q.get('code_challenge') ?? '', clientId: q.get('client_id') ?? '' });
        const back = new URL(q.get('redirect_uri')!);
        back.searchParams.set('code', code);
        back.searchParams.set('state', q.get('state') ?? '');
        res.writeHead(302, { location: back.toString() });
        return res.end();
      }
      if (p === `/${opts.tenantId}/oauth2/v2.0/token` && req.method === 'POST') {
        let raw = '';
        for await (const chunk of req) raw += chunk;
        const form = new URLSearchParams(raw);
        const auth = req.headers.authorization ?? '';
        let clientId = form.get('client_id');
        let secret = form.get('client_secret');
        if (auth.startsWith('Basic ')) {
          const [id, sec] = Buffer.from(auth.slice(6), 'base64').toString().split(':').map((v) => decodeURIComponent(v));
          clientId = id ?? null;
          secret = sec ?? null;
        }
        if (clientId !== opts.clientId || secret !== opts.clientSecret) return send(401, { error: 'invalid_client' });
        const pending = codes.get(form.get('code') ?? '');
        codes.delete(form.get('code') ?? '');
        if (!pending) return send(400, { error: 'invalid_grant' });
        const verifier = form.get('code_verifier') ?? '';
        if (createHash('sha256').update(verifier).digest('base64url') !== pending.challenge) return send(400, { error: 'invalid_grant', error_description: 'PKCE verification failed' });
        if (form.get('redirect_uri') !== pending.redirectUri) return send(400, { error: 'invalid_grant' });
        const now = Math.floor(Date.now() / 1000);
        const u = pending.user;
        const claims: Record<string, unknown> = {
          oid: u.oid, tid: u.tid ?? opts.tenantId, name: u.name, preferred_username: u.email, email: u.email,
          nonce: tamper === 'bad_nonce' ? 'tampered' : pending.nonce, ver: '2.0',
        };
        if (u.acct !== undefined) claims.acct = u.acct;
        const idToken = await new SignJWT(claims)
          .setProtectedHeader({ alg: 'RS256', kid: 'mock-key', typ: 'JWT' })
          .setIssuer(issuer())
          .setAudience(tamper === 'wrong_audience' ? 'someone-else' : opts.clientId)
          .setSubject(`sub-${u.oid}`)
          .setIssuedAt(tamper === 'expired' ? now - 7200 : now)
          .setExpirationTime(tamper === 'expired' ? now - 3600 : now + 3600)
          .sign(tamper === 'bad_signature' ? other.privateKey : privateKey);
        return send(200, { token_type: 'Bearer', access_token: randomBytes(16).toString('hex'), expires_in: 3600, id_token: idToken, scope: 'openid profile email' }, { 'cache-control': 'no-store' });
      }
      send(404, { error: 'not_found' });
    } catch (err) {
      res.writeHead(500);
      res.end(String((err as Error).message));
    }
  });
  await new Promise<void>((resolve) => server.listen(opts.port ?? 0, opts.host ?? '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  base = opts.publicUrl ?? `http://127.0.0.1:${port}`;
  return {
    get issuer() {
      return issuer();
    },
    url: base,
    setNextUser: (u) => {
      nextUser = u;
    },
    setTamper: (m) => {
      tamper = m;
    },
    close: () => new Promise((r) => server.close(() => r())),
  };
}
