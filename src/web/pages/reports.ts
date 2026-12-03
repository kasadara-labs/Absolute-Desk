import { BarChart } from '@absoluteui/components/bar-chart';
import { downloadIcon } from '@absoluteui/icons/set';
import { get, qs } from '../lib/api.js';
import { branding } from '../lib/branding.js';
import { h } from '../lib/dom.js';
import { priorityLabel, statusLabel, typeLabel } from '../lib/format.js';
import { type RouteMatch, updateQuery } from '../lib/router.js';
import { isStaff } from '../lib/session.js';
import { buildForm, button, empty, errorPanel, linkButton, pageHeader, section, simpleTable, spinner } from '../lib/ui.js';

const REPORTS: Array<[string, string, boolean]> = [
  ['summary', 'Ticket summary', false], ['aging', 'Ticket aging', false], ['sla', 'SLA compliance', false], ['resolution-time', 'Response and resolution time', false],
  ['categories', 'Category analysis', false], ['departments', 'Department analysis', false], ['approvals', 'Approval summary', false], ['satisfaction', 'Employee satisfaction', false],
  ['reopened', 'Reopened tickets', false], ['agents', 'Agent workload and performance', true], ['assets', 'Asset issues', true],
];

const LABELS: Record<string, (v: string) => string> = { status: statusLabel, priority: priorityLabel, type: typeLabel };
const cell = (key: string, v: string | number | null | undefined): string | number | null => (typeof v === 'string' && LABELS[key] ? LABELS[key](v) : v ?? null);

interface Report { title: string; definition: string; columns: Array<{ key: string; label: string }>; rows: Array<Record<string, string | number | null>> }

export async function renderReports(main: HTMLElement, m: RouteMatch): Promise<void> {
  const staff = isStaff();
  const available = REPORTS.filter(([, , staffOnly]) => staff || !staffOnly);
  const today = new Date().toISOString().slice(0, 10);
  const monthAgo = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
  main.append(pageHeader('Reports', staff ? 'Operational reports for the tickets you are authorized to see.' : 'Reports for your own tickets and, for managers, your direct reports.'));
  const form = buildForm([
    { kind: 'select', name: 'name', label: 'Report', options: available.map(([value, label]) => ({ value, label })), value: m.query.get('name') ?? 'summary' },
    { kind: 'date', name: 'from', label: 'Created from', value: m.query.get('from') ?? monthAgo },
    { kind: 'date', name: 'to', label: 'Created to (inclusive)', value: m.query.get('to') ?? today },
  ]);
  form.el.classList.add('ad-form-row');
  const out = h('div');
  const csv = linkButton('Export CSV', '#', 'outline', downloadIcon);
  csv.setAttribute('download', '');
  main.append(section(null, form.el, h('div', { class: 'ad-form-actions' }, csv, button('Run report', () => run(), { variant: 'primary' }))), out);
  async function run(): Promise<void> {
    const v = form.values<{ name: string; from: string | null; to: string | null }>();
    const query = qs({ from: v.from, to: v.to });
    updateQuery(new URLSearchParams(qs({ name: v.name, from: v.from, to: v.to }).slice(1)));
    csv.href = `/api/v1/reports/${v.name}${qs({ from: v.from, to: v.to, format: 'csv' })}`;
    out.replaceChildren(spinner());
    try {
      const r = await get<Report>(`/api/v1/reports/${v.name}${query}`);
      const chart = h('div');
      const numeric = r.columns.filter((c) => r.rows.some((row) => typeof row[c.key] === 'number'));
      const label = r.columns[0]!;
      out.replaceChildren(
        h('div', { class: 'ad-print-header' }, h('strong', {}, branding().identity.appName), ` - ${r.title}`),
        section(r.title, h('p', { class: 'ad-muted' }, r.definition), r.rows.length ? chart : null,
          r.rows.length ? simpleTable(r.title, r.columns.map((c) => ({ label: c.label, numeric: numeric.includes(c) })), r.rows.map((row) => r.columns.map((c) => cell(c.key, row[c.key])))) : empty('No data', 'No tickets match this report and date range.')));
      const valueCol = numeric.find((c) => c !== label);
      if (r.rows.length && valueCol && r.rows.length <= 30 && !['aging', 'reopened'].includes(v.name)) {
        const values = r.rows.map((row) => Number(row[valueCol.key] ?? 0));
        BarChart.create(chart, { label: `${r.title}: ${valueCol.label}`, categories: r.rows.map((row) => r.columns.slice(0, numeric.includes(r.columns[1]!) ? 1 : 2).map((c) => String(cell(c.key, row[c.key]) ?? '')).join(' / ')), series: [{ id: valueCol.key, label: valueCol.label, values }], orientation: 'horizontal', height: Math.max(160, r.rows.length * 32), dataTable: 'none', ...(values.every(Number.isInteger) ? { valueAxis: { tickCount: Math.min(5, Math.max(...values, 1)) } } : {}) });
      }
    } catch (err) {
      out.replaceChildren(errorPanel(err));
    }
  }
  await run();
}
