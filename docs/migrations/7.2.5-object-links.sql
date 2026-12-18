-- 7.2.5 (Aman, 18 Dec 2026): a relation field can link any PBS object. Pages, tables, rows, dashboards and meetings are
-- pages, so they use row_links as before. Teamspaces and people are not pages, so they get this table.
-- Exactly one of teamspace_id / user_id is set. Deleting the teamspace, the person or the source row removes the link.
create table if not exists object_links (
  id uuid primary key default gen_random_uuid(),
  prop_id uuid not null references database_props(id) on delete cascade,
  from_row_id uuid not null references pages(id) on delete cascade,
  teamspace_id uuid references teamspaces(id) on delete cascade,
  user_id uuid references users(id) on delete cascade,
  position text not null,
  created_by uuid not null references users(id),
  created_at timestamptz not null default now(),
  constraint object_links_one_target check (num_nonnulls(teamspace_id, user_id) = 1)
);
create unique index if not exists object_links_teamspace on object_links (prop_id, from_row_id, teamspace_id) where teamspace_id is not null;
create unique index if not exists object_links_user on object_links (prop_id, from_row_id, user_id) where user_id is not null;
create index if not exists object_links_from on object_links (prop_id, from_row_id);
