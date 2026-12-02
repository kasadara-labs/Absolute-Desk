export interface RouteMatch {
  params: Record<string, string>;
  query: URLSearchParams;
  path: string;
}

export type PageRender = (main: HTMLElement, m: RouteMatch) => Promise<void> | void;

interface Route {
  pattern: RegExp;
  keys: string[];
  render: PageRender;
  title: string;
}

const routes: Route[] = [];
let notFound: PageRender = () => {};
let current: AbortController | null = null;
let onNavigate: (path: string, title: string) => void = () => {};
let beforeLeave: (() => boolean) | null = null;
let onError: (main: HTMLElement, err: unknown) => void = () => {};
export const setErrorHandler = (fn: typeof onError) => {
  onError = fn;
};

export function route(path: string, title: string, render: PageRender): void {
  const keys: string[] = [];
  const pattern = new RegExp(`^${path.replace(/:([a-zA-Z]+)/g, (_, k: string) => { keys.push(k); return '([^/]+)'; })}/?$`);
  routes.push({ pattern, keys, render, title });
}

export const setNotFound = (r: PageRender) => {
  notFound = r;
};
export const setNavigateHook = (fn: typeof onNavigate) => {
  onNavigate = fn;
};
/** Pages with unsaved input register a guard; returning false cancels navigation. */
export const setLeaveGuard = (fn: (() => boolean) | null) => {
  beforeLeave = fn;
};

export function navigate(url: string, replace = false): void {
  if (beforeLeave && !beforeLeave()) return;
  beforeLeave = null;
  if (replace) history.replaceState(null, '', url);
  else history.pushState(null, '', url);
  void render();
}

export function updateQuery(params: URLSearchParams): void {
  const q = params.toString();
  history.replaceState(null, '', `${location.pathname}${q ? `?${q}` : ''}`);
}

let mainEl: HTMLElement;

export async function render(): Promise<void> {
  current?.abort();
  current = new AbortController();
  const path = location.pathname;
  const query = new URLSearchParams(location.search);
  for (const r of routes) {
    const m = r.pattern.exec(path);
    if (m) {
      const params: Record<string, string> = {};
      r.keys.forEach((k, i) => (params[k] = decodeURIComponent(m[i + 1] ?? '')));
      onNavigate(path, r.title);
      mainEl.replaceChildren();
      try {
        await r.render(mainEl, { params, query, path });
      } catch (err) {
        onError(mainEl, err);
      }
      return;
    }
  }
  onNavigate(path, 'Not found');
  mainEl.replaceChildren();
  await notFound(mainEl, { params: {}, query, path });
}

export function startRouter(main: HTMLElement): void {
  mainEl = main;
  window.addEventListener('popstate', () => void render());
  document.addEventListener('click', (e) => {
    const a = (e.target as Element | null)?.closest?.('a');
    if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const href = a.getAttribute('href');
    if (!href || !href.startsWith('/') || href.startsWith('//') || a.hasAttribute('download') || a.target === '_blank' || href.startsWith('/api/') || href.startsWith('/auth/')) return;
    e.preventDefault();
    navigate(href);
  });
  window.addEventListener('beforeunload', (e) => {
    if (beforeLeave && !beforeLeave()) e.preventDefault();
  });
  void render();
}
