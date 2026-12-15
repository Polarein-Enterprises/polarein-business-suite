-- 7.4 Page analytics: views, edits, comments and page changes with timestamps (src/lib/page-events.ts).
create table if not exists page_events (
  id uuid primary key default gen_random_uuid(),
  page_id uuid not null references pages(id) on delete cascade,
  user_id uuid references users(id) on delete set null,
  kind text not null,
  at timestamptz not null default now(),
  count integer not null default 1,
  detail jsonb not null default '{}'::jsonb
);
create index if not exists page_events_page_at on page_events (page_id, at);
create index if not exists page_events_page_user_kind on page_events (page_id, user_id, kind, at);

-- Keep the old per-day views: one view event per person and day, at noon UTC.
insert into page_events (page_id, user_id, kind, at, count)
select v.page_id, v.user_id, 'view', (v.day::timestamp + interval '12 hours') at time zone 'UTC', v.count
from page_views v
where not exists (select 1 from page_events e where e.page_id = v.page_id and e.kind = 'view');
