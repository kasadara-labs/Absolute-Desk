import { DataTable, type DataTablePageChangeDetail, type DataTableSortChangeDetail } from '@absoluteui/components/data-table';
import { MultiSelect } from '@absoluteui/components/multi-select';
import { Select } from '@absoluteui/components/select';
import { Tabs } from '@absoluteui/components/tabs';
import { TextInput } from '@absoluteui/components/text-input';
import { downloadIcon, plusIcon } from '@absoluteui/icons/set';
import { PRIORITIES, TICKET_STATUSES, TICKET_TYPES, type Page } from '../../shared/domain.js';
import { get, qs } from '../lib/api.js';
import { h } from '../lib/dom.js';
import { dateTime, priorityLabel, relative, statusLabel, typeLabel } from '../lib/format.js';
import { type RouteMatch, updateQuery } from '../lib/router.js';
import { hasRole, isStaff } from '../lib/session.js';
import { button, errorPanel, linkButton, pageHeader, priorityBadge, statusBadge } from '../lib/ui.js';

interface Item {
  id: string;
  number: string;
  subject: string;
  type: string;
  status: string;
  priority: string;
  requesterName: string;
  assigneeName: string | null;
  teamName: string | null;
  categoryName: string;
  createdAt: string;
  updatedAt: string;
  responseDueAt: string | null;
  resolutionDueAt: string | null;
  slaBreached: boolean;
  isSensitive: boolean;
}

const SCOPES = [
  { id: 'mine', label: 'My tickets', show: () => true },
  { id: 'assigned', label: 'Assigned to me', show: isStaff },
  { id: 'team', label: 'Team queues', show: isStaff },
  { id: 'unassigned', label: 'Unassigned', show: isStaff },
  { id: 'reports', label: 'Direct reports', show: () => hasRole('manager') },
  { id: 'all', label: 'All authorized', show: () => isStaff() || hasRole('manager') },
];

const TITLES: Record<string, string> = { mine: 'My tickets', assigned: 'Assigned to me', team: 'Ticket queue', unassigned: 'Unassigned tickets', reports: 'Direct reports\' tickets', all: 'All authorized tickets' };

export async function renderTickets(main: HTMLElement, m: RouteMatch): Promise<void> {
  const q = new URLSearchParams(m.query);
  const scopes = SCOPES.filter((s) => s.show());
  let scope = q.get('scope') ?? 'mine';
  if (!scopes.some((s) => s.id === scope)) scope = 'mine';
  const state = {
    q: q.get('q') ?? '',
    status: q.getAll('status'),
    priority: q.getAll('priority'),
    type: q.getAll('type'),
    sla: q.get('sla') ?? '',
    sort: q.get('sort') ?? 'created_at',
    dir: q.get('dir') ?? 'desc',
    page: Number(q.get('page') ?? 1) || 1,
    pageSize: Number(q.get('pageSize') ?? 25) || 25,
  };
  const params = () => ({ scope, q: state.q, status: state.status, priority: state.priority, type: state.type, sla: state.sla, sort: state.sort, dir: state.dir, page: state.page, pageSize: state.pageSize });
  const exportLink = linkButton('Export CSV', '#', 'outline', downloadIcon);
  exportLink.setAttribute('download', '');
  main.append(pageHeader(TITLES[scope] ?? 'Tickets', undefined, exportLink, linkButton('Create ticket', '/tickets/new', 'primary', plusIcon)));

  const tabsHost = h('div', { class: 'ad-no-print' });
  if (scopes.length > 1) {
    const tabs = Tabs.create(tabsHost, { label: 'Ticket views', tabs: scopes.map((s) => ({ id: s.id, label: s.label })), value: scope, activation: 'manual' });
    void tabs;
    tabsHost.addEventListener('aui-change', (e) => {
      scope = (e as CustomEvent<{ value: string }>).detail.value;
      state.page = 1;
      (main.querySelector('h1') as HTMLElement).textContent = TITLES[scope] ?? 'Tickets';
      void load();
    });
    main.append(tabsHost);
  }

  const toolbar = h('div', { class: 'ad-toolbar', role: 'search' });
  const searchHost = h('div', { class: 'ad-field ad-grow' });
  const statusHost = h('div', { class: 'ad-field' });
  const prioHost = h('div', { class: 'ad-field' });
  const typeHost = h('div', { class: 'ad-field' });
  const slaHost = h('div', { class: 'ad-field' });
  toolbar.append(searchHost, statusHost, prioHost, typeHost, slaHost);
  main.append(toolbar);
  const search = TextInput.create(searchHost, { label: 'Search', type: 'search', value: state.q, placeholder: 'Number, subject, description, person or tag', description: 'Searches tickets you can access.' });
  MultiSelect.create(statusHost, { label: 'Status', options: TICKET_STATUSES.map((s) => ({ value: s, label: statusLabel(s) })), value: state.status });
  MultiSelect.create(prioHost, { label: 'Priority', options: PRIORITIES.map((p) => ({ value: p, label: priorityLabel(p) })), value: state.priority });
  MultiSelect.create(typeHost, { label: 'Type', options: TICKET_TYPES.map((t) => ({ value: t, label: typeLabel(t) })), value: state.type });
  Select.create(slaHost, { label: 'SLA', options: [{ value: '', label: 'Any' }, { value: 'breached', label: 'Breached' }, { value: 'at_risk', label: 'At risk' }, { value: 'on_track', label: 'On track' }], value: state.sla });
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  searchHost.addEventListener('aui-input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.q = search.value.trim();
      state.page = 1;
      void load();
    }, 350);
  });
  const onMulti = (host: HTMLElement, key: 'status' | 'priority' | 'type') => host.addEventListener('aui-change', (e) => {
    state[key] = (e as CustomEvent<{ value: string[] }>).detail.value;
    state.page = 1;
    void load();
  });
  onMulti(statusHost, 'status');
  onMulti(prioHost, 'priority');
  onMulti(typeHost, 'type');
  slaHost.addEventListener('aui-change', (e) => {
    state.sla = (e as CustomEvent<{ value: string | null }>).detail.value ?? '';
    state.page = 1;
    void load();
  });

  const tableHost = h('div');
  const errorHost = h('div');
  main.append(errorHost, tableHost);
  const staff = isStaff();
  const table = DataTable.create<Item>(tableHost, {
    caption: 'Tickets', mode: 'server', rows: [], total: 0, loading: true, rowId: (t) => t.id, pageSizes: [25, 50, 100], pageSize: state.pageSize, page: state.page,
    sort: { column: state.sort, direction: state.dir === 'asc' ? 'ascending' : 'descending' }, stickyHeader: true,
    emptyMessage: 'No tickets match the current view and filters.',
    columns: [
      { id: 'number', header: 'Ticket', accessor: (t) => t.number, sortable: true, rowHeader: true, render: (t) => h('a', { href: `/tickets/${t.id}`, class: 'ad-ticket-number' }, t.number) },
      { id: 'subject', header: 'Subject', accessor: (t) => t.subject, sortable: true, render: (t) => h('span', { class: 'ad-subject' }, t.subject, t.isSensitive ? h('span', { class: 'ad-muted' }, ' (restricted)') : null) },
      { id: 'status', header: 'Status', accessor: (t) => t.status, sortable: true, render: (t) => statusBadge(t.status) },
      { id: 'priority', header: 'Priority', accessor: (t) => t.priority, sortable: true, render: (t) => priorityBadge(t.priority) },
      { id: 'type', header: 'Type', accessor: (t) => typeLabel(t.type) },
      ...(staff ? [{ id: 'requester', header: 'Requester', accessor: (t: Item) => t.requesterName }] : []),
      { id: 'team', header: 'Team', accessor: (t) => t.teamName ?? '-' },
      { id: 'assignee', header: 'Assignee', accessor: (t) => t.assigneeName ?? 'Unassigned' },
      { id: 'sla', header: 'SLA', accessor: (t) => (t.slaBreached ? 'Breached' : t.responseDueAt ?? t.resolutionDueAt ?? ''), render: (t) => t.slaBreached ? h('span', {}, 'Breached') : t.responseDueAt ? h('span', { title: dateTime(t.responseDueAt) }, `Response ${relative(t.responseDueAt)}`) : t.resolutionDueAt ? h('span', { title: dateTime(t.resolutionDueAt) }, `Due ${relative(t.resolutionDueAt)}`) : h('span', { class: 'ad-muted' }, '-') },
      { id: 'created_at', header: 'Created', accessor: (t) => t.createdAt, sortable: true, render: (t) => h('span', { title: dateTime(t.createdAt) }, relative(t.createdAt)) },
      { id: 'updated_at', header: 'Updated', accessor: (t) => t.updatedAt, sortable: true, render: (t) => h('span', { title: dateTime(t.updatedAt) }, relative(t.updatedAt)) },
    ],
  });
  tableHost.addEventListener('aui-sort-change', (e) => {
    const s = (e as CustomEvent<DataTableSortChangeDetail>).detail.sort;
    state.sort = s?.column ?? 'created_at';
    state.dir = s?.direction === 'ascending' ? 'asc' : 'desc';
    void load();
  });
  tableHost.addEventListener('aui-page-change', (e) => {
    const d = (e as CustomEvent<DataTablePageChangeDetail>).detail;
    state.page = d.page;
    state.pageSize = d.pageSize;
    void load();
  });

  let controller: AbortController | null = null;
  async function load(): Promise<void> {
    controller?.abort();
    controller = new AbortController();
    const query = qs(params());
    updateQuery(new URLSearchParams(query.slice(1)));
    exportLink.href = `/api/v1/tickets/export.csv${query}`;
    table.update({ loading: true });
    errorHost.replaceChildren();
    try {
      const r = await get<Page<Item>>(`/api/v1/tickets${query}`, controller.signal);
      table.update({ rows: r.items, total: r.total, page: r.page, pageSize: r.pageSize, loading: false });
    } catch (err) {
      if ((err as Error).name === 'AbortError') return;
      table.update({ loading: false, rows: [], total: 0 });
      errorHost.append(errorPanel(err), button('Retry', () => load(), { variant: 'outline' }));
    }
  }
  await load();
}
