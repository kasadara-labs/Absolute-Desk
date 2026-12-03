import { Menu } from '@absoluteui/components/menu';
import { Sidebar, type SidebarItem } from '@absoluteui/components/sidebar';
import {
  auditIcon, bellIcon, bookIcon, buildingIcon, chartBarIcon, checkCircleIcon, clipboardIcon, inboxIcon, laptopIcon,
  layoutDashboardIcon, menuIcon, paletteIcon, plusIcon, queueIcon, serverIcon, settingsIcon, ticketIcon, userCheckIcon, usersIcon,
} from '@absoluteui/icons/set';
import { get, patch, post } from './lib/api.js';
import { branding, onBrandingChange, setThemePreference } from './lib/branding.js';
import { h } from './lib/dom.js';
import { navigate, setNavigateHook } from './lib/router.js';
import { currentUser, hasRole, isStaff } from './lib/session.js';
import { button, icon } from './lib/ui.js';

let sidebar: Sidebar | null = null;
let unreadEl: HTMLElement | null = null;

function navItems(): SidebarItem[] {
  const items: SidebarItem[] = [
    { id: 'dashboard', label: 'Dashboard', href: '/', icon: layoutDashboardIcon },
    { id: 'new', label: 'Create ticket', href: '/tickets/new', icon: plusIcon },
    { id: 'mine', label: 'My tickets', href: '/tickets?scope=mine', icon: ticketIcon },
    { id: 'catalog', label: 'Service catalog', href: '/catalog', icon: clipboardIcon },
    { id: 'kb', label: 'Knowledge base', href: '/kb', icon: bookIcon },
    { id: 'notifications', label: 'Notifications', href: '/notifications', icon: bellIcon },
  ];
  if (hasRole('manager') || hasRole('admin')) {
    items.push({ type: 'group', id: 'g-manager', label: 'Manager', items: [
      { id: 'approvals', label: 'Approvals', href: '/approvals', icon: checkCircleIcon },
      { id: 'reports-tickets', label: 'Team tickets', href: '/tickets?scope=reports', icon: usersIcon },
    ] });
  }
  if (isStaff()) {
    items.push({ type: 'group', id: 'g-support', label: 'IT support', items: [
      { id: 'queue', label: 'Ticket queue', href: '/tickets?scope=team', icon: queueIcon },
      { id: 'assigned', label: 'Assigned to me', href: '/tickets?scope=assigned', icon: userCheckIcon },
      { id: 'all', label: 'All authorized tickets', href: '/tickets?scope=all', icon: inboxIcon },
      { id: 'assets', label: 'IT assets', href: '/assets', icon: laptopIcon },
      { id: 'reports', label: 'Reports', href: '/reports', icon: chartBarIcon },
    ] });
  } else {
    items.push({ id: 'reports', label: 'Reports', href: '/reports', icon: chartBarIcon });
  }
  if (hasRole('admin')) {
    items.push({ type: 'group', id: 'g-admin', label: 'Administration', items: [
      { id: 'admin-users', label: 'Users and roles', href: '/admin/users', icon: usersIcon },
      { id: 'admin-teams', label: 'Support teams', href: '/admin/teams', icon: buildingIcon },
      { id: 'admin-config', label: 'Configuration', href: '/admin/config', icon: settingsIcon },
      { id: 'admin-branding', label: 'Branding and appearance', href: '/admin/branding', icon: paletteIcon },
      { id: 'admin-approvals', label: 'Approval queue', href: '/admin/approvals', icon: checkCircleIcon },
      { id: 'admin-audit', label: 'Audit logs', href: '/admin/audit', icon: auditIcon },
      { id: 'admin-health', label: 'System health', href: '/admin/health', icon: serverIcon },
    ] });
  }
  return items;
}

function activeId(path: string, search: string): string | null {
  const scope = new URLSearchParams(search).get('scope');
  if (path === '/') return 'dashboard';
  if (path === '/tickets/new') return 'new';
  if (path === '/tickets') return ({ mine: 'mine', team: 'queue', assigned: 'assigned', all: 'all', reports: 'reports-tickets', unassigned: 'queue' } as Record<string, string>)[scope ?? 'mine'] ?? 'mine';
  if (path.startsWith('/admin/')) return `admin-${path.split('/')[2]}`;
  const first = path.split('/')[1] ?? '';
  return ({ catalog: 'catalog', kb: 'kb', notifications: 'notifications', approvals: 'approvals', assets: 'assets', reports: 'reports' } as Record<string, string>)[first] ?? null;
}

function brandMark(): HTMLElement {
  const b = branding();
  const dark = window.matchMedia('(prefers-color-scheme: dark)').matches && document.documentElement.dataset.auiTheme?.includes('dark');
  const src = (dark ? b.assets.logoDark : null) ?? b.assets.logo ?? null;
  return h('a', { href: '/', class: 'ad-brand' },
    src ? h('img', { src, alt: b.identity.appName, class: 'ad-brand-logo' }) : h('span', { class: 'ad-brand-mark', 'aria-hidden': 'true' }, b.identity.shortName.slice(0, 1)),
    src ? null : h('span', { class: 'ad-brand-name' }, b.identity.appName));
}

export async function refreshUnread(): Promise<void> {
  if (!unreadEl) return;
  try {
    const r = await get<{ count: number }>('/api/v1/notifications/unread-count');
    unreadEl.textContent = r.count > 99 ? '99+' : String(r.count);
    unreadEl.hidden = r.count === 0;
    unreadEl.parentElement?.setAttribute('aria-label', r.count ? `Notifications, ${r.count} unread` : 'Notifications');
  } catch {
    // transient; the next poll retries
  }
}

export function renderShell(root: HTMLElement): HTMLElement {
  const me = currentUser()!;
  const main = h('main', { id: 'main', class: 'ad-main', tabindex: '-1' });
  const brandSlot = h('div', { class: 'ad-brand-slot' }, brandMark());
  onBrandingChange(() => brandSlot.replaceChildren(brandMark()));

  unreadEl = h('span', { class: 'ad-count', hidden: true });
  const bell = h('a', { href: '/notifications', class: 'ad-icon-link', 'aria-label': 'Notifications' }, icon(bellIcon), unreadEl);
  const userBtn = h('button', { type: 'button', class: 'ad-user-button', 'aria-label': `Account menu for ${me.displayName}` }, h('span', { class: 'ad-avatar', 'aria-hidden': 'true' }, me.displayName.slice(0, 1).toUpperCase()), h('span', { class: 'ad-user-name' }, me.displayName));
  userBtn.addEventListener('aui-select', async (e) => {
    const id = (e as CustomEvent<{ id: string }>).detail.id;
    if (id === 'profile') navigate('/profile');
    if (id.startsWith('theme-')) {
      const mode = id.slice(6) as 'system' | 'light' | 'dark';
      setThemePreference(mode);
      await patch('/api/v1/me/preferences', { themePreference: mode }).catch(() => {});
    }
    if (id === 'logout') {
      const r = await post<{ logoutUrl: string | null }>('/api/v1/auth/logout');
      location.assign(r.logoutUrl ?? '/signed-out');
    }
  });
  const menuToggle = button('Menu', () => sidebar?.toggle(), { variant: 'ghost', icon: menuIcon, ariaLabel: 'Toggle navigation' });
  menuToggle.classList.add('ad-nav-toggle');
  const header = h('header', { class: 'ad-topbar' }, menuToggle, brandSlot, h('div', { class: 'ad-topbar-spacer' }), bell, userBtn);

  const navHost = h('div', { class: 'ad-sidebar' });
  const items = navItems();
  const footer = h('footer', { class: 'ad-footer' });
  const renderFooter = () => {
    const b = branding();
    footer.hidden = !b.shell.showFooter;
    footer.replaceChildren(
      h('span', {}, [b.identity.copyright, b.identity.footerText].filter(Boolean).join(' - ')),
      b.shell.supportUrl ? h('a', { href: b.shell.supportUrl, rel: 'noopener noreferrer', target: '_blank' }, 'Get help') : '',
      b.shell.supportEmail ? h('a', { href: `mailto:${b.shell.supportEmail}` }, b.shell.supportEmail) : '',
      h('a', { href: '/notices' }, 'Notices'),
      b.shell.showPoweredBy ? h('span', { class: 'ad-muted' }, 'Powered by Absolute Desk') : '',
    );
  };
  renderFooter();
  onBrandingChange(renderFooter);

  const skip = h('a', { href: '#main', class: 'ad-skip' }, 'Skip to main content');
  skip.addEventListener('click', (e) => {
    e.preventDefault();
    main.focus();
  });
  root.replaceChildren(skip, header, h('div', { class: 'ad-body' }, navHost, h('div', { class: 'ad-content' }, main, footer)));
  Menu.create(userBtn, {
    label: 'Account',
    items: [
      { id: 'profile', label: 'Profile and preferences' },
      { id: 'theme-system', label: 'Theme: follow system' },
      { id: 'theme-light', label: 'Theme: light' },
      { id: 'theme-dark', label: 'Theme: dark' },
      { type: 'separator' },
      { id: 'logout', label: 'Sign out' },
    ],
  });
  sidebar = Sidebar.create(navHost, { label: 'Main navigation', items, expanded: items.filter((i) => i.type === 'group').map((i) => i.id), collapsible: false, breakpoint: 900 });
  navHost.addEventListener('aui-navigate', () => {
    if (window.innerWidth < 900) sidebar?.close();
  });

  let firstNavigation = true;
  setNavigateHook((path, title) => {
    const id = activeId(path, location.search);
    const known = (list: SidebarItem[]): string[] => list.flatMap((i) => (i.type === 'group' ? known([...i.items]) : [i.id]));
    if (id && known(items).includes(id)) sidebar?.select(id);
    document.title = `${title} - ${branding().identity.appName}`;
    // Move focus to the new page heading on in-app navigation (not on first load, where the skip link comes first).
    if (firstNavigation) firstNavigation = false;
    else requestAnimationFrame(() => (main.querySelector('h1') as HTMLElement | null)?.focus({ preventScroll: true }));
    void refreshUnread();
  });
  void refreshUnread();
  setInterval(() => void refreshUnread(), 60_000);
  return main;
}
