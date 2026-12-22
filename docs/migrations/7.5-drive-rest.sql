-- 7.5 Google Workspace: folder mappings, created files, file moves, Drive-stored files (GW-3, GW-5, GW-11, GW-13).
-- Additive and idempotent. Text + CHECK like 7.3 and 7.4.
-- Apply to the dev DB:  psql postgres://localhost:5432/pbs -f docs/migrations/7.5-drive-rest.sql
create table if not exists drive_folder_mappings (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id),
  scope_type text not null check (scope_type in ('teamspace','page')),
  teamspace_id uuid references teamspaces(id) on delete cascade,
  page_id uuid references pages(id) on delete cascade,
  drive_folder_id text not null,
  drive_id text,
  folder_name text not null check (char_length(folder_name) <= 255),
  folder_path text not null check (char_length(folder_path) <= 500),
  set_by uuid not null references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  constraint drive_folder_mappings_scope check (
    (scope_type = 'teamspace' and teamspace_id is not null and page_id is null) or
    (scope_type = 'page' and page_id is not null and teamspace_id is null))
);
create unique index if not exists drive_folder_mappings_teamspace on drive_folder_mappings (teamspace_id) where deleted_at is null and teamspace_id is not null;
create unique index if not exists drive_folder_mappings_page on drive_folder_mappings (page_id) where deleted_at is null and page_id is not null;

create table if not exists google_created_files (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id),
  link_id uuid not null unique references drive_file_links(id),
  kind text not null check (kind in ('doc','sheet','slides')),
  name text not null check (char_length(name) between 1 and 255),
  parent_folder_id text not null,
  parent_folder_name text not null,
  in_shared_drive boolean not null default false,
  page_id uuid references pages(id) on delete set null,
  created_by uuid not null references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists google_created_files_creator on google_created_files (created_by, created_at desc);

create table if not exists file_moves (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id),
  file_id uuid not null references files(id) on delete cascade,
  direction text not null check (direction in ('to_drive','to_app')),
  status text not null default 'queued' check (status in ('queued','running','done','failed','cancelled')),
  target_folder_id text,
  target_folder_name text,
  source_storage_key text,
  source_drive_file_id text,
  new_drive_file_id text,
  md5_checksum text,
  bytes_total bigint not null,
  bytes_done bigint not null default 0,
  attempt smallint not null default 0,
  error_code text,
  error_message text,
  requested_by uuid not null references users(id),
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists file_moves_active_file on file_moves (file_id) where status in ('queued','running');

alter table files add column if not exists storage text not null default 'app';
alter table files add column if not exists drive_file_id text;
alter table files add column if not exists drive_link_id uuid references drive_file_links(id) on delete set null;
alter table files alter column storage_key drop not null;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'files_storage_check') then
    alter table files add constraint files_storage_check check (storage in ('app','drive'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'files_storage_where') then
    alter table files add constraint files_storage_where check (
      (storage = 'drive' and drive_file_id is not null) or (storage = 'app' and storage_key is not null));
  end if;
end $$;

alter table teamspaces add column if not exists default_drive_folder_id text;
alter table teamspaces add column if not exists default_drive_folder_name text;
