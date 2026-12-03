import { describe, expect, it } from 'vitest';
import { safeReturnTo } from '../../src/server/routes/auth.js';
import { csvCell, toCsv } from '../../src/server/lib/csv.js';
import { contentDisposition, detectContentType, safeFileName } from '../../src/server/modules/files.js';
import { derivePriority, normalizeTags } from '../../src/server/modules/tickets.js';
import { sanitizeForAudit } from '../../src/server/lib/audit.js';
import { toPublic, validateBranding } from '../../src/server/modules/branding.js';
import { DEFAULT_BRANDING, PRODUCT_ASSETS } from '../../src/shared/branding.js';
import { loadConfig, ConfigError } from '../../src/server/config.js';
import { DEFAULT_PRIORITY_MATRIX } from '../../src/shared/domain.js';

describe('priority matrix', () => {
  it('derives every combination from the default matrix', () => {
    expect(derivePriority(DEFAULT_PRIORITY_MATRIX, 'individual', 'low')).toBe('P4');
    expect(derivePriority(DEFAULT_PRIORITY_MATRIX, 'individual', 'high')).toBe('P2');
    expect(derivePriority(DEFAULT_PRIORITY_MATRIX, 'team', 'medium')).toBe('P2');
    expect(derivePriority(DEFAULT_PRIORITY_MATRIX, 'team', 'high')).toBe('P1');
    expect(derivePriority(DEFAULT_PRIORITY_MATRIX, 'organization', 'low')).toBe('P2');
    expect(derivePriority(DEFAULT_PRIORITY_MATRIX, 'organization', 'medium')).toBe('P1');
  });
});

describe('csv', () => {
  it('escapes formulas and quotes', () => {
    expect(csvCell('=1+1')).toBe("'=1+1");
    expect(csvCell('+cmd')).toBe("'+cmd");
    expect(csvCell('-2')).toBe("'-2");
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(toCsv(['a'], [[null]])).toBe('a\r\n\r\n');
  });
});

describe('files', () => {
  it('sanitizes file names', () => {
    expect(safeFileName('../../etc/passwd')).toBe('passwd');
    expect(safeFileName('..\\..\\win.ini')).toBe('win.ini');
    expect(safeFileName('a<b>:c|d?.txt')).toBe('a_b__c_d_.txt');
    expect(safeFileName('...hidden')).toBe('hidden');
    expect(safeFileName('')).toBe('file');
  });
  it('detects content by magic bytes', () => {
    const allowed = ['png', 'pdf', 'txt'];
    expect(detectContentType(Buffer.from('%PDF-1.7 ...'), 'a.pdf', allowed)).toBe('application/pdf');
    expect(detectContentType(Buffer.from('hello'), 'a.txt', allowed)).toBe('text/plain');
    expect(() => detectContentType(Buffer.from('%PDF-1.7'), 'a.png', allowed)).toThrow();
    expect(() => detectContentType(Buffer.from([0, 1, 2]), 'a.txt', allowed)).toThrow();
    expect(() => detectContentType(Buffer.from('<svg/>'), 'a.svg', [...allowed, 'svg'])).toThrow();
  });
  it('builds safe content disposition headers', () => {
    expect(contentDisposition('attachment', 'r\u00e9sum\u00e9 "x".pdf')).toBe(`attachment; filename="r_sum_ _x_.pdf"; filename*=UTF-8''r%C3%A9sum%C3%A9%20%22x%22.pdf`);
  });
});

describe('misc', () => {
  it('rejects open redirects', () => {
    expect(safeReturnTo('/tickets/1')).toBe('/tickets/1');
    expect(safeReturnTo('//evil.com')).toBe('/');
    expect(safeReturnTo('/\\evil.com')).toBe('/');
    expect(safeReturnTo('https://evil.com')).toBe('/');
    expect(safeReturnTo('/auth/login')).toBe('/');
  });
  it('normalizes tags', () => {
    expect(normalizeTags([' VPN ', 'Remote Work', 'vpn'])).toEqual(['vpn', 'remote-work']);
    expect(() => normalizeTags(['<script>'])).toThrow();
  });
  it('redacts secrets from audit payloads', () => {
    expect(sanitizeForAudit({ name: 'x', clientSecret: 'y', nested: { password: 'p', ok: 1 } })).toEqual({ name: 'x', clientSecret: '[redacted]', nested: { password: '[redacted]', ok: 1 } });
  });
});

describe('branding validation', () => {
  it('accepts defaults and rejects unsafe values', () => {
    expect(validateBranding({}).identity.appName).toBe('Absolute Desk');
    expect(() => validateBranding({ identity: { appName: '<img onerror=x>' } })).toThrow();
    expect(() => validateBranding({ theme: { seeds: { primary: 'red; background:url(x)' } } })).toThrow();
    expect(() => validateBranding({ shell: { supportUrl: 'javascript:alert(1)' } })).toThrow();
    expect(() => validateBranding({ assets: { logo: '../../etc/passwd' } })).toThrow();
    const ok = validateBranding({ identity: { appName: 'Northwind Help' }, theme: { seeds: { primary: '#7c2d12' } } });
    expect(ok.theme.seeds.primary).toBe('#7C2D12');
  });
});

describe('product logo defaults', () => {
  const row = (config: typeof DEFAULT_BRANDING) => ({ id: 'x', version: 1, config, status: 'published' as const, source: 'test', created_at: new Date(0), published_at: null });
  it('serves the product logo set for the default brand', () => {
    expect(toPublic(row(DEFAULT_BRANDING)).assets).toEqual(PRODUCT_ASSETS);
  });
  it('never mixes product assets with uploaded ones', () => {
    const assets = toPublic(row({ ...DEFAULT_BRANDING, assets: { logo: '00000000-0000-4000-8000-000000000001' } })).assets;
    expect(assets).toEqual({ logo: '/api/v1/branding/assets/00000000-0000-4000-8000-000000000001' });
  });
  it('does not show the product logo after a rename', () => {
    expect(toPublic(row({ ...DEFAULT_BRANDING, identity: { ...DEFAULT_BRANDING.identity, appName: 'Contoso Service Desk' } })).assets).toEqual({});
  });
});

describe('configuration', () => {
  const base = {
    ABSOLUTE_DESK_PUBLIC_BASE_URL: 'https://desk.example.com', ABSOLUTE_DESK_DATABASE_URL: 'postgres://x', ABSOLUTE_DESK_OIDC_TENANT_ID: '11111111-2222-3333-4444-555555555555',
    ABSOLUTE_DESK_OIDC_CLIENT_ID: 'c', ABSOLUTE_DESK_OIDC_CLIENT_SECRET: 's',
  };
  it('loads production configuration with secure defaults', () => {
    const c = loadConfig(base);
    expect(c.env).toBe('production');
    expect(c.session.secureCookie).toBe(true);
    expect(c.session.cookieName).toBe('__Host-ad_session');
    expect(c.apiDocs).toBe('admin');
  });
  it('refuses insecure production settings', () => {
    expect(() => loadConfig({ ...base, ABSOLUTE_DESK_PUBLIC_BASE_URL: 'http://desk.example.com' })).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, ABSOLUTE_DESK_OIDC_ALLOW_INSECURE_ISSUER: 'true' })).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, ABSOLUTE_DESK_API_DOCS: 'public' })).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, ABSOLUTE_DESK_OIDC_TENANT_ID: 'common' })).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, ABSOLUTE_DESK_OIDC_CLIENT_SECRET: '' })).toThrow(ConfigError);
  });
});
