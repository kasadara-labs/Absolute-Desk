import { get, post, qs } from '../lib/api.js';
import { h } from '../lib/dom.js';
import { dateTime, relative } from '../lib/format.js';
import { navigate, type RouteMatch, updateQuery } from '../lib/router.js';
import { badge, buildForm, button, definitionList, empty, errorPanel, formDialog, notify, pageHeader, section, showError, simpleTable, spinner } from '../lib/ui.js';

export async function renderAdminApprovals(main: HTMLElement, _m: RouteMatch): Promise<void> {
  main.append(pageHeader('Approval queue', 'Approvals that need an approver, and overdue approvals. Requests are never auto-approved.'));
  const body = h('div', {}, spinner());
  main.append(body);
  try {
    const r = await get<{ items: Array<{ id: string; state: string; routingReason: string | null; dueAt: string | null; createdAt: string; approverName: string | null; ticket: { id: string; number: string; subject: string; requesterName: string; beneficiaryName: string } }> }>('/api/v1/admin/approvals');
    if (!r.items.length) return void body.replaceChildren(empty('Queue is empty', 'Every pending approval has a valid approver and is on time.'));
    body.replaceChildren(simpleTable('Approval queue', [{ label: 'Ticket' }, { label: 'Requested by / for' }, { label: 'State' }, { label: 'Reason' }, { label: 'Since' }, { label: '' }], r.items.map((a) => [
      h('a', { href: `/tickets/${a.ticket.id}` }, `${a.ticket.number}: ${a.ticket.subject}`), `${a.ticket.requesterName} / ${a.ticket.beneficiaryName}`,
      a.state === 'needs_approver' ? badge('Needs approver', 'error') : badge(`Overdue (${a.approverName})`, 'warning'), a.routingReason ?? '-', relative(a.createdAt),
      button('Reassign', () => formDialog({
        title: `Reassign approval for ${a.ticket.number}`, submitLabel: 'Reassign', description: 'The approver cannot be the requester or the person the request is for.',
        fields: [{ kind: 'user', name: 'approverId', label: 'New approver', required: true }, { kind: 'textarea', name: 'reason', label: 'Reason', required: true }],
        onSubmit: async (v) => { await post(`/api/v1/admin/approvals/${a.id}/reassign`, v); notify('Approval reassigned.'); navigate('/admin/approvals', true); },
      }), { size: 'sm', variant: 'primary' }),
    ])));
  } catch (err) {
    body.replaceChildren(errorPanel(err));
  }
}

export async function renderAudit(main: HTMLElement, m: RouteMatch): Promise<void> {
  main.append(pageHeader('Audit logs', 'Append-only record of sign-ins, role changes, ticket mutations, approvals and configuration changes.'));
  const filters = buildForm([
    { kind: 'text', name: 'action', label: 'Action starts with', value: m.query.get('action') ?? '', placeholder: 'for example role. or ticket.' },
    { kind: 'text', name: 'entityType', label: 'Entity type', value: m.query.get('entityType') ?? '' },
    { kind: 'text', name: 'entityId', label: 'Entity ID', value: m.query.get('entityId') ?? '' },
    { kind: 'date', name: 'from', label: 'From', value: m.query.get('from') ?? '' },
    { kind: 'date', name: 'to', label: 'To', value: m.query.get('to') ?? '' },
  ]);
  filters.el.classList.add('ad-form-row');
  const body = h('div');
  let page = Number(m.query.get('page') ?? 1) || 1;
  main.append(section(null, filters.el, h('div', { class: 'ad-form-actions' }, button('Apply filters', () => { page = 1; return load(); }, { variant: 'primary' }))), body);
  async function load(): Promise<void> {
    const v = filters.values<Record<string, string | null>>();
    const query = qs({ ...v, page, pageSize: 50 });
    updateQuery(new URLSearchParams(query.slice(1)));
    body.replaceChildren(spinner());
    try {
      const r = await get<{ items: Array<{ eventId: string; action: string; entityType: string; entityId: string | null; before: unknown; after: unknown; clientIp: string | null; correlationId: string | null; createdAt: string; actorName: string }>; total: number }>(`/api/v1/admin/audit${query}`);
      if (!r.items.length) return void body.replaceChildren(empty('No audit events', 'No events match these filters.'));
      const pages = Math.ceil(r.total / 50);
      body.replaceChildren(simpleTable(`Audit events (${r.total})`, [{ label: 'Time' }, { label: 'Actor' }, { label: 'Action' }, { label: 'Entity' }, { label: 'Change' }, { label: 'Source' }], r.items.map((e) => [
        dateTime(e.createdAt), e.actorName, e.action, `${e.entityType}${e.entityId ? ` ${e.entityId}` : ''}`,
        h('details', {}, h('summary', {}, 'Details'), h('pre', { class: 'ad-prose' }, JSON.stringify({ before: e.before, after: e.after }, null, 2))),
        h('span', { class: 'ad-muted' }, `${e.clientIp ?? '-'} / ${e.correlationId?.slice(0, 8) ?? '-'}`),
      ])), h('div', { class: 'ad-form-actions' },
        button('Previous', () => { page--; return load(); }, { disabled: page <= 1, variant: 'outline' }), h('span', {}, `Page ${page} of ${pages}`), button('Next', () => { page++; return load(); }, { disabled: page >= pages, variant: 'outline' })));
    } catch (err) {
      body.replaceChildren(errorPanel(err));
    }
  }
  await load();
}

export async function renderHealth(main: HTMLElement, _m: RouteMatch): Promise<void> {
  main.append(pageHeader('System health', 'Application, database, background jobs and email delivery.', button('Refresh', () => navigate('/admin/health', true), { variant: 'outline' })));
  const body = h('div', {}, spinner());
  main.append(body);
  try {
    const [hl, failed] = await Promise.all([
      get<{ application: Record<string, string | number>; database: { ok: boolean; latencyMs: number; server: string; size: string; migrations: Array<{ name: string; applied_at: string }> }; jobs: Array<{ name: string; state: string; n: number }>; outbox: Array<{ status: string; n: number }>; activeSessions: number; email: { enabled: boolean } }>('/api/v1/admin/health'),
      get<{ items: Array<{ id: string; template: string; recipient: string; attempts: number; lastError: string | null; createdAt: string }> }>('/api/v1/admin/outbox?status=failed'),
    ]);
    body.replaceChildren(
      h('div', { class: 'ad-grid ad-grid-wide' },
        section('Application', definitionList([['Version', String(hl.application.version)], ['Environment', String(hl.application.environment)], ['Uptime', `${Math.round(Number(hl.application.uptimeSeconds) / 60)} min`], ['Runtime', String(hl.application.node)], ['Active sessions', String(hl.activeSessions)]])),
        section('Database', definitionList([['Status', hl.database.ok ? 'Reachable' : 'Unavailable'], ['Latency', `${hl.database.latencyMs} ms`], ['Server', hl.database.server], ['Size', hl.database.size], ['Migrations', hl.database.migrations.map((x) => x.name).join(', ')]])),
        section('Email', definitionList([['Delivery', hl.email.enabled ? 'Enabled' : 'Disabled (in-app notifications only)'], ...hl.outbox.map((o) => [o.status, String(o.n)] as [string, string])]))),
      section('Background jobs (last 24 hours)', hl.jobs.length ? simpleTable('Jobs', [{ label: 'Job' }, { label: 'State' }, { label: 'Count', numeric: true }], hl.jobs.map((j) => [j.name, j.state, j.n])) : h('p', { class: 'ad-muted' }, 'No job runs recorded yet. Check that the worker service is running.')),
      section('Failed emails', failed.items.length ? simpleTable('Failed emails', [{ label: 'Event' }, { label: 'Recipient' }, { label: 'Attempts', numeric: true }, { label: 'Last error' }, { label: '' }], failed.items.map((f) => [f.template, f.recipient, f.attempts, f.lastError ?? '-', button('Retry', async () => { try { await post(`/api/v1/admin/outbox/${f.id}/retry`); notify('Email queued for retry.'); navigate('/admin/health', true); } catch (err) { showError(err); } }, { size: 'sm' })])) : h('p', { class: 'ad-muted' }, 'No failed emails.')),
    );
  } catch (err) {
    body.replaceChildren(errorPanel(err));
  }
}
