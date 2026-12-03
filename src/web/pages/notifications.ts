import { get, post } from '../lib/api.js';
import { h } from '../lib/dom.js';
import { dateTime, relative } from '../lib/format.js';
import { navigate, type RouteMatch } from '../lib/router.js';
import { button, empty, errorPanel, pageHeader, section, showError, spinner } from '../lib/ui.js';
import { refreshUnread } from '../shell.js';

export async function renderNotifications(main: HTMLElement, m: RouteMatch): Promise<void> {
  const unreadOnly = m.query.get('unread') === 'true';
  main.append(pageHeader('Notifications', undefined,
    button(unreadOnly ? 'Show all' : 'Show unread only', () => navigate(unreadOnly ? '/notifications' : '/notifications?unread=true'), { variant: 'outline' }),
    button('Mark all as read', async () => { try { await post('/api/v1/notifications/read-all'); await refreshUnread(); navigate(location.pathname + location.search, true); } catch (err) { showError(err); } })));
  const body = h('div');
  main.append(body);
  body.append(spinner());
  try {
    const r = await get<{ items: Array<{ id: string; title: string; link: string | null; read: boolean; createdAt: string }> }>(`/api/v1/notifications?pageSize=100${unreadOnly ? '&unread=true' : ''}`);
    if (!r.items.length) return void body.replaceChildren(empty(unreadOnly ? 'All caught up' : 'No notifications', 'Updates about your tickets and approvals will appear here.'));
    body.replaceChildren(section(null, h('ul', { class: 'ad-list' }, ...r.items.map((n) => {
      const link = h('a', { href: n.link ?? '#', class: n.read ? '' : 'ad-unread' }, n.title);
      link.addEventListener('click', () => { if (!n.read) void post(`/api/v1/notifications/${n.id}/read`, { read: true }).then(refreshUnread); });
      return h('li', {}, h('span', {}, n.read ? '' : h('span', { class: 'ad-sr-only' }, 'Unread: '), link), h('span', { class: 'ad-actions' },
        h('time', { class: 'ad-muted', datetime: n.createdAt, title: dateTime(n.createdAt) }, relative(n.createdAt)),
        button(n.read ? 'Mark unread' : 'Mark read', async () => { await post(`/api/v1/notifications/${n.id}/read`, { read: !n.read }); await refreshUnread(); navigate(location.pathname + location.search, true); }, { variant: 'ghost', size: 'sm' })));
    }))));
  } catch (err) {
    body.replaceChildren(errorPanel(err));
  }
}
