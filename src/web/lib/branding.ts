import { configureAbsoluteUI } from '@absoluteui/core';
import { registerTheme, startThemeRuntime } from '@absoluteui/theme';
import { deriveFamily, familyToThemes } from '@absoluteui/theme/designer';
import { PRODUCT_ASSETS, PRODUCT_FAVICON_DARK, type PublicBranding } from '../../shared/branding.js';
import { get } from './api.js';
import { h } from './dom.js';
import { getTimezone } from './format.js';

let current: PublicBranding | null = null;
let preferredMode: 'system' | 'light' | 'dark' = 'system';
let themeCounter = 0;
let activeFamily = 'brand-0';
let stopRuntime: (() => void) | null = null;
const listeners = new Set<(b: PublicBranding) => void>();

export const branding = () => current!;
export const onBrandingChange = (fn: (b: PublicBranding) => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

const RADIUS: Record<string, Record<string, string>> = {
  sm: { 'radius-sm': '0.125rem', 'radius-md': '0.25rem', 'radius-lg': '0.375rem' },
  md: {},
  lg: { 'radius-sm': '0.375rem', 'radius-md': '0.625rem', 'radius-lg': '0.875rem' },
};

function themeName(): string {
  const mode = preferredMode === 'system' ? (current?.theme.defaultMode ?? 'system') : preferredMode;
  if (mode === 'light') return activeFamily;
  if (mode === 'dark') return `${activeFamily}-dark`;
  return window.matchMedia('(prefers-contrast: more)').matches ? `${activeFamily}-high-contrast` : window.matchMedia('(prefers-color-scheme: dark)').matches ? `${activeFamily}-dark` : activeFamily;
}

function applyConfig(): void {
  if (!current) return;
  configureAbsoluteUI({ common: { locale: 'en-IN', timezone: getTimezone(), theme: themeName(), density: current.theme.density } });
}

/** Builds and registers an accessible theme family from brand seed colors (Absolute UI theme designer). */
export function applyBrandTheme(b: Pick<PublicBranding, 'theme'>, scope?: string): string {
  const name = scope ?? `brand-${++themeCounter}`;
  const fontStack = b.theme.fontStack === 'system' ? 'system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif' : '"Noto Sans", system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif';
  const family = deriveFamily({ name, seeds: { ...b.theme.seeds } });
  for (const t of familyToThemes(family)) {
    registerTheme({ ...t, tokens: { ...t.tokens, ...RADIUS[b.theme.radius], 'font-family-sans': fontStack } });
  }
  return name;
}

function applyDocumentMetadata(b: PublicBranding): void {
  document.title = b.metadata.title;
  let desc = document.querySelector<HTMLMetaElement>('meta[name="description"]');
  if (!desc) {
    desc = document.createElement('meta');
    desc.name = 'description';
    document.head.append(desc);
  }
  desc.content = b.metadata.description;
  for (const old of document.head.querySelectorAll('link[rel="icon"], link[rel="apple-touch-icon"]')) old.remove();
  const icons: Array<[string, string | undefined, string?]> = b.assets.favicon === PRODUCT_ASSETS.favicon
    ? [['icon', b.assets.favicon, '(prefers-color-scheme: light)'], ['icon', PRODUCT_FAVICON_DARK, '(prefers-color-scheme: dark)']]
    : [['icon', b.assets.favicon]];
  icons.push(['apple-touch-icon', b.assets.touchIcon]);
  for (const [rel, href, media] of icons) {
    if (!href) continue;
    const link = document.createElement('link');
    link.rel = rel;
    link.href = href;
    if (media) link.media = media;
    document.head.append(link);
  }
}

/** Brand logo images; with a dark-theme variant both are rendered and CSS shows the one matching the active theme. */
export function brandLogos(className: string, alt: string): HTMLImageElement[] {
  const b = current!;
  const light = b.assets.logo ?? b.assets.logoDark;
  if (!light) return [];
  if (!b.assets.logoDark || light === b.assets.logoDark) return [h('img', { src: light, alt, class: className })];
  return [
    h('img', { src: light, alt, class: `${className} ad-logo-light` }),
    h('img', { src: b.assets.logoDark, alt, class: `${className} ad-logo-dark` }),
  ];
}

export function setThemePreference(mode: 'system' | 'light' | 'dark'): void {
  preferredMode = mode;
  applyConfig();
}

export async function loadBranding(): Promise<PublicBranding> {
  const b = await get<PublicBranding>('/api/v1/branding');
  if (!current || current.version !== b.version) {
    current = b;
    activeFamily = applyBrandTheme(b);
    applyDocumentMetadata(b);
    applyConfig();
    stopRuntime ??= startThemeRuntime({ applyDirection: true });
    for (const fn of listeners) fn(b);
  }
  return b;
}

/** Picks up published branding changes without a reload or redeploy. */
export function watchBranding(): void {
  const refresh = () => void loadBranding().catch(() => {});
  setInterval(refresh, 5 * 60_000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') refresh();
  });
  for (const q of ['(prefers-color-scheme: dark)', '(prefers-contrast: more)']) window.matchMedia(q).addEventListener('change', applyConfig);
}
