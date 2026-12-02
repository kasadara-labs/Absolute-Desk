import { Tabs } from '@absoluteui/components/tabs';
import { plusIcon } from '@absoluteui/icons/set';
import { IMPACTS, IMPACT_LABELS, PRIORITIES, TICKET_TYPES, URGENCIES, URGENCY_LABELS } from '../../shared/domain.js';
import { del, get, patch, post, put } from '../lib/api.js';
import { h } from '../lib/dom.js';
import { minutes, priorityLabel, typeLabel } from '../lib/format.js';
import { navigate, type RouteMatch, updateQuery } from '../lib/router.js';
import { badge, buildForm, button, errorPanel, formDialog, notify, pageHeader, section, showError, simpleTable, spinner } from '../lib/ui.js';

type Opt = { value: string; label: string };
const TABS = [
  { id: 'categories', label: 'Categories' }, { id: 'services', label: 'Service catalog' }, { id: 'sla', label: 'SLA and calendars' },
  { id: 'workflow', label: 'Workflow and priority' }, { id: 'templates', label: 'Notification templates' }, { id: 'attachments', label: 'Attachments and retention' },
];

export async function renderConfig(main: HTMLElement, m: RouteMatch): Promise<void> {
  main.append(pageHeader('Configuration', 'Changes apply immediately without redeployment and are recorded in the audit log.'));
  const tabsHost = h('div');
  const body = h('div');
  main.append(tabsHost, body);
  let tab = TABS.some((t) => t.id === m.query.get('tab')) ? m.query.get('tab')! : 'categories';
  Tabs.create(tabsHost, { label: 'Configuration areas', tabs: TABS, value: tab, activation: 'manual' });
  tabsHost.addEventListener('aui-change', (e) => {
    tab = (e as CustomEvent<{ value: string }>).detail.value;
    updateQuery(new URLSearchParams({ tab }));
    void load();
  });
  const refresh = () => navigate(`/admin/config?tab=${tab}`, true);
  const teamsP = get<{ items: Array<{ id: string; name: string }> }>('/api/v1/teams');

  async function load(): Promise<void> {
    body.replaceChildren(spinner());
    try {
      const teams: Opt[] = (await teamsP).items.map((t) => ({ value: t.id, label: t.name }));
      if (tab === 'categories') await categories(body, teams, refresh);
      else if (tab === 'services') await services(body, teams, refresh);
      else if (tab === 'sla') await sla(body, refresh);
      else if (tab === 'workflow') await workflow(body);
      else if (tab === 'templates') await templates(body, refresh);
      else await attachments(body);
    } catch (err) {
      body.replaceChildren(errorPanel(err));
    }
  }
  await load();
}

interface Cat { id: string; parentId: string | null; name: string; defaultTeamId: string | null; teamName: string | null; requiresApproval: boolean; approverId: string | null; approverName: string | null; isActive: boolean; sortOrder: number }

async function categories(body: HTMLElement, teams: Opt[], refresh: () => void): Promise<void> {
  const cats = (await get<{ items: Cat[] }>('/api/v1/admin/categories')).items;
  const top = cats.filter((c) => !c.parentId);
  const dialog = (c: Cat | null, parentId: string | null) => formDialog({
    title: c ? `Edit ${c.name}` : parentId ? 'Add subcategory' : 'Add category', submitLabel: 'Save',
    fields: [
      { kind: 'text', name: 'name', label: 'Name', required: true, value: c?.name ?? '' },
      { kind: 'select', name: 'defaultTeamId', label: 'Routing team', options: [{ value: '', label: parentId || c?.parentId ? 'Inherit from category' : 'Default triage team' }, ...teams], value: c?.defaultTeamId ?? '' },
      { kind: 'switch', name: 'requiresApproval', label: 'Requires approval', checked: c?.requiresApproval ?? false },
      { kind: 'user', name: 'approverId', label: 'Designated approver', value: c?.approverId ? { id: c.approverId, label: c.approverName ?? '' } : null, description: 'Optional. Otherwise the beneficiary\'s manager approves.' },
      { kind: 'number', name: 'sortOrder', label: 'Sort order', value: c?.sortOrder ?? 100, min: 0, max: 10000 },
      { kind: 'switch', name: 'isActive', label: 'Active', checked: c?.isActive ?? true },
    ],
    onSubmit: async (v) => {
      const payload = { name: v.name, defaultTeamId: v.defaultTeamId || null, requiresApproval: v.requiresApproval, approverId: v.approverId || null, sortOrder: v.sortOrder ?? 100, isActive: v.isActive };
      if (c) await patch(`/api/v1/admin/categories/${c.id}`, payload);
      else await post('/api/v1/admin/categories', { ...payload, parentId });
      notify('Category saved.');
      refresh();
    },
  });
  body.replaceChildren(section(null, h('div', { class: 'ad-form-actions' }, button('Add category', () => dialog(null, null), { variant: 'primary', icon: plusIcon })),
    simpleTable('Categories', [{ label: 'Category' }, { label: 'Subcategories' }, { label: 'Routing team' }, { label: 'Approval' }, { label: 'Status' }, { label: 'Actions' }], top.map((c) => [
      h('strong', {}, c.name),
      h('span', { class: 'ad-badges' }, ...cats.filter((s) => s.parentId === c.id).map((s) => { const b = button(s.name + (s.isActive ? '' : ' (inactive)'), () => dialog(s, c.id), { size: 'sm', variant: 'ghost' }); return b; })),
      c.teamName ?? 'Default', c.requiresApproval ? (c.approverName ?? 'Manager') : 'No', c.isActive ? 'Active' : badge('Inactive'),
      h('span', { class: 'ad-actions' }, button('Edit', () => dialog(c, null), { size: 'sm', variant: 'outline' }), button('Add subcategory', () => dialog(null, c.id), { size: 'sm', variant: 'ghost' })),
    ]))));
}

interface Svc { id: string; name: string; description: string; type: string; categoryId: string; categoryName: string; subcategoryId: string | null; teamId: string | null; teamName: string | null; defaultImpact: string; defaultUrgency: string; requiresApproval: boolean; approverId: string | null; slaPolicyId: string | null; isActive: boolean; sortOrder: number }

async function services(body: HTMLElement, teams: Opt[], refresh: () => void): Promise<void> {
  const [svcs, cats] = await Promise.all([get<{ items: Svc[] }>('/api/v1/admin/services'), get<{ items: Cat[] }>('/api/v1/admin/categories')]);
  const catOpts = cats.items.filter((c) => !c.parentId).map((c) => ({ value: c.id, label: c.name }));
  const subOpts = cats.items.filter((c) => c.parentId).map((c) => ({ value: c.id, label: `${cats.items.find((p) => p.id === c.parentId)?.name} / ${c.name}` }));
  const dialog = (s: Svc | null) => formDialog({
    title: s ? `Edit ${s.name}` : 'Add service', submitLabel: 'Save service',
    fields: [
      { kind: 'text', name: 'name', label: 'Name', required: true, value: s?.name ?? '' },
      { kind: 'textarea', name: 'description', label: 'Description', value: s?.description ?? '', rows: 2 },
      { kind: 'select', name: 'type', label: 'Ticket type', required: true, options: TICKET_TYPES.map((t) => ({ value: t, label: typeLabel(t) })), value: s?.type ?? 'service_request' },
      { kind: 'select', name: 'categoryId', label: 'Category', required: true, options: catOpts, value: s?.categoryId ?? null },
      { kind: 'select', name: 'subcategoryId', label: 'Subcategory', options: [{ value: '', label: 'None' }, ...subOpts], value: s?.subcategoryId ?? '', description: 'Must belong to the selected category.' },
      { kind: 'select', name: 'teamId', label: 'Owning team', options: [{ value: '', label: 'Use category routing' }, ...teams], value: s?.teamId ?? '' },
      { kind: 'select', name: 'defaultImpact', label: 'Default impact', options: IMPACTS.map((i) => ({ value: i, label: IMPACT_LABELS[i] })), value: s?.defaultImpact ?? 'individual' },
      { kind: 'select', name: 'defaultUrgency', label: 'Default urgency', options: URGENCIES.map((u) => ({ value: u, label: URGENCY_LABELS[u] })), value: s?.defaultUrgency ?? 'medium' },
      { kind: 'switch', name: 'requiresApproval', label: 'Requires approval', checked: s?.requiresApproval ?? false },
      { kind: 'number', name: 'sortOrder', label: 'Sort order', value: s?.sortOrder ?? 100, min: 0, max: 10000 },
      { kind: 'switch', name: 'isActive', label: 'Active', checked: s?.isActive ?? true },
    ],
    onSubmit: async (v) => {
      const payload = { ...v, subcategoryId: v.subcategoryId || null, teamId: v.teamId || null, sortOrder: v.sortOrder ?? 100 };
      if (s) await patch(`/api/v1/admin/services/${s.id}`, payload);
      else await post('/api/v1/admin/services', payload);
      notify('Service saved.');
      refresh();
    },
  });
  body.replaceChildren(section(null, h('div', { class: 'ad-form-actions' }, button('Add service', () => dialog(null), { variant: 'primary', icon: plusIcon })),
    simpleTable('Service catalog', [{ label: 'Service' }, { label: 'Type' }, { label: 'Category' }, { label: 'Team' }, { label: 'Approval' }, { label: 'Status' }, { label: '' }], svcs.items.map((s) => [
      h('span', {}, h('strong', {}, s.name), h('div', { class: 'ad-muted' }, s.description)), typeLabel(s.type), s.categoryName, s.teamName ?? 'Category routing', s.requiresApproval ? 'Yes' : 'No', s.isActive ? 'Active' : badge('Inactive'),
      button('Edit', () => dialog(s), { size: 'sm', variant: 'outline' }),
    ]))));
}

interface Policy { id: string; name: string; priority: string; responseMinutes: number; resolutionMinutes: number; calendarId: string; pauseStatuses: string[]; isActive: boolean; version: number }
interface Calendar { id: string; name: string; timezone: string; workDays: number[]; startMinute: number; endMinute: number; holidays: Array<{ id: string; date: string; name: string }> }
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const parseHhmm = (s: string) => { const [a, b] = s.split(':').map(Number); return (a ?? 0) * 60 + (b ?? 0); };

async function sla(body: HTMLElement, refresh: () => void): Promise<void> {
  const r = await get<{ policies: Policy[]; calendars: Calendar[] }>('/api/v1/admin/sla');
  const cal = r.calendars[0];
  const editPolicy = (p: Policy) => formDialog({
    title: `Edit ${p.name}`, submitLabel: 'Save policy', description: 'Existing tickets keep the targets they started with; changes apply to new SLA clocks.',
    fields: [
      { kind: 'number', name: 'responseMinutes', label: 'First response target (business minutes)', value: p.responseMinutes, min: 1, required: true },
      { kind: 'number', name: 'resolutionMinutes', label: 'Resolution target (business minutes)', value: p.resolutionMinutes, min: 1, required: true, description: `One business day is ${cal ? cal.endMinute - cal.startMinute : 540} minutes.` },
      { kind: 'multiselect', name: 'pauseStatuses', label: 'Pause resolution clock while', options: [{ value: 'on_hold', label: 'On hold' }, { value: 'awaiting_employee', label: 'Awaiting employee' }], value: p.pauseStatuses },
      { kind: 'select', name: 'calendarId', label: 'Business calendar', options: r.calendars.map((c) => ({ value: c.id, label: c.name })), value: p.calendarId },
    ],
    onSubmit: async (v) => { await patch(`/api/v1/admin/sla/policies/${p.id}`, v); notify('Policy saved.'); refresh(); },
  });
  const parts: Node[] = [section('SLA policies', h('p', { class: 'ad-muted' }, 'Proposed defaults; confirm with your organization before relying on them.'),
    simpleTable('SLA policies', [{ label: 'Priority' }, { label: 'First response' }, { label: 'Resolution' }, { label: 'Pauses on' }, { label: 'Version', numeric: true }, { label: '' }], r.policies.map((p) => [
      priorityLabel(p.priority), minutes(p.responseMinutes), minutes(p.resolutionMinutes), p.pauseStatuses.map((s) => s.replace('_', ' ')).join(', ') || 'Never', p.version, button('Edit', () => editPolicy(p), { size: 'sm', variant: 'outline' }),
    ])))];
  for (const c of r.calendars) {
    const form = buildForm([
      { kind: 'text', name: 'timezone', label: 'Time zone (IANA)', value: c.timezone, required: true },
      { kind: 'multiselect', name: 'workDays', label: 'Working days', options: DAYS.map((d, i) => ({ value: String(i + 1), label: d })), value: c.workDays.map(String) },
      { kind: 'text', name: 'start', label: 'Day starts (HH:MM)', value: hhmm(c.startMinute), required: true },
      { kind: 'text', name: 'end', label: 'Day ends (HH:MM)', value: hhmm(c.endMinute), required: true },
    ]);
    form.el.classList.add('ad-form-row');
    parts.push(section(`Business calendar: ${c.name}`, form.el, h('div', { class: 'ad-form-actions' }, button('Save calendar', async () => {
      const v = form.values<{ timezone: string; workDays: string[]; start: string; end: string }>();
      try {
        await patch(`/api/v1/admin/calendars/${c.id}`, { timezone: v.timezone, workDays: v.workDays.map(Number), startMinute: parseHhmm(v.start), endMinute: parseHhmm(v.end) });
        notify('Calendar saved.');
      } catch (err) {
        showError(err);
      }
    }, { variant: 'primary' })),
    h('h3', {}, 'Holidays'),
    c.holidays.length ? simpleTable('Holidays', [{ label: 'Date' }, { label: 'Name' }, { label: '' }], c.holidays.map((x) => [x.date, x.name, button('Remove', async () => { try { await del(`/api/v1/admin/holidays/${x.id}`); refresh(); } catch (err) { showError(err); } }, { size: 'sm', variant: 'ghost' })])) : h('p', { class: 'ad-muted' }, 'No holidays configured.'),
    button('Add holiday', () => formDialog({ title: 'Add holiday', submitLabel: 'Add', fields: [{ kind: 'date', name: 'date', label: 'Date', required: true }, { kind: 'text', name: 'name', label: 'Name', required: true }], onSubmit: async (v) => { await post(`/api/v1/admin/calendars/${c.id}/holidays`, v); refresh(); } }), { variant: 'outline', icon: plusIcon })));
  }
  body.replaceChildren(...parts);
}

async function workflow(body: HTMLElement): Promise<void> {
  const { settings } = await get<{ settings: { workflow: Record<string, number>; priority_matrix: Record<string, Record<string, string>>; display: { defaultTimezone: string } } }>('/api/v1/admin/settings');
  const w = settings.workflow;
  const wf = buildForm([
    { kind: 'number', name: 'autoCloseDays', label: 'Auto-close resolved tickets after (days)', value: w.autoCloseDays ?? 5, min: 1, max: 90 },
    { kind: 'number', name: 'reopenWindowDays', label: 'Closed tickets can be reopened for (days)', value: w.reopenWindowDays ?? 7, min: 0, max: 90 },
    { kind: 'number', name: 'approvalDueHours', label: 'Approval due after (hours)', value: w.approvalDueHours ?? 24, min: 1, max: 720 },
    { kind: 'number', name: 'approvalReminderHours', label: 'Remind overdue approvers every (hours)', value: w.approvalReminderHours ?? 24, min: 1, max: 720 },
    { kind: 'number', name: 'slaWarningPercent', label: 'SLA warning threshold (% consumed)', value: w.slaWarningPercent ?? 80, min: 50, max: 99 },
    { kind: 'number', name: 'feedbackEditDays', label: 'Feedback can be edited for (days)', value: w.feedbackEditDays ?? 7, min: 0, max: 90 },
  ]);
  wf.el.classList.add('ad-form-row');
  const matrixFields = IMPACTS.flatMap((i) => URGENCIES.map((u) => ({ kind: 'select' as const, name: `${i}.${u}`, label: `${IMPACT_LABELS[i]} impact, ${URGENCY_LABELS[u].toLowerCase()} urgency`, options: PRIORITIES.map((p) => ({ value: p, label: priorityLabel(p) })), value: settings.priority_matrix[i]?.[u] ?? 'P3' })));
  const mf = buildForm(matrixFields);
  mf.el.classList.add('ad-form-row');
  const disp = buildForm([{ kind: 'text', name: 'defaultTimezone', label: 'Default display time zone (IANA)', value: settings.display.defaultTimezone, required: true }]);
  const save = (key: string, value: () => unknown) => button('Save', async () => {
    try { await put(`/api/v1/admin/settings/${key}`, { value: value() }); notify('Settings saved.'); } catch (err) { showError(err); }
  }, { variant: 'primary' });
  body.replaceChildren(
    section('Workflow', wf.el, h('div', { class: 'ad-form-actions' }, save('workflow', () => wf.values()))),
    section('Priority matrix', mf.el, h('div', { class: 'ad-form-actions' }, save('priority_matrix', () => {
      const v = mf.values<Record<string, string>>();
      return Object.fromEntries(IMPACTS.map((i) => [i, Object.fromEntries(URGENCIES.map((u) => [u, v[`${i}.${u}`]]))]));
    }))),
    section('Display', disp.el, h('div', { class: 'ad-form-actions' }, save('display', () => disp.values()))));
}

async function templates(body: HTMLElement, refresh: () => void): Promise<void> {
  const r = await get<{ items: Array<{ code: string; subject: string; body: string }> }>('/api/v1/admin/templates');
  body.replaceChildren(section('Email notification templates', h('p', { class: 'ad-muted' }, 'Placeholders: {{ticketNumber}}, {{priority}}, {{teamName}}, {{decision}}, {{slaKind}}, {{actorName}}, {{recipientName}}, {{appName}}. Keep content minimal: emails never include ticket descriptions or comments.'),
    simpleTable('Templates', [{ label: 'Event' }, { label: 'Subject' }, { label: '' }], r.items.map((t) => [t.code.replace(/_/g, ' '), t.subject, button('Edit', () => formDialog({
      title: `Edit template: ${t.code.replace(/_/g, ' ')}`, submitLabel: 'Save template',
      fields: [{ kind: 'text', name: 'subject', label: 'Subject', value: t.subject, required: true, maxLength: 200 }, { kind: 'textarea', name: 'body', label: 'Body', value: t.body, required: true, rows: 5 }],
      onSubmit: async (v) => { await put(`/api/v1/admin/templates/${t.code}`, v); notify('Template saved.'); refresh(); },
    }), { size: 'sm', variant: 'outline' })]))));
}

async function attachments(body: HTMLElement): Promise<void> {
  const { settings } = await get<{ settings: { attachments: { maxFileBytes: number; maxFilesPerSubmission: number; allowedExtensions: string[] }; retention: { enabled: boolean; closedTicketRetentionDays: number | null; notificationRetentionDays: number } } }>('/api/v1/admin/settings');
  const a = settings.attachments;
  const all = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'pdf', 'txt', 'log', 'csv', 'docx', 'xlsx', 'pptx'];
  const af = buildForm([
    { kind: 'number', name: 'maxMiB', label: 'Maximum file size (MiB)', value: Math.round(a.maxFileBytes / 1048576), min: 1, max: 25 },
    { kind: 'number', name: 'maxFilesPerSubmission', label: 'Files per upload', value: a.maxFilesPerSubmission, min: 1, max: 10 },
    { kind: 'multiselect', name: 'allowedExtensions', label: 'Allowed file types', options: all.map((e) => ({ value: e, label: e })), value: a.allowedExtensions, description: 'Executable, script, HTML and SVG files are always rejected. Content is checked against the file type.' },
  ]);
  const r = settings.retention;
  const rf = buildForm([
    { kind: 'number', name: 'notificationRetentionDays', label: 'Delete read in-app notifications after (days)', value: r.notificationRetentionDays, min: 7, max: 3650 },
  ]);
  body.replaceChildren(
    section('Attachments', af.el, h('div', { class: 'ad-form-actions' }, button('Save', async () => {
      const v = af.values<{ maxMiB: number; maxFilesPerSubmission: number; allowedExtensions: string[] }>();
      try { await put('/api/v1/admin/settings/attachments', { value: { maxFileBytes: (v.maxMiB ?? 10) * 1048576, maxFilesPerSubmission: v.maxFilesPerSubmission, allowedExtensions: v.allowedExtensions } }); notify('Attachment settings saved.'); } catch (err) { showError(err); }
    }, { variant: 'primary' }))),
    section('Retention', h('p', { class: 'ad-muted' }, 'Tickets, attachments and audit logs are never deleted automatically. Backup retention is configured in the deployment (see the operations guide).'), rf.el, h('div', { class: 'ad-form-actions' }, button('Save', async () => {
      try { await put('/api/v1/admin/settings/retention', { value: { enabled: false, closedTicketRetentionDays: null, notificationRetentionDays: rf.values<{ notificationRetentionDays: number }>().notificationRetentionDays } }); notify('Retention settings saved.'); } catch (err) { showError(err); }
    }, { variant: 'primary' }))));
}
