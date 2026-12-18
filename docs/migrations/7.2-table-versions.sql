-- 7.2 table version history: snapshots of a table's columns, views, rows and links (src/server/table-versions.ts).
create table if not exists table_versions (
  id uuid primary key default gen_random_uuid(),
  database_page_id uuid not null references pages(id) on delete cascade,
  snapshot jsonb not null,
  label text,
  auto boolean not null default true,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists table_versions_db on table_versions (database_page_id, created_at desc);
