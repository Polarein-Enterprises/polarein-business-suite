-- 7.8 General platform, phase 0: the schema (GP-1 to GP-14). Plan: docs/spec/7.8-build-plan.md section 3.
-- Additive and idempotent. Every new column on an existing table is nullable. Fixed lists are text + CHECK.
-- Apply to the dev DB:  psql postgres://localhost:5432/pbs -v ON_ERROR_STOP=1 -f docs/migrations/7.8-general.sql
-- Live DB: only after review and Aman's yes, after a backup:  docker exec -i pbs-db-1 psql -U pbs -d pbs -v ON_ERROR_STOP=1 < docs/migrations/7.8-general.sql
-- Rollback: drop the new tables and workspaces.purge_after.
-- CHECK and foreign-key constraints are added only in the guarded blocks at the end, so they land whether this file
-- or drizzle-kit push (CI, fresh installs) created the tables.

-- GP-3 where the first-run wizard stands: one row per installation.
create table if not exists setup_state (
  id uuid primary key default gen_random_uuid(),
  singleton boolean not null default true,
  status text not null default 'not_started',
  current_step text not null default 'firm',
  draft jsonb not null default '{}'::jsonb,
  setup_token_hash text,
  token_failures smallint not null default 0,
  locked_until timestamptz,
  workspace_id uuid,
  first_admin_id uuid,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists setup_state_singleton on setup_state (singleton);
create unique index if not exists setup_state_workspace on setup_state (workspace_id);

-- GP-6, 7 one row per invitation. The person's users row is made at once (today's behaviour) and linked here.
create table if not exists invitations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  email text not null,
  name text,
  role workspace_role not null default 'member',
  status text not null default 'pending',
  user_id uuid,
  token_hash text not null,
  message text,
  invited_by uuid,
  expires_at timestamptz not null,
  last_sent_at timestamptz,
  send_count smallint not null default 0,
  email_status text not null default 'not_sent',
  accepted_at timestamptz,
  revoked_at timestamptz,
  revoked_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists invitations_token_hash on invitations (token_hash);
create unique index if not exists invitations_pending_email on invitations (workspace_id, email) where status = 'pending';
create index if not exists invitations_ws_status on invitations (workspace_id, status, created_at desc nulls last);

create table if not exists invitation_teamspaces (
  id uuid primary key default gen_random_uuid(),
  invitation_id uuid not null,
  teamspace_id uuid not null,
  role text not null default 'member',
  created_at timestamptz not null default now()
);
create unique index if not exists invitation_teamspaces_pair on invitation_teamspaces (invitation_id, teamspace_id);

-- GP-8 the welcome flow. No row = completed, so people who exist today never see it.
create table if not exists onboarding_state (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  welcome_status text not null default 'pending',
  current_step text not null default 'profile',
  completed_steps text[] not null default '{}',
  dismissed_tips text[] not null default '{}',
  first_signed_in_at timestamptz,
  welcome_finished_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists onboarding_state_user on onboarding_state (user_id);

-- GP-4 full workspace exports. file_name is a random name, never a path; only the token's hash is stored.
create table if not exists workspace_exports (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  requested_by uuid,
  status text not null default 'queued',
  file_name text,
  bytes bigint,
  token_hash text,
  expires_at timestamptz,
  downloaded_at timestamptz,
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists workspace_exports_token_hash on workspace_exports (token_hash);
create unique index if not exists workspace_exports_one_active on workspace_exports (workspace_id) where status in ('queued', 'running');

-- GP-4 set only by a delete made after 7.8 ships; null is never purged.
alter table workspaces add column if not exists purge_after timestamptz;

-- GP-2, 3 background processes report here ("worker": the collab process, every minute).
create table if not exists service_heartbeats (
  name text primary key,
  at timestamptz not null default now()
);

-- GP-2 which migration files have run. Filled by scripts/migrate.ts only.
create table if not exists schema_migrations (
  name text primary key,
  applied_at timestamptz not null default now()
);

do $$
declare r record;
begin
  for r in select * from (values
    ('setup_state', 'setup_state_singleton_check', 'singleton = true'),
    ('setup_state', 'setup_state_status_check', $c$status in ('not_started','in_progress','workspace_created','complete')$c$),
    ('invitations', 'invitations_email_check', 'email = lower(email)'),
    ('invitations', 'invitations_name_check', 'char_length(name) <= 80'),
    ('invitations', 'invitations_status_check', $c$status in ('pending','accepted','revoked','expired')$c$),
    ('invitations', 'invitations_message_check', 'char_length(message) <= 500'),
    ('invitations', 'invitations_send_count_check', 'send_count between 0 and 5'),
    ('invitations', 'invitations_email_status_check', $c$email_status in ('not_sent','sent','failed','disabled')$c$),
    ('invitation_teamspaces', 'invitation_teamspaces_role_check', $c$role in ('owner','member')$c$),
    ('onboarding_state', 'onboarding_state_welcome_status_check', $c$welcome_status in ('pending','in_progress','completed','skipped')$c$),
    ('onboarding_state', 'onboarding_state_dismissed_tips_check', 'cardinality(dismissed_tips) <= 100'),
    ('workspace_exports', 'workspace_exports_status_check', $c$status in ('queued','running','ready','downloaded','expired','failed')$c$),
    ('workspace_exports', 'workspace_exports_file_name_check', $c$file_name !~ '[/\\]'$c$)
  ) as v(tbl, name, expr)
  loop
    if not exists (select 1 from pg_constraint where conname = r.name and conrelid = r.tbl::regclass) then
      execute format('alter table %I add constraint %I check (%s)', r.tbl, r.name, r.expr);
    end if;
  end loop;

  -- Foreign keys, named as drizzle-kit names them; skipped when the column already has one.
  for r in select * from (values
    ('setup_state', 'workspace_id', 'workspaces', 'set null'),
    ('setup_state', 'first_admin_id', 'users', 'set null'),
    ('invitations', 'workspace_id', 'workspaces', 'cascade'),
    ('invitations', 'user_id', 'users', 'set null'),
    ('invitations', 'invited_by', 'users', 'set null'),
    ('invitations', 'revoked_by', 'users', 'set null'),
    ('invitation_teamspaces', 'invitation_id', 'invitations', 'cascade'),
    ('invitation_teamspaces', 'teamspace_id', 'teamspaces', 'cascade'),
    ('onboarding_state', 'user_id', 'users', 'cascade'),
    ('workspace_exports', 'workspace_id', 'workspaces', 'cascade'),
    ('workspace_exports', 'requested_by', 'users', 'set null')
  ) as v(tbl, col, ref, on_delete)
  loop
    if not exists (select 1 from pg_constraint k join pg_attribute a on a.attrelid = k.conrelid and a.attnum = k.conkey[1]
                   where k.conrelid = r.tbl::regclass and k.contype = 'f' and a.attname = r.col) then
      execute format('alter table %I add constraint %I foreign key (%I) references %I (id) on delete %s',
        r.tbl, r.tbl || '_' || r.col || '_' || r.ref || '_id_fk', r.col, r.ref, r.on_delete);
    end if;
  end loop;
end $$;

-- A database that already holds a workspace is set up: the wizard is closed for it.
insert into setup_state (status, current_step, completed_at)
  select 'complete', 'finish', now() where exists (select 1 from workspaces)
  on conflict (singleton) do nothing;
