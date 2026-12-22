-- 7.6 Access and clients, phase 0: the schema (AC-3, 4, 7, 10, 12, 17, 20, 23, 25). Plan: docs/spec/7.6-build-plan.md section 3.
-- Additive and idempotent. Every new column's default reproduces today's behaviour. Text + CHECK like 7.3 to 7.5.
-- Apply to the dev DB:  psql postgres://localhost:5432/pbs -f docs/migrations/7.6-access.sql
-- Rollback: drop the new tables, the new columns and the audit_log_append_only trigger and function.

-- AC-23 client companies; AC-6/10/23 a client is a guest with a company.
create table if not exists client_companies (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id),
  name text not null check (char_length(name) between 1 and 80),
  row_id uuid, -- a row of the firm's Clients table; no foreign key (a row may go)
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now()
);
create unique index if not exists client_companies_ws_name on client_companies (workspace_id, lower(name));
alter table users add column if not exists client_company_id uuid references client_companies(id) on delete set null;
create index if not exists users_client_company on users (client_company_id) where client_company_id is not null;

-- AC-20 custom roles (members only).
create table if not exists org_roles (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id),
  name text not null check (char_length(name) between 1 and 80),
  capabilities text[] not null default '{}'
    check (capabilities <@ array['invite','create_teamspaces','view_audit','export','manage_teams','manage_teamspace_settings']::text[]),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists org_roles_ws_name on org_roles (workspace_id, lower(name));
alter table users add column if not exists custom_role_id uuid references org_roles(id) on delete set null;
do $$ begin
  alter table users add constraint users_custom_role_member_only check (custom_role_id is null or role = 'member');
exception when duplicate_object then null; end $$;

-- AC-4 groups are teams; kind is fixed after creation (enforced in code).
alter table teams add column if not exists kind text not null default 'members';
do $$ begin
  alter table teams add constraint teams_kind_check check (kind in ('members','clients'));
exception when duplicate_object then null; end $$;

-- AC-3 default level for members of a teamspace; null = today.
alter table teamspaces add column if not exists member_level page_level;

-- AC-4, AC-7 client actions on a share; batch for include-subpages shares.
alter table page_shares add column if not exists client_actions text[] not null default '{}';
do $$ begin
  alter table page_shares add constraint page_shares_client_actions_check check (client_actions <@ array['comment','approve','forms']::text[]);
exception when duplicate_object then null; end $$;
alter table page_shares add column if not exists batch_id uuid;
create index if not exists page_shares_batch on page_shares (batch_id) where batch_id is not null;

-- AC-10 table views shared with one person or group, and the client scope of a shared view.
create table if not exists view_shares (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id),
  view_id uuid not null references database_views(id) on delete cascade,
  user_id uuid references users(id) on delete cascade,
  team_id uuid references teams(id) on delete cascade,
  created_by uuid not null references users(id),
  created_at timestamptz not null default now(),
  expires_at timestamptz,
  constraint view_shares_one_principal check ((user_id is not null)::int + (team_id is not null)::int = 1)
);
create unique index if not exists view_shares_user on view_shares (view_id, user_id);
create unique index if not exists view_shares_team on view_shares (view_id, team_id);
create index if not exists view_shares_ws on view_shares (workspace_id);
create index if not exists view_shares_user_id on view_shares (user_id) where user_id is not null;

create table if not exists client_view_scopes (
  id uuid primary key default gen_random_uuid(),
  view_share_id uuid not null unique references view_shares(id) on delete cascade,
  extra_filter jsonb not null default '{"op":"and","children":[]}'::jsonb,
  field_ids uuid[] not null check (cardinality(field_ids) >= 1),
  company_mode boolean not null default false,
  allow_row_peek boolean not null default false,
  allow_export boolean not null default false,
  allow_approve_prop uuid, -- a column of the table; no foreign key (a column may go)
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- AC-25 columns hidden from guests or members (owners and admins never hidden; enforced in code).
alter table database_props add column if not exists hidden_from text[] not null default '{}';
do $$ begin
  alter table database_props add constraint database_props_hidden_from_check check (hidden_from <@ array['guest','member']::text[]);
exception when duplicate_object then null; end $$;

-- AC-2 teamspace join requests.
create table if not exists teamspace_join_requests (
  id uuid primary key default gen_random_uuid(),
  teamspace_id uuid not null references teamspaces(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  message text not null default '' check (char_length(message) <= 500),
  status text not null default 'pending' check (status in ('pending','granted','dismissed')),
  handled_by uuid references users(id) on delete set null,
  handled_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index if not exists teamspace_join_requests_pending on teamspace_join_requests (teamspace_id, user_id) where status = 'pending';

-- AC-12 public link counters.
alter table share_links add column if not exists view_count integer not null default 0;
alter table share_links add column if not exists last_viewed_at timestamptz;

-- AC-17 audit log: new columns, then append-only.
alter table audit_log add column if not exists actor_label text;
alter table audit_log add column if not exists target_type text;
alter table audit_log add column if not exists target_id uuid;
alter table audit_log add column if not exists target_label text;

create or replace function audit_log_append_only() returns trigger language plpgsql as $$
begin
  -- A workspace purge sets pbs.purge = on inside its own transaction (scripts that delete whole organisations).
  if coalesce(current_setting('pbs.purge', true), '') = 'on' then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;
  if tg_op = 'DELETE' then
    raise exception 'audit_log is append-only' using errcode = '42501';
  end if;
  -- UPDATE: only the foreign-key "on delete set null" of actor_id or page_id is allowed; nothing else may change.
  if new.id is not distinct from old.id
     and new.workspace_id is not distinct from old.workspace_id
     and new.action is not distinct from old.action
     and new.detail is not distinct from old.detail
     and new.created_at is not distinct from old.created_at
     and new.actor_label is not distinct from old.actor_label
     and new.target_type is not distinct from old.target_type
     and new.target_id is not distinct from old.target_id
     and new.target_label is not distinct from old.target_label
     and (new.actor_id is not distinct from old.actor_id or new.actor_id is null)
     and (new.page_id is not distinct from old.page_id or new.page_id is null) then
    return new;
  end if;
  raise exception 'audit_log is append-only' using errcode = '42501';
end $$;
drop trigger if exists audit_log_append_only on audit_log;
create trigger audit_log_append_only before update or delete on audit_log for each row execute function audit_log_append_only();

-- CHECK constraints again, after the tables exist. When drizzle-kit push created the tables first (CI, fresh installs),
-- the CREATE TABLE above is skipped and its inline checks never ran (as 7.7-platform.sql). Names match Postgres's auto-names.
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'client_companies_name_check' and conrelid = 'client_companies'::regclass) then
    alter table client_companies add constraint client_companies_name_check check (char_length(name) between 1 and 80);
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'org_roles_name_check' and conrelid = 'org_roles'::regclass) then
    alter table org_roles add constraint org_roles_name_check check (char_length(name) between 1 and 80);
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'org_roles_capabilities_check' and conrelid = 'org_roles'::regclass) then
    alter table org_roles add constraint org_roles_capabilities_check check (capabilities <@ array['invite','create_teamspaces','view_audit','export','manage_teams','manage_teamspace_settings']::text[]);
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'view_shares_one_principal' and conrelid = 'view_shares'::regclass) then
    alter table view_shares add constraint view_shares_one_principal check ((user_id is not null)::int + (team_id is not null)::int = 1);
  end if;
end $$;
-- schema.ts names this one client_view_scopes_fields_check, so a drizzle-first database already has it under that name.
do $$ begin
  if not exists (select 1 from pg_constraint where conname in ('client_view_scopes_field_ids_check', 'client_view_scopes_fields_check') and conrelid = 'client_view_scopes'::regclass) then
    alter table client_view_scopes add constraint client_view_scopes_field_ids_check check (cardinality(field_ids) >= 1);
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'teamspace_join_requests_message_check' and conrelid = 'teamspace_join_requests'::regclass) then
    alter table teamspace_join_requests add constraint teamspace_join_requests_message_check check (char_length(message) <= 500);
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'teamspace_join_requests_status_check' and conrelid = 'teamspace_join_requests'::regclass) then
    alter table teamspace_join_requests add constraint teamspace_join_requests_status_check check (status in ('pending','granted','dismissed'));
  end if;
end $$;
