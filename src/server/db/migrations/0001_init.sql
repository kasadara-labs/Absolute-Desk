-- Absolute Desk initial schema. All timestamps are timestamptz (UTC storage).

CREATE TABLE roles (
  code text PRIMARY KEY CHECK (code IN ('employee', 'manager', 'agent', 'admin')),
  name text NOT NULL
);

CREATE TABLE departments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE CHECK (length(name) BETWEEN 1 AND 200),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE locations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE CHECK (length(name) BETWEEN 1 AND 200),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id text NOT NULL,
  object_id text NOT NULL,
  employee_id text,
  display_name text NOT NULL,
  email text,
  department_id uuid REFERENCES departments(id),
  designation text,
  manager_id uuid REFERENCES users(id),
  manager_source text NOT NULL DEFAULT 'manual' CHECK (manager_source IN ('manual', 'directory')),
  location_id uuid REFERENCES locations(id),
  is_active boolean NOT NULL DEFAULT true,
  timezone text,
  theme_preference text NOT NULL DEFAULT 'system' CHECK (theme_preference IN ('system', 'light', 'dark')),
  last_login_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, object_id),
  CHECK (manager_id IS NULL OR manager_id <> id)
);
CREATE INDEX users_manager_idx ON users (manager_id);
CREATE INDEX users_name_idx ON users (lower(display_name));
CREATE INDEX users_email_idx ON users (lower(email));

CREATE TABLE user_roles (
  user_id uuid NOT NULL REFERENCES users(id),
  role_code text NOT NULL REFERENCES roles(code),
  granted_by uuid REFERENCES users(id),
  granted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, role_code)
);

CREATE TABLE sessions (
  id_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id),
  csrf_token text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  ip text,
  user_agent text
);
CREATE INDEX sessions_user_idx ON sessions (user_id);
CREATE INDEX sessions_expiry_idx ON sessions (expires_at);

CREATE TABLE login_transactions (
  state text PRIMARY KEY,
  nonce text NOT NULL,
  code_verifier text NOT NULL,
  return_to text NOT NULL DEFAULT '/',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE support_teams (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE CHECK (length(name) BETWEEN 1 AND 120),
  description text NOT NULL DEFAULT '',
  is_default boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT (is_default AND NOT is_active))
);
CREATE UNIQUE INDEX support_teams_one_default ON support_teams (is_default) WHERE is_default;

CREATE TABLE support_team_members (
  team_id uuid NOT NULL REFERENCES support_teams(id),
  user_id uuid NOT NULL REFERENCES users(id),
  is_lead boolean NOT NULL DEFAULT false,
  added_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (team_id, user_id)
);
CREATE INDEX support_team_members_user_idx ON support_team_members (user_id);

CREATE TABLE ticket_types (
  code text PRIMARY KEY CHECK (code IN ('incident', 'service_request', 'access_request', 'asset_request')),
  name text NOT NULL
);

CREATE TABLE business_calendars (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE,
  timezone text NOT NULL,
  work_days smallint[] NOT NULL CHECK (cardinality(work_days) BETWEEN 1 AND 7),
  start_minute integer NOT NULL CHECK (start_minute BETWEEN 0 AND 1439),
  end_minute integer NOT NULL CHECK (end_minute BETWEEN 1 AND 1440),
  is_default boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (end_minute > start_minute)
);
CREATE UNIQUE INDEX business_calendars_one_default ON business_calendars (is_default) WHERE is_default;

CREATE TABLE holidays (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  calendar_id uuid NOT NULL REFERENCES business_calendars(id),
  holiday_date date NOT NULL,
  name text NOT NULL,
  UNIQUE (calendar_id, holiday_date)
);

CREATE TABLE sla_policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  priority text NOT NULL CHECK (priority IN ('P1', 'P2', 'P3', 'P4')),
  response_minutes integer NOT NULL CHECK (response_minutes > 0),
  resolution_minutes integer NOT NULL CHECK (resolution_minutes > 0),
  calendar_id uuid NOT NULL REFERENCES business_calendars(id),
  pause_statuses text[] NOT NULL DEFAULT ARRAY['on_hold', 'awaiting_employee'],
  is_default boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  version integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX sla_policies_default_per_priority ON sla_policies (priority) WHERE is_default;

CREATE TABLE ticket_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  parent_id uuid REFERENCES ticket_categories(id),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  default_team_id uuid REFERENCES support_teams(id),
  requires_approval boolean NOT NULL DEFAULT false,
  approver_id uuid REFERENCES users(id),
  is_active boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 0,
  UNIQUE NULLS NOT DISTINCT (parent_id, name)
);

CREATE TABLE service_catalog (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE CHECK (length(name) BETWEEN 1 AND 160),
  description text NOT NULL DEFAULT '',
  ticket_type text NOT NULL REFERENCES ticket_types(code),
  category_id uuid NOT NULL REFERENCES ticket_categories(id),
  subcategory_id uuid REFERENCES ticket_categories(id),
  team_id uuid REFERENCES support_teams(id),
  default_impact text NOT NULL DEFAULT 'individual' CHECK (default_impact IN ('individual', 'team', 'organization')),
  default_urgency text NOT NULL DEFAULT 'medium' CHECK (default_urgency IN ('low', 'medium', 'high')),
  requires_approval boolean NOT NULL DEFAULT false,
  approver_id uuid REFERENCES users(id),
  sla_policy_id uuid REFERENCES sla_policies(id),
  is_active boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tag text NOT NULL UNIQUE CHECK (length(tag) BETWEEN 1 AND 64),
  asset_type text NOT NULL,
  manufacturer text NOT NULL DEFAULT '',
  model text NOT NULL DEFAULT '',
  serial_number text NOT NULL DEFAULT '',
  assigned_user_id uuid REFERENCES users(id),
  location_id uuid REFERENCES locations(id),
  status text NOT NULL DEFAULT 'in_use' CHECK (status IN ('in_use', 'in_stock', 'in_repair', 'retired', 'lost')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX assets_user_idx ON assets (assigned_user_id);

CREATE TABLE ticket_sequences (
  prefix text NOT NULL,
  year integer NOT NULL,
  last_value integer NOT NULL,
  PRIMARY KEY (prefix, year)
);

CREATE TABLE tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number text NOT NULL UNIQUE,
  ticket_type text NOT NULL REFERENCES ticket_types(code),
  subject text NOT NULL CHECK (length(subject) BETWEEN 3 AND 200),
  description text NOT NULL CHECK (length(description) BETWEEN 1 AND 20000),
  category_id uuid NOT NULL REFERENCES ticket_categories(id),
  subcategory_id uuid REFERENCES ticket_categories(id),
  service_id uuid REFERENCES service_catalog(id),
  requester_id uuid NOT NULL REFERENCES users(id),
  beneficiary_id uuid NOT NULL REFERENCES users(id),
  created_by uuid NOT NULL REFERENCES users(id),
  department_id uuid REFERENCES departments(id),
  department_name text,
  impact text NOT NULL CHECK (impact IN ('individual', 'team', 'organization')),
  urgency text NOT NULL CHECK (urgency IN ('low', 'medium', 'high')),
  priority text NOT NULL CHECK (priority IN ('P1', 'P2', 'P3', 'P4')),
  priority_overridden boolean NOT NULL DEFAULT false,
  team_id uuid REFERENCES support_teams(id),
  assignee_id uuid REFERENCES users(id),
  status text NOT NULL CHECK (status IN ('pending_approval', 'open', 'assigned', 'in_progress', 'on_hold', 'awaiting_employee', 'resolved', 'closed', 'reopened', 'rejected', 'cancelled')),
  approval_state text NOT NULL DEFAULT 'not_required' CHECK (approval_state IN ('not_required', 'pending', 'approved', 'rejected')),
  is_sensitive boolean NOT NULL DEFAULT false,
  asset_id uuid REFERENCES assets(id),
  tags text[] NOT NULL DEFAULT '{}',
  resolution_summary text,
  first_response_at timestamptz,
  resolved_at timestamptz,
  closed_at timestamptz,
  cancelled_at timestamptz,
  reopen_count integer NOT NULL DEFAULT 0,
  parent_ticket_id uuid REFERENCES tickets(id),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  search tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('simple', coalesce(number, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(subject, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(description, '')), 'B')
  ) STORED,
  -- Invalid state combinations are rejected by the database as a last line of defense.
  CHECK (status <> 'pending_approval' OR approval_state = 'pending'),
  CHECK (status <> 'rejected' OR approval_state = 'rejected'),
  CHECK (approval_state NOT IN ('pending', 'rejected') OR status IN ('pending_approval', 'rejected', 'cancelled')),
  CHECK (status NOT IN ('assigned', 'in_progress') OR assignee_id IS NOT NULL),
  CHECK (status <> 'resolved' OR (resolution_summary IS NOT NULL AND resolved_at IS NOT NULL)),
  CHECK (status <> 'closed' OR closed_at IS NOT NULL)
);
CREATE INDEX tickets_requester_idx ON tickets (requester_id, created_at DESC);
CREATE INDEX tickets_beneficiary_idx ON tickets (beneficiary_id);
CREATE INDEX tickets_team_status_idx ON tickets (team_id, status);
CREATE INDEX tickets_assignee_status_idx ON tickets (assignee_id, status);
CREATE INDEX tickets_status_idx ON tickets (status, created_at DESC);
CREATE INDEX tickets_created_idx ON tickets (created_at DESC, id);
CREATE INDEX tickets_search_idx ON tickets USING gin (search);
CREATE INDEX tickets_tags_idx ON tickets USING gin (tags);
CREATE INDEX tickets_resolved_idx ON tickets (status, resolved_at) WHERE status = 'resolved';

CREATE TABLE ticket_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id uuid NOT NULL REFERENCES tickets(id),
  author_id uuid NOT NULL REFERENCES users(id),
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 20000),
  is_internal boolean NOT NULL DEFAULT false,
  mentions uuid[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ticket_comments_ticket_idx ON ticket_comments (ticket_id, created_at);

CREATE TABLE ticket_attachments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id uuid REFERENCES tickets(id),
  article_id uuid,
  comment_id uuid REFERENCES ticket_comments(id),
  is_internal boolean NOT NULL DEFAULT false,
  uploaded_by uuid NOT NULL REFERENCES users(id),
  storage_key text NOT NULL UNIQUE,
  file_name text NOT NULL,
  content_type text NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes >= 0),
  sha256 text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ticket_attachments_ticket_idx ON ticket_attachments (ticket_id);

CREATE TABLE ticket_history (
  id bigserial PRIMARY KEY,
  ticket_id uuid NOT NULL REFERENCES tickets(id),
  actor_id uuid REFERENCES users(id),
  event text NOT NULL,
  from_value jsonb,
  to_value jsonb,
  reason text,
  is_internal boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ticket_history_ticket_idx ON ticket_history (ticket_id, id);

CREATE TABLE ticket_approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id uuid NOT NULL REFERENCES tickets(id),
  cycle integer NOT NULL,
  approver_id uuid REFERENCES users(id),
  state text NOT NULL CHECK (state IN ('needs_approver', 'pending', 'approved', 'rejected', 'superseded', 'reassigned')),
  routing_reason text,
  decided_by uuid REFERENCES users(id),
  decided_at timestamptz,
  comment text,
  due_at timestamptz,
  last_reminded_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (state NOT IN ('approved', 'rejected') OR (decided_by IS NOT NULL AND decided_at IS NOT NULL)),
  CHECK (state <> 'rejected' OR (comment IS NOT NULL AND length(comment) > 0)),
  CHECK (state <> 'pending' OR approver_id IS NOT NULL)
);
CREATE UNIQUE INDEX ticket_approvals_one_open ON ticket_approvals (ticket_id) WHERE state IN ('pending', 'needs_approver');
CREATE INDEX ticket_approvals_approver_idx ON ticket_approvals (approver_id, state);

CREATE TABLE ticket_feedback (
  ticket_id uuid PRIMARY KEY REFERENCES tickets(id),
  author_id uuid NOT NULL REFERENCES users(id),
  rating smallint NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment text CHECK (comment IS NULL OR length(comment) <= 4000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE ticket_sla (
  ticket_id uuid PRIMARY KEY REFERENCES tickets(id),
  policy_id uuid REFERENCES sla_policies(id),
  policy_snapshot jsonb NOT NULL,
  calendar_snapshot jsonb NOT NULL,
  priority text NOT NULL,
  started_at timestamptz NOT NULL,
  response_target_minutes integer NOT NULL,
  response_due_at timestamptz NOT NULL,
  response_warn_at timestamptz NOT NULL,
  first_response_at timestamptz,
  response_warned_at timestamptz,
  response_breached_at timestamptz,
  resolution_target_minutes integer NOT NULL,
  resolution_consumed_minutes numeric(12, 3) NOT NULL DEFAULT 0,
  running_since timestamptz,
  resolution_due_at timestamptz,
  resolution_warn_at timestamptz,
  resolution_warned_at timestamptz,
  resolution_breached_at timestamptz,
  stopped_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ticket_sla_response_due_idx ON ticket_sla (response_due_at) WHERE first_response_at IS NULL AND response_breached_at IS NULL;
CREATE INDEX ticket_sla_resolution_due_idx ON ticket_sla (resolution_due_at) WHERE running_since IS NOT NULL AND resolution_breached_at IS NULL;

CREATE TABLE ticket_sla_segments (
  id bigserial PRIMARY KEY,
  ticket_id uuid NOT NULL REFERENCES tickets(id),
  kind text NOT NULL CHECK (kind IN ('paused', 'stopped')),
  reason text NOT NULL,
  started_at timestamptz NOT NULL,
  ended_at timestamptz
);
CREATE INDEX ticket_sla_segments_ticket_idx ON ticket_sla_segments (ticket_id, id);

CREATE TABLE knowledge_articles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL CHECK (length(title) BETWEEN 3 AND 200),
  body text NOT NULL CHECK (length(body) <= 100000),
  category_id uuid REFERENCES ticket_categories(id),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  author_id uuid NOT NULL REFERENCES users(id),
  updated_by uuid NOT NULL REFERENCES users(id),
  published_at timestamptz,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  search tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(body, '')), 'B')
  ) STORED
);
CREATE INDEX knowledge_articles_search_idx ON knowledge_articles USING gin (search);
ALTER TABLE ticket_attachments ADD CONSTRAINT ticket_attachments_article_fk FOREIGN KEY (article_id) REFERENCES knowledge_articles(id);

CREATE TABLE knowledge_article_revisions (
  id bigserial PRIMARY KEY,
  article_id uuid NOT NULL REFERENCES knowledge_articles(id),
  version integer NOT NULL,
  title text NOT NULL,
  body text NOT NULL,
  status text NOT NULL,
  edited_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (article_id, version)
);

CREATE TABLE notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  ticket_id uuid REFERENCES tickets(id),
  kind text NOT NULL,
  title text NOT NULL,
  body text NOT NULL DEFAULT '',
  link text,
  dedupe_key text NOT NULL,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, dedupe_key)
);
CREATE INDEX notifications_user_idx ON notifications (user_id, created_at DESC);
CREATE INDEX notifications_unread_idx ON notifications (user_id) WHERE read_at IS NULL;

CREATE TABLE notification_templates (
  code text PRIMARY KEY,
  subject text NOT NULL,
  body text NOT NULL,
  updated_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE notification_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  template_code text NOT NULL REFERENCES notification_templates(code),
  payload jsonb NOT NULL,
  dedupe_key text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'sent', 'failed', 'skipped')),
  attempts integer NOT NULL DEFAULT 0,
  last_error text,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  locked_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz
);
CREATE INDEX notification_outbox_due_idx ON notification_outbox (next_attempt_at) WHERE status IN ('pending', 'sending');

CREATE TABLE audit_logs (
  id bigserial PRIMARY KEY,
  event_id uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  actor_id uuid REFERENCES users(id),
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id text,
  before_data jsonb,
  after_data jsonb,
  client_ip text,
  correlation_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_logs_created_idx ON audit_logs (created_at DESC);
CREATE INDEX audit_logs_entity_idx ON audit_logs (entity_type, entity_id);
CREATE INDEX audit_logs_actor_idx ON audit_logs (actor_id);

-- Append-only audit trail: updates and deletes are rejected for every role, including the table owner.
CREATE FUNCTION audit_logs_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only';
END;
$$;
CREATE TRIGGER audit_logs_no_update BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION audit_logs_immutable();
CREATE TRIGGER audit_logs_no_truncate BEFORE TRUNCATE ON audit_logs
  FOR EACH STATEMENT EXECUTE FUNCTION audit_logs_immutable();

CREATE TABLE system_settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  updated_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE branding_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version integer NOT NULL UNIQUE,
  config jsonb NOT NULL,
  status text NOT NULL CHECK (status IN ('draft', 'published', 'archived')),
  source text NOT NULL DEFAULT 'admin' CHECK (source IN ('default', 'deployment', 'admin', 'import', 'rollback', 'reset')),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz
);
CREATE UNIQUE INDEX branding_one_published ON branding_versions (status) WHERE status = 'published';
CREATE UNIQUE INDEX branding_one_draft ON branding_versions (status) WHERE status = 'draft';

CREATE TABLE brand_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  storage_key text NOT NULL UNIQUE,
  content_type text NOT NULL,
  size_bytes integer NOT NULL,
  sha256 text NOT NULL,
  uploaded_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Seed reference data (idempotent by construction: migrations run once).
INSERT INTO roles (code, name) VALUES
  ('employee', 'Employee'), ('manager', 'Manager'), ('agent', 'Agent'), ('admin', 'Administrator');

INSERT INTO ticket_types (code, name) VALUES
  ('incident', 'Incident'), ('service_request', 'Service Request'),
  ('access_request', 'Access Request'), ('asset_request', 'Asset Request');
