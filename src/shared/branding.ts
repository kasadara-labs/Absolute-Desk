// Centralized white-label branding schema. Single source of truth for every brand-dependent surface.

export const BRAND_SEED_NAMES = ['primary', 'secondary', 'accent', 'background', 'surface', 'success', 'warning', 'error', 'info'] as const;
export type BrandSeedName = (typeof BRAND_SEED_NAMES)[number];

export const BRAND_ASSET_SLOTS = ['logo', 'logoDark', 'logoCompact', 'favicon', 'loginBackground', 'emailLogo', 'touchIcon'] as const;
export type BrandAssetSlot = (typeof BRAND_ASSET_SLOTS)[number];

export interface BrandingConfig {
  schemaVersion: 1;
  identity: {
    appName: string;
    shortName: string;
    organizationName: string;
    tagline: string;
    description: string;
    copyright: string;
    footerText: string;
  };
  assets: Partial<Record<BrandAssetSlot, string>>;
  theme: {
    seeds: Record<BrandSeedName, string>;
    radius: 'sm' | 'md' | 'lg';
    density: 'compact' | 'comfortable' | 'spacious';
    fontStack: 'noto-sans' | 'system';
    defaultMode: 'system' | 'light' | 'dark';
  };
  shell: {
    loginWelcome: string;
    showFooter: boolean;
    supportUrl: string;
    supportEmail: string;
    helpText: string;
    showPoweredBy: boolean;
  };
  email: {
    senderName: string;
    header: string;
    footer: string;
    signature: string;
  };
  documents: {
    printHeader: string;
    printFooter: string;
  };
  metadata: {
    title: string;
    description: string;
  };
}

export const DEFAULT_BRANDING: BrandingConfig = {
  schemaVersion: 1,
  identity: {
    appName: 'Absolute Desk',
    shortName: 'Desk',
    organizationName: '',
    tagline: 'One Desk. Every Solution.',
    description: 'Request help, track progress and find answers in one place.',
    copyright: '',
    footerText: '',
  },
  assets: {},
  theme: {
    seeds: {
      primary: '#1E40AF',
      secondary: '#334155',
      accent: '#0D9488',
      background: '#F8FAFC',
      surface: '#FFFFFF',
      success: '#15803D',
      warning: '#B45309',
      error: '#B91C1C',
      info: '#0369A1',
    },
    radius: 'md',
    density: 'comfortable',
    fontStack: 'noto-sans',
    defaultMode: 'system',
  },
  shell: {
    loginWelcome: 'Sign in with your organizational account to request help and track your tickets.',
    showFooter: true,
    supportUrl: '',
    supportEmail: '',
    helpText: '',
    showPoweredBy: true,
  },
  email: { senderName: 'Absolute Desk', header: '', footer: 'This is an automated message. Do not reply to this email.', signature: 'IT Support' },
  documents: { printHeader: '', printFooter: '' },
  metadata: { title: 'Absolute Desk', description: 'Self-hosted IT service desk.' },
};

/** Fields exposed before sign-in. Nothing here may be sensitive. */
/**
 * Product logo set shipped with the web build under /brand/. Served only while the published branding
 * keeps the product name and has no uploaded assets, so a renamed deployment never shows the product logo.
 */
export const PRODUCT_ASSETS: Readonly<Partial<Record<BrandAssetSlot, string>>> = {
  logo: '/brand/logo-light.png',
  logoDark: '/brand/logo-dark.png',
  logoCompact: '/brand/mark-light.png',
  favicon: '/brand/favicon-light.ico',
  touchIcon: '/brand/touch-icon.png',
};
export const PRODUCT_FAVICON_DARK = '/brand/favicon-dark.ico';

export interface PublicBranding {
  version: number;
  identity: BrandingConfig['identity'];
  theme: BrandingConfig['theme'];
  shell: BrandingConfig['shell'];
  documents: BrandingConfig['documents'];
  metadata: BrandingConfig['metadata'];
  assets: Partial<Record<BrandAssetSlot, string>>;
}
