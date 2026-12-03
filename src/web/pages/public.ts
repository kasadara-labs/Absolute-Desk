import { branding, brandLogos } from '../lib/branding.js';
import { h } from '../lib/dom.js';
import { alert, linkButton } from '../lib/ui.js';

function card(...children: Array<Node | null>): HTMLElement {
  const b = branding();
  const logos = brandLogos('ad-signin-logo', '');
  return h('div', { class: 'ad-signin' },
    h('main', { class: 'ad-signin-card' },
      ...logos,
      h('h1', { class: logos.length ? 'ad-sr-only' : 'ad-page-title' }, b.identity.appName),
      b.identity.tagline ? h('p', { class: 'ad-muted' }, b.identity.tagline) : null,
      b.assets.loginBackground ? h('img', { src: b.assets.loginBackground, alt: '', class: 'ad-signin-art' }) : null,
      ...children,
      b.identity.organizationName ? h('p', { class: 'ad-muted' }, b.identity.organizationName) : null));
}

/** SSO-only entry: there is no password form. */
export function renderSignIn(app: HTMLElement): void {
  const b = branding();
  const returnTo = location.pathname + location.search;
  app.replaceChildren(card(
    h('p', {}, b.shell.loginWelcome),
    linkButton('Sign in with your organizational account', `/auth/login?returnTo=${encodeURIComponent(returnTo)}`, 'primary'),
    b.shell.helpText ? h('p', { class: 'ad-muted' }, b.shell.helpText) : null,
  ));
}

const REASONS: Record<string, string> = {
  inactive: 'Your account is deactivated in this application. Contact your administrator.',
  wrong_tenant: 'Only accounts from your organization can sign in.',
  guest: 'Guest accounts cannot sign in to this application.',
  expired: 'Your sign-in attempt expired. Please try again.',
  denied: 'Sign-in was cancelled or denied by your identity provider.',
  idp_unavailable: 'The sign-in service is unavailable right now. Try again in a few minutes.',
  invalid_response: 'Sign-in could not be completed. Please try again.',
  missing_claims: 'Your account is missing required information. Contact your administrator.',
};

export function renderSignedOut(app: HTMLElement): void {
  const reason = new URLSearchParams(location.search).get('reason');
  const msg = reason ? REASONS[reason] ?? REASONS.invalid_response! : 'You have signed out.';
  app.replaceChildren(card(
    reason ? alert(msg, 'warning') : h('p', {}, msg),
    linkButton('Sign in', '/auth/login', 'primary'),
  ));
}

export function renderNotices(app: HTMLElement): void {
  app.replaceChildren(h('main', { class: 'ad-main' },
    h('h1', { class: 'ad-page-title' }, 'Third-party notices'),
    h('p', {}, 'This application includes open-source software. The complete list of components and their licenses is published with each release in THIRD_PARTY_NOTICES and the machine-readable SBOM.'),
    h('p', {}, 'User interface components: AbsoluteUI, Copyright (c) 2026 Kasadara Technology Solutions Pvt Ltd, licensed under the Apache License 2.0.'),
    h('p', {}, h('a', { href: '/' }, 'Return to the application'))));
}
