import { Rating } from '@absoluteui/components/rating';
import { paperclipIcon } from '@absoluteui/icons/set';
import { IMPACTS, IMPACT_LABELS, PRIORITIES, URGENCIES, URGENCY_LABELS } from '../../shared/domain.js';
import { ApiError, get, patch, post, put } from '../lib/api.js';
import { branding } from '../lib/branding.js';
import { h } from '../lib/dom.js';
import { bytes, dateTime, minutes, priorityLabel, relative, statusLabel, typeLabel } from '../lib/format.js';
import { renderMarkdown } from '../lib/markdown.js';
import { navigate, type RouteMatch } from '../lib/router.js';
import { isStaff } from '../lib/session.js';
import {
  alert, badge, buildForm, button, definitionList, errorMessage, errorPanel, formDialog, icon, notify, pageHeader,
  priorityBadge, section, showError, spinner, statusBadge,
} from '../lib/ui.js';
import { uploadFiles } from './ticket-new.js';

interface Detail {
  id: string; number: string; type: string; subject: string; description: string; status: string; approvalState: string;
  impact: string; urgency: string; priority: string; priorityOverridden: boolean; isSensitive: boolean; tags: string[];
  categoryId: string; categoryName: string; subcategoryName: string | null; serviceName: string | null;
  requester: { id: string; name: string }; beneficiary: { id: string; name: string }; createdBy: { id: string; name: string };
  assignee: { id: string; name: string } | null; team: { id: string; name: string } | null; departmentName: string | null;
  asset: { id: string; tag: string; type: string } | null; resolutionSummary: string | null; firstResponseAt: string | null;
  resolvedAt: string | null; closedAt: string | null; reopenCount: number; parentTicket: { id: string; number: string } | null;
  version: number; createdAt: string; updatedAt: string;
  sla: null | { policyName: string; responseDueAt: string; firstResponseAt: string | null; responseBreachedAt: string | null; resolutionDueAt: string | null; resolutionBreachedAt: string | null; resolutionConsumedMinutes: number; resolutionTargetMinutes: number; paused: boolean; stopped: boolean };
  approvals: Array<{ id: string; cycle: number; state: string; approverName: string | null; decidedAt: string | null; comment: string | null; dueAt: string | null; routingReason: string | null; canDecide: boolean }>;
  feedback: { rating: number; comment: string | null; isMine: boolean } | null;
  permissions: { canWork: boolean; isParticipant: boolean; actions: string[] };
}

interface Timeline {
  comments: Array<{ id: string; body: string; isInternal: boolean; createdAt: string; author: { id: string; name: string } }>;
  events: Array<{ id: string; event: string; from: Record<string, unknown> | null; to: Record<string, unknown> | null; reason: string | null; createdAt: string; actorName: string }>;
  attachments: Array<{ id: string; fileName: string; contentType: string; size: number; createdAt: string; isInternal: boolean; uploadedBy: string }>;
}

function eventText(e: Timeline['events'][number]): string {
  const to = e.to ?? {};
  const from = e.from ?? {};
  switch (e.event) {
    case 'created': return 'created the ticket';
    case 'claimed': return 'claimed the ticket';
    case 'assigned': return to.assigneeId ? 'assigned the ticket' : 'unassigned the ticket';
    case 'transferred': return `transferred the ticket${to.teamName ? ` to ${String(to.teamName)}` : ''}`;
    case 'priority_changed': return `changed priority from ${priorityLabel(String(from.priority))} to ${priorityLabel(String(to.priority))}`;
    case 'updated': return `updated ${Object.keys(to).map((k) => k.replace(/_id$/, '').replace(/_/g, ' ')).join(', ')}`;
    case 'approval_requested': return to.needsApprover ? 'requested approval (an administrator must assign an approver)' : 'requested approval';
    case 'approval_approved': return 'approved the request';
    case 'approval_rejected': return 'rejected the request';
    case 'approval_reassigned': return 'reassigned the approval';
    case 'approval_invalidated': return 'invalidated the previous approval';
    case 'attachments_added': return `attached ${Array.isArray(to.files) ? (to.files as string[]).join(', ') : 'files'}`;
    case 'feedback_given': return `rated the support ${String(to.rating)} of 5`;
    case 'follow_up_created': return `created follow-up ticket ${String(to.number)}`;
    case 'previous_resolution': return `superseded an earlier resolution: ${String(to.summary ?? '')}`;
    case 'status_auto_closed': return 'closed the ticket automatically';
    case 'status_employee_replied': return 'replied; the ticket returned to In progress';
    default:
      if (e.event.startsWith('sla_')) return `SLA ${e.event.replace('sla_', '').replace(/_/g, ' ')}`;
      if (e.event.startsWith('status_')) return `changed status to ${statusLabel(String(to.status))}`;
      return e.event.replace(/_/g, ' ');
  }
}

const ACTION_LABELS: Record<string, string> = { start: 'Start work', hold: 'Put on hold', await_employee: 'Ask employee', resume: 'Resume', resolve: 'Resolve', accept: 'Accept resolution', reopen: 'Reopen', cancel: 'Cancel ticket' };

export async function renderTicketDetail(main: HTMLElement, m: RouteMatch): Promise<void> {
  const id = m.params.id!;
  const loading = spinner();
  main.append(loading);
  let d: Detail;
  let tl: Timeline;
  try {
    [d, tl] = await Promise.all([get<Detail>(`/api/v1/tickets/${id}`), get<Timeline>(`/api/v1/tickets/${id}/timeline`)]);
  } catch (err) {
    loading.replaceWith(errorPanel(err));
    return;
  }
  loading.remove();
  const reload = () => navigate(`/tickets/${id}`, true);
  const can = (a: string) => d.permissions.actions.includes(a);
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      notify(ok);
      reload();
    } catch (err) {
      if (err instanceof ApiError && err.problem.code === 'version_conflict') {
        notify('Someone else changed this ticket. The latest version has been loaded.', 'warning');
        reload();
      }
      else showError(err);
    }
  };
  const act = (action: string, extra: Record<string, unknown> = {}) => post(`/api/v1/tickets/${id}/actions`, { action, version: d.version, ...extra });
  const reasonDialog = (action: string, title: string, label: string) => formDialog({
    title, submitLabel: ACTION_LABELS[action] ?? 'Save', danger: action === 'cancel', fields: [{ kind: 'textarea', name: 'reason', label, required: true, maxLength: 4000 }],
    onSubmit: async (v) => {
      await act(action, { reason: v.reason });
      notify('Ticket updated.');
      reload();
    },
  });

  const actions: Array<HTMLElement> = [];
  if (can('claim')) actions.push(button('Claim', () => run(() => post(`/api/v1/tickets/${id}/claim`, { version: d.version }), 'You are now assigned.'), { variant: 'primary' }));
  if (can('start')) actions.push(button('Start work', () => run(() => act('start'), 'Work started.'), { variant: 'primary' }));
  if (can('resume')) actions.push(button('Resume', () => run(() => act('resume'), 'Work resumed.')));
  if (can('resolve')) actions.push(button('Resolve', () => formDialog({ title: 'Resolve ticket', submitLabel: 'Resolve', fields: [{ kind: 'textarea', name: 'resolutionSummary', label: 'Resolution summary', required: true, maxLength: 10000, description: 'Visible to the employee.' }], onSubmit: async (v) => { await act('resolve', { resolutionSummary: v.resolutionSummary }); notify('Ticket resolved.'); reload(); } }), { variant: 'primary' }));
  if (can('accept')) actions.push(button('Accept resolution', () => run(() => act('accept'), 'Thank you. The ticket is closed.'), { variant: 'primary' }));
  if (can('reopen')) actions.push(button('Reopen', () => reasonDialog('reopen', 'Reopen ticket', 'Why did the resolution not work?')));
  if (can('follow_up')) actions.push(button('Create follow-up', () => formDialog({ title: 'Create a follow-up ticket', description: 'The reopen window has passed. A new ticket linked to this one will be created.', submitLabel: 'Create follow-up', fields: [{ kind: 'textarea', name: 'description', label: 'What is still wrong?', required: true }], onSubmit: async (v) => { const r = await post<{ id: string; number: string }>(`/api/v1/tickets/${id}/follow-up`, { description: v.description }); notify(`Follow-up ${r.number} created.`); navigate(`/tickets/${r.id}`); } })));
  if (can('hold')) actions.push(button('Put on hold', () => reasonDialog('hold', 'Put on hold', 'Reason')));
  if (can('await_employee')) actions.push(button('Ask employee', () => reasonDialog('await_employee', 'Request information from the employee', 'What information is needed?')));
  if (can('assign')) actions.push(button('Assign', async () => {
    if (!d.team) return notify('Transfer the ticket to a team first.', 'warning');
    const members = await get<{ items: Array<{ id: string; displayName: string; openCount: number }> }>(`/api/v1/teams/${d.team.id}/members`);
    formDialog({ title: 'Assign ticket', submitLabel: 'Assign', fields: [{ kind: 'select', name: 'assigneeId', label: `Agent in ${d.team.name}`, required: true, options: [{ value: '__none', label: 'Unassigned' }, ...members.items.map((u) => ({ value: u.id, label: `${u.displayName} (${u.openCount} open)` }))], value: d.assignee?.id ?? null }], onSubmit: async (v) => { await post(`/api/v1/tickets/${id}/assign`, { assigneeId: v.assigneeId === '__none' ? null : v.assigneeId, version: d.version }); notify('Assignment updated.'); reload(); } });
  }));
  if (can('transfer')) actions.push(button('Transfer', async () => {
    const teams = await get<{ items: Array<{ id: string; name: string }> }>('/api/v1/teams');
    formDialog({ title: 'Transfer to another team', submitLabel: 'Transfer', fields: [{ kind: 'select', name: 'teamId', label: 'Support team', required: true, options: teams.items.filter((t) => t.id !== d.team?.id).map((t) => ({ value: t.id, label: t.name })) }, { kind: 'textarea', name: 'reason', label: 'Reason', required: true }], onSubmit: async (v) => { await post(`/api/v1/tickets/${id}/transfer`, { teamId: v.teamId, reason: v.reason, version: d.version }); notify('Ticket transferred.'); navigate(isStaff() ? '/tickets?scope=team' : '/'); } });
  }));
  if (can('priority')) actions.push(button('Change priority', () => formDialog({ title: 'Override priority', submitLabel: 'Change priority', fields: [{ kind: 'select', name: 'priority', label: 'Priority', required: true, options: PRIORITIES.map((p) => ({ value: p, label: priorityLabel(p) })), value: d.priority }, { kind: 'textarea', name: 'reason', label: 'Reason', required: true }], onSubmit: async (v) => { await post(`/api/v1/tickets/${id}/priority`, { priority: v.priority, reason: v.reason, version: d.version }); notify('Priority changed. SLA targets were recalculated.'); reload(); } })));
  if (can('edit')) actions.push(button('Edit', () => formDialog({
    title: 'Edit ticket', submitLabel: 'Save changes',
    description: d.approvalState === 'approved' || d.approvalState === 'pending' ? 'Changing who the request is for may require a new approval.' : undefined,
    fields: [
      { kind: 'text', name: 'subject', label: 'Subject', value: d.subject, required: true, maxLength: 200 },
      { kind: 'textarea', name: 'description', label: 'Description', value: d.description, required: true, rows: 6 },
      { kind: 'select', name: 'impact', label: 'Impact', options: IMPACTS.map((i) => ({ value: i, label: IMPACT_LABELS[i] })), value: d.impact },
      { kind: 'select', name: 'urgency', label: 'Urgency', options: URGENCIES.map((u) => ({ value: u, label: URGENCY_LABELS[u] })), value: d.urgency },
      { kind: 'user', name: 'beneficiaryId', label: 'Requested for', value: { id: d.beneficiary.id, label: d.beneficiary.name } },
      { kind: 'text', name: 'tags', label: 'Tags', value: d.tags.join(', ') },
      { kind: 'switch', name: 'isSensitive', label: 'Restricted visibility', checked: d.isSensitive },
    ],
    onSubmit: async (v) => {
      await patch(`/api/v1/tickets/${id}`, { subject: v.subject, description: v.description, impact: v.impact, urgency: v.urgency, beneficiaryId: v.beneficiaryId || d.beneficiary.id, tags: String(v.tags ?? '').split(',').map((t) => t.trim()).filter(Boolean), isSensitive: v.isSensitive, version: d.version });
      notify('Ticket updated.');
      reload();
    },
  }), { variant: 'outline' }));
  if (can('cancel')) actions.push(button('Cancel ticket', () => reasonDialog('cancel', 'Cancel ticket', 'Reason for cancelling'), { variant: 'ghost' }));
  actions.push(button('Print', () => window.print(), { variant: 'ghost' }));

  const b = branding();
  main.append(
    h('div', { class: 'ad-print-header' }, h('strong', {}, b.identity.appName), b.documents.printHeader ? h('div', {}, b.documents.printHeader) : null),
    pageHeader(`${d.number}: ${d.subject}`, undefined),
    h('div', { class: 'ad-badges', style: undefined }, statusBadge(d.status), priorityBadge(d.priority), badge(typeLabel(d.type)), d.isSensitive ? badge('Restricted', 'warning') : null, d.sla?.responseBreachedAt || d.sla?.resolutionBreachedAt ? badge('SLA breached', 'error') : null),
    h('div', { class: 'ad-actions ad-no-print', style: undefined }, ...actions),
  );
  (main.querySelector('.ad-badges') as HTMLElement).style.setProperty('margin-bottom', 'var(--aui-space-3)');
  (main.querySelector('.ad-actions.ad-no-print') as HTMLElement).style.setProperty('margin-bottom', 'var(--aui-space-5)');

  const left = h('div');
  const right = h('div');
  main.append(h('div', { class: 'ad-two-col' }, left, right));

  if (d.status === 'awaiting_employee' && d.permissions.isParticipant) left.append(alert('The support team is waiting for information from you. Reply below to continue.', 'warning'));
  if (d.status === 'resolved' && d.permissions.isParticipant) left.append(alert('This ticket has been resolved. Accept the resolution, or reopen the ticket if the problem continues.', 'info'));

  const desc = h('div', { class: 'ad-prose' });
  desc.append(renderMarkdown(d.description));
  left.append(section('Description', desc));
  if (d.resolutionSummary && ['resolved', 'closed'].includes(d.status)) {
    const r = h('div', { class: 'ad-prose' });
    r.append(renderMarkdown(d.resolutionSummary));
    left.append(section('Resolution', r));
  }

  if (d.approvals.length) {
    const list = h('ul', { class: 'ad-list' });
    for (const a of d.approvals) {
      const li = h('li', {}, h('div', {},
        h('strong', {}, `Cycle ${a.cycle}: `), a.approverName ?? 'Approver to be assigned', ' ', badge(a.state.replace('_', ' '), a.state === 'approved' ? 'success' : a.state === 'rejected' ? 'error' : a.state === 'pending' ? 'warning' : 'neutral'),
        a.comment ? h('div', { class: 'ad-muted' }, a.comment) : null,
        a.routingReason ? h('div', { class: 'ad-muted' }, a.routingReason) : null,
        a.decidedAt ? h('div', { class: 'ad-muted' }, `Decided ${dateTime(a.decidedAt)}`) : a.dueAt && a.state === 'pending' ? h('div', { class: 'ad-muted' }, `Due ${dateTime(a.dueAt)}`) : null));
      if (a.canDecide) {
        li.append(h('div', { class: 'ad-actions' },
          button('Approve', () => formDialog({ title: 'Approve request', submitLabel: 'Approve', fields: [{ kind: 'textarea', name: 'comment', label: 'Comment (optional)' }], onSubmit: async (v) => { await post(`/api/v1/approvals/${a.id}/decision`, { decision: 'approve', comment: v.comment || undefined }); notify('Request approved.'); reload(); } }), { variant: 'primary' }),
          button('Reject', () => formDialog({ title: 'Reject request', submitLabel: 'Reject', danger: true, fields: [{ kind: 'textarea', name: 'comment', label: 'Reason', required: true }], onSubmit: async (v) => { await post(`/api/v1/approvals/${a.id}/decision`, { decision: 'reject', comment: v.comment }); notify('Request rejected.'); reload(); } }), { variant: 'danger' })));
      }
      list.append(li);
    }
    left.append(section('Approvals', list));
  }

  // Activity: comments, events and files in time order.
  type Entry = { at: string; node: HTMLElement };
  const entries: Entry[] = [];
  for (const c of tl.comments) {
    const body = h('div', { class: 'ad-prose' });
    body.append(renderMarkdown(c.body));
    entries.push({ at: c.createdAt, node: h('li', { class: c.isInternal ? 'ad-internal' : '' }, h('div', { class: 'ad-timeline-meta' }, h('strong', {}, c.author.name), c.isInternal ? badge('Internal note', 'warning') : null, h('time', { datetime: c.createdAt, title: dateTime(c.createdAt) }, relative(c.createdAt))), body) });
  }
  for (const e of tl.events) {
    entries.push({ at: e.createdAt, node: h('li', { class: 'ad-event' }, h('div', { class: 'ad-timeline-meta' }, h('strong', {}, e.actorName), h('span', {}, eventText(e)), h('time', { datetime: e.createdAt, title: dateTime(e.createdAt) }, relative(e.createdAt))), e.reason ? h('div', {}, e.reason) : null) });
  }
  const files = tl.attachments.length
    ? h('ul', { class: 'ad-list' }, ...tl.attachments.map((f) => h('li', {}, h('span', {}, icon(paperclipIcon), ' ', h('a', { href: `/api/v1/attachments/${f.id}`, download: f.fileName }, f.fileName), f.isInternal ? ' (internal)' : ''), h('span', { class: 'ad-muted' }, `${bytes(f.size)} - ${f.uploadedBy} - ${relative(f.createdAt)}`))))
    : null;
  entries.sort((a, b2) => a.at.localeCompare(b2.at));
  left.append(section('Activity', h('ol', { class: 'ad-timeline' }, ...entries.map((x) => x.node))));
  if (files) left.append(section('Attachments', files));

  if (can('comment')) {
    const composer = buildForm([
      { kind: 'textarea', name: 'body', label: 'Add a comment', required: true, maxLength: 20000, rows: 4, description: d.permissions.canWork ? 'Public comments are visible to the requester. Internal notes are visible only to support staff.' : 'Visible to support staff working on this ticket.' },
      ...(can('internal_note') ? [{ kind: 'switch', name: 'internal', label: 'Internal note' } as const] : []),
      { kind: 'files', name: 'files', label: 'Attach files', maxFiles: 5 },
    ]);
    const status = h('div');
    const formEl = h('form', { novalidate: true, class: 'ad-form ad-no-print' }, composer.el, status, h('div', { class: 'ad-form-actions' }, button('Post comment', null, { variant: 'primary', type: 'submit' })));
    formEl.addEventListener('submit', async (e) => {
      e.preventDefault();
      status.replaceChildren();
      if (!composer.validate()) return;
      const v = composer.values<{ body: string; internal?: boolean; files: File[] }>();
      try {
        await post(`/api/v1/tickets/${id}/comments`, { body: v.body, internal: !!v.internal });
        await uploadFiles(id, v.files ?? [], !!v.internal);
        notify(v.internal ? 'Internal note added.' : 'Comment posted.');
        reload();
      } catch (err) {
        status.append(alert(errorMessage(err), 'error'));
      }
    });
    left.append(section(null, formEl));
  }

  right.append(section('Details', definitionList([
    ['Status', statusLabel(d.status)],
    ['Priority', `${priorityLabel(d.priority)}${d.priorityOverridden ? ' (overridden)' : ''}`],
    ['Impact / urgency', `${IMPACT_LABELS[d.impact as keyof typeof IMPACT_LABELS]} / ${URGENCY_LABELS[d.urgency as keyof typeof URGENCY_LABELS]}`],
    ['Requester', d.requester.name],
    ['Requested for', d.beneficiary.name],
    ['Created by', d.createdBy.id !== d.requester.id ? d.createdBy.name : null],
    ['Department', d.departmentName],
    ['Category', [d.categoryName, d.subcategoryName].filter(Boolean).join(' / ')],
    ['Service', d.serviceName],
    ['Team', d.team?.name ?? 'Triage'],
    ['Assignee', d.assignee?.name ?? 'Unassigned'],
    ['Asset', d.asset ? h('a', { href: isStaff() ? `/assets/${d.asset.id}` : '#' }, `${d.asset.tag} (${d.asset.type})`) : null],
    ['Tags', d.tags.length ? d.tags.join(', ') : null],
    ['Follow-up of', d.parentTicket ? h('a', { href: `/tickets/${d.parentTicket.id}` }, d.parentTicket.number) : null],
    ['Created', dateTime(d.createdAt)],
    ['Updated', dateTime(d.updatedAt)],
    ['Resolved', d.resolvedAt ? dateTime(d.resolvedAt) : null],
    ['Closed', d.closedAt ? dateTime(d.closedAt) : null],
    ['Reopened', d.reopenCount ? `${d.reopenCount} time(s)` : null],
  ].filter(([, v]) => v !== null) as Array<[string, string | Node]>)));

  if (d.sla) {
    const s = d.sla;
    right.append(section('Service level', definitionList([
      ['Policy', s.policyName],
      ['First response', s.firstResponseAt ? `Responded ${dateTime(s.firstResponseAt)}${s.responseBreachedAt ? ' (late)' : ''}` : s.responseBreachedAt ? `Breached at ${dateTime(s.responseBreachedAt)}` : `Due ${dateTime(s.responseDueAt)} (${relative(s.responseDueAt)})`],
      ['Resolution', s.stopped ? (s.resolutionBreachedAt ? 'Completed late' : 'Completed within target') : s.paused ? 'Paused' : s.resolutionDueAt ? `Due ${dateTime(s.resolutionDueAt)} (${relative(s.resolutionDueAt)})` : '-'],
      ['Business time used', `${minutes(s.resolutionConsumedMinutes)} of ${minutes(s.resolutionTargetMinutes)}`],
    ])));
  } else if (d.status === 'pending_approval') {
    right.append(section('Service level', h('p', { class: 'ad-muted' }, 'Service-level targets start once the request is approved.')));
  }

  if (can('feedback') || d.feedback) {
    const host = h('div');
    const fb = d.feedback;
    const comment = buildForm([{ kind: 'textarea', name: 'comment', label: 'Comment (optional)', value: fb?.comment ?? '', rows: 3 }]);
    const editable = can('feedback') && (!fb || fb.isMine);
    const rating = Rating.create(host, { label: 'How satisfied are you with the support?', max: 5, value: fb?.rating ?? 0, readOnly: !editable });
    right.append(section('Feedback', host, editable ? comment.el : fb?.comment ? h('p', {}, fb.comment) : null,
      editable ? h('div', { class: 'ad-form-actions' }, button(fb ? 'Update feedback' : 'Send feedback', async () => {
        const value = Number(rating.value);
        if (!value) return notify('Choose a rating first.', 'warning');
        try {
          await put(`/api/v1/tickets/${id}/feedback`, { rating: value, comment: String(comment.values().comment ?? '') || undefined });
          notify('Thank you for your feedback.');
          reload();
        } catch (err) {
          showError(err);
        }
      }, { variant: 'primary' })) : null));
  }
  main.append(h('div', { class: 'ad-print-footer' }, b.documents.printFooter || `${b.identity.appName} - printed ${dateTime(new Date())}`));
}
