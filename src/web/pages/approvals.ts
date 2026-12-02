import { Tabs } from '@absoluteui/components/tabs';
import { get, post } from '../lib/api.js';
import { h } from '../lib/dom.js';
import { dateTime, priorityLabel, relative, typeLabel } from '../lib/format.js';
import { navigate, type RouteMatch } from '../lib/router.js';
import { badge, button, empty, errorPanel, formDialog, notify, pageHeader, simpleTable, spinner } from '../lib/ui.js';

interface Approval { id: string; state: string; dueAt: string | null; decidedAt: string | null; comment: string | null; createdAt: string; overdue: boolean; ticket: { id: string; number: string; subject: string; type: string; priority: string; requesterName: string; beneficiaryName: string; serviceName: string | null } }

export async function renderApprovals(main: HTMLElement, m: RouteMatch): Promise<void> {
  main.append(pageHeader('Approvals', 'Requests waiting for your decision. You cannot approve your own requests.'));
  const tabsHost = h('div');
  const body = h('div');
  main.append(tabsHost, body);
  let state = m.query.get('state') === 'decided' ? 'decided' : 'pending';
  Tabs.create(tabsHost, { label: 'Approval views', tabs: [{ id: 'pending', label: 'Pending' }, { id: 'decided', label: 'Decided by me' }], value: state, activation: 'manual' });
  tabsHost.addEventListener('aui-change', (e) => {
    state = (e as CustomEvent<{ value: string }>).detail.value;
    void load();
  });
  async function load(): Promise<void> {
    body.replaceChildren(spinner());
    try {
      const r = await get<{ items: Approval[] }>(`/api/v1/approvals?state=${state}`);
      if (!r.items.length) return void body.replaceChildren(empty(state === 'pending' ? 'Nothing to approve' : 'No decisions yet', state === 'pending' ? 'You have no pending approval requests.' : 'Approvals you decide will appear here.'));
      const decide = (a: Approval, decision: 'approve' | 'reject') => formDialog({
        title: `${decision === 'approve' ? 'Approve' : 'Reject'} ${a.ticket.number}`, submitLabel: decision === 'approve' ? 'Approve' : 'Reject', danger: decision === 'reject',
        fields: [{ kind: 'textarea', name: 'comment', label: decision === 'reject' ? 'Reason' : 'Comment (optional)', required: decision === 'reject' }],
        onSubmit: async (v) => {
          await post(`/api/v1/approvals/${a.id}/decision`, { decision, comment: v.comment || undefined });
          notify(decision === 'approve' ? 'Request approved.' : 'Request rejected.');
          navigate(`/approvals?state=${state}`, true);
        },
      });
      body.replaceChildren(simpleTable('Approvals', [{ label: 'Ticket' }, { label: 'Request' }, { label: 'For' }, { label: 'Priority' }, { label: state === 'pending' ? 'Due' : 'Decision' }, { label: 'Actions' }], r.items.map((a) => [
        h('a', { href: `/tickets/${a.ticket.id}`, class: 'ad-ticket-number' }, a.ticket.number),
        h('span', {}, a.ticket.subject, h('div', { class: 'ad-muted' }, `${a.ticket.serviceName ?? typeLabel(a.ticket.type)} - requested by ${a.ticket.requesterName}`)),
        a.ticket.beneficiaryName,
        priorityLabel(a.ticket.priority),
        state === 'pending' ? h('span', {}, a.dueAt ? relative(a.dueAt) : '-', a.overdue ? badge('Overdue', 'error') : null) : h('span', {}, badge(a.state, a.state === 'approved' ? 'success' : 'error'), ' ', dateTime(a.decidedAt)),
        state === 'pending' ? h('span', { class: 'ad-actions' }, button('Approve', () => decide(a, 'approve'), { variant: 'primary', size: 'sm' }), button('Reject', () => decide(a, 'reject'), { variant: 'danger', size: 'sm' })) : a.comment ?? '',
      ])));
    } catch (err) {
      body.replaceChildren(errorPanel(err));
    }
  }
  await load();
}
