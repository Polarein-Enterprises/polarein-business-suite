-- 7.9 Alerts, automations and connectors, phase 0: the schema (AU-1 to AU-13). Plan: docs/spec/7.9-build-plan.md section 3.
-- Additive and idempotent. Fixed lists are text + CHECK. Needs 7.8-rls.sql (the role pbs_app and its pbs_sees_* functions).
-- Apply to the dev DB:  psql postgres://localhost:5432/pbs -v ON_ERROR_STOP=1 -f docs/migrations/7.9-automations.sql
-- Live DB: only after review and Aman's yes, after a backup:  docker exec -i pbs-db-1 psql -U pbs -d pbs -v ON_ERROR_STOP=1 < docs/migrations/7.9-automations.sql
-- Rollback: drop the trigger pages_outbox, then the new tables.
-- CHECK and foreign-key constraints are added only in the guarded block, so they land whether this file
-- or drizzle-kit push (CI, fresh installs) created the tables.

-- Row events waiting for the collab process. No foreign keys at all: a purged row still has its event, and a key to the
-- organisation made an ordinary edit wait for (and deadlock with) the Trash purge, which holds that row. The organisation
-- purge deletes these two tables by workspace_id (src/server/general/manifest.ts).
create table if not exists outbox_events (
  id bigint generated always as identity primary key,
  workspace_id uuid not null,
  table_id uuid not null,
  row_id uuid not null,
  kind text not null,
  before jsonb,
  after jsonb,
  actor_id uuid,
  source jsonb,
  comment_id text,
  restored boolean not null default false,
  batch_id uuid,
  at timestamptz not null default now(),
  attempts smallint not null default 0,
  next_at timestamptz,
  done_at timestamptz,
  error text
);
create index if not exists outbox_events_due on outbox_events (at) where done_at is null;
create unique index if not exists outbox_events_comment on outbox_events (row_id, comment_id) where comment_id is not null;
create index if not exists outbox_events_pending on outbox_events (row_id, id) where done_at is null;

-- Who besides a person changed a row (a connector, a webhook, a workflow).
create table if not exists row_change_log (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  page_id uuid not null,
  kind text not null,
  source_id uuid not null,
  label text not null,
  prop_ids text[] not null default '{}'::text[],
  created boolean not null default false,
  at timestamptz not null default now()
);
create index if not exists row_change_log_page on row_change_log (page_id, at desc nulls last);
create index if not exists row_change_log_ws on row_change_log (workspace_id);

-- AU-1 one rule.
create table if not exists alert_rules (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  table_id uuid not null,
  name text not null,
  scope text not null,
  trigger_kind text not null,
  trigger_config jsonb not null,
  filter jsonb,
  recipients jsonb not null,
  channels text[] not null,
  slack_target jsonb,
  message_template text,
  template_key text,
  status text not null default 'active',
  broken_reason text,
  created_by uuid not null,
  last_fired_at timestamptz,
  checked_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists alert_rules_ws_id on alert_rules (workspace_id, id);
create index if not exists alert_rules_ws_table on alert_rules (workspace_id, table_id);
create index if not exists alert_rules_watch on alert_rules (table_id) where status = 'active' and trigger_kind <> 'date_reached';

-- AU-4 one row per rule, row and fire key.
create table if not exists alert_rule_fires (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  rule_id uuid not null,
  row_id uuid not null,
  row_title text not null default '',
  fire_key text not null,
  recipients_count integer not null default 0,
  note text,
  told uuid[] not null default '{}'::uuid[],
  slack_told boolean not null default false,
  delivered_at timestamptz,
  subject jsonb,
  fired_at timestamptz not null default now()
);
create unique index if not exists alert_rule_fires_once on alert_rule_fires (rule_id, row_id, fire_key);
create index if not exists alert_rule_fires_rule on alert_rule_fires (rule_id, fired_at desc nulls last);
create index if not exists alert_rule_fires_ws on alert_rule_fires (workspace_id);
-- A database that ran the first version of this file.
alter table alert_rule_fires add column if not exists subject jsonb;
create index if not exists alert_rule_fires_pending on alert_rule_fires (rule_id) where delivered_at is null;

create table if not exists alert_rule_mutes (
  rule_id uuid not null,
  user_id uuid not null,
  workspace_id uuid not null,
  created_at timestamptz not null default now(),
  constraint alert_rule_mutes_rule_id_user_id_pk primary key (rule_id, user_id)
);
create index if not exists alert_rule_mutes_ws on alert_rule_mutes (workspace_id, user_id);

-- AU-5 one connected service of one organisation.
create table if not exists connections (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  connector_key text not null,
  name text not null,
  status text not null default 'active',
  scopes text[] not null default '{}'::text[],
  reach jsonb not null default '{}'::jsonb,
  config jsonb not null default '{}'::jsonb,
  external_id text,
  token_hash text,
  last_ok_at timestamptz,
  last_error_at timestamptz,
  last_error text,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists connections_token_hash on connections (token_hash);
create unique index if not exists connections_external on connections (connector_key, external_id) where status <> 'disconnected' and external_id is not null;
create index if not exists connections_ws on connections (workspace_id, connector_key);

-- Sealed with secret-box; apart from connections so no list of them carries it.
create table if not exists connection_secrets (
  connection_id uuid primary key,
  workspace_id uuid not null,
  sealed text not null,
  updated_at timestamptz not null default now()
);
create index if not exists connection_secrets_ws on connection_secrets (workspace_id);

-- AU-9 addresses that send or receive.
create table if not exists webhook_endpoints (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  direction text not null,
  name text not null,
  status text not null default 'active',
  url text,
  table_ids uuid[] not null default '{}'::uuid[],
  events text[] not null default '{}'::text[],
  target_table_id uuid,
  key_prop_id uuid,
  field_map jsonb not null default '{}'::jsonb,
  token_hash text,
  sealed_secret text,
  last_ok_at timestamptz,
  last_error text,
  failing_since timestamptz,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists webhook_endpoints_token_hash on webhook_endpoints (token_hash);
create index if not exists webhook_endpoints_ws on webhook_endpoints (workspace_id, direction);
create index if not exists webhook_endpoints_watch on webhook_endpoints (workspace_id) where direction = 'out' and status = 'active';

-- Every call in or out, through a connection or an endpoint.
create table if not exists connector_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  connection_id uuid,
  endpoint_id uuid,
  direction text not null,
  status text not null,
  summary text not null,
  row_ids uuid[] not null default '{}'::uuid[],
  external_event_id text,
  at timestamptz not null default now()
);
create unique index if not exists connector_events_connection_replay on connector_events (connection_id, external_event_id) where status = 'ok';
create unique index if not exists connector_events_endpoint_replay on connector_events (endpoint_id, external_event_id) where status = 'ok';
create index if not exists connector_events_ws on connector_events (workspace_id, at desc nulls last);

create table if not exists webhook_deliveries (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  endpoint_id uuid not null,
  event_id uuid not null,
  event text not null,
  row_id uuid,
  payload jsonb not null,
  status text not null default 'queued',
  attempts smallint not null default 0,
  next_at timestamptz,
  response_status integer,
  error text,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
create unique index if not exists webhook_deliveries_once on webhook_deliveries (endpoint_id, event_id);
create index if not exists webhook_deliveries_due on webhook_deliveries (next_at) where status = 'queued';
create index if not exists webhook_deliveries_recent on webhook_deliveries (endpoint_id, created_at desc nulls last);
create index if not exists webhook_deliveries_ws on webhook_deliveries (workspace_id);

-- AU-13.
create table if not exists workflows (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  name text not null,
  status text not null default 'draft',
  draft jsonb not null default '{"nodes":[],"edges":[]}'::jsonb,
  published_version_id uuid,
  trigger_kind text,
  trigger_table_id uuid,
  trigger_config jsonb,
  next_run_at timestamptz,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists workflows_ws on workflows (workspace_id);
create index if not exists workflows_watch on workflows (trigger_table_id) where status = 'active';
create index if not exists workflows_due on workflows (next_run_at) where status = 'active';

create table if not exists workflow_versions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  workflow_id uuid not null,
  number integer not null,
  graph jsonb not null,
  published_by uuid,
  created_at timestamptz not null default now()
);
create unique index if not exists workflow_versions_number on workflow_versions (workflow_id, number);
create index if not exists workflow_versions_ws on workflow_versions (workspace_id);

create table if not exists workflow_runs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  workflow_id uuid not null,
  version_id uuid not null,
  trigger_key text not null,
  row_id uuid,
  context jsonb not null default '{}'::jsonb,
  status text not null default 'running',
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  error text
);
create unique index if not exists workflow_runs_trigger on workflow_runs (workflow_id, trigger_key);
create index if not exists workflow_runs_recent on workflow_runs (workflow_id, started_at desc nulls last);
create index if not exists workflow_runs_ws on workflow_runs (workspace_id);

create table if not exists workflow_steps (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  run_id uuid not null,
  node_id text not null,
  status text not null default 'queued',
  input jsonb,
  output jsonb,
  attempts smallint not null default 0,
  error text,
  next_at timestamptz,
  resume_at timestamptz,
  assignee_id uuid,
  task_row_id uuid,
  decision text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists workflow_steps_node on workflow_steps (run_id, node_id);
-- The engine's queue: queued and leased steps, and waits (next_at = when to look again). Approvals have no next_at.
drop index if exists workflow_steps_due;
drop index if exists workflow_steps_resume;
create index if not exists workflow_steps_next on workflow_steps (next_at) where status in ('queued', 'running', 'waiting');
create index if not exists workflow_steps_unset on workflow_steps (created_at) where next_at is null and status in ('queued', 'running');
-- The 60 starts a minute: what was started lately, whatever the history.
create index if not exists workflow_steps_started on workflow_steps (workspace_id, updated_at) where attempts > 0;
-- A changed row wakes what waits for a date on it.
create index if not exists workflow_runs_waiting_row on workflow_runs (row_id) where status = 'waiting';
-- One row started again and again: the loop check.
create index if not exists workflow_runs_row on workflow_runs (workflow_id, row_id, started_at) where row_id is not null;
create index if not exists workflow_steps_ws on workflow_steps (workspace_id, assignee_id);

do $$
declare r record;
begin
  for r in select * from (values
    ('outbox_events', 'outbox_events_kind_check', $c$kind in ('row.created','row.updated','row.deleted','comment.created')$c$),
    ('row_change_log', 'row_change_log_kind_check', $c$kind in ('connector','webhook','workflow')$c$),
    ('alert_rules', 'alert_rules_name_check', $c$char_length(name) between 1 and 120$c$),
    ('alert_rules', 'alert_rules_scope_check', $c$scope in ('table','personal')$c$),
    ('alert_rules', 'alert_rules_trigger_kind_check', $c$trigger_kind in ('enters_view','date_reached','field_changed_to','number_crosses')$c$),
    ('alert_rules', 'alert_rules_channels_check', $c$cardinality(channels) > 0 and channels <@ array['inbox','push','email','slack']::text[]$c$),
    ('alert_rules', 'alert_rules_slack_target_check', $c$not ('slack' = any(channels)) or slack_target is not null$c$),
    ('alert_rules', 'alert_rules_message_template_check', $c$char_length(message_template) <= 500$c$),
    ('alert_rules', 'alert_rules_status_check', $c$status in ('active','paused','broken')$c$),
    ('connections', 'connections_connector_key_check', $c$connector_key in ('slack','tally','github','exotel','knowlarity','whatsapp')$c$),
    ('connections', 'connections_status_check', $c$status in ('active','needs_attention','disconnected')$c$),
    ('webhook_endpoints', 'webhook_endpoints_direction_check', $c$direction in ('in','out')$c$),
    ('webhook_endpoints', 'webhook_endpoints_name_check', $c$char_length(name) between 1 and 120$c$),
    ('webhook_endpoints', 'webhook_endpoints_status_check', $c$status in ('active','paused')$c$),
    ('webhook_endpoints', 'webhook_endpoints_events_check', $c$events <@ array['row.created','row.updated','row.deleted','comment.created']::text[]$c$),
    ('connector_events', 'connector_events_one_parent_check', $c$num_nonnulls(connection_id, endpoint_id) = 1$c$),
    ('connector_events', 'connector_events_direction_check', $c$direction in ('in','out')$c$),
    ('connector_events', 'connector_events_status_check', $c$status in ('ok','refused','failed')$c$),
    ('connector_events', 'connector_events_summary_check', $c$char_length(summary) <= 300$c$),
    ('webhook_deliveries', 'webhook_deliveries_status_check', $c$status in ('queued','ok','failed')$c$),
    ('workflows', 'workflows_name_check', $c$char_length(name) between 1 and 120$c$),
    ('workflows', 'workflows_status_check', $c$status in ('draft','active','paused')$c$),
    ('workflows', 'workflows_trigger_kind_check', $c$trigger_kind in ('enters_view','date_reached','field_changed_to','number_crosses','form_submitted','webhook','schedule')$c$),
    ('workflow_runs', 'workflow_runs_status_check', $c$status in ('running','waiting','done','failed','cancelled')$c$),
    ('workflow_steps', 'workflow_steps_status_check', $c$status in ('queued','running','waiting','done','failed','skipped')$c$),
    ('workflow_steps', 'workflow_steps_decision_check', $c$decision in ('approved','rejected')$c$)
  ) as v(tbl, name, expr)
  loop
    if not exists (select 1 from pg_constraint where conname = r.name and conrelid = r.tbl::regclass) then
      execute format('alter table %I add constraint %I check (%s)', r.tbl, r.name, r.expr);
    end if;
  end loop;

  -- Foreign keys, named as drizzle-kit names them; skipped when the column already has one.
  for r in select * from (values
    ('alert_rules', 'workspace_id', 'workspaces', 'cascade'),
    ('alert_rule_fires', 'workspace_id', 'workspaces', 'cascade'),
    ('alert_rule_mutes', 'workspace_id', 'workspaces', 'cascade'),
    ('connections', 'workspace_id', 'workspaces', 'cascade'),
    ('connection_secrets', 'workspace_id', 'workspaces', 'cascade'),
    ('webhook_endpoints', 'workspace_id', 'workspaces', 'cascade'),
    ('connector_events', 'workspace_id', 'workspaces', 'cascade'),
    ('webhook_deliveries', 'workspace_id', 'workspaces', 'cascade'),
    ('workflows', 'workspace_id', 'workspaces', 'cascade'),
    ('workflow_versions', 'workspace_id', 'workspaces', 'cascade'),
    ('workflow_runs', 'workspace_id', 'workspaces', 'cascade'),
    ('workflow_steps', 'workspace_id', 'workspaces', 'cascade'),
    ('row_change_log', 'page_id', 'pages', 'cascade'),
    ('alert_rules', 'table_id', 'pages', 'cascade'),
    ('alert_rules', 'created_by', 'users', 'cascade'),
    ('alert_rule_fires', 'rule_id', 'alert_rules', 'cascade'),
    ('alert_rule_mutes', 'rule_id', 'alert_rules', 'cascade'),
    ('alert_rule_mutes', 'user_id', 'users', 'cascade'),
    ('connections', 'created_by', 'users', 'set null'),
    ('connection_secrets', 'connection_id', 'connections', 'cascade'),
    ('webhook_endpoints', 'target_table_id', 'pages', 'set null'),
    ('webhook_endpoints', 'created_by', 'users', 'set null'),
    ('connector_events', 'connection_id', 'connections', 'cascade'),
    ('connector_events', 'endpoint_id', 'webhook_endpoints', 'cascade'),
    ('webhook_deliveries', 'endpoint_id', 'webhook_endpoints', 'cascade'),
    ('workflows', 'published_version_id', 'workflow_versions', 'set null'),
    ('workflows', 'trigger_table_id', 'pages', 'set null'),
    ('workflows', 'created_by', 'users', 'set null'),
    ('workflow_versions', 'workflow_id', 'workflows', 'cascade'),
    ('workflow_versions', 'published_by', 'users', 'set null'),
    ('workflow_runs', 'workflow_id', 'workflows', 'cascade'),
    ('workflow_runs', 'version_id', 'workflow_versions', 'cascade'),
    ('workflow_steps', 'run_id', 'workflow_runs', 'cascade'),
    ('workflow_steps', 'assignee_id', 'users', 'set null'),
    ('workflow_steps', 'task_row_id', 'pages', 'set null')
  ) as v(tbl, col, ref, on_delete)
  loop
    if not exists (select 1 from pg_constraint k join pg_attribute a on a.attrelid = k.conrelid and a.attnum = k.conkey[1]
                   where k.conrelid = r.tbl::regclass and k.contype = 'f' and a.attname = r.col) then
      execute format('alter table %I add constraint %I foreign key (%I) references %I (id) on delete %s',
        r.tbl, r.tbl || '_' || r.col || '_' || r.ref || '_id_fk', r.col, r.ref, r.on_delete);
    end if;
  end loop;
end $$;

-- The outbox. One trigger covers every write path to a row. It runs with the writer's rights (the owner's, or pbs_app's
-- under the organisation's policies) and costs a few index probes for a table nothing watches.
-- pbs.change_source (JSON {kind,id,label}, set_config(..., true)) says a connector, webhook or workflow is writing.

-- What a rule or a webhook sees of a row: RowSnapshot in src/server/automations/events.ts.
create or replace function pbs_row_snapshot(p pages) returns jsonb language sql stable as $$
  select jsonb_build_object('title', p.title, 'props', coalesce(p.props, '{}'), 'computed', coalesce(p.computed, '{}'),
    'meta', jsonb_build_object(
      'createdAt', to_char(p.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'createdBy', p.created_by,
      'editedAt', to_char(p.last_edited_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'editedBy', p.last_edited_by,
      'number', p.row_number))
$$;

-- Is anything waiting for this table's row changes? Date rules and schedule or webhook workflows are not.
create or replace function pbs_table_watched(t uuid, w uuid) returns boolean language plpgsql stable as $$
begin
  return t is not null and (
    exists (select 1 from public.alert_rules r where r.table_id = t and r.workspace_id = w and r.status = 'active' and r.trigger_kind <> 'date_reached')
    or exists (select 1 from public.webhook_endpoints e where e.workspace_id = w and e.direction = 'out' and e.status = 'active' and t = any(e.table_ids))
    or exists (select 1 from public.workflows f where f.trigger_table_id = t and f.workspace_id = w and f.status = 'active'
               and f.trigger_kind in ('enters_view','field_changed_to','number_crosses','form_submitted')));
end $$;

create or replace function pages_outbox() returns trigger language plpgsql as $$
declare
  src jsonb := nullif(current_setting('pbs.change_source', true), '')::jsonb;
  edited boolean := true; -- the title or a cell, as opposed to only a calculation or the row's number
  changed boolean := true;
  from_table uuid; -- where the row was, and is, as a live row
  to_table uuid := case when new.deleted_at is null then new.parent_id end;
  e record;
begin
  if tg_op = 'UPDATE' then
    if old.parent_id is null and new.parent_id is null then return null; end if;
    from_table := case when old.deleted_at is null then old.parent_id end;
    edited := old.title is distinct from new.title or old.props is distinct from new.props;
    changed := edited or old.computed is distinct from new.computed or old.row_number is distinct from new.row_number;
  elsif new.parent_id is null then
    return null;
  end if;

  if src is not null and edited and new.parent_id is not null
     and exists (select 1 from public.pages p where p.id = new.parent_id and p.kind = 'database') then
    insert into public.row_change_log (workspace_id, page_id, kind, source_id, label, prop_ids, created)
    values (new.workspace_id, new.id, src->>'kind', (src->>'id')::uuid, coalesce(src->>'label', ''),
      array(
        select k from jsonb_object_keys(coalesce(new.props, '{}') || case when tg_op = 'UPDATE' then coalesce(old.props, '{}') else '{}' end) as k
        where tg_op = 'INSERT' or (old.props -> k) is distinct from (new.props -> k)
      ) || case when (tg_op = 'INSERT' and new.title <> '') or (tg_op = 'UPDATE' and old.title is distinct from new.title) then array['title'] else '{}'::text[] end,
      tg_op = 'INSERT');
  end if;

  if from_table is not distinct from to_table and not changed then return null; end if;

  -- One event for a change in place; a row that leaves one table and/or arrives in another is deleted there, created here.
  for e in
    select v.kind, v.table_id from (values
      ('row.updated', case when from_table = to_table then to_table end),
      ('row.deleted', case when from_table is distinct from to_table then from_table end),
      ('row.created', case when from_table is distinct from to_table then to_table end)
    ) as v(kind, table_id) where v.table_id is not null
  loop
    -- A column change, a recalculation it causes, a big table's pieces and a version restore rewrite rows that nobody edited:
    -- the app says so for the transaction (table-engine.ts quietRows). Rows that leave or come back still have their events.
    continue when e.kind = 'row.updated' and current_setting('pbs.quiet', true) = 'on';
    continue when not public.pbs_table_watched(e.table_id, new.workspace_id);
    continue when not exists (select 1 from public.pages p where p.id = e.table_id and p.kind = 'database');
    insert into public.outbox_events (workspace_id, table_id, row_id, kind, before, after, actor_id, source, restored)
    values (new.workspace_id, e.table_id, new.id, e.kind,
      case when e.kind <> 'row.created' then public.pbs_row_snapshot(old) end,
      case when e.kind <> 'row.deleted' then public.pbs_row_snapshot(new) end,
      -- Who did it, only where the statement says so: a recalculation, a column change, a move or a restore leaves
      -- last_edited_by naming whoever edited the row before.
      case when tg_op = 'INSERT' then new.created_by
           when e.kind = 'row.deleted' and new.deleted_at is not null then new.deleted_by
           when e.kind = 'row.updated' and old.last_edited_at is distinct from new.last_edited_at then new.last_edited_by end,
      src,
      tg_op = 'UPDATE' and e.kind = 'row.created' and old.deleted_at is not null);
  end loop;
  return null;
end $$;

drop trigger if exists pages_outbox on pages;
create trigger pages_outbox after insert or update of props, computed, title, deleted_at, parent_id, row_number on pages
  for each row execute function pages_outbox();

-- GP-1 separation, as 7.8-rls.sql (pbs_ws(), pbs_sees_pages and pbs_sees_users are made there).
create or replace function pbs_sees_alert_rules(v uuid) returns boolean language plpgsql as $$ begin return v is null or exists (select 1 from alert_rules where id = v); end $$;
create or replace function pbs_sees_connections(v uuid) returns boolean language plpgsql as $$ begin return v is null or exists (select 1 from connections where id = v); end $$;
create or replace function pbs_sees_webhook_endpoints(v uuid) returns boolean language plpgsql as $$ begin return v is null or exists (select 1 from webhook_endpoints where id = v); end $$;
create or replace function pbs_sees_workflow_runs(v uuid) returns boolean language plpgsql as $$ begin return v is null or exists (select 1 from workflow_runs where id = v); end $$;
create or replace function pbs_sees_workflow_versions(v uuid) returns boolean language plpgsql as $$ begin return v is null or exists (select 1 from workflow_versions where id = v); end $$;
create or replace function pbs_sees_workflows(v uuid) returns boolean language plpgsql as $$ begin return v is null or exists (select 1 from workflows where id = v); end $$;

grant select, insert, update, delete on outbox_events to pbs_app;
alter table outbox_events enable row level security;
drop policy if exists pbs_org on outbox_events;
create policy pbs_org on outbox_events to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws()));

grant select, insert, update, delete on row_change_log to pbs_app;
alter table row_change_log enable row level security;
drop policy if exists pbs_org on row_change_log;
create policy pbs_org on row_change_log to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_pages(page_id));

grant select, insert, update, delete on alert_rules to pbs_app;
alter table alert_rules enable row level security;
drop policy if exists pbs_org on alert_rules;
create policy pbs_org on alert_rules to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_pages(table_id)
    and pbs_sees_users(created_by));

grant select, insert, update, delete on alert_rule_fires to pbs_app;
alter table alert_rule_fires enable row level security;
drop policy if exists pbs_org on alert_rule_fires;
create policy pbs_org on alert_rule_fires to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_alert_rules(rule_id));

grant select, insert, update, delete on alert_rule_mutes to pbs_app;
alter table alert_rule_mutes enable row level security;
drop policy if exists pbs_org on alert_rule_mutes;
create policy pbs_org on alert_rule_mutes to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_alert_rules(rule_id)
    and pbs_sees_users(user_id));

grant select, insert, update, delete on connections to pbs_app;
alter table connections enable row level security;
drop policy if exists pbs_org on connections;
create policy pbs_org on connections to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_users(created_by));

grant select, insert, update, delete on connection_secrets to pbs_app;
alter table connection_secrets enable row level security;
drop policy if exists pbs_org on connection_secrets;
create policy pbs_org on connection_secrets to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_connections(connection_id));

grant select, insert, update, delete on webhook_endpoints to pbs_app;
alter table webhook_endpoints enable row level security;
drop policy if exists pbs_org on webhook_endpoints;
create policy pbs_org on webhook_endpoints to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_pages(target_table_id)
    and pbs_sees_users(created_by));

grant select, insert, update, delete on connector_events to pbs_app;
alter table connector_events enable row level security;
drop policy if exists pbs_org on connector_events;
create policy pbs_org on connector_events to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_connections(connection_id)
    and pbs_sees_webhook_endpoints(endpoint_id));

grant select, insert, update, delete on webhook_deliveries to pbs_app;
alter table webhook_deliveries enable row level security;
drop policy if exists pbs_org on webhook_deliveries;
create policy pbs_org on webhook_deliveries to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_webhook_endpoints(endpoint_id));

grant select, insert, update, delete on workflows to pbs_app;
alter table workflows enable row level security;
drop policy if exists pbs_org on workflows;
create policy pbs_org on workflows to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_pages(trigger_table_id)
    and pbs_sees_users(created_by)
    and pbs_sees_workflow_versions(published_version_id));

grant select, insert, update, delete on workflow_versions to pbs_app;
alter table workflow_versions enable row level security;
drop policy if exists pbs_org on workflow_versions;
create policy pbs_org on workflow_versions to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_users(published_by)
    and pbs_sees_workflows(workflow_id));

grant select, insert, update, delete on workflow_runs to pbs_app;
alter table workflow_runs enable row level security;
drop policy if exists pbs_org on workflow_runs;
create policy pbs_org on workflow_runs to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_workflow_versions(version_id)
    and pbs_sees_workflows(workflow_id));

grant select, insert, update, delete on workflow_steps to pbs_app;
alter table workflow_steps enable row level security;
drop policy if exists pbs_org on workflow_steps;
create policy pbs_org on workflow_steps to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_pages(task_row_id)
    and pbs_sees_users(assignee_id)
    and pbs_sees_workflow_runs(run_id));

-- 7.8's report of references across organisations held a fixed list. This reads the foreign keys between tables with a
-- pbs_org policy, so it covers these tables and later ones. Run as the owner: select * from pbs_cross_references();
create or replace function pbs_cross_references() returns table (organisation uuid, table_name text, column_name text, row_count bigint) language plpgsql as $$
declare w uuid; c record; n bigint;
begin
  for w in select id from workspaces loop
    for c in
      select t.relname::text as t, a.attname::text as col, 'pbs_sees_' || f.relname || case when b.attname = 'id' then '' else '_' || b.attname end as fn
      from pg_constraint k
      join pg_class t on t.oid = k.conrelid
      join pg_class f on f.oid = k.confrelid
      join pg_attribute a on a.attrelid = k.conrelid and a.attnum = k.conkey[1]
      join pg_attribute b on b.attrelid = k.confrelid and b.attnum = k.confkey[1]
      where k.contype = 'f' and k.connamespace = 'public'::regnamespace and cardinality(k.conkey) = 1 and f.relname <> 'workspaces'
        and exists (select 1 from pg_policy p where p.polrelid = k.conrelid and p.polname = 'pbs_org')
        and exists (select 1 from pg_policy p where p.polrelid = k.confrelid and p.polname = 'pbs_org')
        -- a key that only scopes the row to its parent has no function of its own
        and to_regproc('pbs_sees_' || f.relname || case when b.attname = 'id' then '' else '_' || b.attname end) is not null
      order by 1, 2
    loop
      perform set_config('app.workspace_id', w::text, true);
      perform set_config('role', 'pbs_app', true);
      execute format('select count(*) from %I where not %I(%I)', c.t, c.fn, c.col) into n;
      perform set_config('role', 'none', true);
      if n > 0 then organisation := w; table_name := c.t; column_name := c.col; row_count := n; return next; end if;
    end loop;
  end loop;
  perform set_config('app.workspace_id', '', true);
end $$;

-- AU-10, AU-11: an incoming call or message is stored before the provider is answered and worked on afterwards
-- (sealed; cleared once done). Safe to run again.
alter table connector_events add column if not exists work text;
alter table connector_events add column if not exists attempts smallint not null default 0;
alter table connector_events add column if not exists next_at timestamptz;
create index if not exists connector_events_due on connector_events (next_at) where next_at is not null;

-- 7.6 AC-8: an emergency sign-in link, and the 2-hour session it makes, are marked. Safe to run again.
alter table login_tokens add column if not exists emergency boolean not null default false;
alter table sessions add column if not exists emergency boolean not null default false;
