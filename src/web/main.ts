import { setUnauthenticatedHandler } from './lib/api.js';
import { loadBranding, setThemePreference, watchBranding } from './lib/branding.js';
import { setTimezone } from './lib/format.js';
import { route, setErrorHandler, setNotFound, startRouter } from './lib/router.js';
import { loadMe } from './lib/session.js';
import { alert, empty, errorPanel } from './lib/ui.js';
import { renderShell } from './shell.js';
import { registerPages } from './pages/index.js';
import { renderNotices, renderSignedOut, renderSignIn } from './pages/public.js';

async function boot(): Promise<void> {
  const app = document.getElementById('app')!;
  try {
    await loadBranding();
  } catch {
    app.replaceChildren(alert('The service is temporarily unavailable. Try again in a few minutes.', 'error', 'Unable to load'));
    return;
  }
  watchBranding();
  const path = location.pathname;
  if (path === '/signed-out') return renderSignedOut(app);
  if (path === '/notices') return renderNotices(app);
  const me = await loadMe().catch(() => null);
  if (!me) return renderSignIn(app);
  setTimezone(me.timezone);
  setThemePreference(me.themePreference);
  setUnauthenticatedHandler(() => {
    location.assign(`/auth/login?returnTo=${encodeURIComponent(location.pathname + location.search)}`);
  });
  const main = renderShell(app);
  registerPages(route);
  setNotFound((m) => m.append(empty('Page not found', 'The page you are looking for does not exist.', { label: 'Go to dashboard', href: '/' })));
  setErrorHandler((m, err) => {
    console.error(err);
    m.replaceChildren(errorPanel(err));
  });
  startRouter(main);
}

void boot();
