import { get } from '../lib/api.js';
import { h } from '../lib/dom.js';
import { typeLabel } from '../lib/format.js';
import type { RouteMatch } from '../lib/router.js';
import { badge, empty, errorPanel, linkButton, pageHeader, spinner } from '../lib/ui.js';

export async function renderCatalog(main: HTMLElement, _m: RouteMatch): Promise<void> {
  main.append(pageHeader('Service catalog', 'Choose a service to start a request with the right details already filled in.', linkButton('Report an issue', '/tickets/new', 'outline')));
  const loading = spinner();
  main.append(loading);
  try {
    const r = await get<{ items: Array<{ id: string; name: string; description: string; type: string; categoryName: string; teamName: string | null; requiresApproval: boolean }> }>('/api/v1/catalog/services');
    loading.remove();
    if (!r.items.length) return void main.append(empty('No services available', 'Your administrators have not published any services yet.', { label: 'Create a ticket', href: '/tickets/new' }));
    main.append(h('div', { class: 'ad-card-list' }, ...r.items.map((s) => h('article', { class: 'ad-service-card' },
      h('h2', {}, s.name),
      h('div', { class: 'ad-badges' }, badge(typeLabel(s.type)), badge(s.categoryName, 'info'), s.requiresApproval ? badge('Approval required', 'warning') : null),
      h('p', { class: 'ad-muted' }, s.description),
      linkButton('Request', `/tickets/new?service=${s.id}`, 'primary')))));
  } catch (err) {
    loading.replaceWith(errorPanel(err));
  }
}
