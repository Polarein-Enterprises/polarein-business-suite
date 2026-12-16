-- 7.2 Workspace option library: every option created in a Select, Multi-select or Status column is kept per workspace,
-- with who created it and when. Select and multi-select share the 'select' pool; status keeps its group in grp.
create table if not exists workspace_options (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  kind text not null check (kind in ('select', 'status')),
  name text not null,
  color text not null,
  grp text,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now()
);
create unique index if not exists workspace_options_name on workspace_options (workspace_id, kind, lower(name));

-- Backfill: the oldest column's option wins per (workspace, kind, lower(name)); creator unknown.
insert into workspace_options (workspace_id, kind, name, color, grp, created_at)
select distinct on (p.workspace_id, k.kind, lower(o ->> 'name'))
  p.workspace_id, k.kind, o ->> 'name', o ->> 'color', o ->> 'group', dp.created_at
from database_props dp
join pages p on p.id = dp.database_page_id
cross join lateral (select case when dp.type = 'status' then 'status' else 'select' end as kind) k
cross join lateral jsonb_array_elements(dp.options) o
where dp.type in ('select', 'multi_select', 'status') and coalesce(trim(o ->> 'name'), '') <> ''
order by p.workspace_id, k.kind, lower(o ->> 'name'), dp.created_at
on conflict do nothing;

-- Existing column options get a created date (their column's); creator stays unknown.
update database_props
set options = (select coalesce(jsonb_agg(case when o ? 'createdAt' then o else o || jsonb_build_object('createdAt', to_char(created_at at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')) end), '[]'::jsonb) from jsonb_array_elements(options) o)
where type in ('select', 'multi_select', 'status') and jsonb_array_length(options) > 0;
