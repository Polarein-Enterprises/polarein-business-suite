-- 7.4 Calendar (build plan section 3): the seven tables. Idempotent. Text + CHECK instead of enums (7.3 precedent).
-- connection_id columns point at user_connections.id. calendar_sources has no foreign keys on table_id, view_id,
-- date_field_id, end_date_field_id (a deleted field leaves a broken source to fix); calendar_push_items.row_id has none on purpose.
begin;

create table if not exists google_calendars (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id),
  user_id uuid not null references users(id) on delete cascade,
  connection_id uuid not null references user_connections(id) on delete cascade,
  google_id text not null,
  name text not null,
  description text,
  time_zone text not null default 'Asia/Kolkata',
  google_colour text not null default '#4285F4',
  colour_override text,
  access_role text not null,
  is_primary boolean not null default false,
  is_shown boolean not null default false,
  is_push_calendar boolean not null default false,
  sync_token text,
  window_start timestamptz,
  window_end timestamptz,
  last_synced_at timestamptz,
  sync_state text not null default 'never',
  sync_error text,
  watch_channel_id uuid unique,
  watch_resource_id text,
  watch_expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  constraint google_calendars_name check (char_length(name) <= 255),
  constraint google_calendars_role check (access_role in ('owner','writer','reader','free_busy_reader')),
  constraint google_calendars_colour check (colour_override is null or colour_override in ('gray','blue','pink','olive','teal','green','amber','red','purple','orange')),
  constraint google_calendars_sync_state check (sync_state in ('never','ok','error')),
  constraint google_calendars_sync_error check (sync_error is null or char_length(sync_error) <= 500),
  constraint google_calendars_push_hidden check (not is_push_calendar or not is_shown)
);
create unique index if not exists google_calendars_user_google on google_calendars (user_id, google_id);
create index if not exists google_calendars_shown_synced on google_calendars (is_shown, last_synced_at) where deleted_at is null;
create index if not exists google_calendars_watch_expires on google_calendars (watch_expires_at);

create table if not exists calendar_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id),
  calendar_id uuid not null references google_calendars(id) on delete cascade,
  google_event_id text not null,
  ical_uid text,
  recurring_event_id text,
  title text not null default '',
  description text,
  location text,
  is_all_day boolean not null default false,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  start_date date,
  end_date date,
  time_zone text not null,
  status text not null default 'confirmed',
  my_response text not null default 'none',
  attendees jsonb not null default '[]',
  organizer_email text,
  creator_email text,
  conference_url text,
  html_link text not null,
  visibility text not null default 'default',
  color_id text,
  can_edit boolean not null default false,
  created_in_app boolean not null default false,
  etag text not null,
  google_updated_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  constraint calendar_events_title check (char_length(title) <= 1024),
  constraint calendar_events_description check (description is null or char_length(description) <= 20000),
  constraint calendar_events_location check (location is null or char_length(location) <= 1024),
  constraint calendar_events_range check (ends_at >= starts_at),
  constraint calendar_events_all_day check (not is_all_day or (start_date is not null and end_date is not null)),
  constraint calendar_events_status check (status in ('confirmed','tentative')),
  constraint calendar_events_response check (my_response in ('none','needs_action','accepted','declined','tentative')),
  constraint calendar_events_attendees check (jsonb_typeof(attendees) = 'array' and jsonb_array_length(attendees) <= 200)
);
create unique index if not exists calendar_events_calendar_google on calendar_events (calendar_id, google_event_id);
create index if not exists calendar_events_ical_uid on calendar_events (ical_uid);
create index if not exists calendar_events_series on calendar_events (calendar_id, recurring_event_id);
create index if not exists calendar_events_range on calendar_events (calendar_id, starts_at, ends_at) where deleted_at is null;

create table if not exists calendar_push_calendars (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id),
  name text not null,
  google_id text not null,
  owner_connection_id uuid references user_connections(id) on delete set null,
  time_zone text not null default 'Asia/Kolkata',
  share_mode text not null default 'domain',
  shared_with_emails text[] not null default '{}',
  status text not null default 'active',
  status_reason text,
  last_reconciled_at timestamptz,
  created_by uuid not null references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  constraint calendar_push_calendars_name check (char_length(name) between 1 and 80),
  constraint calendar_push_calendars_share check (share_mode in ('domain','people')),
  constraint calendar_push_calendars_emails check (cardinality(shared_with_emails) <= 100),
  constraint calendar_push_calendars_status check (status in ('active','owner_lost','error','missing_in_google')),
  constraint calendar_push_calendars_reason check (status_reason is null or char_length(status_reason) <= 500)
);
create unique index if not exists calendar_push_calendars_ws_google on calendar_push_calendars (workspace_id, google_id);

create table if not exists calendar_sources (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id),
  kind text not null default 'table',
  table_id uuid not null,
  view_id uuid,
  date_field_id uuid not null,
  end_date_field_id uuid,
  name text not null,
  colour text not null default 'blue',
  show_on_calendar boolean not null default true,
  push_enabled boolean not null default false,
  push_calendar_id uuid references calendar_push_calendars(id) on delete set null,
  push_title_mode text not null default 'table_and_row',
  push_status text not null default 'off',
  push_status_reason text,
  push_last_run_at timestamptz,
  status text not null default 'ok',
  status_reason text,
  created_by uuid not null references users(id),
  updated_by uuid not null references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  constraint calendar_sources_kind check (kind in ('table','view')),
  constraint calendar_sources_view check ((kind = 'view') = (view_id is not null)),
  constraint calendar_sources_name check (char_length(name) between 1 and 80),
  constraint calendar_sources_colour check (colour in ('gray','blue','pink','olive','teal','green','amber','red','purple','orange')),
  constraint calendar_sources_push check (not push_enabled or push_calendar_id is not null),
  constraint calendar_sources_title_mode check (push_title_mode in ('row_title','table_and_row','busy_only')),
  constraint calendar_sources_push_status check (push_status in ('off','backfilling','active','paused','error')),
  constraint calendar_sources_push_reason check (push_status_reason is null or char_length(push_status_reason) <= 500),
  constraint calendar_sources_status check (status in ('ok','broken')),
  constraint calendar_sources_reason check (status_reason is null or char_length(status_reason) <= 500)
);
create index if not exists calendar_sources_table on calendar_sources (table_id);
create unique index if not exists calendar_sources_unique on calendar_sources (table_id, date_field_id, coalesce(view_id, '00000000-0000-0000-0000-000000000000'::uuid)) where deleted_at is null;

create table if not exists calendar_push_items (
  id uuid primary key default gen_random_uuid(),
  source_id uuid not null references calendar_sources(id) on delete cascade,
  row_id uuid not null,
  push_calendar_id uuid not null references calendar_push_calendars(id),
  google_event_id text not null,
  status text not null default 'pending',
  payload_hash text,
  attempts smallint not null default 0,
  next_attempt_at timestamptz,
  last_error text,
  last_pushed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint calendar_push_items_status check (status in ('pending','synced','error','removed')),
  constraint calendar_push_items_error check (last_error is null or char_length(last_error) <= 500)
);
create unique index if not exists calendar_push_items_source_row on calendar_push_items (source_id, row_id);
create index if not exists calendar_push_items_status on calendar_push_items (status, next_attempt_at);

create table if not exists calendar_prefs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id),
  user_id uuid not null unique references users(id) on delete cascade,
  default_view text not null default 'week',
  week_starts_on smallint not null default 1,
  show_weekends boolean not null default true,
  show_declined boolean not null default false,
  hidden_source_ids uuid[] not null default '{}',
  secondary_timezone text,
  default_event_calendar_id uuid references google_calendars(id) on delete set null,
  default_add_meet boolean not null default true,
  default_duration_min smallint not null default 30,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint calendar_prefs_view check (default_view in ('day','week','month','agenda')),
  constraint calendar_prefs_week check (week_starts_on in (0, 1)),
  constraint calendar_prefs_hidden check (cardinality(hidden_source_ids) <= 200),
  constraint calendar_prefs_duration check (default_duration_min in (15, 30, 45, 60, 90, 120))
);

create table if not exists calendar_working_hours (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id),
  user_id uuid not null references users(id) on delete cascade,
  weekday smallint not null,
  is_working boolean not null default true,
  start_time time not null default '10:00',
  end_time time not null default '18:30',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint calendar_working_hours_weekday check (weekday between 0 and 6),
  constraint calendar_working_hours_range check (end_time > start_time)
);
create unique index if not exists calendar_working_hours_user_day on calendar_working_hours (user_id, weekday);

commit;
