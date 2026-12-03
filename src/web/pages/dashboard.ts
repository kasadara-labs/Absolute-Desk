import { BarChart } from '@absoluteui/components/bar-chart';
import { StatCard } from '@absoluteui/components/stat-card';
import { plusIcon } from '@absoluteui/icons/set';
import { get } from '../lib/api.js';
import { h } from '../lib/dom.js';
import { relative } from '../lib/format.js';
import type { RouteMatch } from '../lib/router.js';
import { currentUser, hasRole, isStaff } from '../lib/session.js';
import { empty, errorPanel, linkButton, pageHeader, priorityBadge, section, spinner, statusBadge } from '../lib/ui.js';

function stat(label: string, value: number | string | null, href?: string, description?: string): HTMLElement {
  const host = h('div');
  StatCard.create(host, { label, value: value ?? '-', href, description });
  return host;
}

export async function renderDashboard(main: HTMLElement, _m: RouteMatch): Promise<void> {
  const me = currentUser()!;
  main.append(pageHeader(`Welcome, ${me.displayName.split(' ')[0]}`, 'Your requests, approvals and work at a glance.', linkButton('Create ticket', '/tickets/new', 'primary', plusIcon)));
  const loading = spinner();
  main.append(loading);
  try {
    const [d, recent] = await Promise.all([
      get<Record<string, Record<string, number> & Array<{ name: string; n: number }>>>('/api/v1/dashboard'),
      get<{ items: Array<{ id: string; number: string; subject: string; status: string; priority: string; updatedAt: string }> }>('/api/v1/tickets?scope=mine&pageSize=5&sort=updated_at'),
    ]);
    loading.remove();
    const e = d.employee!;
    main.append(section('My requests', h('div', { class: 'ad-grid' },
      stat('Open', e.open ?? 0, '/tickets?scope=mine&status=open&status=assigned&status=reopened'),
      stat('In progress', e.in_progress ?? 0, '/tickets?scope=mine&status=in_progress&status=on_hold'),
      stat('Waiting for me', e.awaiting_me ?? 0, '/tickets?scope=mine&status=awaiting_employee', 'Support needs your input'),
      stat('Pending approval', e.pending_approval ?? 0, '/tickets?scope=mine&status=pending_approval'),
      stat('Resolved', e.resolved ?? 0, '/tickets?scope=mine&status=resolved', 'Accept or reopen'),
    ), recent.items.length
      ? h('ul', { class: 'ad-list' }, ...recent.items.map((t) => h('li', {},
          h('span', {}, h('a', { href: `/tickets/${t.id}`, class: 'ad-ticket-number' }, t.number), ' ', t.subject),
          h('span', { class: 'ad-badges' }, statusBadge(t.status), priorityBadge(t.priority), h('span', { class: 'ad-muted' }, relative(t.updatedAt))))))
      : empty('No tickets yet', 'When you report an issue or request a service, it will appear here.', { label: 'Create ticket', href: '/tickets/new' })));

    if (d.manager && (hasRole('manager') || hasRole('admin'))) {
      const m = d.manager;
      main.append(section('Manager', h('div', { class: 'ad-grid' },
        stat('Pending approvals', m.pending_approvals ?? 0, '/approvals'),
        stat('Overdue approvals', m.overdue_approvals ?? 0, '/approvals'),
        stat('Direct reports: open tickets', m.reports_open ?? 0, '/tickets?scope=reports'),
        stat('Decisions in last 30 days', m.recent_decisions ?? 0, '/approvals?state=decided'))));
    }
    if (d.agent && isStaff()) {
      const a = d.agent;
      const cats = (d.categories as unknown as Array<{ name: string; n: number }>) ?? [];
      const chartHost = h('div');
      main.append(section('Support work', h('div', { class: 'ad-grid' },
        stat('Unassigned in my queues', a.unassigned ?? 0, '/tickets?scope=unassigned'),
        stat('Assigned to me', a.assigned_to_me ?? 0, '/tickets?scope=assigned'),
        stat('In progress', a.in_progress ?? 0, '/tickets?scope=team&status=in_progress'),
        stat('Awaiting employee', a.awaiting_employee ?? 0, '/tickets?scope=team&status=awaiting_employee'),
        stat('SLA breached (open)', a.sla_breached ?? 0, '/tickets?scope=team&sla=breached'),
        stat('Resolved today', a.resolved_today ?? 0)), cats.length ? chartHost : null));
      if (cats.length) BarChart.create(chartHost, { label: 'Open tickets by category', categories: cats.map((c) => c.name), series: [{ id: 'open', label: 'Open tickets', values: cats.map((c) => c.n) }], orientation: 'horizontal', valueAxis: { label: 'Tickets', tickCount: Math.min(5, Math.max(...cats.map((c) => c.n), 1)) }, height: Math.max(180, cats.length * 36), dataTable: 'toggle' });
    }
    if (d.admin && hasRole('admin')) {
      const a = d.admin;
      main.append(section('Organization', h('div', { class: 'ad-grid' },
        stat('Open tickets', a.open_total ?? 0, '/tickets?scope=all'),
        stat('Created in last 30 days', a.created_30d ?? 0),
        stat('Satisfaction (90 days)', a.satisfaction_90d ?? null, '/reports', 'Average rating out of 5'),
        stat('Approvals needing an approver', a.approvals_needing_approver ?? 0, '/admin/approvals'),
        stat('Failed emails', a.failed_emails ?? 0, '/admin/health'),
        stat('Active users', a.active_users ?? 0, '/admin/users'))));
    }
  } catch (err) {
    loading.replaceWith(errorPanel(err));
  }
}
