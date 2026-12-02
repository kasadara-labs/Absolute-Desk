import { TextInput } from '@absoluteui/components/text-input';
import { plusIcon } from '@absoluteui/icons/set';
import { get, post, put, qs } from '../lib/api.js';
import { h } from '../lib/dom.js';
import { dateTime, statusLabel } from '../lib/format.js';
import { navigate, type RouteMatch } from '../lib/router.js';
import { button, definitionList, empty, errorPanel, formDialog, notify, pageHeader, section, simpleTable, spinner, type FieldSpec } from '../lib/ui.js';

interface Asset { id: string; tag: string; type: string; manufacturer: string; model: string; status: string; serialNumber?: string; assignedUser?: { id: string; name: string }; location: string | null; updatedAt: string }
const STATUSES = [['in_use', 'In use'], ['in_stock', 'In stock'], ['in_repair', 'In repair'], ['retired', 'Retired'], ['lost', 'Lost']] as const;

async function assetDialog(existing: Asset | null): Promise<void> {
  const locations = await get<{ items: Array<{ id: string; name: string; isActive: boolean }> }>('/api/v1/admin/locations').catch(() => ({ items: [] }));
  const fields: FieldSpec[] = [
    { kind: 'text', name: 'tag', label: 'Asset tag', required: true, maxLength: 64, value: existing?.tag ?? '' },
    { kind: 'text', name: 'assetType', label: 'Type', required: true, maxLength: 60, value: existing?.type ?? '', description: 'For example Laptop, Monitor, Phone.' },
    { kind: 'text', name: 'manufacturer', label: 'Manufacturer', value: existing?.manufacturer ?? '' },
    { kind: 'text', name: 'model', label: 'Model', value: existing?.model ?? '' },
    { kind: 'text', name: 'serialNumber', label: 'Serial number', value: existing?.serialNumber ?? '' },
    { kind: 'user', name: 'assignedUserId', label: 'Assigned to', value: existing?.assignedUser ? { id: existing.assignedUser.id, label: existing.assignedUser.name } : null },
    { kind: 'select', name: 'locationId', label: 'Location', options: [{ value: '', label: 'None' }, ...locations.items.filter((l) => l.isActive).map((l) => ({ value: l.id, label: l.name }))], value: '' },
    { kind: 'select', name: 'status', label: 'Status', options: STATUSES.map(([value, label]) => ({ value, label })), value: existing?.status ?? 'in_use' },
  ];
  formDialog({
    title: existing ? `Edit ${existing.tag}` : 'Add asset reference', submitLabel: 'Save asset', fields,
    onSubmit: async (v) => {
      const body = { ...v, assignedUserId: v.assignedUserId || null, locationId: v.locationId || null };
      if (existing) await put(`/api/v1/assets/${existing.id}`, body);
      else await post('/api/v1/assets', body);
      notify('Asset saved.');
      navigate(location.pathname + location.search, true);
    },
  });
}

export async function renderAssets(main: HTMLElement, m: RouteMatch): Promise<void> {
  main.append(pageHeader('IT assets', 'Basic asset references for linking tickets to equipment.', button('Add asset', () => assetDialog(null), { variant: 'primary', icon: plusIcon })));
  const qHost = h('div', { class: 'ad-field ad-grow' });
  const body = h('div');
  main.append(h('div', { class: 'ad-toolbar', role: 'search' }, qHost), body);
  const q = TextInput.create(qHost, { label: 'Search assets', type: 'search', value: m.query.get('q') ?? '', placeholder: 'Tag, serial, model or person' });
  let t: ReturnType<typeof setTimeout> | undefined;
  qHost.addEventListener('aui-input', () => { clearTimeout(t); t = setTimeout(() => void load(), 300); });
  async function load(): Promise<void> {
    body.replaceChildren(spinner());
    try {
      const r = await get<{ items: Asset[]; total: number }>(`/api/v1/assets${qs({ q: q.value.trim(), pageSize: 100 })}`);
      if (!r.items.length) return void body.replaceChildren(empty(q.value ? 'No matching assets' : 'No assets yet', 'Add asset references to link them to tickets.'));
      body.replaceChildren(simpleTable(`Assets (${r.total})`, [{ label: 'Tag' }, { label: 'Type' }, { label: 'Model' }, { label: 'Serial' }, { label: 'Assigned to' }, { label: 'Status' }, { label: '' }], r.items.map((a) => [
        h('a', { href: `/assets/${a.id}` }, a.tag), a.type, `${a.manufacturer} ${a.model}`.trim(), a.serialNumber ?? '', a.assignedUser?.name ?? '-', STATUSES.find(([s]) => s === a.status)?.[1] ?? a.status,
        button('Edit', () => assetDialog(a), { variant: 'ghost', size: 'sm' }),
      ])));
    } catch (err) {
      body.replaceChildren(errorPanel(err));
    }
  }
  await load();
}

export async function renderAssetDetail(main: HTMLElement, m: RouteMatch): Promise<void> {
  try {
    const a = await get<Asset & { tickets: Array<{ id: string; number: string; subject: string; status: string; createdAt: string }> }>(`/api/v1/assets/${m.params.id}`);
    main.append(pageHeader(`Asset ${a.tag}`, `${a.type} ${a.manufacturer} ${a.model}`.trim(), button('Edit', () => assetDialog(a), { variant: 'outline' })));
    main.append(h('div', { class: 'ad-two-col' },
      section('Related tickets', a.tickets.length ? simpleTable('Tickets for this asset', [{ label: 'Ticket' }, { label: 'Subject' }, { label: 'Status' }, { label: 'Created' }], a.tickets.map((t) => [h('a', { href: `/tickets/${t.id}` }, t.number), t.subject, statusLabel(t.status), dateTime(t.createdAt)])) : h('p', { class: 'ad-muted' }, 'No tickets reference this asset.')),
      section('Details', definitionList([['Tag', a.tag], ['Type', a.type], ['Manufacturer', a.manufacturer], ['Model', a.model], ['Serial number', a.serialNumber ?? null], ['Assigned to', a.assignedUser?.name ?? null], ['Location', a.location], ['Status', a.status], ['Updated', dateTime(a.updatedAt)]]))));
  } catch (err) {
    main.append(errorPanel(err));
  }
}
