import type { PageRender } from '../lib/router.js';
import { hasRole, isStaff } from '../lib/session.js';
import { alert } from '../lib/ui.js';
import { renderAdminApprovals, renderAudit, renderHealth } from './admin-ops.js';
import { renderBranding } from './admin-branding.js';
import { renderConfig } from './admin-config.js';
import { renderTeams, renderUsers } from './admin-users.js';
import { renderApprovals } from './approvals.js';
import { renderAssetDetail, renderAssets } from './assets.js';
import { renderCatalog } from './catalog.js';
import { renderDashboard } from './dashboard.js';
import { renderArticle, renderArticleEditor, renderKnowledge } from './knowledge.js';
import { renderNotifications } from './notifications.js';
import { renderProfile } from './profile.js';
import { renderReports } from './reports.js';
import { renderTicketDetail } from './ticket-detail.js';
import { renderNewTicket } from './ticket-new.js';
import { renderTickets } from './tickets.js';

// UI guards only improve the experience; every API enforces authorization independently.
const guard = (allowed: () => boolean, render: PageRender): PageRender => (main, m) => {
  if (!allowed()) {
    main.append(alert('You do not have permission to view this page.', 'warning', 'Access denied'));
    return;
  }
  return render(main, m);
};
const adminOnly = (r: PageRender) => guard(() => hasRole('admin'), r);
const staffOnly = (r: PageRender) => guard(isStaff, r);

export function registerPages(route: (path: string, title: string, render: PageRender) => void): void {
  route('/', 'Dashboard', renderDashboard);
  route('/tickets', 'Tickets', renderTickets);
  route('/tickets/new', 'Create ticket', renderNewTicket);
  route('/tickets/:id', 'Ticket', renderTicketDetail);
  route('/catalog', 'Service catalog', renderCatalog);
  route('/kb', 'Knowledge base', renderKnowledge);
  route('/kb/new', 'New article', renderArticleEditor);
  route('/kb/:id/edit', 'Edit article', renderArticleEditor);
  route('/kb/:id', 'Article', renderArticle);
  route('/approvals', 'Approvals', guard(() => hasRole('manager') || hasRole('admin'), renderApprovals));
  route('/notifications', 'Notifications', renderNotifications);
  route('/profile', 'Profile', renderProfile);
  route('/assets', 'IT assets', staffOnly(renderAssets));
  route('/assets/:id', 'Asset', staffOnly(renderAssetDetail));
  route('/reports', 'Reports', renderReports);
  route('/admin/users', 'Users and roles', adminOnly(renderUsers));
  route('/admin/teams', 'Support teams', adminOnly(renderTeams));
  route('/admin/config', 'Configuration', adminOnly(renderConfig));
  route('/admin/branding', 'Branding and appearance', adminOnly(renderBranding));
  route('/admin/approvals', 'Approval queue', adminOnly(renderAdminApprovals));
  route('/admin/audit', 'Audit logs', adminOnly(renderAudit));
  route('/admin/health', 'System health', adminOnly(renderHealth));
}
