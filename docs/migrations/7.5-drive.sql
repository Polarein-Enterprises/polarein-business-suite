-- 7.5 Google Workspace, phase 3: Drive links and the access cache (GW-4, GW-6, GW-7).
-- Additive and idempotent. Text + CHECK like 7.3 and 7.4. The folder mappings, created files and file moves tables come with their own phases.
-- Apply to the dev DB:  psql postgres://localhost:5432/pbs -f docs/migrations/7.5-drive.sql
create table if not exists drive_file_links (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id),
  drive_file_id text not null,
  drive_id text,
  kind text not null check (kind in ('file','folder')),
  name text not null check (char_length(name) <= 255),
  mime_type text not null,
  preview_kind text not null check (preview_kind in ('doc','sheet','slides','form','image','pdf','video','audio','office','folder','other')),
  size_bytes bigint,
  drive_modified_at timestamptz,
  web_view_link text not null,
  meta_refreshed_at timestamptz not null default now(),
  first_linked_by uuid not null references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists drive_file_links_ws_file on drive_file_links (workspace_id, drive_file_id);

create table if not exists drive_access_cache (
  id uuid primary key default gen_random_uuid(),
  connection_id uuid not null references user_connections(id) on delete cascade,
  drive_file_id text not null,
  state text not null check (state in ('open','no_access','trashed')),
  can_edit boolean not null default false,
  can_comment boolean not null default false,
  can_add_children boolean not null default false,
  checked_at timestamptz not null default now(),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists drive_access_cache_conn_file on drive_access_cache (connection_id, drive_file_id);
create index if not exists drive_access_cache_expires on drive_access_cache (expires_at);

create table if not exists drive_access_requests (
  id uuid primary key default gen_random_uuid(),
  link_id uuid not null references drive_file_links(id) on delete cascade,
  requester_user_id uuid not null references users(id),
  notified_user_id uuid references users(id),
  page_id uuid references pages(id) on delete set null,
  message text check (message is null or char_length(message) <= 300),
  status text not null default 'sent' check (status in ('sent','no_recipient','resolved')),
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists drive_access_requests_link on drive_access_requests (link_id, requester_user_id, created_at desc);
alter table drive_access_requests add column if not exists page_id uuid references pages(id) on delete set null;
