-- 7.9 tables: the last row number each table handed out, so a number is never used again (PRD TB-1).
-- Additive and idempotent. Apply to the dev DB:  psql postgres://localhost:5432/pbs -v ON_ERROR_STOP=1 -f docs/migrations/7.9-tables.sql
-- Live DB: only after review and Aman's yes, after a backup:  docker exec -i pbs-db-1 psql -U pbs -d pbs -v ON_ERROR_STOP=1 < docs/migrations/7.9-tables.sql
alter table pages add column if not exists row_counter integer;
update pages t set row_counter = m.n
  from (select parent_id, max(row_number) as n from pages where row_number is not null and parent_id is not null group by parent_id) m
  where t.id = m.parent_id and t.kind = 'database' and t.row_counter is null;

-- 7.9 B1 re-check: a meeting share's end date used to be kept only on meeting_share_scopes. Copy it to the page share, so
-- every reader of page_shares sees it end. Safe to run again: it only fills rows that have no end date.
update page_shares s set expires_at = m.expires_at
  from meeting_share_scopes m
  where m.share_id = s.id and m.expires_at is not null and s.expires_at is null;

-- 7.9 big tables: what each old value becomes while a column is retyped in pieces (src/server/table-work.ts). Too big for
-- pages.page_options, which every access check reads. Rows go with the item of work they belong to.
create table if not exists table_work_values (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  table_id uuid not null references pages(id) on delete cascade,
  work_id uuid not null,
  was jsonb not null,
  becomes jsonb
);
create index if not exists table_work_values_was on table_work_values (work_id, md5(was::text));
create index if not exists table_work_values_table on table_work_values (table_id);
create index if not exists table_work_values_ws on table_work_values (workspace_id);
grant select, insert, update, delete on table_work_values to pbs_app;
alter table table_work_values enable row level security;
drop policy if exists pbs_org on table_work_values;
create policy pbs_org on table_work_values to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws()) and pbs_sees_pages(table_id));
