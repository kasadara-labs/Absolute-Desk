-- Master configuration seeds. No users or tickets are seeded.

INSERT INTO support_teams (name, description, is_default) VALUES
  ('General IT', 'Default triage queue and general IT support.', true),
  ('Infrastructure', 'Network, hardware and on-premises infrastructure.', false),
  ('Cloud and DevOps', 'Cloud platforms, repositories and developer tooling.', false),
  ('Information Security', 'Security incidents, phishing and access governance.', false),
  ('Application Support', 'Business applications and collaboration tools.', false);

INSERT INTO business_calendars (name, timezone, work_days, start_minute, end_minute, is_default)
VALUES ('Standard business hours', 'Asia/Kolkata', ARRAY[1,2,3,4,5]::smallint[], 540, 1080, true);

INSERT INTO sla_policies (name, priority, response_minutes, resolution_minutes, calendar_id, is_default)
SELECT p.name, p.priority, p.response, p.resolution, c.id, true
FROM business_calendars c,
  (VALUES
    ('P1 Critical', 'P1', 30, 240),
    ('P2 High', 'P2', 60, 480),
    ('P3 Medium', 'P3', 240, 1080),
    ('P4 Low', 'P4', 480, 2700)
  ) AS p(name, priority, response, resolution)
WHERE c.is_default;

WITH teams AS (SELECT id, name FROM support_teams),
cats(name, team, approval, sort) AS (VALUES
  ('Hardware', 'Infrastructure', false, 10),
  ('Software', 'Application Support', false, 20),
  ('Network', 'Infrastructure', false, 30),
  ('Email and Collaboration', 'Application Support', false, 40),
  ('Access Management', 'Information Security', true, 50),
  ('Development Tools', 'Cloud and DevOps', false, 60),
  ('Cloud and Infrastructure', 'Cloud and DevOps', false, 70),
  ('IT Assets', 'Infrastructure', false, 80),
  ('Information Security', 'Information Security', false, 90),
  ('Employee Onboarding', 'General IT', false, 100),
  ('Employee Offboarding', 'General IT', false, 110),
  ('General IT Support', 'General IT', false, 120)
)
INSERT INTO ticket_categories (name, default_team_id, requires_approval, sort_order)
SELECT c.name, t.id, c.approval, c.sort FROM cats c JOIN teams t ON t.name = c.team;

WITH subs(parent, name, sort) AS (VALUES
  ('Hardware', 'Laptop', 1), ('Hardware', 'Desktop', 2), ('Hardware', 'Monitor', 3),
  ('Hardware', 'Keyboard and mouse', 4), ('Hardware', 'Printer', 5),
  ('Software', 'Installation', 1), ('Software', 'Upgrade', 2), ('Software', 'Software license', 3),
  ('Software', 'Application issue', 4),
  ('Network', 'Internet', 1), ('Network', 'Wi-Fi', 2), ('Network', 'VPN', 3), ('Network', 'Connectivity', 4),
  ('Email and Collaboration', 'Outlook', 1), ('Email and Collaboration', 'Teams', 2),
  ('Email and Collaboration', 'SharePoint', 3), ('Email and Collaboration', 'OneDrive', 4),
  ('Email and Collaboration', 'Distribution list', 5),
  ('Access Management', 'Account', 1), ('Access Management', 'Permissions', 2),
  ('Access Management', 'Password reset', 3), ('Access Management', 'MFA', 4),
  ('Development Tools', 'GitHub access', 1), ('Development Tools', 'GitLab access', 2),
  ('Development Tools', 'Azure DevOps', 3), ('Development Tools', 'IDE', 4),
  ('Cloud and Infrastructure', 'Azure', 1), ('Cloud and Infrastructure', 'Server', 2),
  ('Cloud and Infrastructure', 'Database', 3), ('Cloud and Infrastructure', 'Hosting', 4),
  ('IT Assets', 'Allocation', 1), ('IT Assets', 'Replacement', 2), ('IT Assets', 'Return', 3),
  ('IT Assets', 'Repair', 4),
  ('Information Security', 'Phishing', 1), ('Information Security', 'Suspicious activity', 2),
  ('Information Security', 'Malware', 3),
  ('Employee Onboarding', 'Accounts', 1), ('Employee Onboarding', 'Hardware', 2), ('Employee Onboarding', 'Software', 3),
  ('Employee Offboarding', 'Access revocation', 1), ('Employee Offboarding', 'Asset return', 2),
  ('General IT Support', 'Other', 1)
)
INSERT INTO ticket_categories (parent_id, name, sort_order)
SELECT p.id, s.name, s.sort FROM subs s JOIN ticket_categories p ON p.name = s.parent AND p.parent_id IS NULL;

WITH svc(name, description, ttype, cat, sub, team, impact, urgency, approval, sort) AS (VALUES
  ('Software installation', 'Install approved software on your device.', 'service_request', 'Software', 'Installation', 'Application Support', 'individual', 'medium', false, 10),
  ('Software license', 'Request a license for paid software.', 'service_request', 'Software', 'Software license', 'Application Support', 'individual', 'medium', true, 20),
  ('VPN access', 'Request remote access to the corporate network.', 'access_request', 'Network', 'VPN', 'Infrastructure', 'individual', 'medium', true, 30),
  ('Git repository access', 'Request access to a GitHub, GitLab or Azure DevOps repository.', 'access_request', 'Development Tools', 'GitHub access', 'Cloud and DevOps', 'individual', 'medium', true, 40),
  ('Cloud resource access', 'Request access to a cloud subscription or resource.', 'access_request', 'Cloud and Infrastructure', 'Azure', 'Cloud and DevOps', 'individual', 'medium', true, 50),
  ('Laptop or monitor request', 'Request a new laptop, monitor or peripheral.', 'asset_request', 'IT Assets', 'Allocation', 'Infrastructure', 'individual', 'low', true, 60),
  ('Hardware replacement', 'Replace faulty or damaged hardware.', 'asset_request', 'IT Assets', 'Replacement', 'Infrastructure', 'individual', 'medium', false, 70),
  ('Email distribution list', 'Create or change an email distribution list.', 'service_request', 'Email and Collaboration', 'Distribution list', 'Application Support', 'team', 'low', false, 80),
  ('General assistance', 'Ask IT for help with anything else.', 'service_request', 'General IT Support', 'Other', 'General IT', 'individual', 'medium', false, 90)
)
INSERT INTO service_catalog (name, description, ticket_type, category_id, subcategory_id, team_id, default_impact, default_urgency, requires_approval, sort_order)
SELECT s.name, s.description, s.ttype, c.id, sc.id, t.id, s.impact, s.urgency, s.approval, s.sort
FROM svc s
JOIN ticket_categories c ON c.name = s.cat AND c.parent_id IS NULL
LEFT JOIN ticket_categories sc ON sc.parent_id = c.id AND sc.name = s.sub
LEFT JOIN support_teams t ON t.name = s.team;

INSERT INTO system_settings (key, value) VALUES
  ('priority_matrix', '{"individual":{"low":"P4","medium":"P3","high":"P2"},"team":{"low":"P3","medium":"P2","high":"P1"},"organization":{"low":"P2","medium":"P1","high":"P1"}}'),
  ('workflow', '{"autoCloseDays":5,"reopenWindowDays":7,"approvalDueHours":24,"approvalReminderHours":24,"slaWarningPercent":80,"feedbackEditDays":7}'),
  ('attachments', '{"maxFileBytes":10485760,"maxFilesPerSubmission":5,"allowedExtensions":["png","jpg","jpeg","gif","webp","pdf","txt","log","csv","docx","xlsx","pptx"]}'),
  ('display', '{"defaultTimezone":"Asia/Kolkata"}'),
  ('retention', '{"enabled":false,"closedTicketRetentionDays":null,"notificationRetentionDays":180,"auditRetentionNote":"Audit logs are never deleted automatically."}');

INSERT INTO notification_templates (code, subject, body) VALUES
  ('ticket_created', '[{{ticketNumber}}] Ticket received: {{subject}}', 'Your ticket {{ticketNumber}} has been received. We will keep you informed of progress.'),
  ('ticket_created_team', '[{{ticketNumber}}] New ticket in your queue', 'A new ticket {{ticketNumber}} ({{priority}}) is waiting in the {{teamName}} queue.'),
  ('ticket_assigned', '[{{ticketNumber}}] Ticket assigned to you', 'Ticket {{ticketNumber}} ({{priority}}) has been assigned to you.'),
  ('ticket_unassigned', '[{{ticketNumber}}] Ticket reassigned', 'Ticket {{ticketNumber}} has been reassigned and is no longer assigned to you.'),
  ('ticket_comment', '[{{ticketNumber}}] New comment', '{{actorName}} added a comment to ticket {{ticketNumber}}.'),
  ('approval_requested', '[{{ticketNumber}}] Approval requested', 'Ticket {{ticketNumber}} requires your approval.'),
  ('approval_overdue', '[{{ticketNumber}}] Approval overdue', 'Ticket {{ticketNumber}} is still waiting for your approval.'),
  ('approval_decided', '[{{ticketNumber}}] Approval {{decision}}', 'The approval for ticket {{ticketNumber}} was {{decision}}.'),
  ('awaiting_employee', '[{{ticketNumber}}] Your input is needed', 'The support team needs more information on ticket {{ticketNumber}}.'),
  ('sla_warning', '[{{ticketNumber}}] SLA approaching breach', 'The {{slaKind}} target for ticket {{ticketNumber}} is approaching breach.'),
  ('sla_breached', '[{{ticketNumber}}] SLA breached', 'The {{slaKind}} target for ticket {{ticketNumber}} has been breached.'),
  ('ticket_resolved', '[{{ticketNumber}}] Ticket resolved', 'Ticket {{ticketNumber}} has been resolved. Accept the resolution or reopen the ticket if the issue persists.'),
  ('ticket_reopened', '[{{ticketNumber}}] Ticket reopened', 'Ticket {{ticketNumber}} has been reopened.'),
  ('ticket_closed', '[{{ticketNumber}}] Ticket closed', 'Ticket {{ticketNumber}} has been closed.');
