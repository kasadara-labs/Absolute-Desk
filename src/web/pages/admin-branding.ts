import { FileUpload } from '@absoluteui/components/file-upload';
import { Tabs } from '@absoluteui/components/tabs';
import { applyTheme } from '@absoluteui/theme';
import { BRAND_ASSET_SLOTS, BRAND_SEED_NAMES, DEFAULT_BRANDING, PRODUCT_ASSETS, type BrandingConfig } from '../../shared/branding.js';
import { api, ApiError, del, get, post, put } from '../lib/api.js';
import { applyBrandTheme, loadBranding } from '../lib/branding.js';
import { h } from '../lib/dom.js';
import { dateTime } from '../lib/format.js';
import { navigate, type RouteMatch, setLeaveGuard } from '../lib/router.js';
import { alert, badge, buildForm, button, confirmDialog, errorMessage, errorPanel, notify, pageHeader, section, showError, simpleTable, statusBadge, type FieldSpec, type FormHandle } from '../lib/ui.js';

interface AdminView {
  published: { version: number; config: BrandingConfig } | null;
  draft: { version: number; config: BrandingConfig } | null;
  history: Array<{ version: number; status: string; source: string; createdAt: string; publishedAt: string | null }>;
}

const SLOT_LABELS: Record<string, string> = { logo: 'Primary logo', logoDark: 'Logo for dark theme', logoCompact: 'Compact logo', favicon: 'Favicon', loginBackground: 'Sign-in illustration', emailLogo: 'Email logo', touchIcon: 'Touch icon' };
const SEED_LABELS: Record<string, string> = { primary: 'Primary', secondary: 'Secondary (neutrals)', accent: 'Accent (links, focus)', background: 'Page background', surface: 'Surface', success: 'Success', warning: 'Warning', error: 'Error', info: 'Information' };

function fields(c: BrandingConfig): FieldSpec[] {
  return [
    { kind: 'text', name: 'identity.appName', label: 'Application name', value: c.identity.appName, required: true, maxLength: 80 },
    { kind: 'text', name: 'identity.shortName', label: 'Short name', value: c.identity.shortName, maxLength: 24 },
    { kind: 'text', name: 'identity.organizationName', label: 'Organization name', value: c.identity.organizationName, maxLength: 120 },
    { kind: 'text', name: 'identity.tagline', label: 'Tagline', value: c.identity.tagline, maxLength: 120 },
    { kind: 'textarea', name: 'identity.description', label: 'Description', value: c.identity.description, maxLength: 300, rows: 2 },
    { kind: 'text', name: 'identity.copyright', label: 'Copyright text', value: c.identity.copyright, maxLength: 200 },
    { kind: 'text', name: 'identity.footerText', label: 'Footer text', value: c.identity.footerText, maxLength: 300 },
  ];
}

function themeFields(c: BrandingConfig): FieldSpec[] {
  return [
    ...BRAND_SEED_NAMES.map((n) => ({ kind: 'color' as const, name: `theme.seeds.${n}`, label: SEED_LABELS[n]!, value: c.theme.seeds[n] })),
    { kind: 'select', name: 'theme.radius', label: 'Corner radius', options: [{ value: 'sm', label: 'Small' }, { value: 'md', label: 'Medium' }, { value: 'lg', label: 'Large' }], value: c.theme.radius },
    { kind: 'select', name: 'theme.density', label: 'Density', options: [{ value: 'compact', label: 'Compact' }, { value: 'comfortable', label: 'Comfortable' }, { value: 'spacious', label: 'Spacious' }], value: c.theme.density },
    { kind: 'select', name: 'theme.fontStack', label: 'Typeface', options: [{ value: 'noto-sans', label: 'Noto Sans (if installed), then system fonts' }, { value: 'system', label: 'System fonts' }], value: c.theme.fontStack },
    { kind: 'select', name: 'theme.defaultMode', label: 'Default theme', options: [{ value: 'system', label: 'Follow device setting' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }], value: c.theme.defaultMode },
  ];
}

function shellFields(c: BrandingConfig): FieldSpec[] {
  return [
    { kind: 'textarea', name: 'shell.loginWelcome', label: 'Sign-in welcome text', value: c.shell.loginWelcome, maxLength: 400, rows: 2 },
    { kind: 'text', name: 'shell.helpText', label: 'Sign-in help text', value: c.shell.helpText, maxLength: 400 },
    { kind: 'text', name: 'shell.supportUrl', label: 'Support link (https)', value: c.shell.supportUrl, type: 'url' },
    { kind: 'text', name: 'shell.supportEmail', label: 'Support email', value: c.shell.supportEmail, type: 'email' },
    { kind: 'switch', name: 'shell.showFooter', label: 'Show footer', checked: c.shell.showFooter },
    { kind: 'switch', name: 'shell.showPoweredBy', label: 'Show "Powered by Absolute Desk"', checked: c.shell.showPoweredBy },
    { kind: 'text', name: 'email.senderName', label: 'Email sender display name', value: c.email.senderName, maxLength: 80, description: 'The sender address itself is set in the deployment SMTP configuration.' },
    { kind: 'text', name: 'email.header', label: 'Email header', value: c.email.header, maxLength: 300 },
    { kind: 'text', name: 'email.signature', label: 'Email signature', value: c.email.signature, maxLength: 200 },
    { kind: 'textarea', name: 'email.footer', label: 'Email footer', value: c.email.footer, maxLength: 500, rows: 2 },
    { kind: 'text', name: 'documents.printHeader', label: 'Printed document header', value: c.documents.printHeader, maxLength: 200 },
    { kind: 'text', name: 'documents.printFooter', label: 'Printed document footer', value: c.documents.printFooter, maxLength: 300 },
    { kind: 'text', name: 'metadata.title', label: 'Browser title', value: c.metadata.title, maxLength: 80 },
    { kind: 'textarea', name: 'metadata.description', label: 'Page description (metadata)', value: c.metadata.description, maxLength: 300, rows: 2 },
  ];
}

function unflatten(values: Record<string, unknown>, assets: Record<string, string>): Record<string, unknown> {
  const out: Record<string, Record<string, unknown>> = {};
  for (const [k, v] of Object.entries(values)) {
    const parts = k.split('.');
    let node: Record<string, unknown> = out;
    for (const p of parts.slice(0, -1)) node = (node[p] ??= {}) as Record<string, unknown>;
    node[parts.at(-1)!] = v;
  }
  return { schemaVersion: 1, ...out, assets };
}

export async function renderBranding(main: HTMLElement, _m: RouteMatch): Promise<void> {
  main.append(pageHeader('Branding and appearance', 'Rebrand this installation without rebuilding. Changes go live for everyone when published.'));
  let view: AdminView;
  try {
    view = await get<AdminView>('/api/v1/admin/branding');
  } catch (err) {
    main.append(errorPanel(err));
    return;
  }
  const working = view.draft?.config ?? view.published?.config;
  if (!working) return void main.append(alert('Branding could not be loaded.', 'error'));
  const assets: Record<string, string> = { ...working.assets } as Record<string, string>;
  const forms: FormHandle[] = [];
  const mk = (specs: FieldSpec[]) => { const f = buildForm(specs); forms.push(f); return f; };
  const fIdentity = mk(fields(working));
  const fTheme = mk(themeFields(working));
  const fShell = mk(shellFields(working));
  fTheme.el.classList.add('ad-form-row');
  const values = () => unflatten(Object.assign({}, ...forms.map((f) => f.values())), assets) as unknown as BrandingConfig;
  setLeaveGuard(() => !forms.some((f) => f.dirty()) || confirm('Leave without saving the branding draft?'));

  // Asset slots: upload validates and stores the image; the draft references it by ID.
  const assetRows = BRAND_ASSET_SLOTS.map((slot) => {
    const preview = h('div', { class: 'ad-badges' });
    const renderPreview = () => preview.replaceChildren(assets[slot] ? h('img', { src: `/api/v1/branding/assets/${assets[slot]}`, alt: `${SLOT_LABELS[slot]} preview`, style: undefined, height: '40' }) : h('span', { class: 'ad-muted' }, 'Not set'), assets[slot] ? button('Remove', () => { delete assets[slot]; renderPreview(); }, { size: 'sm', variant: 'ghost' }) : '');
    renderPreview();
    const host = h('div');
    const up = FileUpload.create(host, { label: SLOT_LABELS[slot]!, acceptExtensions: ['.png', '.jpg', '.jpeg', '.webp', '.ico'], maxFileSize: 1048576, description: 'PNG, JPEG, WebP or ICO up to 1 MiB. SVG is not accepted.' });
    host.addEventListener('aui-change', async () => {
      const files = up.getFormValue() as File[];
      if (!files.length) return;
      const fd = new FormData();
      fd.append('file', files[0]!, files[0]!.name);
      try {
        const r = await api<{ id: string }>('POST', '/api/v1/admin/branding/assets', fd);
        assets[slot] = r.id;
        renderPreview();
        up.reset();
        notify(`${SLOT_LABELS[slot]} uploaded. Save the draft to keep it.`);
      } catch (err) {
        showError(err);
      }
    });
    return h('div', { class: 'ad-asset' }, host, preview);
  });

  // Live preview rendered with a scoped theme for light, dark and mobile.
  const preview = h('div', { class: 'ad-preview' });
  const previewMsg = h('div');
  let previewMode = 'light';
  const renderPreview = async () => {
    previewMsg.replaceChildren();
    const c = values();
    try {
      await post('/api/v1/admin/branding/validate', { config: c });
    } catch (err) {
      previewMsg.append(alert(errorMessage(err) + (err instanceof ApiError && err.problem.errors ? ` ${Object.values(err.problem.errors).join(' ')}` : ''), 'warning'));
      return;
    }
    const fam = applyBrandTheme(c as never);
    applyTheme(previewMode === 'dark' ? `${fam}-dark` : fam, { target: preview, density: c.theme.density });
    preview.classList.toggle('ad-preview-mobile', previewMode === 'mobile');
    // Mirrors the live header: product logo only for the unrenamed default brand with no uploads.
    const url = (id?: string) => (id ? `/api/v1/branding/assets/${id}` : undefined);
    const product = Object.keys(assets).length === 0 && c.identity.appName === DEFAULT_BRANDING.identity.appName;
    const src = previewMode === 'dark'
      ? (product ? PRODUCT_ASSETS.logoDark : url(assets.logoDark ?? assets.logo))
      : (product ? PRODUCT_ASSETS.logo : url(assets.logo ?? assets.logoDark));
    const mark = src
      ? [h('img', { src, alt: c.identity.appName, height: '28' })]
      : [h('span', { class: 'ad-brand-mark' }, c.identity.shortName.slice(0, 1)), h('strong', {}, c.identity.appName)];
    preview.replaceChildren(
      h('div', { class: 'ad-preview-bar' }, ...mark, h('span', { class: 'ad-muted' }, c.identity.tagline)),
      h('div', { class: 'ad-preview-frame' },
        h('h3', {}, 'Laptop does not start'), h('div', { class: 'ad-badges' }, statusBadge('in_progress'), badge('P2 High', 'warning'), badge('Resolved', 'success')),
        h('p', {}, 'Body text on the page background. ', h('a', { href: '#' }, 'A link')),
        h('div', { class: 'ad-actions' }, button('Primary action', null, { variant: 'primary' }), button('Secondary', null), button('Danger', null, { variant: 'danger' })),
        alert('Informational message in the active theme.', 'info'),
        h('p', { class: 'ad-muted' }, c.shell.loginWelcome)));
  };
  const tabsHost = h('div');
  Tabs.create(tabsHost, { label: 'Preview mode', tabs: [{ id: 'light', label: 'Desktop, light' }, { id: 'dark', label: 'Desktop, dark' }, { id: 'mobile', label: 'Mobile' }], value: 'light' });
  tabsHost.addEventListener('aui-change', (e) => { previewMode = (e as CustomEvent<{ value: string }>).detail.value; void renderPreview(); });

  const status = h('div');
  const save = async () => {
    status.replaceChildren();
    try {
      await put('/api/v1/admin/branding/draft', { config: values() });
      return true;
    } catch (err) {
      if (err instanceof ApiError) forms.forEach((f) => f.setErrors(err.problem.errors));
      status.append(alert(errorMessage(err) + (err instanceof ApiError && err.problem.errors ? `: ${Object.entries(err.problem.errors).map(([k, v]) => `${k} - ${v}`).join('; ')}` : ''), 'error'));
      return false;
    }
  };
  const reloadPage = () => { setLeaveGuard(null); navigate('/admin/branding', true); };
  const exportBtn = h('a', { href: '/api/v1/admin/branding/export', download: 'branding-export.json' }, 'Export published branding');
  const importInput = h('input', { type: 'file', accept: 'application/json,.json', class: 'ad-sr-only', id: 'brand-import' });
  importInput.addEventListener('change', async () => {
    const f = importInput.files?.[0];
    if (!f) return;
    try {
      const pkg = JSON.parse(await f.text()) as unknown;
      await post('/api/v1/admin/branding/import', { package: pkg });
      notify('Branding imported into the draft. Review and publish it.');
      reloadPage();
    } catch (err) {
      showError(err instanceof SyntaxError ? new Error('The file is not valid JSON.') : err);
    }
  });

  main.append(
    view.draft ? alert(`You are editing an unpublished draft (version ${view.draft.version}).`, 'info') : '',
    status,
    h('div', { class: 'ad-actions ad-no-print' },
      button('Save draft', async () => { if (await save()) { notify('Draft saved.'); reloadPage(); } }),
      button('Publish', async () => {
        if (!(await save())) return;
        if (!(await confirmDialog('Publish branding', 'Publish this branding for all users now?', 'Publish'))) return;
        try { await post('/api/v1/admin/branding/publish'); await loadBranding(); notify('Branding published.'); reloadPage(); } catch (err) { showError(err); }
      }, { variant: 'primary' }),
      view.draft ? button('Discard draft', async () => { await del('/api/v1/admin/branding/draft'); reloadPage(); }, { variant: 'ghost' }) : null,
      button('Roll back to previous', async () => {
        if (!(await confirmDialog('Roll back', 'Republish the previous published branding version?', 'Roll back'))) return;
        try { await post('/api/v1/admin/branding/rollback'); await loadBranding(); notify('Previous branding restored.'); reloadPage(); } catch (err) { showError(err); }
      }, { variant: 'outline' }),
      button('Reset to defaults', async () => {
        if (!(await confirmDialog('Reset branding', 'Publish the neutral default branding? The current version stays in history for rollback.', 'Reset', true))) return;
        try { await post('/api/v1/admin/branding/reset'); await loadBranding(); notify('Default branding published.'); reloadPage(); } catch (err) { showError(err); }
      }, { variant: 'ghost' }),
    ),
    h('div', { class: 'ad-two-col' },
      h('div', {}, section('Identity', fIdentity.el), section('Theme', h('p', { class: 'ad-muted' }, 'Colors are turned into complete light, dark and high-contrast themes that meet WCAG 2.2 AA. Combinations that cannot meet contrast are rejected.'), fTheme.el), section('Brand assets', h('div', { class: 'ad-asset-grid' }, ...assetRows)), section('Shell, email, documents and metadata', fShell.el)),
      h('div', {}, section('Preview', tabsHost, previewMsg, preview, h('div', { class: 'ad-form-actions' }, button('Refresh preview', () => renderPreview(), { variant: 'outline' }))),
        section('Import and export', h('p', { class: 'ad-muted' }, 'Export includes the configuration and images. Imports are validated and loaded into the draft.'), h('p', {}, exportBtn), h('label', { for: 'brand-import' }, button('Import branding file', () => importInput.click(), { variant: 'outline' })), importInput),
        section('History', simpleTable('Branding versions', [{ label: 'Version', numeric: true }, { label: 'Status' }, { label: 'Source' }, { label: 'Published' }], view.history.map((x) => [x.version, x.status, x.source, x.publishedAt ? dateTime(x.publishedAt) : '-']))))));
  await renderPreview();
}
