-- 7.7 Search, notifications and API, phase 0: the schema (SN-1 to SN-14). Plan: docs/spec/7.7-build-plan.md section 3.
-- Additive and idempotent. Every new column on an existing table is nullable or has a default that reproduces today's behaviour.
-- Fixed lists are text + CHECK (7.3 to 7.6 precedent). workspace_id is on every new table; deleting an organisation cascades.
-- Apply to the dev DB:  psql postgres://localhost:5432/pbs -f docs/migrations/7.7-platform.sql
-- Live DB: Aman applies it after review, after the 7.5 and 7.6 migrations:  docker exec -i pbs-db-1 psql -U pbs -d pbs < docs/migrations/7.7-platform.sql
-- Rollback: drop the new tables, the new notifications columns and indexes, the notify_changed trigger and function.

create extension if not exists pg_trgm;

-- SN-1, 2, 4 search: a derived copy, rebuildable. Hidden-property text lives apart (body_hidden_text, tsv_hidden): owners and admins only.
create table if not exists search_documents (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  entity_type text not null check (entity_type in ('page', 'row', 'file')),
  entity_id uuid not null,
  page_id uuid,
  teamspace_id uuid,
  table_id uuid,
  title text not null default '',
  title_norm text not null default '',
  body_text text not null default '',
  body_hidden_text text not null default '',
  sections jsonb not null default '[]'::jsonb,
  tsv tsvector,
  tsv_hidden tsvector,
  source_updated_at timestamptz,
  source_version text,
  source_editor_id uuid,
  indexed_at timestamptz not null default now()
);
create unique index if not exists search_documents_entity on search_documents (entity_type, entity_id);
create index if not exists search_documents_ws_teamspace on search_documents (workspace_id, teamspace_id);
create index if not exists search_documents_tsv on search_documents using gin (tsv);
create index if not exists search_documents_tsv_hidden on search_documents using gin (tsv_hidden);
create index if not exists search_documents_title_trgm on search_documents using gin (title_norm gin_trgm_ops);

create table if not exists search_index_state (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null unique references workspaces(id) on delete cascade,
  status text not null default 'idle' check (status in ('idle', 'running', 'failed')),
  total integer not null default 0 check (total >= 0),
  done integer not null default 0 check (done >= 0),
  started_at timestamptz,
  finished_at timestamptz,
  error text
);

-- SN-5, 6, 7, 9, 14 notifications: new nullable columns. The primary key (user_id, source_id) stays and keeps de-duplicating.
-- No backfill: null category = derive from kind; null delivery_state = not evaluated yet (the evaluator only looks at rows newer than its cut-off).
alter table notifications add column if not exists updated_at timestamptz not null default now();
alter table notifications add column if not exists category text;
alter table notifications add column if not exists actor_label text;
alter table notifications add column if not exists params jsonb not null default '{}'::jsonb;
alter table notifications add column if not exists group_key text;
alter table notifications add column if not exists group_count integer not null default 1;
alter table notifications add column if not exists is_directed boolean not null default false;
alter table notifications add column if not exists review_state text;
alter table notifications add column if not exists delivery_state text;
alter table notifications add column if not exists push_state text;
alter table notifications add column if not exists push_after timestamptz;
alter table notifications add column if not exists email_state text;
alter table notifications add column if not exists email_due_at timestamptz;

do $$ begin
  alter table notifications add constraint notifications_category_check
    check (category is null or category in ('mention', 'assignment', 'review', 'comment', 'reminder', 'meeting', 'update', 'system'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table notifications add constraint notifications_review_state_check
    check (review_state is null or review_state in ('open', 'approved', 'changes_requested', 'cancelled'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table notifications add constraint notifications_delivery_state_check
    check (delivery_state is null or delivery_state in ('evaluated', 'skipped'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table notifications add constraint notifications_push_state_check
    check (push_state is null or push_state in ('none', 'pending', 'sent', 'skipped', 'failed'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table notifications add constraint notifications_email_state_check
    check (email_state is null or email_state in ('none', 'pending', 'sent', 'skipped', 'failed'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table notifications add constraint notifications_group_count_check check (group_count >= 1);
exception when duplicate_object then null; end $$;

create index if not exists notifications_unread_user on notifications (user_id) where read_at is null and archived_at is null;
create index if not exists notifications_group_open on notifications (group_key, user_id) where read_at is null;
create index if not exists notifications_push_due on notifications (push_after) where push_state = 'pending';
create index if not exists notifications_email_due on notifications (email_due_at) where email_state = 'pending';
create index if not exists notifications_unevaluated on notifications (created_at) where delivery_state is null;

-- SN-5 live unread stream: the payload is the person's id only, never content.
create or replace function notify_changed() returns trigger language plpgsql as $$
begin
  perform pg_notify('pbs_notify', new.user_id::text);
  return new;
end $$;
drop trigger if exists notify_changed on notifications;
create trigger notify_changed after insert or update of read_at, archived_at on notifications
  for each row execute function notify_changed();

-- SN-6, 7, 13 per-person alert choices.
create table if not exists notification_preferences (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references users(id) on delete cascade,
  categories jsonb not null default '{}'::jsonb check (jsonb_typeof(categories) = 'object'),
  email_delay_minutes integer not null default 30 check (email_delay_minutes between 0 and 1440),
  digest_enabled boolean not null default false,
  digest_hour smallint not null default 8 check (digest_hour between 0 and 23),
  digest_weekdays_only boolean not null default false,
  push_hide_titles boolean not null default false,
  last_digest_at timestamptz,
  digest_unsub_epoch integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  endpoint text not null unique check (endpoint ~ '^https://' and char_length(endpoint) <= 2048),
  p256dh text not null,
  auth_sealed text not null, -- sealed with secret-box; never the plain auth secret
  device_label text,
  user_agent text,
  last_success_at timestamptz,
  last_error_at timestamptz,
  failure_count integer not null default 0 check (failure_count >= 0),
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists push_subscriptions_user on push_subscriptions (user_id) where revoked_at is null;

-- SN-8 following.
create table if not exists follows (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  page_id uuid not null references pages(id) on delete cascade,
  mode text not null default 'following' check (mode in ('following', 'not_following', 'muted')),
  reason text not null default 'manual' check (reason in ('manual', 'creator', 'commenter', 'assigned')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists follows_user_page on follows (user_id, page_id);
create index if not exists follows_page on follows (page_id) where mode = 'following';

-- SN-8, 14 assignment detection: the last seen people of each person property of each row. Baselined silently on first sight.
create table if not exists row_person_state (
  page_id uuid not null references pages(id) on delete cascade,
  prop_id uuid not null,
  user_ids uuid[] not null default '{}',
  updated_at timestamptz not null default now(),
  primary key (page_id, prop_id)
);

-- SN-7, 10, 12 organisation switches (the PRD's integration_settings; renamed, src/server/integrations.ts holds the AI and Google keys).
create table if not exists platform_settings (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null unique references workspaces(id) on delete cascade,
  api_enabled boolean not null default true,
  mcp_enabled boolean not null default false,
  mcp_allow_write boolean not null default true,
  default_token_expiry_days integer not null default 90 check (default_token_expiry_days between 1 and 365),
  default_email_delay_minutes integer not null default 30 check (default_email_delay_minutes between 0 and 1440),
  email_enabled boolean not null default true,
  max_upload_mb integer not null default 25 check (max_upload_mb between 1 and 1024),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- SN-11 API tokens. No column holds a secret: token_hash is SHA-256 of the whole secret.
create table if not exists api_tokens (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  description text check (description is null or char_length(description) <= 500),
  token_prefix text not null check (token_prefix ~ '^[A-Za-z0-9_-]{4,32}$'),
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  mode text not null default 'read' check (mode in ('read', 'write')),
  status text not null default 'active' check (status in ('active', 'paused', 'revoked')),
  created_by uuid references users(id) on delete set null,
  owner_id uuid not null references users(id),
  expires_at timestamptz,
  rate_limit_per_min integer not null default 120 check (rate_limit_per_min between 10 and 600),
  last_used_at timestamptz,
  last_used_ip text,
  use_count bigint not null default 0 check (use_count >= 0),
  pause_reason text,
  revoked_at timestamptz,
  revoked_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists api_tokens_ws_name_live on api_tokens (workspace_id, lower(name)) where status <> 'revoked';
create index if not exists api_tokens_owner on api_tokens (owner_id);

-- A token with no scope row reaches nothing.
create table if not exists api_token_scopes (
  id uuid primary key default gen_random_uuid(),
  token_id uuid not null references api_tokens(id) on delete cascade,
  scope_type text not null check (scope_type in ('table', 'teamspace')),
  table_id uuid references pages(id) on delete cascade,
  teamspace_id uuid references teamspaces(id) on delete cascade,
  created_at timestamptz not null default now(),
  check ((scope_type = 'table' and table_id is not null and teamspace_id is null)
      or (scope_type = 'teamspace' and teamspace_id is not null and table_id is null))
);
create unique index if not exists api_token_scopes_table on api_token_scopes (token_id, table_id) where table_id is not null;
create unique index if not exists api_token_scopes_teamspace on api_token_scopes (token_id, teamspace_id) where teamspace_id is not null;

-- SN-12 public MCP clients (no client secret exists).
create table if not exists mcp_oauth_clients (
  id uuid primary key default gen_random_uuid(),
  client_id text not null unique,
  client_name text not null default '' check (char_length(client_name) <= 200),
  redirect_uris text[] not null default '{}' check (cardinality(redirect_uris) between 1 and 10),
  scope text not null default 'read',
  registered_ip text,
  last_used_at timestamptz,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- SN-12 grants. Every secret column is a SHA-256 hash.
create table if not exists mcp_grants (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  client_id text not null references mcp_oauth_clients(client_id),
  scopes text[] not null default '{read}'
    check (scopes @> array['read']::text[] and scopes <@ array['read', 'write']::text[]),
  resource text,
  status text not null default 'pending' check (status in ('pending', 'active', 'revoked')),
  code_hash text,
  code_challenge text,
  redirect_uri text,
  code_expires_at timestamptz,
  access_hash text,
  access_expires_at timestamptz,
  refresh_hash text,
  refresh_expires_at timestamptz,
  prev_refresh_hash text,
  label text,
  last_used_at timestamptz,
  use_count bigint not null default 0 check (use_count >= 0),
  revoked_at timestamptz,
  revoked_by uuid references users(id) on delete set null,
  revoke_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists mcp_grants_code_hash on mcp_grants (code_hash) where code_hash is not null;
create unique index if not exists mcp_grants_access_hash on mcp_grants (access_hash) where access_hash is not null;
create unique index if not exists mcp_grants_refresh_hash on mcp_grants (refresh_hash) where refresh_hash is not null;
create unique index if not exists mcp_grants_prev_refresh_hash on mcp_grants (prev_refresh_hash) where prev_refresh_hash is not null;
create index if not exists mcp_grants_user on mcp_grants (user_id);

-- SN-12 the pending authorisation a consent page confirms: single use, bound to the signed-in person.
create table if not exists oauth_consents (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  client_id text not null references mcp_oauth_clients(client_id),
  redirect_uri text not null,
  code_challenge text not null,
  state text,
  resource text,
  expires_at timestamptz not null default now() + interval '10 minutes',
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists oauth_consents_expires on oauth_consents (expires_at);

-- SN-10, 11, 12 call log: no bodies, no arguments, no cell values, no headers. A 90-day purge loop trims it.
create table if not exists api_call_log (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  source text not null check (source in ('api', 'mcp')),
  token_id uuid references api_tokens(id) on delete set null,
  grant_id uuid references mcp_grants(id) on delete set null,
  user_id uuid references users(id) on delete set null,
  operation text,
  method text,
  path text,
  status_code integer,
  error_code text,
  is_write boolean not null default false,
  target_type text,
  target_ids uuid[] not null default '{}' check (cardinality(target_ids) <= 50),
  request_bytes integer,
  response_bytes integer,
  duration_ms integer,
  ip text,
  idempotency_key text,
  result_ref jsonb,
  created_at timestamptz not null default now()
);
create unique index if not exists api_call_log_idem on api_call_log (token_id, idempotency_key) where idempotency_key is not null;
create index if not exists api_call_log_ws_created on api_call_log (workspace_id, created_at);

-- SN-10 replay answers, kept 24 hours; fingerprint is SHA-256 of method, path and body.
create table if not exists api_idempotency (
  token_id uuid not null references api_tokens(id) on delete cascade,
  key text not null check (char_length(key) between 1 and 200),
  fingerprint text not null,
  status text not null default 'running' check (status in ('running', 'done')),
  response_status integer,
  response_body jsonb,
  created_at timestamptz not null default now(),
  primary key (token_id, key)
);

-- CHECK constraints again, after the tables exist. When drizzle-kit push created the tables first (CI, fresh installs),
-- the CREATE TABLE above is skipped and its inline checks never ran; these guarded blocks add them. Names match Postgres's auto-names.
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'api_call_log_source_check' and conrelid = 'api_call_log'::regclass) then
    alter table api_call_log add constraint api_call_log_source_check CHECK ((source = ANY (ARRAY['api'::text, 'mcp'::text])));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'api_call_log_target_ids_check' and conrelid = 'api_call_log'::regclass) then
    alter table api_call_log add constraint api_call_log_target_ids_check CHECK ((cardinality(target_ids) <= 50));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'api_idempotency_key_check' and conrelid = 'api_idempotency'::regclass) then
    alter table api_idempotency add constraint api_idempotency_key_check CHECK (((char_length(key) >= 1) AND (char_length(key) <= 200)));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'api_idempotency_status_check' and conrelid = 'api_idempotency'::regclass) then
    alter table api_idempotency add constraint api_idempotency_status_check CHECK ((status = ANY (ARRAY['running'::text, 'done'::text])));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'api_token_scopes_check' and conrelid = 'api_token_scopes'::regclass) then
    alter table api_token_scopes add constraint api_token_scopes_check CHECK ((((scope_type = 'table'::text) AND (table_id IS NOT NULL) AND (teamspace_id IS NULL)) OR ((scope_type = 'teamspace'::text) AND (teamspace_id IS NOT NULL) AND (table_id IS NULL))));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'api_token_scopes_scope_type_check' and conrelid = 'api_token_scopes'::regclass) then
    alter table api_token_scopes add constraint api_token_scopes_scope_type_check CHECK ((scope_type = ANY (ARRAY['table'::text, 'teamspace'::text])));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'api_tokens_description_check' and conrelid = 'api_tokens'::regclass) then
    alter table api_tokens add constraint api_tokens_description_check CHECK (((description IS NULL) OR (char_length(description) <= 500)));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'api_tokens_mode_check' and conrelid = 'api_tokens'::regclass) then
    alter table api_tokens add constraint api_tokens_mode_check CHECK ((mode = ANY (ARRAY['read'::text, 'write'::text])));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'api_tokens_name_check' and conrelid = 'api_tokens'::regclass) then
    alter table api_tokens add constraint api_tokens_name_check CHECK (((char_length(name) >= 1) AND (char_length(name) <= 80)));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'api_tokens_rate_limit_per_min_check' and conrelid = 'api_tokens'::regclass) then
    alter table api_tokens add constraint api_tokens_rate_limit_per_min_check CHECK (((rate_limit_per_min >= 10) AND (rate_limit_per_min <= 600)));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'api_tokens_status_check' and conrelid = 'api_tokens'::regclass) then
    alter table api_tokens add constraint api_tokens_status_check CHECK ((status = ANY (ARRAY['active'::text, 'paused'::text, 'revoked'::text])));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'api_tokens_token_hash_check' and conrelid = 'api_tokens'::regclass) then
    alter table api_tokens add constraint api_tokens_token_hash_check CHECK ((token_hash ~ '^[0-9a-f]{64}$'::text));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'api_tokens_token_prefix_check' and conrelid = 'api_tokens'::regclass) then
    alter table api_tokens add constraint api_tokens_token_prefix_check CHECK ((token_prefix ~ '^[A-Za-z0-9_-]{4,32}$'::text));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'api_tokens_use_count_check' and conrelid = 'api_tokens'::regclass) then
    alter table api_tokens add constraint api_tokens_use_count_check CHECK ((use_count >= 0));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'follows_mode_check' and conrelid = 'follows'::regclass) then
    alter table follows add constraint follows_mode_check CHECK ((mode = ANY (ARRAY['following'::text, 'not_following'::text, 'muted'::text])));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'follows_reason_check' and conrelid = 'follows'::regclass) then
    alter table follows add constraint follows_reason_check CHECK ((reason = ANY (ARRAY['manual'::text, 'creator'::text, 'commenter'::text, 'assigned'::text])));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'mcp_grants_scopes_check' and conrelid = 'mcp_grants'::regclass) then
    alter table mcp_grants add constraint mcp_grants_scopes_check CHECK (((scopes @> ARRAY['read'::text]) AND (scopes <@ ARRAY['read'::text, 'write'::text])));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'mcp_grants_status_check' and conrelid = 'mcp_grants'::regclass) then
    alter table mcp_grants add constraint mcp_grants_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'active'::text, 'revoked'::text])));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'mcp_grants_use_count_check' and conrelid = 'mcp_grants'::regclass) then
    alter table mcp_grants add constraint mcp_grants_use_count_check CHECK ((use_count >= 0));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'mcp_oauth_clients_client_name_check' and conrelid = 'mcp_oauth_clients'::regclass) then
    alter table mcp_oauth_clients add constraint mcp_oauth_clients_client_name_check CHECK ((char_length(client_name) <= 200));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'mcp_oauth_clients_redirect_uris_check' and conrelid = 'mcp_oauth_clients'::regclass) then
    alter table mcp_oauth_clients add constraint mcp_oauth_clients_redirect_uris_check CHECK (((cardinality(redirect_uris) >= 1) AND (cardinality(redirect_uris) <= 10)));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'notification_preferences_categories_check' and conrelid = 'notification_preferences'::regclass) then
    alter table notification_preferences add constraint notification_preferences_categories_check CHECK ((jsonb_typeof(categories) = 'object'::text));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'notification_preferences_digest_hour_check' and conrelid = 'notification_preferences'::regclass) then
    alter table notification_preferences add constraint notification_preferences_digest_hour_check CHECK (((digest_hour >= 0) AND (digest_hour <= 23)));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'notification_preferences_email_delay_minutes_check' and conrelid = 'notification_preferences'::regclass) then
    alter table notification_preferences add constraint notification_preferences_email_delay_minutes_check CHECK (((email_delay_minutes >= 0) AND (email_delay_minutes <= 1440)));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'platform_settings_default_email_delay_minutes_check' and conrelid = 'platform_settings'::regclass) then
    alter table platform_settings add constraint platform_settings_default_email_delay_minutes_check CHECK (((default_email_delay_minutes >= 0) AND (default_email_delay_minutes <= 1440)));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'platform_settings_default_token_expiry_days_check' and conrelid = 'platform_settings'::regclass) then
    alter table platform_settings add constraint platform_settings_default_token_expiry_days_check CHECK (((default_token_expiry_days >= 1) AND (default_token_expiry_days <= 365)));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'platform_settings_max_upload_mb_check' and conrelid = 'platform_settings'::regclass) then
    alter table platform_settings add constraint platform_settings_max_upload_mb_check CHECK (((max_upload_mb >= 1) AND (max_upload_mb <= 1024)));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'push_subscriptions_endpoint_check' and conrelid = 'push_subscriptions'::regclass) then
    alter table push_subscriptions add constraint push_subscriptions_endpoint_check CHECK (((endpoint ~ '^https://'::text) AND (char_length(endpoint) <= 2048)));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'push_subscriptions_failure_count_check' and conrelid = 'push_subscriptions'::regclass) then
    alter table push_subscriptions add constraint push_subscriptions_failure_count_check CHECK ((failure_count >= 0));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'search_documents_entity_type_check' and conrelid = 'search_documents'::regclass) then
    alter table search_documents add constraint search_documents_entity_type_check CHECK ((entity_type = ANY (ARRAY['page'::text, 'row'::text, 'file'::text])));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'search_index_state_done_check' and conrelid = 'search_index_state'::regclass) then
    alter table search_index_state add constraint search_index_state_done_check CHECK ((done >= 0));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'search_index_state_status_check' and conrelid = 'search_index_state'::regclass) then
    alter table search_index_state add constraint search_index_state_status_check CHECK ((status = ANY (ARRAY['idle'::text, 'running'::text, 'failed'::text])));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'search_index_state_total_check' and conrelid = 'search_index_state'::regclass) then
    alter table search_index_state add constraint search_index_state_total_check CHECK ((total >= 0));
  end if;
end $$;
