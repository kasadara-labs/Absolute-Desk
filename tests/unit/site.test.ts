import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve('site');
const html = readFileSync(path.join(root, 'index.html'), 'utf8');
const css = readFileSync(path.join(root, 'styles.css'), 'utf8');

describe('product site', () => {
  it('resolves every local link, image and stylesheet', () => {
    const refs = [...html.matchAll(/(?:src|href|srcset|content)="([^"]+)"/g)].map((m) => m[1]!)
      .filter((r) => !/^(https?:|#|mailto:)/.test(r) && /\.(png|webp|ico|css|html)$/.test(r) || r === './');
    expect(refs.length).toBeGreaterThan(8);
    for (const r of refs) expect(existsSync(path.join(root, r === './' ? 'index.html' : r)), r).toBe(true);
  });

  it('loads nothing from other hosts', () => {
    expect(html).not.toMatch(/<(script|iframe)/i);
    expect(html).not.toMatch(/(?:src|srcset)="https?:/);
    expect(html).not.toMatch(/<link[^>]+href="https?:/);
    expect(css).not.toMatch(/url\(|@import/);
  });

  it('meets basic accessibility structure', () => {
    expect(html.match(/<h1[\s>]/g)).toHaveLength(1);
    for (const img of html.match(/<img [^>]*>/g) ?? []) expect(img, img).toMatch(/ alt="[^"]+"/);
    expect(html).toContain('<html lang="en">');
    expect(html).toContain('href="#main"');
  });

  it('uses plain ASCII text', () => {
    for (const f of ['index.html', 'styles.css', 'README.md']) expect(readFileSync(path.join(root, f), 'utf8'), f).not.toMatch(/[^\t\n\r\x20-\x7E]/);
  });
});
