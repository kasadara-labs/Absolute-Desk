import { readFileSync } from 'node:fs';

export type Environment = 'production' | 'development' | 'test';

export interface AppConfig {
  env: Environment;
  port: number;
  host: string;
  publicBaseUrl: URL;
  databaseUrl: string;
  migrationDatabaseUrl: string;
  dbPoolMax: number;
  logLevel: string;
  dataDir: string;
  ticketPrefix: string;
  trustedProxies: string[];
  oidc: {
    issuer: string;
    tenantId: string;
    clientId: string;
    clientSecret: string;
    allowInsecureIssuer: boolean;
    allowGuests: boolean;
    scopes: string;
  };
  bootstrapAdminObjectIds: string[];
  session: { absoluteHours: number; idleMinutes: number; cookieName: string; secureCookie: boolean };
  email: {
    enabled: boolean;
    host: string;
    port: number;
    secure: boolean;
    requireTls: boolean;
    user: string;
    password: string;
    from: string;
  };
  brandingFile: string | null;
  apiDocs: 'off' | 'admin' | 'public';
  runWorkerInApp: boolean;
  bodyLimitBytes: number;
  authRateLimitPerMinute: number;
  rateLimitPerMinute: number;
}

const PREFIX = 'ABSOLUTE_DESK_';

export class ConfigError extends Error {}

type Env = Record<string, string | undefined>;

/** Reads NAME or NAME_FILE (Docker secret mount). The value itself never appears in errors. */
function readSecret(env: Env, name: string): string | undefined {
  const file = env[`${PREFIX}${name}_FILE`];
  if (file) {
    try {
      return readFileSync(file, 'utf8').trim();
    } catch {
      throw new ConfigError(`${PREFIX}${name}_FILE could not be read`);
    }
  }
  return env[`${PREFIX}${name}`];
}

function str(env: Env, name: string, fallback?: string): string {
  const v = env[`${PREFIX}${name}`];
  if (v !== undefined && v !== '') return v;
  if (fallback !== undefined) return fallback;
  throw new ConfigError(`${PREFIX}${name} is required`);
}

function int(env: Env, name: string, fallback: number, min: number, max: number): number {
  const raw = env[`${PREFIX}${name}`];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) throw new ConfigError(`${PREFIX}${name} must be an integer between ${min} and ${max}`);
  return n;
}

function bool(env: Env, name: string, fallback: boolean): boolean {
  const raw = env[`${PREFIX}${name}`];
  if (raw === undefined || raw === '') return fallback;
  if (['true', '1', 'yes'].includes(raw.toLowerCase())) return true;
  if (['false', '0', 'no'].includes(raw.toLowerCase())) return false;
  throw new ConfigError(`${PREFIX}${name} must be true or false`);
}

function list(env: Env, name: string): string[] {
  return (env[`${PREFIX}${name}`] ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function loadConfig(env: Env = process.env): AppConfig {
  const envName = str(env, 'ENV', 'production');
  if (!['production', 'development', 'test'].includes(envName)) throw new ConfigError(`${PREFIX}ENV must be production, development or test`);
  const e = envName as Environment;

  let publicBaseUrl: URL;
  try {
    publicBaseUrl = new URL(str(env, 'PUBLIC_BASE_URL'));
  } catch (err) {
    if (err instanceof ConfigError) throw err;
    throw new ConfigError(`${PREFIX}PUBLIC_BASE_URL must be an absolute URL`);
  }
  if (e === 'production' && publicBaseUrl.protocol !== 'https:') throw new ConfigError(`${PREFIX}PUBLIC_BASE_URL must use https in production`);

  const databaseUrl = readSecret(env, 'DATABASE_URL');
  if (!databaseUrl) throw new ConfigError(`${PREFIX}DATABASE_URL (or _FILE) is required`);

  const tenantId = str(env, 'OIDC_TENANT_ID');
  if (e === 'production' && !GUID.test(tenantId)) throw new ConfigError(`${PREFIX}OIDC_TENANT_ID must be the directory (tenant) GUID`);
  const issuer = str(env, 'OIDC_ISSUER', `https://login.microsoftonline.com/${tenantId}/v2.0`);
  const allowInsecureIssuer = bool(env, 'OIDC_ALLOW_INSECURE_ISSUER', false);
  if (allowInsecureIssuer && e === 'production') throw new ConfigError(`${PREFIX}OIDC_ALLOW_INSECURE_ISSUER is not permitted in production`);
  const clientSecret = readSecret(env, 'OIDC_CLIENT_SECRET');
  if (!clientSecret) throw new ConfigError(`${PREFIX}OIDC_CLIENT_SECRET (or _FILE) is required`);

  const ticketPrefix = str(env, 'TICKET_PREFIX', 'IT');
  if (!/^[A-Z][A-Z0-9]{0,9}$/.test(ticketPrefix)) throw new ConfigError(`${PREFIX}TICKET_PREFIX must be 1-10 uppercase letters or digits`);

  const apiDocs = str(env, 'API_DOCS', e === 'production' ? 'admin' : 'public');
  if (!['off', 'admin', 'public'].includes(apiDocs)) throw new ConfigError(`${PREFIX}API_DOCS must be off, admin or public`);
  if (apiDocs === 'public' && e === 'production') throw new ConfigError(`${PREFIX}API_DOCS=public is not permitted in production`);

  const emailEnabled = bool(env, 'EMAIL_ENABLED', false);

  return {
    env: e,
    port: int(env, 'PORT', 3000, 1, 65535),
    host: str(env, 'HOST', '0.0.0.0'),
    publicBaseUrl,
    databaseUrl,
    migrationDatabaseUrl: readSecret(env, 'MIGRATION_DATABASE_URL') || databaseUrl,
    dbPoolMax: int(env, 'DB_POOL_MAX', 10, 1, 100),
    logLevel: str(env, 'LOG_LEVEL', e === 'production' ? 'info' : 'debug'),
    dataDir: str(env, 'DATA_DIR', '/data'),
    ticketPrefix,
    trustedProxies: list(env, 'TRUSTED_PROXIES'),
    oidc: {
      issuer,
      tenantId,
      clientId: str(env, 'OIDC_CLIENT_ID'),
      clientSecret,
      allowInsecureIssuer,
      allowGuests: bool(env, 'ALLOW_GUESTS', false),
      scopes: str(env, 'OIDC_SCOPES', 'openid profile email'),
    },
    bootstrapAdminObjectIds: list(env, 'BOOTSTRAP_ADMIN_OBJECT_IDS'),
    session: {
      absoluteHours: int(env, 'SESSION_ABSOLUTE_HOURS', 12, 1, 168),
      idleMinutes: int(env, 'SESSION_IDLE_MINUTES', 60, 5, 1440),
      cookieName: publicBaseUrl.protocol === 'https:' ? '__Host-ad_session' : 'ad_session',
      secureCookie: publicBaseUrl.protocol === 'https:',
    },
    email: {
      enabled: emailEnabled,
      host: emailEnabled ? str(env, 'SMTP_HOST') : str(env, 'SMTP_HOST', ''),
      port: int(env, 'SMTP_PORT', 587, 1, 65535),
      secure: bool(env, 'SMTP_SECURE', false),
      requireTls: bool(env, 'SMTP_REQUIRE_TLS', e === 'production'),
      user: str(env, 'SMTP_USER', ''),
      password: readSecret(env, 'SMTP_PASSWORD') ?? '',
      from: emailEnabled ? str(env, 'SMTP_FROM') : str(env, 'SMTP_FROM', ''),
    },
    brandingFile: env[`${PREFIX}BRANDING_FILE`] || null,
    apiDocs: apiDocs as AppConfig['apiDocs'],
    runWorkerInApp: bool(env, 'RUN_WORKER_IN_APP', false),
    bodyLimitBytes: int(env, 'BODY_LIMIT_BYTES', 1048576, 1024, 52428800),
    rateLimitPerMinute: int(env, 'RATE_LIMIT_PER_MINUTE', 600, 60, 100000),
    authRateLimitPerMinute: int(env, 'AUTH_RATE_LIMIT_PER_MINUTE', 30, 5, 10000),
  };
}
