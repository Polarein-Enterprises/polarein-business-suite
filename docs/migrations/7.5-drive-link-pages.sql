-- 7.5 review fix: a Drive link id resolves only through a page the viewer can open. This table records which pages hold each link.
-- Additive and idempotent. Apply to the dev DB:  psql postgres://localhost:5432/pbs -f docs/migrations/7.5-drive-link-pages.sql
create table if not exists drive_link_pages (
  link_id uuid not null references drive_file_links(id) on delete cascade,
  page_id uuid not null references pages(id) on delete cascade,
  workspace_id uuid not null references workspaces(id),
  created_at timestamptz not null default now(),
  primary key (link_id, page_id)
);
create index if not exists drive_link_pages_page on drive_link_pages (page_id);

-- Backfill from what records a page. Links made before this, in page bodies, are recorded the next time an editor of the page
-- resolves or links them (linkIdsOnPage); until then a read-only viewer gets "not found" for them.
insert into drive_link_pages (link_id, page_id, workspace_id)
select distinct f.drive_link_id, f.page_id, f.workspace_id from files f where f.drive_link_id is not null and f.page_id is not null
on conflict do nothing;
insert into drive_link_pages (link_id, page_id, workspace_id)
select distinct r.link_id, r.page_id, l.workspace_id from drive_access_requests r join drive_file_links l on l.id = r.link_id where r.page_id is not null
on conflict do nothing;
insert into drive_link_pages (link_id, page_id, workspace_id)
select distinct g.link_id, g.page_id, g.workspace_id from google_created_files g where g.page_id is not null
on conflict do nothing;
