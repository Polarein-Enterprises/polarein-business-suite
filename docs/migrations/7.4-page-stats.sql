-- 7.4 Page analytics as counters (replaces the per-event rows of page_events; src/lib/page-events.ts).
-- One row per page, and one per page and person: bounded by pages and people x pages, upserted, never appended.
create table if not exists page_stats (
  page_id uuid primary key references pages(id) on delete cascade,
  view_count integer not null default 0,
  edit_count integer not null default 0,
  last_viewed_at timestamptz,
  last_viewed_by uuid references users(id) on delete set null,
  last_edited_at timestamptz,
  last_edited_by uuid references users(id) on delete set null
);
create table if not exists page_person_stats (
  page_id uuid not null references pages(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  views integer not null default 0,
  edits integer not null default 0,
  last_viewed_at timestamptz,
  last_edited_at timestamptz,
  primary key (page_id, user_id)
);

-- Backfill from page_events: one counted view or edit per row (a row is one debounce window).
insert into page_person_stats (page_id, user_id, views, edits, last_viewed_at, last_edited_at)
select page_id, user_id, count(*) filter (where kind = 'view'), count(*) filter (where kind = 'edit'),
       max(at) filter (where kind = 'view'), max(at) filter (where kind = 'edit')
from page_events where kind in ('view', 'edit') and user_id is not null
group by page_id, user_id
on conflict (page_id, user_id) do nothing;

insert into page_stats (page_id, view_count, edit_count, last_viewed_at, last_viewed_by, last_edited_at, last_edited_by)
select s.page_id, s.views, s.edits, s.lv, lv.user_id, s.le, le.user_id
from (select page_id, count(*) filter (where kind = 'view') views, count(*) filter (where kind = 'edit') edits,
             max(at) filter (where kind = 'view') lv, max(at) filter (where kind = 'edit') le
      from page_events where kind in ('view', 'edit') group by page_id) s
left join lateral (select user_id from page_events where page_id = s.page_id and kind = 'view' and at = s.lv limit 1) lv on true
left join lateral (select user_id from page_events where page_id = s.page_id and kind = 'edit' and at = s.le limit 1) le on true
on conflict (page_id) do nothing;

-- page_events is no longer written. It is left in place; drop it when you no longer want the old rows:
-- drop table page_events;
