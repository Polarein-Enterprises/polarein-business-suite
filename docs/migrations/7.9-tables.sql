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

-- 7.9 speed at scale: an organisation's live pages were found by reading the whole pages table; the tables with work
-- left to write are a handful of rows among them; delivered events are cleared by age every few seconds.
create index if not exists pages_workspace on pages (workspace_id) where deleted_at is null;
create index if not exists pages_pending on pages (workspace_id) where page_options ? 'pending';
create index if not exists outbox_events_done on outbox_events (done_at) where done_at is not null;
create index if not exists pages_touched on pages (greatest(updated_at, last_edited_at));
create index if not exists page_docs_updated on page_docs (updated_at);

-- 7.9 speed at scale: "Linked from" read the bytes of every page body on every page open. The ids a body holds are now
-- indexed (the index keeps itself up to date whoever writes the body; creating it is the one-time fill).
create or replace function pbs_doc_ids(state bytea) returns text[] language sql immutable strict parallel safe cost 1000 as $$
  select coalesce(array_agg(distinct m[1]), '{}') from regexp_matches(encode(state, 'escape'), '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}', 'g') m
$$;
create index if not exists page_docs_links on page_docs using gin (pbs_doc_ids(state));
-- With database separation on, a policy keeps this index from being used, so the lookup runs as the owner and returns
-- ids only, of the asker's own organisation.
create or replace function pbs_linking_pages(ws uuid, target text) returns setof uuid language sql stable security definer set search_path = public as $$
  select d.page_id from page_docs d join pages p on p.id = d.page_id
  where pbs_doc_ids(d.state) @> array[target] and p.workspace_id = ws and (pbs_ws() is null or ws = pbs_ws())
$$;

-- 7.9 speed at scale: the calendar day of a moment or a date cell, as src/lib/views/apply.ts works it out, so a view can
-- filter and sort in the database (src/server/views-sql.ts). Immutable for a given time zone, so it can be indexed.
create or replace function pbs_day(t timestamptz, zone text) returns text language sql immutable strict parallel safe as $$
  select to_char(t at time zone zone, 'YYYY-MM-DD') collate "C"
$$;
-- A plain ISO 8601 moment with an offset, on a day that exists. Checked by hand: the live server is PostgreSQL 14, and a
-- cast that fails inside an index would refuse the write.
create or replace function pbs_iso_moment(s text) returns boolean language sql immutable strict parallel safe as $$
  select case when s ~ '^(19|2\d)\d{2}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d{1,9})?)?(Z|[+-](0\d|1[0-4]):?[0-5]\d)$'
    then substr(s, 9, 2)::int <= case substr(s, 6, 2) when '02' then case when substr(s, 1, 4)::int % 4 = 0 and (substr(s, 1, 4)::int % 100 <> 0 or substr(s, 1, 4)::int % 400 = 0) then 29 else 28 end
      when '04' then 30 when '06' then 30 when '09' then 30 when '11' then 30 else 31 end
    else false end
$$;
-- pg_restore runs with an empty search path: whatever a function behind an index or a trigger names carries its schema.
create or replace function pbs_cell_day(s text, zone text) returns text language plpgsql immutable strict parallel safe as $$
begin
  if s !~ '^\d{4}-\d{2}-\d{2}' then return null; end if;
  if substr(s, 11) ~ '([zZ]|[+-]\d{2}:?\d{2})$' then
    if not public.pbs_iso_moment(s) then return null; end if;
    return to_char(s::timestamptz at time zone zone, 'YYYY-MM-DD');
  end if;
  return left(s, 10);
end $$;
-- A date with an offset that is not such a moment: JavaScript and the database may differ on it.
create or replace function pbs_odd_date(s text) returns boolean language sql immutable parallel safe as $$
  select coalesce(s ~ '^\d{4}-\d{2}-\d{2}' and substr(s, 11) ~ '([zZ]|[+-]\d{2}:?\d{2})$' and not public.pbs_iso_moment(s), false)
$$;

-- Indexes made for large tables' views (server/view-indexes.ts): which columns were filtered or sorted, and when last.
create table if not exists view_indexes (
  database_id uuid not null references pages(id) on delete cascade,
  field text not null,
  workspace_id uuid not null references workspaces(id) on delete cascade,
  time_zone text not null,
  used_at timestamptz not null default now(),
  primary key (database_id, field)
);
grant select, insert, update, delete on view_indexes to pbs_app;
alter table view_indexes enable row level security;
drop policy if exists pbs_org on view_indexes;
create policy pbs_org on view_indexes to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws()) and pbs_sees_pages(database_id));

-- Files removed with their page: the bytes stay 7 days (src/server/file-rows.ts).
create table if not exists removed_files (
  file_id uuid primary key,
  workspace_id uuid not null references workspaces(id) on delete cascade,
  page_id uuid,
  viewers uuid[],
  name text not null,
  mime text not null,
  size integer not null,
  storage text not null default 'app',
  storage_key text,
  drive_file_id text,
  drive_link_id uuid,
  created_by uuid not null,
  file_created_at timestamptz not null,
  removed_at timestamptz not null default now()
);
alter table removed_files add column if not exists viewers uuid[];
create index if not exists removed_files_ws on removed_files (workspace_id, removed_at);
create index if not exists removed_files_key on removed_files (storage_key);
grant select, insert, update, delete on removed_files to pbs_app;
alter table removed_files enable row level security;
drop policy if exists pbs_org on removed_files;
create policy pbs_org on removed_files to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws()));

-- Counting and listing an organisation's pages leaves out table rows by looking its tables up once (page-filters.ts notARowIn).
create index if not exists pages_tables on pages (workspace_id, id) where kind = 'database';
-- Home's "Recently edited" reads the newest pages from here (desc puts nulls first, as the query orders).
create index if not exists pages_recent on pages (workspace_id, last_edited_at desc) where deleted_at is null;
