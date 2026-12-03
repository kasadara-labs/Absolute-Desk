import { Select } from '@absoluteui/components/select';
import { IMPACTS, IMPACT_LABELS, TICKET_TYPES, URGENCIES, URGENCY_LABELS } from '../../shared/domain.js';
import { api, ApiError, get, post } from '../lib/api.js';
import { h } from '../lib/dom.js';
import { typeLabel } from '../lib/format.js';
import { navigate, type RouteMatch, setLeaveGuard } from '../lib/router.js';
import { currentUser, isStaff } from '../lib/session.js';
import { alert, buildForm, button, errorMessage, errorPanel, notify, pageHeader, section, spinner, type FieldSpec } from '../lib/ui.js';

interface Category { id: string; name: string; requiresApproval: boolean; subcategories: Array<{ id: string; name: string; requiresApproval: boolean }> }
interface Service { id: string; name: string; description: string; type: string; categoryId: string; subcategoryId: string | null; categoryName: string; defaultImpact: string; defaultUrgency: string; requiresApproval: boolean }

export async function uploadFiles(ticketId: string, files: File[], internal = false): Promise<void> {
  if (!files.length) return;
  const fd = new FormData();
  if (internal) fd.append('internal', 'true');
  for (const f of files) fd.append('files', f, f.name);
  await api('POST', `/api/v1/tickets/${ticketId}/attachments`, fd);
}

export async function renderNewTicket(main: HTMLElement, m: RouteMatch): Promise<void> {
  main.append(pageHeader('Create ticket', 'Report an issue or request a service. Priority is calculated from impact and urgency.'));
  const loading = spinner();
  main.append(loading);
  let cats: Category[];
  let services: Service[];
  let assets: Array<{ id: string; tag: string; type: string; model: string }>;
  let limits: { maxFileBytes: number; maxFilesPerSubmission: number; allowedExtensions: string[] } = { maxFileBytes: 10485760, maxFilesPerSubmission: 5, allowedExtensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'pdf', 'txt', 'log', 'csv', 'docx', 'xlsx', 'pptx'] };
  try {
    const [c, s, a] = await Promise.all([
      get<{ items: Category[] }>('/api/v1/catalog/categories'),
      get<{ items: Service[] }>('/api/v1/catalog/services'),
      get<{ items: Array<{ id: string; tag: string; type: string; model: string }> }>('/api/v1/assets/mine'),
    ]);
    cats = c.items;
    services = s.items;
    assets = a.items;
    if (currentUser()?.roles.includes('admin')) {
      const st = await get<{ settings: { attachments: typeof limits } }>('/api/v1/admin/settings').catch(() => null);
      if (st) limits = st.settings.attachments;
    }
  } catch (err) {
    loading.replaceWith(errorPanel(err));
    return;
  }
  loading.remove();
  const service = services.find((s) => s.id === m.query.get('service')) ?? null;

  const classification = h('div', { class: 'ad-form-row' });
  let typeSel: Select | null = null;
  let catSel: Select | null = null;
  let subSel: Select | null = null;
  const approvalNote = h('div');
  const updateApprovalNote = () => {
    const cat = cats.find((c) => c.id === catSel?.value);
    const sub = cat?.subcategories.find((s) => s.id === subSel?.value);
    const needs = service ? service.requiresApproval : !!(cat?.requiresApproval || sub?.requiresApproval);
    approvalNote.replaceChildren(needs ? alert('This request needs approval from your manager or a designated approver before support can start work.', 'info') : '');
  };
  if (!service) {
    const typeHost = h('div', { class: 'ad-field' });
    const catHost = h('div', { class: 'ad-field' });
    const subHost = h('div', { class: 'ad-field' });
    classification.append(typeHost, catHost, subHost);
    typeSel = Select.create(typeHost, { label: 'Type', required: true, options: TICKET_TYPES.map((t) => ({ value: t, label: typeLabel(t) })), value: 'incident' });
    catSel = Select.create(catHost, { label: 'Category', required: true, placeholder: 'Select a category', options: cats.map((c) => ({ value: c.id, label: c.name })), value: null });
    subSel = Select.create(subHost, { label: 'Subcategory', placeholder: 'Optional', options: [], value: null, disabled: true });
    catHost.addEventListener('aui-change', () => {
      const cat = cats.find((c) => c.id === catSel!.value);
      subSel!.update({ options: cat?.subcategories.map((s) => ({ value: s.id, label: s.name })) ?? [], disabled: !cat?.subcategories.length });
      subSel!.setValue(null);
      updateApprovalNote();
    });
    subHost.addEventListener('aui-change', updateApprovalNote);
  }

  const me = currentUser()!;
  const fields: FieldSpec[] = [
    { kind: 'text', name: 'subject', label: 'Subject', required: true, maxLength: 200, description: 'A short summary, for example "Laptop does not start".' },
    { kind: 'textarea', name: 'description', label: 'Description', required: true, maxLength: 20000, rows: 6, description: 'What happened, what you expected, and any error messages. Supports **bold**, *italic*, lists and links.' },
    { kind: 'select', name: 'impact', label: 'Impact', required: true, options: IMPACTS.map((i) => ({ value: i, label: IMPACT_LABELS[i] })), value: service?.defaultImpact ?? 'individual', description: 'Who is affected?' },
    { kind: 'select', name: 'urgency', label: 'Urgency', required: true, options: URGENCIES.map((u) => ({ value: u, label: URGENCY_LABELS[u] })), value: service?.defaultUrgency ?? 'medium', description: 'How soon is a fix needed?' },
    { kind: 'user', name: 'beneficiaryId', label: 'Requested for', value: { id: me.id, label: me.displayName }, description: 'The person who needs the help or service. Defaults to you.' },
    ...(isStaff() ? [{ kind: 'user', name: 'requesterId', label: 'On behalf of (support staff)', value: null, description: 'Leave empty to create the ticket as yourself.' } as FieldSpec] : []),
    ...(assets.length ? [{ kind: 'select', name: 'assetId', label: 'Related asset', options: [{ value: '', label: 'None' }, ...assets.map((a) => ({ value: a.id, label: `${a.tag} - ${a.type} ${a.model}`.trim() }))], value: '' } as FieldSpec] : []),
    { kind: 'text', name: 'tags', label: 'Tags', description: 'Optional, comma separated.' },
    { kind: 'switch', name: 'isSensitive', label: 'Restricted visibility', description: 'For security or HR-related matters. Your manager will not see this ticket.' },
    { kind: 'files', name: 'files', label: 'Attachments', description: 'Screenshots, documents or logs.', maxFiles: limits.maxFilesPerSubmission, maxFileSize: limits.maxFileBytes, acceptExtensions: limits.allowedExtensions },
  ];
  const form = buildForm(fields);
  const suggestions = h('div', { 'aria-live': 'polite' });
  const status = h('div');
  const formEl = h('form', { novalidate: true, class: 'ad-form' },
    service ? alert(`${service.name}: ${service.description}`, 'info', 'Requested service') : classification,
    approvalNote, form.el, suggestions, status,
    h('div', { class: 'ad-form-actions' }, button('Cancel', () => history.back(), { variant: 'ghost' }), button('Submit ticket', null, { variant: 'primary', type: 'submit' })));
  main.append(section(null, formEl));
  updateApprovalNote();
  setLeaveGuard(() => !form.dirty() || confirm('Discard this ticket? Your input will be lost.'));

  // Suggest knowledge articles while the subject is typed.
  let kbTimer: ReturnType<typeof setTimeout> | undefined;
  form.el.addEventListener('aui-input', () => {
    clearTimeout(kbTimer);
    kbTimer = setTimeout(async () => {
      const subject = String(form.values().subject ?? '');
      if (subject.length < 4) return suggestions.replaceChildren();
      const r = await get<{ items: Array<{ id: string; title: string }> }>(`/api/v1/kb/articles?pageSize=3&q=${encodeURIComponent(subject)}`).catch(() => ({ items: [] }));
      suggestions.replaceChildren(r.items.length ? section('These articles might help', h('ul', {}, ...r.items.map((a) => h('li', {}, h('a', { href: `/kb/${a.id}`, target: '_blank', rel: 'noopener' }, a.title))))) : '');
    }, 500);
  });

  let submitting = false;
  formEl.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (submitting) return;
    status.replaceChildren();
    const catOk = service || (catSel!.reportValidity() && typeSel!.reportValidity());
    if (!form.validate() || !catOk) return;
    const v = form.values<{ subject: string; description: string; impact: string; urgency: string; beneficiaryId: string | null; requesterId?: string | null; assetId?: string; tags: string; isSensitive: boolean; files: File[] }>();
    submitting = true;
    try {
      const body: Record<string, unknown> = {
        subject: v.subject, description: v.description, impact: v.impact, urgency: v.urgency, isSensitive: v.isSensitive,
        beneficiaryId: v.beneficiaryId || null, requesterId: v.requesterId || null, assetId: v.assetId || null,
        tags: v.tags ? v.tags.split(',').map((t) => t.trim()).filter(Boolean) : [],
      };
      if (service) body.serviceId = service.id;
      else Object.assign(body, { type: typeSel!.value, categoryId: catSel!.value, subcategoryId: subSel!.value || null });
      const t = await post<{ id: string; number: string }>('/api/v1/tickets', body);
      setLeaveGuard(null);
      try {
        await uploadFiles(t.id, v.files ?? []);
      } catch (err) {
        notify(`Ticket ${t.number} was created, but attachments failed: ${errorMessage(err)}`, 'warning');
      }
      notify(`Ticket ${t.number} created.`);
      navigate(`/tickets/${t.id}`);
    } catch (err) {
      if (err instanceof ApiError) form.setErrors(err.problem.errors);
      status.append(alert(errorMessage(err), 'error'));
    } finally {
      submitting = false;
    }
  });
}
