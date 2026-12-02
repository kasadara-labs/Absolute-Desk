import { Select } from '@absoluteui/components/select';
import { TextInput } from '@absoluteui/components/text-input';
import { plusIcon } from '@absoluteui/icons/set';
import { ApiError, get, post, put, qs } from '../lib/api.js';
import { h } from '../lib/dom.js';
import { dateTime, relative } from '../lib/format.js';
import { renderMarkdown } from '../lib/markdown.js';
import { navigate, type RouteMatch, setLeaveGuard, updateQuery } from '../lib/router.js';
import { isStaff } from '../lib/session.js';
import { alert, badge, buildForm, button, empty, errorMessage, errorPanel, linkButton, notify, pageHeader, section, spinner } from '../lib/ui.js';

interface Summary { id: string; title: string; status: string; updatedAt: string; categoryName: string | null; excerpt: string }

export async function renderKnowledge(main: HTMLElement, m: RouteMatch): Promise<void> {
  const staff = isStaff();
  main.append(pageHeader('Knowledge base', 'Answers to common questions and how-to guides.', staff ? linkButton('New article', '/kb/new', 'primary', plusIcon) : null));
  const bar = h('div', { class: 'ad-toolbar', role: 'search' });
  const qHost = h('div', { class: 'ad-field ad-grow' });
  const statusHost = h('div', { class: 'ad-field' });
  bar.append(qHost, staff ? statusHost : '');
  const results = h('div');
  main.append(bar, results);
  const state = { q: m.query.get('q') ?? '', status: m.query.get('status') ?? '' };
  const q = TextInput.create(qHost, { label: 'Search articles', type: 'search', value: state.q });
  if (staff) {
    Select.create(statusHost, { label: 'Status', options: [{ value: '', label: 'All' }, { value: 'published', label: 'Published' }, { value: 'draft', label: 'Draft' }, { value: 'archived', label: 'Archived' }], value: state.status });
    statusHost.addEventListener('aui-change', (e) => {
      state.status = (e as CustomEvent<{ value: string | null }>).detail.value ?? '';
      void load();
    });
  }
  let t: ReturnType<typeof setTimeout> | undefined;
  qHost.addEventListener('aui-input', () => {
    clearTimeout(t);
    t = setTimeout(() => {
      state.q = q.value.trim();
      void load();
    }, 300);
  });
  async function load(): Promise<void> {
    const query = qs({ q: state.q, status: state.status, pageSize: 50 });
    updateQuery(new URLSearchParams(query.slice(1)));
    results.replaceChildren(spinner());
    try {
      const r = await get<{ items: Summary[]; total: number }>(`/api/v1/kb/articles${query}`);
      if (!r.items.length) {
        results.replaceChildren(state.q ? empty('No matching articles', 'Try different words, or create a ticket if you need help.', { label: 'Create ticket', href: '/tickets/new' }) : empty('No articles yet', staff ? 'Write the first article to help employees help themselves.' : 'Articles will appear here when published.', staff ? { label: 'New article', href: '/kb/new' } : undefined));
        return;
      }
      results.replaceChildren(h('ul', { class: 'ad-list' }, ...r.items.map((a) => h('li', {},
        h('div', {}, h('a', { href: `/kb/${a.id}` }, h('strong', {}, a.title)), h('div', { class: 'ad-muted' }, a.excerpt.replace(/[#*`]/g, '').slice(0, 200))),
        h('span', { class: 'ad-badges' }, a.categoryName ? badge(a.categoryName, 'info') : null, a.status !== 'published' ? badge(a.status, 'warning') : null, h('span', { class: 'ad-muted' }, relative(a.updatedAt)))))));
    } catch (err) {
      results.replaceChildren(errorPanel(err));
    }
  }
  await load();
}

export async function renderArticle(main: HTMLElement, m: RouteMatch): Promise<void> {
  const loading = spinner();
  main.append(loading);
  try {
    const a = await get<{ id: string; title: string; body: string; status: string; categoryName: string | null; authorName: string; updatedByName: string; updatedAt: string; version: number; related: Array<{ id: string; title: string }>; attachments: Array<{ id: string; fileName: string }>; canEdit: boolean }>(`/api/v1/kb/articles/${m.params.id}`);
    loading.remove();
    const body = h('article', { class: 'ad-prose' });
    body.append(renderMarkdown(a.body));
    main.append(pageHeader(a.title, `${a.categoryName ?? 'General'} - updated ${dateTime(a.updatedAt)} by ${a.updatedByName}`, a.canEdit ? linkButton('Edit', `/kb/${a.id}/edit`, 'outline') : null, linkButton('Still need help? Create a ticket', '/tickets/new', 'primary')));
    if (a.status !== 'published') main.append(alert(`This article is ${a.status} and is not visible to employees.`, 'warning'));
    main.append(h('div', { class: 'ad-two-col' }, section(null, body, a.attachments.length ? h('ul', {}, ...a.attachments.map((f) => h('li', {}, h('a', { href: `/api/v1/attachments/${f.id}`, download: f.fileName }, f.fileName)))) : null),
      section('Related articles', a.related.length ? h('ul', {}, ...a.related.map((r) => h('li', {}, h('a', { href: `/kb/${r.id}` }, r.title)))) : h('p', { class: 'ad-muted' }, 'No related articles.'))));
  } catch (err) {
    loading.replaceWith(errorPanel(err));
  }
}

export async function renderArticleEditor(main: HTMLElement, m: RouteMatch): Promise<void> {
  if (!isStaff()) return void main.append(errorPanel(new ApiError(403, { type: '', title: 'Forbidden', status: 403 })));
  const id = m.params.id;
  const [cats, existing] = await Promise.all([
    get<{ items: Array<{ id: string; name: string }> }>('/api/v1/catalog/categories'),
    id ? get<{ title: string; body: string; status: string; categoryId: string | null; version: number }>(`/api/v1/kb/articles/${id}`) : Promise.resolve(null),
  ]);
  main.append(pageHeader(id ? 'Edit article' : 'New article', 'Use plain text with **bold**, *italic*, lists, `code` and links.'));
  const form = buildForm([
    { kind: 'text', name: 'title', label: 'Title', required: true, maxLength: 200, value: existing?.title ?? '' },
    { kind: 'select', name: 'categoryId', label: 'Category', options: [{ value: '', label: 'General' }, ...cats.items.map((c) => ({ value: c.id, label: c.name }))], value: existing?.categoryId ?? '' },
    { kind: 'select', name: 'status', label: 'Status', required: true, options: [{ value: 'draft', label: 'Draft (staff only)' }, { value: 'published', label: 'Published' }, { value: 'archived', label: 'Archived' }], value: existing?.status ?? 'draft' },
    { kind: 'textarea', name: 'body', label: 'Content', required: true, rows: 16, maxLength: 100000, value: existing?.body ?? '' },
  ]);
  const preview = h('div', { class: 'ad-prose' });
  const status = h('div');
  const formEl = h('form', { novalidate: true, class: 'ad-form' }, form.el, status, h('div', { class: 'ad-form-actions' },
    button('Preview', () => { preview.replaceChildren(renderMarkdown(String(form.values().body ?? ''))); }, { variant: 'outline' }),
    button('Save article', null, { variant: 'primary', type: 'submit' })));
  setLeaveGuard(() => !form.dirty() || confirm('Discard unsaved changes?'));
  formEl.addEventListener('submit', async (e) => {
    e.preventDefault();
    status.replaceChildren();
    if (!form.validate()) return;
    const v = form.values<{ title: string; body: string; categoryId: string; status: string }>();
    try {
      const body = { title: v.title, body: v.body, categoryId: v.categoryId || null, status: v.status, ...(existing ? { version: existing.version } : {}) };
      const saved = id ? (await put(`/api/v1/kb/articles/${id}`, body), { id }) : await post<{ id: string }>('/api/v1/kb/articles', body);
      setLeaveGuard(null);
      notify('Article saved.');
      navigate(`/kb/${saved.id}`);
    } catch (err) {
      if (err instanceof ApiError) form.setErrors(err.problem.errors);
      status.append(alert(errorMessage(err), 'error'));
    }
  });
  main.append(h('div', { class: 'ad-two-col' }, section(null, formEl), section('Preview', preview)));
}
