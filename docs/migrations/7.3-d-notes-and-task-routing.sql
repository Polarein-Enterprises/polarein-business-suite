-- 7.3 phase D. Structured AI notes, action-item review and routing to teamspace task tables.
begin;

-- 1. Structured notes. The summary row keeps overview/key_points/decisions (PRD) and gains the rest of the note.
alter table meeting_summaries add column if not exists note_kind text;           -- the template family used (scrum, review, client_call, planning, one_on_one, retro, general)
alter table meeting_summaries add column if not exists title text;
alter table meeting_summaries add column if not exists tldr text;                -- one or two lines
alter table meeting_summaries add column if not exists topics jsonb not null default '[]'::jsonb;        -- [{id,title,points:[{text,segment_ids}]}]
alter table meeting_summaries add column if not exists open_questions jsonb not null default '[]'::jsonb;
alter table meeting_summaries add column if not exists follow_ups jsonb not null default '[]'::jsonb;
alter table meeting_summaries add column if not exists sections jsonb not null default '[]'::jsonb;      -- template-specific sections (Wins, Blockers, Risks...)
alter table meeting_templates add column if not exists note_kind text not null default 'general';  -- auto choice is code (lib/meetings/notes.ts pickNoteKind); this pins a template to a kind

-- 2. Action items: assignee, teamspace routing, review step, link to the created task and the note line.
alter table meeting_action_items add column if not exists project_hint text;                -- the project or client the item named, for routing
alter table meeting_action_items add column if not exists priority text;                   -- low, medium, high, urgent
alter table meeting_action_items add column if not exists source_start_ms bigint;          -- timestamp of the first source segment
alter table meeting_action_items add column if not exists note_block_id text;              -- block in the enhanced notes the item came from
alter table meeting_action_items add column if not exists teamspace_id uuid references teamspaces(id) on delete set null;       -- chosen destination
alter table meeting_action_items add column if not exists suggested_teamspace_id uuid references teamspaces(id) on delete set null; -- AI or rule inference
alter table meeting_action_items add column if not exists suggestion_reason text;
alter table meeting_action_items add column if not exists review_status text not null default 'unreviewed';
alter table meeting_action_items add column if not exists suggested_to uuid references users(id);  -- when the confirmer cannot edit the teamspace: the owner/admin who gets the suggestion
alter table meeting_action_items add column if not exists confirmed_by uuid references users(id);
alter table meeting_action_items add column if not exists confirmed_at timestamptz;
alter table meeting_action_items drop constraint if exists meeting_action_items_status;
alter table meeting_action_items add constraint meeting_action_items_status check (status in ('proposed','sent','dismissed','suggested'));
alter table meeting_action_items drop constraint if exists meeting_action_items_review;
alter table meeting_action_items add constraint meeting_action_items_review check (review_status in ('unreviewed','confirmed','suggested','dismissed'));
alter table meeting_action_items drop constraint if exists meeting_action_items_priority;
alter table meeting_action_items add constraint meeting_action_items_priority check (priority is null or priority in ('low','medium','high','urgent'));
create index if not exists meeting_action_items_owner on meeting_action_items (owner_user_id, status);
create index if not exists meeting_action_items_ts on meeting_action_items (teamspace_id, status);
-- task_row_id (existing) already points at the created task page (pages.id, a row of the task database).

-- 3. Which database is each teamspace's task table.
create table if not exists teamspace_task_tables (
  teamspace_id uuid primary key references teamspaces(id) on delete cascade,
  table_id uuid not null references pages(id) on delete cascade,      -- a page of kind 'database'
  field_map jsonb not null default '{}'::jsonb,                      -- {title, assignee, due, priority, detail, meeting_link, status_default} -> database_props ids
  set_by uuid not null references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 4. Where a row came from, so "New from meetings today" can pin without touching anyone's saved sorts.
create table if not exists page_origins (
  page_id uuid primary key references pages(id) on delete cascade,
  source text not null,                       -- 'meeting'
  source_id uuid not null,                    -- meetings.id
  source_item_id uuid,                        -- meeting_action_items.id (idempotency key)
  created_on date not null,                   -- the day in the workspace time zone, written by the app
  created_at timestamptz not null default now(),
  constraint page_origins_source check (source in ('meeting'))
);
create index if not exists page_origins_source on page_origins (source, source_id);
create unique index if not exists page_origins_item on page_origins (source_item_id) where source_item_id is not null;

commit;
