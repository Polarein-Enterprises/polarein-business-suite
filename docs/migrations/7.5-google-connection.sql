-- 7.5 Google Workspace, phase 1: what the Connected apps page and the connection health need beside the tokens.
-- Additive and idempotent. The PRD's google_connections / google_tokens are user_connections (see docs/spec/7.5-build-plan.md section 2).
-- Apply to the dev DB:  psql postgres://localhost:5432/pbs -f docs/migrations/7.5-google-connection.sql
alter table user_connections add column if not exists google_sub text;
alter table user_connections add column if not exists recent_folders jsonb not null default '[]'::jsonb;
alter table user_connections add column if not exists last_used_at timestamptz;
alter table user_connections add column if not exists last_error_code text;
alter table user_connections add column if not exists last_error_at timestamptz;
alter table user_connections add column if not exists reconnect_notified_at timestamptz;
alter table user_connections add column if not exists revoked_at timestamptz;
create unique index if not exists user_connections_google_sub on user_connections (workspace_id, google_sub) where google_sub is not null;
