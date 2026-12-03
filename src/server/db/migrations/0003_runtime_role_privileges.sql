-- Least-privilege runtime role. When the deployment created role "absolute_desk_app" (see dist/db-init),
-- the application connects with it at runtime while migrations run as the owning role.
-- Without that role (for example in tests), this migration does nothing.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'absolute_desk_app') THEN
    EXECUTE 'GRANT USAGE ON SCHEMA public TO absolute_desk_app';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO absolute_desk_app';
    EXECUTE 'GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO absolute_desk_app';
    EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO absolute_desk_app';
    EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO absolute_desk_app';
    -- Audit trail: append and read only. Migration history: read only.
    EXECUTE 'REVOKE UPDATE, DELETE, TRUNCATE ON audit_logs FROM absolute_desk_app';
    EXECUTE 'REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON schema_migrations FROM absolute_desk_app';
  END IF;
END
$$;
