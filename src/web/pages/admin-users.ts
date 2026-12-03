import { TextInput } from '@absoluteui/components/text-input';
import { plusIcon } from '@absoluteui/icons/set';
import { ROLES } from '../../shared/domain.js';
import { get, patch, post, put, qs } from '../lib/api.js';
import { h } from '../lib/dom.js';
import { dateTime } from '../lib/format.js';
import { navigate, type RouteMatch } from '../lib/router.js';
import { badge, button, confirmDialog, empty, errorPanel, formDialog, notify, pageHeader, section, showError, simpleTable, spinner } from '../lib/ui.js';

interface User { id: string; displayName: string; email: string | null; employeeId: string | null; designation: string | null; isActive: boolean; lastLoginAt: string | null; department: string | null; departmentId: string | null; manager: { id: string; name: string } | null; location: string | null; locationId: string | null; roles: string[] }
const ROLE_LABELS: Record<string, string> = { employee: 'Employee', manager: 'Manager', agent: 'Agent', admin: 'Administrator' };

export async function renderUsers(main: HTMLElement, m: RouteMatch): Promise<void> {
  main.append(pageHeader('Users and roles', 'Users are created on first sign-in with the Employee role. Assign additional roles and reporting lines here.'));
  const qHost = h('div', { class: 'ad-field ad-grow' });
  const body = h('div');
  main.append(h('div', { class: 'ad-toolbar', role: 'search' }, qHost), body);
  const q = TextInput.create(qHost, { label: 'Search users', type: 'search', value: m.query.get('q') ?? '' });
  let t: ReturnType<typeof setTimeout> | undefined;
  qHost.addEventListener('aui-input', () => { clearTimeout(t); t = setTimeout(() => void load(), 300); });
  const [deps, locs] = await Promise.all([get<{ items: Array<{ id: string; name: string; isActive: boolean }> }>('/api/v1/admin/departments'), get<{ items: Array<{ id: string; name: string; isActive: boolean }> }>('/api/v1/admin/locations')]);

  const edit = (u: User) => formDialog({
    title: `Edit ${u.displayName}`, submitLabel: 'Save user',
    fields: [
      { kind: 'multiselect', name: 'roles', label: 'Roles', options: ROLES.filter((r) => r !== 'employee').map((r) => ({ value: r, label: ROLE_LABELS[r]! })), value: u.roles.filter((r) => r !== 'employee'), description: 'Every user is an Employee. Role changes are audited.' },
      { kind: 'user', name: 'managerId', label: 'Reporting manager', value: u.manager ? { id: u.manager.id, label: u.manager.name } : null, description: 'Approvals route to this person.' },
      { kind: 'text', name: 'employeeId', label: 'Employee ID', value: u.employeeId ?? '' },
      { kind: 'text', name: 'designation', label: 'Designation', value: u.designation ?? '' },
      { kind: 'select', name: 'departmentId', label: 'Department', options: [{ value: '', label: 'None' }, ...deps.items.filter((d) => d.isActive).map((d) => ({ value: d.id, label: d.name }))], value: u.departmentId ?? '' },
      { kind: 'select', name: 'locationId', label: 'Location', options: [{ value: '', label: 'None' }, ...locs.items.filter((d) => d.isActive).map((d) => ({ value: d.id, label: d.name }))], value: u.locationId ?? '' },
      { kind: 'switch', name: 'isActive', label: 'Active', checked: u.isActive, description: 'Deactivating signs the user out everywhere and blocks sign-in.' },
    ],
    onSubmit: async (v) => {
      await patch(`/api/v1/admin/users/${u.id}`, { managerId: v.managerId || null, employeeId: v.employeeId || null, designation: v.designation || null, departmentId: v.departmentId || null, locationId: v.locationId || null, isActive: v.isActive });
      await put(`/api/v1/admin/users/${u.id}/roles`, { roles: v.roles });
      notify('User updated.');
      void load();
    },
  });

  async function load(): Promise<void> {
    body.replaceChildren(spinner());
    try {
      const r = await get<{ items: User[]; total: number }>(`/api/v1/admin/users${qs({ q: q.value.trim(), pageSize: 100 })}`);
      if (!r.items.length) return void body.replaceChildren(empty('No users found', 'Users appear after their first sign-in.'));
      body.replaceChildren(simpleTable(`Users (${r.total})`, [{ label: 'Name' }, { label: 'Email' }, { label: 'Roles' }, { label: 'Manager' }, { label: 'Department' }, { label: 'Last sign-in' }, { label: 'Status' }, { label: 'Actions' }], r.items.map((u) => [
        u.displayName, u.email ?? '-', h('span', { class: 'ad-badges' }, ...u.roles.map((x) => badge(ROLE_LABELS[x] ?? x, x === 'admin' ? 'warning' : 'neutral'))), u.manager?.name ?? '-', u.department ?? '-',
        u.lastLoginAt ? dateTime(u.lastLoginAt) : 'Never', u.isActive ? badge('Active', 'success') : badge('Inactive'),
        h('span', { class: 'ad-actions' }, button('Edit', () => edit(u), { size: 'sm', variant: 'outline' }), button('Sign out', async () => {
          if (!(await confirmDialog('Revoke sessions', `Sign ${u.displayName} out of all sessions?`, 'Revoke sessions', true))) return;
          try { const x = await post<{ revoked: number }>(`/api/v1/admin/users/${u.id}/revoke-sessions`); notify(`${x.revoked} session(s) revoked.`); } catch (err) { showError(err); }
        }, { size: 'sm', variant: 'ghost' })),
      ])));
    } catch (err) {
      body.replaceChildren(errorPanel(err));
    }
  }
  await load();

  const orgSection = (title: string, kind: 'departments' | 'locations', items: Array<{ id: string; name: string; isActive: boolean }>) => section(title,
    simpleTable(title, [{ label: 'Name' }, { label: 'Status' }, { label: '' }], items.map((d) => [d.name, d.isActive ? 'Active' : 'Inactive', button(d.isActive ? 'Deactivate' : 'Activate', async () => { try { await patch(`/api/v1/admin/${kind}/${d.id}`, { isActive: !d.isActive }); navigate('/admin/users', true); } catch (err) { showError(err); } }, { size: 'sm', variant: 'ghost' })])),
    button(`Add ${kind === 'departments' ? 'department' : 'location'}`, () => formDialog({ title: `Add ${kind === 'departments' ? 'department' : 'location'}`, submitLabel: 'Add', fields: [{ kind: 'text', name: 'name', label: 'Name', required: true }], onSubmit: async (v) => { await post(`/api/v1/admin/${kind}`, { name: v.name }); navigate('/admin/users', true); } }), { variant: 'outline', icon: plusIcon }));
  main.append(h('div', { class: 'ad-grid ad-grid-wide' }, orgSection('Departments', 'departments', deps.items), orgSection('Locations', 'locations', locs.items)));
}

interface Team { id: string; name: string; description: string; isDefault: boolean; isActive: boolean; members: Array<{ userId: string; displayName: string; isLead: boolean }>; openTickets: number }

export async function renderTeams(main: HTMLElement, _m: RouteMatch): Promise<void> {
  main.append(pageHeader('Support teams', 'Teams own queues. Members also need the Agent role to work tickets.', button('Add team', () => teamDialog(null), { variant: 'primary', icon: plusIcon })));
  const body = h('div');
  main.append(body);
  body.append(spinner());
  let teams: Team[] = [];
  function teamDialog(t: Team | null): void {
    formDialog({
      title: t ? `Edit ${t.name}` : 'Add team', submitLabel: 'Save team',
      fields: [
        { kind: 'text', name: 'name', label: 'Name', required: true, value: t?.name ?? '' },
        { kind: 'textarea', name: 'description', label: 'Description', value: t?.description ?? '', rows: 2 },
        { kind: 'switch', name: 'isDefault', label: 'Default triage team', checked: t?.isDefault ?? false, description: 'Tickets without routing land here.' },
        { kind: 'switch', name: 'isActive', label: 'Active', checked: t?.isActive ?? true, description: 'Inactive teams receive no new tickets.' },
      ],
      onSubmit: async (v) => {
        if (t) await patch(`/api/v1/admin/teams/${t.id}`, v);
        else await post('/api/v1/admin/teams', v);
        notify('Team saved.');
        navigate('/admin/teams', true);
      },
    });
  }
  function membersDialog(t: Team): void {
    const current = [...t.members];
    formDialog({
      title: `Members of ${t.name}`, submitLabel: 'Save members', description: 'Add a member by search; remove by unticking. Leads receive breach escalations.',
      fields: [
        ...current.map((m) => ({ kind: 'checkbox' as const, name: `keep:${m.userId}`, label: `${m.displayName}`, checked: true })),
        ...current.map((m) => ({ kind: 'switch' as const, name: `lead:${m.userId}`, label: `${m.displayName} is a team lead`, checked: m.isLead })),
        { kind: 'user', name: 'add', label: 'Add member', role: 'agent', description: 'Only users with the Agent role are listed.' },
      ],
      onSubmit: async (v) => {
        const members = current.filter((m) => v[`keep:${m.userId}`]).map((m) => ({ userId: m.userId, isLead: !!v[`lead:${m.userId}`] }));
        if (v.add && !members.some((m) => m.userId === v.add)) members.push({ userId: String(v.add), isLead: false });
        await put(`/api/v1/admin/teams/${t.id}/members`, { members });
        notify('Members updated.');
        navigate('/admin/teams', true);
      },
    });
  }
  function reassignDialog(t: Team): void {
    formDialog({
      title: `Move open tickets from ${t.name}`, submitLabel: 'Move tickets', description: 'Assignees who are not members of the target team are cleared.',
      fields: [{ kind: 'select', name: 'targetTeamId', label: 'Target team', required: true, options: teams.filter((x) => x.isActive && x.id !== t.id).map((x) => ({ value: x.id, label: x.name })) }],
      onSubmit: async (v) => {
        const r = await post<{ moved: number }>(`/api/v1/admin/teams/${t.id}/reassign-open`, { targetTeamId: v.targetTeamId });
        notify(`${r.moved} ticket(s) moved.`);
        navigate('/admin/teams', true);
      },
    });
  }
  try {
    teams = (await get<{ items: Team[] }>('/api/v1/admin/teams')).items;
    body.replaceChildren(simpleTable('Support teams', [{ label: 'Team' }, { label: 'Members' }, { label: 'Open tickets', numeric: true }, { label: 'Status' }, { label: 'Actions' }], teams.map((t) => [
      h('span', {}, h('strong', {}, t.name), t.isDefault ? ' ' : null, t.isDefault ? badge('Default', 'info') : null, h('div', { class: 'ad-muted' }, t.description)),
      t.members.length ? t.members.map((m) => m.displayName + (m.isLead ? ' (lead)' : '')).join(', ') : '-', t.openTickets, t.isActive ? 'Active' : 'Inactive',
      h('span', { class: 'ad-actions' }, button('Edit', () => teamDialog(t), { size: 'sm', variant: 'outline' }), button('Members', () => membersDialog(t), { size: 'sm', variant: 'outline' }), t.openTickets ? button('Move open tickets', () => reassignDialog(t), { size: 'sm', variant: 'ghost' }) : null),
    ])));
  } catch (err) {
    body.replaceChildren(errorPanel(err));
  }
}
