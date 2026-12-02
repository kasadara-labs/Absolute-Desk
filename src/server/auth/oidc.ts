import { createRemoteJWKSet, jwtVerify } from 'jose';
import * as oidc from 'openid-client';
import type { AppConfig } from '../config.js';

export interface IdentityClaims {
  tenantId: string;
  objectId: string;
  displayName: string;
  email: string | null;
  isGuest: boolean;
}

export class OidcRejection extends Error {
  constructor(public readonly reason: 'wrong_tenant' | 'guest' | 'missing_claims') {
    super(reason);
  }
}

/** Lazily discovers the issuer and caches the configuration; discovery failures are retried on the next login. */
export class OidcService {
  private configPromise: Promise<oidc.Configuration> | null = null;
  private jwks: ReturnType<typeof createRemoteJWKSet> | null = null;

  constructor(private readonly cfg: AppConfig) {}

  get redirectUri(): string {
    return new URL('/auth/callback', this.cfg.publicBaseUrl).toString();
  }

  get postLogoutRedirectUri(): string {
    return new URL('/signed-out', this.cfg.publicBaseUrl).toString();
  }

  private configuration(): Promise<oidc.Configuration> {
    if (!this.configPromise) {
      const { issuer, clientId, clientSecret, allowInsecureIssuer } = this.cfg.oidc;
      this.configPromise = oidc
        .discovery(new URL(issuer), clientId, clientSecret, undefined, {
          execute: allowInsecureIssuer ? [oidc.allowInsecureRequests] : [],
          timeout: 10,
        })
        .catch((err: unknown) => {
          this.configPromise = null;
          throw err;
        });
    }
    return this.configPromise;
  }

  async beginLogin(): Promise<{ url: string; state: string; nonce: string; codeVerifier: string }> {
    const config = await this.configuration();
    const codeVerifier = oidc.randomPKCECodeVerifier();
    const codeChallenge = await oidc.calculatePKCECodeChallenge(codeVerifier);
    const state = oidc.randomState();
    const nonce = oidc.randomNonce();
    const url = oidc.buildAuthorizationUrl(config, {
      redirect_uri: this.redirectUri,
      scope: this.cfg.oidc.scopes,
      response_type: 'code',
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      state,
      nonce,
    });
    return { url: url.toString(), state, nonce, codeVerifier };
  }

  /** Exchanges the code and validates signature, issuer, audience, expiry, state, nonce and tenant. */
  async completeLogin(callbackUrl: URL, expected: { state: string; nonce: string; codeVerifier: string }): Promise<IdentityClaims> {
    const config = await this.configuration();
    const tokens = await oidc.authorizationCodeGrant(config, callbackUrl, {
      pkceCodeVerifier: expected.codeVerifier,
      expectedState: expected.state,
      expectedNonce: expected.nonce,
      idTokenExpected: true,
    });
    const claims = tokens.claims();
    if (!claims || !tokens.id_token) throw new OidcRejection('missing_claims');
    // openid-client may skip signature checks for ID tokens received directly from the token endpoint
    // over TLS (OIDC Core 3.1.3.7). Verify the signature against the issuer's JWKS anyway.
    const meta = config.serverMetadata();
    if (!meta.jwks_uri) throw new OidcRejection('missing_claims');
    this.jwks ??= createRemoteJWKSet(new URL(meta.jwks_uri), { timeoutDuration: 10_000 });
    await jwtVerify(tokens.id_token, this.jwks, { issuer: meta.issuer, audience: this.cfg.oidc.clientId, algorithms: ['RS256'], clockTolerance: 60 });
    return this.mapClaims(claims as Record<string, unknown>);
  }

  mapClaims(claims: Record<string, unknown>): IdentityClaims {
    const tid = typeof claims.tid === 'string' ? claims.tid : '';
    const oid = typeof claims.oid === 'string' ? claims.oid : '';
    if (!tid || !oid) throw new OidcRejection('missing_claims');
    if (tid.toLowerCase() !== this.cfg.oidc.tenantId.toLowerCase()) throw new OidcRejection('wrong_tenant');
    // acct=1 (optional claim) marks guests; idp is present when the account's home identity provider differs.
    const isGuest = claims.acct === 1 || claims.acct === '1' || (typeof claims.idp === 'string' && claims.idp !== claims.iss);
    if (isGuest && !this.cfg.oidc.allowGuests) throw new OidcRejection('guest');
    const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
    const email = str(claims.email) ?? str(claims.preferred_username);
    const displayName = str(claims.name) ?? email ?? 'Unnamed user';
    return { tenantId: tid, objectId: oid, displayName: displayName.slice(0, 200), email: email?.slice(0, 320) ?? null, isGuest };
  }

  async logoutUrl(): Promise<string | null> {
    try {
      const config = await this.configuration();
      if (!config.serverMetadata().end_session_endpoint) return null;
      return oidc.buildEndSessionUrl(config, { post_logout_redirect_uri: this.postLogoutRedirectUri, client_id: this.cfg.oidc.clientId }).toString();
    } catch {
      return null;
    }
  }
}
