// Thin wrappers over Absolute UI components plus a small declarative form builder.
import '@absoluteui/theme/absolute-default.css';
import '@absoluteui/components/layout/style.css';
import '@absoluteui/components/typography/style.css';
import '@absoluteui/components/button/style.css';
import '@absoluteui/components/badge/style.css';
import '@absoluteui/components/alert/style.css';
import '@absoluteui/components/dialog/style.css';
import '@absoluteui/components/toast/style.css';
import '@absoluteui/components/text-input/style.css';
import '@absoluteui/components/textarea/style.css';
import '@absoluteui/components/select/style.css';
import '@absoluteui/components/combobox/style.css';
import '@absoluteui/components/multi-select/style.css';
import '@absoluteui/components/switch/style.css';
import '@absoluteui/components/checkbox/style.css';
import '@absoluteui/components/number-input/style.css';
import '@absoluteui/components/date-input/style.css';
import '@absoluteui/components/calendar/style.css';
import '@absoluteui/components/date-picker/style.css';
import '@absoluteui/components/empty-state/style.css';
import '@absoluteui/components/spinner/style.css';
import '@absoluteui/components/skeleton/style.css';
import '@absoluteui/components/card/style.css';
import '@absoluteui/components/stat-card/style.css';
import '@absoluteui/components/tabs/style.css';
import '@absoluteui/components/data-table/style.css';
import '@absoluteui/components/pagination/style.css';
import '@absoluteui/components/sidebar/style.css';
import '@absoluteui/components/inline-message/style.css';
import '@absoluteui/components/file-upload/style.css';
import '@absoluteui/components/rating/style.css';
import '@absoluteui/components/color-picker/style.css';
import '@absoluteui/components/bar-chart/style.css';
import '@absoluteui/components/menu/style.css';
import { Alert } from '@absoluteui/components/alert';
import { Badge } from '@absoluteui/components/badge';
import { Button } from '@absoluteui/components/button';
import { Checkbox } from '@absoluteui/components/checkbox';
import { ColorPicker } from '@absoluteui/components/color-picker';
import { Combobox, type ComboboxOption } from '@absoluteui/components/combobox';
import { Dialog } from '@absoluteui/components/dialog';
import { EmptyState } from '@absoluteui/components/empty-state';
import { FileUpload } from '@absoluteui/components/file-upload';
import { DatePicker } from '@absoluteui/components/date-picker';
import { parsePlainDate } from '@absoluteui/core';
import { MultiSelect } from '@absoluteui/components/multi-select';
import { NumberInput } from '@absoluteui/components/number-input';
import { Select } from '@absoluteui/components/select';
import { Spinner } from '@absoluteui/components/spinner';
import { Switch } from '@absoluteui/components/switch';
import { Textarea } from '@absoluteui/components/textarea';
import { TextInput } from '@absoluteui/components/text-input';
import { toast } from '@absoluteui/components/toast';
import type { IconRef } from '@absoluteui/icons';
import { renderIcon } from '@absoluteui/icons';
import { ApiError, get } from './api.js';
import { h } from './dom.js';
import { priorityLabel, priorityTone, statusLabel, statusTone } from './format.js';

export type Variant = 'primary' | 'secondary' | 'outline' | 'ghost' | 'danger';

export function button(label: string, onClick: ((e: MouseEvent) => void | Promise<void>) | null, opts: { variant?: Variant; icon?: IconRef; type?: 'button' | 'submit'; size?: 'sm' | 'md' | 'lg'; ariaLabel?: string; disabled?: boolean } = {}): HTMLButtonElement {
  const b = Button.create({ text: label, variant: opts.variant ?? 'secondary', size: opts.size ?? 'md', type: opts.type ?? 'button', icon: opts.icon ?? null, label: opts.ariaLabel, disabled: opts.disabled });
  if (onClick) {
    b.element.addEventListener('click', async (e) => {
      if (b.element.getAttribute('aria-disabled') === 'true') return;
      const r = onClick(e);
      if (r instanceof Promise) {
        b.setLoading(true);
        try {
          await r;
        } finally {
          if (b.element.isConnected) b.setLoading(false);
        }
      }
    });
  }
  return b.element;
}

export function linkButton(label: string, href: string, variant: Variant = 'secondary', icon?: IconRef): HTMLAnchorElement {
  const a = h('a', { href }, label);
  Button.enhance(a, { variant, icon: icon ?? null });
  return a;
}

export function icon(ref: IconRef, label?: string): Element {
  return renderIcon(ref, label ? { label } : {});
}

export function badge(label: string, tone: 'neutral' | 'info' | 'success' | 'warning' | 'error' = 'neutral'): HTMLElement {
  const host = h('span');
  Badge.create(host, { label, tone });
  return host;
}

export const statusBadge = (s: string) => badge(statusLabel(s), statusTone(s));
export const priorityBadge = (p: string) => badge(priorityLabel(p), priorityTone(p));

export function alert(message: string, tone: 'info' | 'success' | 'warning' | 'error' = 'info', title?: string): HTMLElement {
  const host = h('div');
  Alert.create(host, { message, tone, title, live: tone === 'error' ? 'assertive' : 'off' });
  return host;
}

export function spinner(label = 'Loading'): HTMLElement {
  const host = h('div', { class: 'ad-loading' });
  Spinner.create(host, { label, showLabel: true, delay: 150 });
  return host;
}

export function empty(title: string, description: string, action?: { label: string; href: string }): HTMLElement {
  const host = h('div');
  EmptyState.create(host, { title, description, size: 'md', primaryAction: action ?? null, headingLevel: 2 });
  return host;
}

export function notify(message: string, tone: 'info' | 'success' | 'warning' | 'error' = 'success'): void {
  toast({ message, tone, duration: tone === 'error' ? 8000 : 4000 });
}

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.problem.title + (err.problem.correlationId && err.status >= 500 ? ` (Reference: ${err.problem.correlationId})` : '');
  return 'Something went wrong. Try again.';
}

export function showError(err: unknown): void {
  notify(errorMessage(err), 'error');
}

/** Renders an error inline (for page loads) rather than as a transient toast. */
export function errorPanel(err: unknown): HTMLElement {
  if (err instanceof ApiError && err.status === 404) return empty('Not found', 'This item does not exist or you do not have access to it.', { label: 'Go to dashboard', href: '/' });
  if (err instanceof ApiError && err.status === 403) return alert('You do not have permission to view this page.', 'warning', 'Access denied');
  return alert(errorMessage(err), 'error', 'Unable to load');
}

export function pageHeader(title: string, description?: string, ...actions: Array<Node | null | false>): HTMLElement {
  return h('header', { class: 'ad-page-header' },
    h('div', {}, h('h1', { class: 'ad-page-title', tabindex: '-1' }, title), description ? h('p', { class: 'ad-muted' }, description) : null),
    h('div', { class: 'ad-actions' }, ...actions.filter((a): a is Node => !!a)));
}

export function section(title: string | null, ...children: Array<Node | null | false>): HTMLElement {
  return h('section', { class: 'ad-panel' }, title ? h('h2', { class: 'ad-panel-title' }, title) : null, ...children.filter((c): c is Node => !!c));
}

export function definitionList(items: Array<[string, Node | string | null | undefined]>): HTMLElement {
  const dl = h('dl', { class: 'ad-dl' });
  for (const [k, v] of items) dl.append(h('dt', {}, k), h('dd', {}, v ?? '-'));
  return dl;
}

// ------------------------------------------------------------ forms

export type FieldSpec =
  | { kind: 'text'; name: string; label: string; value?: string; required?: boolean; maxLength?: number; type?: 'text' | 'email' | 'url'; description?: string; placeholder?: string }
  | { kind: 'textarea'; name: string; label: string; value?: string; required?: boolean; maxLength?: number; rows?: number; description?: string }
  | { kind: 'select'; name: string; label: string; options: Array<{ value: string; label: string }>; value?: string | null; required?: boolean; placeholder?: string; description?: string; onChange?: (v: string | null) => void }
  | { kind: 'multiselect'; name: string; label: string; options: Array<{ value: string; label: string }>; value?: string[]; description?: string }
  | { kind: 'switch'; name: string; label: string; checked?: boolean; description?: string }
  | { kind: 'checkbox'; name: string; label: string; checked?: boolean; description?: string }
  | { kind: 'number'; name: string; label: string; value?: number | null; min?: number; max?: number; required?: boolean; description?: string }
  | { kind: 'user'; name: string; label: string; value?: { id: string; label: string } | null; role?: string; required?: boolean; description?: string }
  | { kind: 'date'; name: string; label: string; value?: string; required?: boolean; description?: string }
  | { kind: 'color'; name: string; label: string; value: string; description?: string }
  | { kind: 'files'; name: string; label: string; description?: string; maxFiles?: number; maxFileSize?: number; acceptExtensions?: string[] }
  | { kind: 'custom'; name: string; node: Node; value: () => unknown };

interface FieldHandle {
  name: string;
  value(): unknown;
  setError(msg: string | null): void;
  focus(): void;
  valid(): boolean;
}

export interface FormHandle {
  el: HTMLElement;
  values<T = Record<string, unknown>>(): T;
  validate(): boolean;
  setErrors(errors: Record<string, string> | undefined): void;
  dirty(): boolean;
}

export function buildForm(specs: FieldSpec[]): FormHandle {
  const el = h('div', { class: 'ad-form' });
  const handles: FieldHandle[] = [];
  let touched = false;
  el.addEventListener('aui-input', () => (touched = true));
  el.addEventListener('aui-change', () => (touched = true));
  for (const s of specs) {
    const host = h('div', { class: 'ad-field' });
    el.append(host);
    switch (s.kind) {
      case 'text': {
        const c = TextInput.create(host, { label: s.label, value: s.value ?? '', required: s.required, maxLength: s.maxLength, type: s.type ?? 'text', description: s.description, placeholder: s.placeholder, name: s.name });
        handles.push({ name: s.name, value: () => c.value.trim(), setError: (m) => c.setCustomError(m ?? ''), focus: () => c.focus(), valid: () => c.reportValidity() });
        break;
      }
      case 'textarea': {
        const c = Textarea.create(host, { label: s.label, value: s.value ?? '', required: s.required, maxLength: s.maxLength, rows: s.rows ?? 4, resize: 'auto', description: s.description, name: s.name });
        handles.push({ name: s.name, value: () => c.value, setError: (m) => c.setCustomError(m ?? ''), focus: () => c.focus(), valid: () => c.reportValidity() });
        break;
      }
      case 'select': {
        const c = Select.create(host, { label: s.label, options: s.options, value: s.value ?? null, required: s.required, placeholder: s.placeholder ?? 'Select...', description: s.description, name: s.name });
        if (s.onChange) host.addEventListener('aui-change', () => s.onChange!(c.value));
        handles.push({ name: s.name, value: () => c.value, setError: (m) => c.setCustomError(m ?? ''), focus: () => c.focus(), valid: () => c.reportValidity() });
        (host as HTMLElement & { auiSelect?: Select }).auiSelect = c;
        break;
      }
      case 'multiselect': {
        const c = MultiSelect.create(host, { label: s.label, options: s.options, value: s.value ?? [], description: s.description, name: s.name });
        handles.push({ name: s.name, value: () => c.value, setError: (m) => c.setCustomError(m ?? ''), focus: () => c.focus(), valid: () => c.reportValidity() });
        break;
      }
      case 'switch': {
        const c = Switch.create(host, { label: s.label, checked: s.checked ?? false, description: s.description, name: s.name });
        handles.push({ name: s.name, value: () => c.checked, setError: (m) => c.setCustomError(m ?? ''), focus: () => c.focus(), valid: () => true });
        break;
      }
      case 'checkbox': {
        const c = Checkbox.create(host, { label: s.label, checked: s.checked ?? false, description: s.description, name: s.name });
        handles.push({ name: s.name, value: () => c.checked, setError: (m) => c.setCustomError(m ?? ''), focus: () => c.focus(), valid: () => true });
        break;
      }
      case 'number': {
        const c = NumberInput.create(host, { label: s.label, value: s.value ?? null, min: s.min, max: s.max, required: s.required, description: s.description, name: s.name, step: 1 });
        handles.push({ name: s.name, value: () => c.getFormValue(), setError: (m) => c.setCustomError(m ?? ''), focus: () => c.focus(), valid: () => c.reportValidity() });
        break;
      }
      case 'user': {
        const c = Combobox.create(host, {
          label: s.label, required: s.required, description: s.description ?? 'Type a name or email to search.', name: s.name,
          options: s.value ? [{ value: s.value.id, label: s.value.label }] : [], value: s.value?.id ?? null, filter: 'none', loadDelay: 250,
          loadOptions: async (query: string): Promise<readonly ComboboxOption[]> => {
            if (query.trim().length < 2) return s.value ? [{ value: s.value.id, label: s.value.label }] : [];
            const r = await get<{ items: Array<{ id: string; displayName: string; email: string | null; department: string | null }> }>(`/api/v1/users/search?q=${encodeURIComponent(query.trim())}${s.role ? `&role=${s.role}` : ''}`);
            return r.items.map((u) => ({ value: u.id, label: u.displayName, description: [u.email, u.department].filter(Boolean).join(' - ') }));
          },
        });
        handles.push({ name: s.name, value: () => c.value, setError: (m) => c.setCustomError(m ?? ''), focus: () => c.focus(), valid: () => c.reportValidity() });
        break;
      }
      case 'date': {
        const c = DatePicker.create(host, { label: s.label, value: s.value ? parsePlainDate(s.value) : null, required: s.required, description: s.description, name: s.name });
        handles.push({ name: s.name, value: () => c.getFormValue(), setError: (m) => c.setCustomError(m ?? ''), focus: () => c.focus(), valid: () => c.reportValidity() });
        break;
      }
      case 'color': {
        const c = ColorPicker.create(host, { label: s.label, value: s.value, description: s.description, format: 'hex', name: s.name });
        handles.push({ name: s.name, value: () => String(c.value ?? '').toUpperCase(), setError: (m) => c.setCustomError(m ?? ''), focus: () => c.focus(), valid: () => c.reportValidity() });
        break;
      }
      case 'files': {
        const c = FileUpload.create(host, { label: s.label, description: s.description, multiple: (s.maxFiles ?? 5) > 1, ...((s.maxFiles ?? 5) > 1 ? { maxFiles: s.maxFiles ?? 5 } : {}), maxFileSize: s.maxFileSize, acceptExtensions: s.acceptExtensions?.map((e) => `.${e}`), dropZone: true, showConstraints: true, name: s.name });
        handles.push({ name: s.name, value: () => c.getFormValue(), setError: (m) => c.setCustomError(m ?? ''), focus: () => c.focus(), valid: () => c.reportValidity() });
        break;
      }
      case 'custom':
        host.append(s.node);
        handles.push({ name: s.name, value: s.value, setError: () => {}, focus: () => {}, valid: () => true });
        break;
    }
  }
  return {
    el,
    values: <T,>() => Object.fromEntries(handles.map((f) => [f.name, f.value()])) as T,
    validate: () => {
      let ok = true;
      let first: FieldHandle | null = null;
      for (const f of handles) {
        if (!f.valid()) {
          ok = false;
          first ??= f;
        }
      }
      first?.focus();
      return ok;
    },
    setErrors: (errors) => {
      for (const f of handles) f.setError(errors?.[f.name] ?? null);
      const firstName = errors && Object.keys(errors).find((k) => handles.some((f) => f.name === k));
      if (firstName) handles.find((f) => f.name === firstName)?.focus();
    },
    dirty: () => touched,
  };
}

/** Modal form. Stays open on validation or server errors; fields show the server's field messages. */
export function formDialog(opts: { title: string; description?: string; fields: FieldSpec[]; submitLabel: string; danger?: boolean; onSubmit: (values: Record<string, unknown>) => Promise<void> }): void {
  const form = buildForm(opts.fields);
  const status = h('div', { class: 'ad-form-status', role: 'status' });
  const formEl = h('form', { class: 'ad-dialog-form', novalidate: true });
  // eslint-disable-next-line prefer-const -- assigned after the form that references it is built
  let dialog: Dialog;
  const submit = button(opts.submitLabel, null, { variant: opts.danger ? 'danger' : 'primary', type: 'submit' });
  formEl.append(form.el, status, h('div', { class: 'ad-dialog-actions' }, button('Cancel', () => dialog.close('cancel'), { variant: 'ghost' }), submit));
  formEl.addEventListener('submit', async (e) => {
    e.preventDefault();
    status.replaceChildren();
    if (!form.validate()) return;
    submit.setAttribute('aria-disabled', 'true');
    try {
      await opts.onSubmit(form.values());
      dialog.close('done');
    } catch (err) {
      if (err instanceof ApiError) form.setErrors(err.problem.errors);
      status.append(alert(errorMessage(err), 'error'));
    } finally {
      submit.removeAttribute('aria-disabled');
    }
  });
  dialog = Dialog.create({ title: opts.title, description: opts.description, content: formEl, size: 'md', closeOnBackdrop: false });
  dialog.element.addEventListener('aui-close', () => setTimeout(() => dialog.destroy(), 300));
  dialog.open();
}

export function confirmDialog(title: string, message: string, confirmLabel: string, danger = false): Promise<boolean> {
  return new Promise((resolve) => {
    const d = Dialog.create({ title, content: message, role: 'alertdialog', size: 'sm', actions: [{ label: 'Cancel', value: 'cancel', variant: 'ghost' }, { label: confirmLabel, value: 'ok', variant: danger ? 'danger' : 'primary', autofocus: true }] });
    d.element.addEventListener('aui-close', (e) => {
      resolve((e as CustomEvent<{ returnValue: string }>).detail.returnValue === 'ok');
      setTimeout(() => d.destroy(), 300);
    });
    d.open();
  });
}

/** Simple accessible native table for small, non-paged datasets (reports, settings lists). */
export function simpleTable(caption: string, columns: Array<{ label: string; numeric?: boolean }>, rows: Array<Array<Node | string | number | null>>): HTMLElement {
  const table = h('table', { class: 'ad-table' }, h('caption', { class: 'ad-sr-only' }, caption),
    h('thead', {}, h('tr', {}, ...columns.map((c) => h('th', { scope: 'col', class: c.numeric ? 'ad-num' : '' }, c.label)))),
    h('tbody', {}, ...rows.map((r) => h('tr', {}, ...r.map((cell, i) => h('td', { class: columns[i]?.numeric ? 'ad-num' : '' }, cell === null ? '-' : typeof cell === 'number' ? String(cell) : cell))))));
  return h('div', { class: 'ad-table-wrap', tabindex: '0', role: 'region', 'aria-label': caption }, table);
}
