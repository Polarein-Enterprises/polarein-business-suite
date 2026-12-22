-- 7.8 GP-1: organisations are separated by the database itself (docs/general/DATABASE-SEPARATION.md).
-- Made by scripts/make-rls.ts from src/server/general/manifest.ts and the foreign keys; do not edit by hand.
-- Changes nothing for the app's own login, which owns the tables: row level security is enabled, not forced. It limits
-- the role pbs_app, which connections switch to only with PBS_RLS=1. Idempotent.
-- Apply to the dev DB:  psql postgres://localhost:5432/pbs -v ON_ERROR_STOP=1 -f docs/migrations/7.8-rls.sql
-- Live DB: only after Aman's yes, after a backup:  docker exec -i pbs-db-1 psql -U pbs -d pbs -v ON_ERROR_STOP=1 < docs/migrations/7.8-rls.sql

-- The role belongs to the whole server, so several databases may be doing this at once.
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'pbs_app') then create role pbs_app nologin; end if;
exception when duplicate_object or unique_violation then null;
end $$;
do $$ begin
  if not pg_has_role(current_user, 'pbs_app', 'member') then execute format('grant pbs_app to %I', current_user); end if;
exception when others then
  if not pg_has_role(current_user, 'pbs_app', 'member') then raise; end if;
end $$;

grant usage on schema public to pbs_app;
grant usage, select on all sequences in schema public to pbs_app;
alter default privileges in schema public grant usage, select on sequences to pbs_app;
-- No default privileges for tables: a new table is closed to pbs_app until its migration grants it and gives it a policy.

create or replace function pbs_ws() returns uuid language sql stable as $$ select nullif(current_setting('app.workspace_id', true), '')::uuid $$;

-- A write may only point at rows of the current organisation: each function looks under the target's own policy.
create or replace function pbs_sees_api_tokens(v uuid) returns boolean language plpgsql as $$ begin return v is null or exists (select 1 from api_tokens where id = v); end $$;
create or replace function pbs_sees_calendar_push_calendars(v uuid) returns boolean language plpgsql as $$ begin return v is null or exists (select 1 from calendar_push_calendars where id = v); end $$;
create or replace function pbs_sees_calendar_sources(v uuid) returns boolean language plpgsql as $$ begin return v is null or exists (select 1 from calendar_sources where id = v); end $$;
create or replace function pbs_sees_client_companies(v uuid) returns boolean language plpgsql as $$ begin return v is null or exists (select 1 from client_companies where id = v); end $$;
create or replace function pbs_sees_database_props(v uuid) returns boolean language plpgsql as $$ begin return v is null or exists (select 1 from database_props where id = v); end $$;
create or replace function pbs_sees_database_views(v uuid) returns boolean language plpgsql as $$ begin return v is null or exists (select 1 from database_views where id = v); end $$;
create or replace function pbs_sees_drive_file_links(v uuid) returns boolean language plpgsql as $$ begin return v is null or exists (select 1 from drive_file_links where id = v); end $$;
create or replace function pbs_sees_files(v uuid) returns boolean language plpgsql as $$ begin return v is null or exists (select 1 from files where id = v); end $$;
create or replace function pbs_sees_google_calendars(v uuid) returns boolean language plpgsql as $$ begin return v is null or exists (select 1 from google_calendars where id = v); end $$;
create or replace function pbs_sees_mcp_grants(v uuid) returns boolean language plpgsql as $$ begin return v is null or exists (select 1 from mcp_grants where id = v); end $$;
create or replace function pbs_sees_meeting_summaries(v uuid) returns boolean language plpgsql as $$ begin return v is null or exists (select 1 from meeting_summaries where id = v); end $$;
create or replace function pbs_sees_meeting_task_targets(v uuid) returns boolean language plpgsql as $$ begin return v is null or exists (select 1 from meeting_task_targets where id = v); end $$;
create or replace function pbs_sees_meeting_templates(v uuid) returns boolean language plpgsql as $$ begin return v is null or exists (select 1 from meeting_templates where id = v); end $$;
create or replace function pbs_sees_org_roles(v uuid) returns boolean language plpgsql as $$ begin return v is null or exists (select 1 from org_roles where id = v); end $$;
create or replace function pbs_sees_page_shares(v uuid) returns boolean language plpgsql as $$ begin return v is null or exists (select 1 from page_shares where id = v); end $$;
create or replace function pbs_sees_pages(v uuid) returns boolean language plpgsql as $$ begin return v is null or exists (select 1 from pages where id = v); end $$;
create or replace function pbs_sees_recordings(v uuid) returns boolean language plpgsql as $$ begin return v is null or exists (select 1 from recordings where id = v); end $$;
create or replace function pbs_sees_row_templates(v uuid) returns boolean language plpgsql as $$ begin return v is null or exists (select 1 from row_templates where id = v); end $$;
create or replace function pbs_sees_teams(v uuid) returns boolean language plpgsql as $$ begin return v is null or exists (select 1 from teams where id = v); end $$;
create or replace function pbs_sees_teamspaces(v uuid) returns boolean language plpgsql as $$ begin return v is null or exists (select 1 from teamspaces where id = v); end $$;
create or replace function pbs_sees_user_connections(v uuid) returns boolean language plpgsql as $$ begin return v is null or exists (select 1 from user_connections where id = v); end $$;
create or replace function pbs_sees_users(v uuid) returns boolean language plpgsql as $$ begin return v is null or exists (select 1 from users where id = v); end $$;

grant select, insert, update, delete on workspaces to pbs_app;
alter table workspaces enable row level security;
drop policy if exists pbs_org on workspaces;
create policy pbs_org on workspaces to pbs_app using (id = (select pbs_ws()))
  with check (id = (select pbs_ws()));

grant select, insert, update, delete on org_roles to pbs_app;
alter table org_roles enable row level security;
drop policy if exists pbs_org on org_roles;
create policy pbs_org on org_roles to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws()));

grant select, insert, update, delete on users to pbs_app;
alter table users enable row level security;
drop policy if exists pbs_org on users;
create policy pbs_org on users to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_client_companies(client_company_id)
    and pbs_sees_org_roles(custom_role_id));

grant select, insert, update, delete on client_companies to pbs_app;
alter table client_companies enable row level security;
drop policy if exists pbs_org on client_companies;
create policy pbs_org on client_companies to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_users(created_by));

grant select, insert, update, delete on teams to pbs_app;
alter table teams enable row level security;
drop policy if exists pbs_org on teams;
create policy pbs_org on teams to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_users(lead_user_id));

grant select, insert, update, delete on team_members to pbs_app;
alter table team_members enable row level security;
drop policy if exists pbs_org on team_members;
create policy pbs_org on team_members to pbs_app using (exists (select 1 from teams p where p.id = team_members.team_id))
  with check (exists (select 1 from teams p where p.id = team_members.team_id)
    and pbs_sees_users(user_id));

grant select, insert, update, delete on teamspaces to pbs_app;
alter table teamspaces enable row level security;
drop policy if exists pbs_org on teamspaces;
create policy pbs_org on teamspaces to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_pages(progress_table)
    and pbs_sees_users(created_by));

grant select, insert, update, delete on teamspace_resources to pbs_app;
alter table teamspace_resources enable row level security;
drop policy if exists pbs_org on teamspace_resources;
create policy pbs_org on teamspace_resources to pbs_app using (exists (select 1 from teamspaces p where p.id = teamspace_resources.teamspace_id))
  with check (exists (select 1 from teamspaces p where p.id = teamspace_resources.teamspace_id)
    and pbs_sees_users(created_by));

grant select, insert, update, delete on teamspace_members to pbs_app;
alter table teamspace_members enable row level security;
drop policy if exists pbs_org on teamspace_members;
create policy pbs_org on teamspace_members to pbs_app using (exists (select 1 from teamspaces p where p.id = teamspace_members.teamspace_id))
  with check (exists (select 1 from teamspaces p where p.id = teamspace_members.teamspace_id)
    and pbs_sees_users(user_id));

grant select, insert, update, delete on teamspace_join_requests to pbs_app;
alter table teamspace_join_requests enable row level security;
drop policy if exists pbs_org on teamspace_join_requests;
create policy pbs_org on teamspace_join_requests to pbs_app using (exists (select 1 from teamspaces p where p.id = teamspace_join_requests.teamspace_id))
  with check (exists (select 1 from teamspaces p where p.id = teamspace_join_requests.teamspace_id)
    and pbs_sees_users(handled_by)
    and pbs_sees_users(user_id));

grant select, insert, update, delete on pages to pbs_app;
alter table pages enable row level security;
drop policy if exists pbs_org on pages;
create policy pbs_org on pages to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_pages(parent_id)
    and pbs_sees_teamspaces(teamspace_id)
    and pbs_sees_users(created_by)
    and pbs_sees_users(deleted_by)
    and pbs_sees_users(last_edited_by)
    and pbs_sees_users(owner_id)
    and pbs_sees_users(page_owner_id)
    and pbs_sees_users(verified_by));

grant select, insert, update, delete on page_docs to pbs_app;
alter table page_docs enable row level security;
drop policy if exists pbs_org on page_docs;
create policy pbs_org on page_docs to pbs_app using (exists (select 1 from pages p where p.id = page_docs.page_id))
  with check (exists (select 1 from pages p where p.id = page_docs.page_id));

grant select, insert, update, delete on favorites to pbs_app;
alter table favorites enable row level security;
drop policy if exists pbs_org on favorites;
create policy pbs_org on favorites to pbs_app using (exists (select 1 from pages p where p.id = favorites.page_id))
  with check (exists (select 1 from pages p where p.id = favorites.page_id)
    and pbs_sees_users(user_id));

grant select, insert, update, delete on drive_file_links to pbs_app;
alter table drive_file_links enable row level security;
drop policy if exists pbs_org on drive_file_links;
create policy pbs_org on drive_file_links to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_users(first_linked_by));

grant select, insert, update, delete on files to pbs_app;
alter table files enable row level security;
drop policy if exists pbs_org on files;
create policy pbs_org on files to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_drive_file_links(drive_link_id)
    and pbs_sees_pages(page_id)
    and pbs_sees_users(created_by));

grant select, insert, update, delete on drive_link_pages to pbs_app;
alter table drive_link_pages enable row level security;
drop policy if exists pbs_org on drive_link_pages;
create policy pbs_org on drive_link_pages to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_drive_file_links(link_id)
    and pbs_sees_pages(page_id));

grant select, insert, update, delete on drive_folder_mappings to pbs_app;
alter table drive_folder_mappings enable row level security;
drop policy if exists pbs_org on drive_folder_mappings;
create policy pbs_org on drive_folder_mappings to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_pages(page_id)
    and pbs_sees_teamspaces(teamspace_id)
    and pbs_sees_users(set_by));

grant select, insert, update, delete on google_created_files to pbs_app;
alter table google_created_files enable row level security;
drop policy if exists pbs_org on google_created_files;
create policy pbs_org on google_created_files to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_drive_file_links(link_id)
    and pbs_sees_pages(page_id)
    and pbs_sees_users(created_by));

grant select, insert, update, delete on drive_access_requests to pbs_app;
alter table drive_access_requests enable row level security;
drop policy if exists pbs_org on drive_access_requests;
create policy pbs_org on drive_access_requests to pbs_app using (exists (select 1 from drive_file_links p where p.id = drive_access_requests.link_id))
  with check (exists (select 1 from drive_file_links p where p.id = drive_access_requests.link_id)
    and pbs_sees_pages(page_id)
    and pbs_sees_users(notified_user_id)
    and pbs_sees_users(requester_user_id));

grant select, insert, update, delete on file_moves to pbs_app;
alter table file_moves enable row level security;
drop policy if exists pbs_org on file_moves;
create policy pbs_org on file_moves to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_files(file_id)
    and pbs_sees_users(requested_by));

grant select, insert, update, delete on workspace_options to pbs_app;
alter table workspace_options enable row level security;
drop policy if exists pbs_org on workspace_options;
create policy pbs_org on workspace_options to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_users(created_by));

grant select, insert, update, delete on database_props to pbs_app;
alter table database_props enable row level security;
drop policy if exists pbs_org on database_props;
create policy pbs_org on database_props to pbs_app using (exists (select 1 from pages p where p.id = database_props.database_page_id))
  with check (exists (select 1 from pages p where p.id = database_props.database_page_id));

grant select, insert, update, delete on database_views to pbs_app;
alter table database_views enable row level security;
drop policy if exists pbs_org on database_views;
create policy pbs_org on database_views to pbs_app using (exists (select 1 from pages p where p.id = database_views.database_page_id))
  with check (exists (select 1 from pages p where p.id = database_views.database_page_id)
    and pbs_sees_pages(host_page_id)
    and pbs_sees_users(created_by)
    and pbs_sees_users(owner_id));

grant select, insert, update, delete on view_shares to pbs_app;
alter table view_shares enable row level security;
drop policy if exists pbs_org on view_shares;
create policy pbs_org on view_shares to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_database_views(view_id)
    and pbs_sees_teams(team_id)
    and pbs_sees_users(created_by)
    and pbs_sees_users(user_id));

grant select, insert, update, delete on client_view_scopes to pbs_app;
alter table client_view_scopes enable row level security;
drop policy if exists pbs_org on client_view_scopes;
create policy pbs_org on client_view_scopes to pbs_app using (exists (select 1 from view_shares p where p.id = client_view_scopes.view_share_id))
  with check (exists (select 1 from view_shares p where p.id = client_view_scopes.view_share_id)
    and pbs_sees_users(created_by));

grant select, insert, update, delete on db_templates to pbs_app;
alter table db_templates enable row level security;
drop policy if exists pbs_org on db_templates;
create policy pbs_org on db_templates to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_users(created_by));

grant select, insert, update, delete on table_versions to pbs_app;
alter table table_versions enable row level security;
drop policy if exists pbs_org on table_versions;
create policy pbs_org on table_versions to pbs_app using (exists (select 1 from pages p where p.id = table_versions.database_page_id))
  with check (exists (select 1 from pages p where p.id = table_versions.database_page_id)
    and pbs_sees_users(created_by));

grant select, insert, update, delete on page_versions to pbs_app;
alter table page_versions enable row level security;
drop policy if exists pbs_org on page_versions;
create policy pbs_org on page_versions to pbs_app using (exists (select 1 from pages p where p.id = page_versions.page_id))
  with check (exists (select 1 from pages p where p.id = page_versions.page_id));

grant select, insert, update, delete on page_templates to pbs_app;
alter table page_templates enable row level security;
drop policy if exists pbs_org on page_templates;
create policy pbs_org on page_templates to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_users(created_by));

grant select, insert, update, delete on saved_components to pbs_app;
alter table saved_components enable row level security;
drop policy if exists pbs_org on saved_components;
create policy pbs_org on saved_components to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_users(created_by));

grant select, insert, update, delete on row_templates to pbs_app;
alter table row_templates enable row level security;
drop policy if exists pbs_org on row_templates;
create policy pbs_org on row_templates to pbs_app using (exists (select 1 from pages p where p.id = row_templates.database_page_id))
  with check (exists (select 1 from pages p where p.id = row_templates.database_page_id)
    and pbs_sees_database_views(view_id)
    and pbs_sees_pages(content_page_id)
    and pbs_sees_users(created_by));

grant select, insert, update, delete on database_forms to pbs_app;
alter table database_forms enable row level security;
drop policy if exists pbs_org on database_forms;
create policy pbs_org on database_forms to pbs_app using (exists (select 1 from pages p where p.id = database_forms.database_page_id))
  with check (exists (select 1 from pages p where p.id = database_forms.database_page_id)
    and pbs_sees_row_templates(row_template_id)
    and pbs_sees_users(created_by));

grant select, insert, update, delete on form_submissions to pbs_app;
alter table form_submissions enable row level security;
drop policy if exists pbs_org on form_submissions;
create policy pbs_org on form_submissions to pbs_app using (exists (select 1 from database_forms p where p.id = form_submissions.form_id))
  with check (exists (select 1 from database_forms p where p.id = form_submissions.form_id)
    and pbs_sees_pages(row_id)
    and pbs_sees_users(submitted_by));

grant select, insert, update, delete on recurrences to pbs_app;
alter table recurrences enable row level security;
drop policy if exists pbs_org on recurrences;
create policy pbs_org on recurrences to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_pages(database_page_id)
    and pbs_sees_pages(row_id)
    and pbs_sees_users(owner_id));

grant select, insert, update, delete on recurrence_runs to pbs_app;
alter table recurrence_runs enable row level security;
drop policy if exists pbs_org on recurrence_runs;
create policy pbs_org on recurrence_runs to pbs_app using (exists (select 1 from recurrences p where p.id = recurrence_runs.recurrence_id))
  with check (exists (select 1 from recurrences p where p.id = recurrence_runs.recurrence_id)
    and pbs_sees_pages(row_id));

grant select, insert, update, delete on row_links to pbs_app;
alter table row_links enable row level security;
drop policy if exists pbs_org on row_links;
create policy pbs_org on row_links to pbs_app using (exists (select 1 from pages p where p.id = row_links.from_row_id))
  with check (exists (select 1 from pages p where p.id = row_links.from_row_id)
    and pbs_sees_database_props(prop_id)
    and pbs_sees_pages(to_row_id)
    and pbs_sees_users(created_by));

grant select, insert, update, delete on object_links to pbs_app;
alter table object_links enable row level security;
drop policy if exists pbs_org on object_links;
create policy pbs_org on object_links to pbs_app using (exists (select 1 from pages p where p.id = object_links.from_row_id))
  with check (exists (select 1 from pages p where p.id = object_links.from_row_id)
    and pbs_sees_database_props(prop_id)
    and pbs_sees_teamspaces(teamspace_id)
    and pbs_sees_users(created_by)
    and pbs_sees_users(user_id));

grant select, insert, update, delete on status_transitions to pbs_app;
alter table status_transitions enable row level security;
drop policy if exists pbs_org on status_transitions;
create policy pbs_org on status_transitions to pbs_app using (exists (select 1 from pages p where p.id = status_transitions.page_id))
  with check (exists (select 1 from pages p where p.id = status_transitions.page_id)
    and pbs_sees_users(by));

grant select, insert, update, delete on page_origins to pbs_app;
alter table page_origins enable row level security;
drop policy if exists pbs_org on page_origins;
create policy pbs_org on page_origins to pbs_app using (exists (select 1 from pages p where p.id = page_origins.page_id))
  with check (exists (select 1 from pages p where p.id = page_origins.page_id));

grant select, insert, update, delete on row_person_state to pbs_app;
alter table row_person_state enable row level security;
drop policy if exists pbs_org on row_person_state;
create policy pbs_org on row_person_state to pbs_app using (exists (select 1 from pages p where p.id = row_person_state.page_id))
  with check (exists (select 1 from pages p where p.id = row_person_state.page_id));

grant select, insert, update, delete on notifications to pbs_app;
alter table notifications enable row level security;
drop policy if exists pbs_org on notifications;
create policy pbs_org on notifications to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_pages(page_id)
    and pbs_sees_users(actor_id)
    and pbs_sees_users(user_id));

grant select, insert, update, delete on reminders to pbs_app;
alter table reminders enable row level security;
drop policy if exists pbs_org on reminders;
create policy pbs_org on reminders to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_pages(page_id)
    and pbs_sees_users(user_id));

grant select, insert, update, delete on page_views to pbs_app;
alter table page_views enable row level security;
drop policy if exists pbs_org on page_views;
create policy pbs_org on page_views to pbs_app using (exists (select 1 from pages p where p.id = page_views.page_id))
  with check (exists (select 1 from pages p where p.id = page_views.page_id)
    and pbs_sees_users(user_id));

grant select, insert, update, delete on page_stats to pbs_app;
alter table page_stats enable row level security;
drop policy if exists pbs_org on page_stats;
create policy pbs_org on page_stats to pbs_app using (exists (select 1 from pages p where p.id = page_stats.page_id))
  with check (exists (select 1 from pages p where p.id = page_stats.page_id)
    and pbs_sees_users(last_edited_by)
    and pbs_sees_users(last_viewed_by));

grant select, insert, update, delete on page_person_stats to pbs_app;
alter table page_person_stats enable row level security;
drop policy if exists pbs_org on page_person_stats;
create policy pbs_org on page_person_stats to pbs_app using (exists (select 1 from pages p where p.id = page_person_stats.page_id))
  with check (exists (select 1 from pages p where p.id = page_person_stats.page_id)
    and pbs_sees_users(user_id));

grant select, insert, update, delete on follows to pbs_app;
alter table follows enable row level security;
drop policy if exists pbs_org on follows;
create policy pbs_org on follows to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_pages(page_id)
    and pbs_sees_users(user_id));

grant select, insert, update, delete on proof_assets to pbs_app;
alter table proof_assets enable row level security;
drop policy if exists pbs_org on proof_assets;
create policy pbs_org on proof_assets to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_pages(page_id)
    and pbs_sees_users(created_by));

grant select, insert, update, delete on proof_versions to pbs_app;
alter table proof_versions enable row level security;
drop policy if exists pbs_org on proof_versions;
create policy pbs_org on proof_versions to pbs_app using (exists (select 1 from proof_assets p where p.id = proof_versions.asset_id))
  with check (exists (select 1 from proof_assets p where p.id = proof_versions.asset_id)
    and pbs_sees_files(file_id)
    and pbs_sees_users(created_by));

grant select, insert, update, delete on proof_pins to pbs_app;
alter table proof_pins enable row level security;
drop policy if exists pbs_org on proof_pins;
create policy pbs_org on proof_pins to pbs_app using (exists (select 1 from proof_versions p where p.id = proof_pins.version_id))
  with check (exists (select 1 from proof_versions p where p.id = proof_pins.version_id)
    and pbs_sees_users(created_by)
    and pbs_sees_users(resolved_by));

grant select, insert, update, delete on proof_comments to pbs_app;
alter table proof_comments enable row level security;
drop policy if exists pbs_org on proof_comments;
create policy pbs_org on proof_comments to pbs_app using (exists (select 1 from proof_pins p where p.id = proof_comments.pin_id))
  with check (exists (select 1 from proof_pins p where p.id = proof_comments.pin_id)
    and pbs_sees_users(created_by));

grant select, insert, update, delete on page_shares to pbs_app;
alter table page_shares enable row level security;
drop policy if exists pbs_org on page_shares;
create policy pbs_org on page_shares to pbs_app using (exists (select 1 from pages p where p.id = page_shares.page_id))
  with check (exists (select 1 from pages p where p.id = page_shares.page_id)
    and pbs_sees_teams(team_id)
    and pbs_sees_teamspaces(teamspace_id)
    and pbs_sees_users(created_by)
    and pbs_sees_users(user_id));

grant select, insert, update, delete on share_links to pbs_app;
alter table share_links enable row level security;
drop policy if exists pbs_org on share_links;
create policy pbs_org on share_links to pbs_app using (exists (select 1 from pages p where p.id = share_links.page_id))
  with check (exists (select 1 from pages p where p.id = share_links.page_id)
    and pbs_sees_users(created_by));

grant select, insert, update, delete on page_access_requests to pbs_app;
alter table page_access_requests enable row level security;
drop policy if exists pbs_org on page_access_requests;
create policy pbs_org on page_access_requests to pbs_app using (exists (select 1 from pages p where p.id = page_access_requests.page_id))
  with check (exists (select 1 from pages p where p.id = page_access_requests.page_id)
    and pbs_sees_users(resolved_by)
    and pbs_sees_users(user_id));

grant select, insert, update, delete on share_link_redemptions to pbs_app;
alter table share_link_redemptions enable row level security;
drop policy if exists pbs_org on share_link_redemptions;
create policy pbs_org on share_link_redemptions to pbs_app using (exists (select 1 from share_links p where p.id = share_link_redemptions.link_id))
  with check (exists (select 1 from share_links p where p.id = share_link_redemptions.link_id)
    and pbs_sees_users(user_id));

grant select, insert, update, delete on audit_log to pbs_app;
alter table audit_log enable row level security;
drop policy if exists pbs_org on audit_log;
create policy pbs_org on audit_log to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_pages(page_id)
    and pbs_sees_users(actor_id));

grant select, insert, update, delete on outbox to pbs_app;
alter table outbox enable row level security;
drop policy if exists pbs_org on outbox;
create policy pbs_org on outbox to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_pages(page_id)
    and pbs_sees_users(sender_id));

grant select, insert, update, delete on meeting_task_targets to pbs_app;
alter table meeting_task_targets enable row level security;
drop policy if exists pbs_org on meeting_task_targets;
create policy pbs_org on meeting_task_targets to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_pages(table_id)
    and pbs_sees_users(created_by));

grant select, insert, update, delete on meeting_templates to pbs_app;
alter table meeting_templates enable row level security;
drop policy if exists pbs_org on meeting_templates;
create policy pbs_org on meeting_templates to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_meeting_task_targets(default_task_target_id)
    and pbs_sees_users(created_by)
    and pbs_sees_users(updated_by));

grant select, insert, update, delete on meetings to pbs_app;
alter table meetings enable row level security;
drop policy if exists pbs_org on meetings;
create policy pbs_org on meetings to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_meeting_templates(template_id)
    and pbs_sees_pages(id)
    and pbs_sees_pages(linked_page_id)
    and pbs_sees_teamspaces(teamspace_id)
    and pbs_sees_users(consent_ack_by)
    and pbs_sees_users(owner_user_id)
    and pbs_sees_users(platform_created_by));

grant select, insert, update, delete on meeting_attendees to pbs_app;
alter table meeting_attendees enable row level security;
drop policy if exists pbs_org on meeting_attendees;
create policy pbs_org on meeting_attendees to pbs_app using (exists (select 1 from meetings p where p.id = meeting_attendees.meeting_id))
  with check (exists (select 1 from meetings p where p.id = meeting_attendees.meeting_id)
    and pbs_sees_users(added_by)
    and pbs_sees_users(guest_user_id)
    and pbs_sees_users(user_id));

grant select, insert, update, delete on meeting_notes to pbs_app;
alter table meeting_notes enable row level security;
drop policy if exists pbs_org on meeting_notes;
create policy pbs_org on meeting_notes to pbs_app using (exists (select 1 from meetings p where p.id = meeting_notes.meeting_id))
  with check (exists (select 1 from meetings p where p.id = meeting_notes.meeting_id)
    and pbs_sees_users(user_id));

grant select, insert, update, delete on recordings to pbs_app;
alter table recordings enable row level security;
drop policy if exists pbs_org on recordings;
create policy pbs_org on recordings to pbs_app using (exists (select 1 from meetings p where p.id = recordings.meeting_id))
  with check (exists (select 1 from meetings p where p.id = recordings.meeting_id)
    and pbs_sees_users(deletion_confirmed_by));

grant select, insert, update, delete on recording_chunks to pbs_app;
alter table recording_chunks enable row level security;
drop policy if exists pbs_org on recording_chunks;
create policy pbs_org on recording_chunks to pbs_app using (exists (select 1 from recordings p where p.id = recording_chunks.recording_id))
  with check (exists (select 1 from recordings p where p.id = recording_chunks.recording_id));

grant select, insert, update, delete on recording_gaps to pbs_app;
alter table recording_gaps enable row level security;
drop policy if exists pbs_org on recording_gaps;
create policy pbs_org on recording_gaps to pbs_app using (exists (select 1 from recordings p where p.id = recording_gaps.recording_id))
  with check (exists (select 1 from recordings p where p.id = recording_gaps.recording_id));

grant select, insert, update, delete on transcripts to pbs_app;
alter table transcripts enable row level security;
drop policy if exists pbs_org on transcripts;
create policy pbs_org on transcripts to pbs_app using (exists (select 1 from meetings p where p.id = transcripts.meeting_id))
  with check (exists (select 1 from meetings p where p.id = transcripts.meeting_id));

grant select, insert, update, delete on transcript_segments to pbs_app;
alter table transcript_segments enable row level security;
drop policy if exists pbs_org on transcript_segments;
create policy pbs_org on transcript_segments to pbs_app using (exists (select 1 from transcripts p where p.id = transcript_segments.transcript_id))
  with check (exists (select 1 from transcripts p where p.id = transcript_segments.transcript_id)
    and pbs_sees_recordings(recording_id)
    and pbs_sees_users(edited_by));

grant select, insert, update, delete on meeting_summaries to pbs_app;
alter table meeting_summaries enable row level security;
drop policy if exists pbs_org on meeting_summaries;
create policy pbs_org on meeting_summaries to pbs_app using (exists (select 1 from meetings p where p.id = meeting_summaries.meeting_id))
  with check (exists (select 1 from meetings p where p.id = meeting_summaries.meeting_id)
    and pbs_sees_users(edited_by)
    and pbs_sees_users(requested_by));

grant select, insert, update, delete on meeting_action_items to pbs_app;
alter table meeting_action_items enable row level security;
drop policy if exists pbs_org on meeting_action_items;
create policy pbs_org on meeting_action_items to pbs_app using (exists (select 1 from meetings p where p.id = meeting_action_items.meeting_id))
  with check (exists (select 1 from meetings p where p.id = meeting_action_items.meeting_id)
    and pbs_sees_meeting_summaries(summary_id)
    and pbs_sees_meeting_task_targets(task_target_id)
    and pbs_sees_pages(task_row_id)
    and pbs_sees_teamspaces(suggested_teamspace_id)
    and pbs_sees_teamspaces(teamspace_id)
    and pbs_sees_users(confirmed_by)
    and pbs_sees_users(created_by)
    and pbs_sees_users(done_by)
    and pbs_sees_users(owner_user_id)
    and pbs_sees_users(sent_by)
    and pbs_sees_users(suggested_to));

grant select, insert, update, delete on teamspace_task_tables to pbs_app;
alter table teamspace_task_tables enable row level security;
drop policy if exists pbs_org on teamspace_task_tables;
create policy pbs_org on teamspace_task_tables to pbs_app using (exists (select 1 from teamspaces p where p.id = teamspace_task_tables.teamspace_id))
  with check (exists (select 1 from teamspaces p where p.id = teamspace_task_tables.teamspace_id)
    and pbs_sees_pages(table_id)
    and pbs_sees_users(set_by));

grant select, insert, update, delete on meeting_share_scopes to pbs_app;
alter table meeting_share_scopes enable row level security;
drop policy if exists pbs_org on meeting_share_scopes;
create policy pbs_org on meeting_share_scopes to pbs_app using (exists (select 1 from meetings p where p.id = meeting_share_scopes.meeting_id))
  with check (exists (select 1 from meetings p where p.id = meeting_share_scopes.meeting_id)
    and pbs_sees_page_shares(share_id)
    and pbs_sees_users(created_by));

grant select, insert, update, delete on voice_profiles to pbs_app;
alter table voice_profiles enable row level security;
drop policy if exists pbs_org on voice_profiles;
create policy pbs_org on voice_profiles to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_users(user_id));

grant select, insert, update, delete on integration_credentials to pbs_app;
alter table integration_credentials enable row level security;
drop policy if exists pbs_org on integration_credentials;
create policy pbs_org on integration_credentials to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_users(updated_by));

grant select, insert, update, delete on user_connections to pbs_app;
alter table user_connections enable row level security;
drop policy if exists pbs_org on user_connections;
create policy pbs_org on user_connections to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_users(user_id));

grant select, insert, update, delete on drive_access_cache to pbs_app;
alter table drive_access_cache enable row level security;
drop policy if exists pbs_org on drive_access_cache;
create policy pbs_org on drive_access_cache to pbs_app using (exists (select 1 from user_connections p where p.id = drive_access_cache.connection_id))
  with check (exists (select 1 from user_connections p where p.id = drive_access_cache.connection_id));

grant select, insert, update, delete on google_calendars to pbs_app;
alter table google_calendars enable row level security;
drop policy if exists pbs_org on google_calendars;
create policy pbs_org on google_calendars to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_user_connections(connection_id)
    and pbs_sees_users(user_id));

grant select, insert, update, delete on calendar_events to pbs_app;
alter table calendar_events enable row level security;
drop policy if exists pbs_org on calendar_events;
create policy pbs_org on calendar_events to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_google_calendars(calendar_id));

grant select, insert, update, delete on calendar_push_calendars to pbs_app;
alter table calendar_push_calendars enable row level security;
drop policy if exists pbs_org on calendar_push_calendars;
create policy pbs_org on calendar_push_calendars to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_user_connections(owner_connection_id)
    and pbs_sees_users(created_by));

grant select, insert, update, delete on calendar_sources to pbs_app;
alter table calendar_sources enable row level security;
drop policy if exists pbs_org on calendar_sources;
create policy pbs_org on calendar_sources to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_calendar_push_calendars(push_calendar_id)
    and pbs_sees_users(created_by)
    and pbs_sees_users(updated_by));

grant select, insert, update, delete on calendar_push_items to pbs_app;
alter table calendar_push_items enable row level security;
drop policy if exists pbs_org on calendar_push_items;
create policy pbs_org on calendar_push_items to pbs_app using (exists (select 1 from calendar_sources p where p.id = calendar_push_items.source_id))
  with check (exists (select 1 from calendar_sources p where p.id = calendar_push_items.source_id)
    and pbs_sees_calendar_push_calendars(push_calendar_id));

grant select, insert, update, delete on calendar_prefs to pbs_app;
alter table calendar_prefs enable row level security;
drop policy if exists pbs_org on calendar_prefs;
create policy pbs_org on calendar_prefs to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_calendar_sources(task_source_id)
    and pbs_sees_google_calendars(default_event_calendar_id)
    and pbs_sees_users(user_id));

grant select, insert, update, delete on calendar_working_hours to pbs_app;
alter table calendar_working_hours enable row level security;
drop policy if exists pbs_org on calendar_working_hours;
create policy pbs_org on calendar_working_hours to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_users(user_id));

grant select, insert, update, delete on search_documents to pbs_app;
alter table search_documents enable row level security;
drop policy if exists pbs_org on search_documents;
create policy pbs_org on search_documents to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws()));

grant select, insert, update, delete on search_index_state to pbs_app;
alter table search_index_state enable row level security;
drop policy if exists pbs_org on search_index_state;
create policy pbs_org on search_index_state to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws()));

grant select, insert, update, delete on notification_preferences to pbs_app;
alter table notification_preferences enable row level security;
drop policy if exists pbs_org on notification_preferences;
create policy pbs_org on notification_preferences to pbs_app using (exists (select 1 from users p where p.id = notification_preferences.user_id))
  with check (exists (select 1 from users p where p.id = notification_preferences.user_id));

grant select, insert, update, delete on push_subscriptions to pbs_app;
alter table push_subscriptions enable row level security;
drop policy if exists pbs_org on push_subscriptions;
create policy pbs_org on push_subscriptions to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_users(user_id));

grant select, insert, update, delete on platform_settings to pbs_app;
alter table platform_settings enable row level security;
drop policy if exists pbs_org on platform_settings;
create policy pbs_org on platform_settings to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws()));

grant select, insert, update, delete on api_tokens to pbs_app;
alter table api_tokens enable row level security;
drop policy if exists pbs_org on api_tokens;
create policy pbs_org on api_tokens to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_users(created_by)
    and pbs_sees_users(owner_id)
    and pbs_sees_users(revoked_by));

grant select, insert, update, delete on api_token_scopes to pbs_app;
alter table api_token_scopes enable row level security;
drop policy if exists pbs_org on api_token_scopes;
create policy pbs_org on api_token_scopes to pbs_app using (exists (select 1 from api_tokens p where p.id = api_token_scopes.token_id))
  with check (exists (select 1 from api_tokens p where p.id = api_token_scopes.token_id)
    and pbs_sees_pages(table_id)
    and pbs_sees_teamspaces(teamspace_id));

grant select, insert, update, delete on mcp_grants to pbs_app;
alter table mcp_grants enable row level security;
drop policy if exists pbs_org on mcp_grants;
create policy pbs_org on mcp_grants to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_users(revoked_by)
    and pbs_sees_users(user_id));

grant select, insert, update, delete on oauth_consents to pbs_app;
alter table oauth_consents enable row level security;
drop policy if exists pbs_org on oauth_consents;
create policy pbs_org on oauth_consents to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_users(user_id));

grant select, insert, update, delete on api_call_log to pbs_app;
alter table api_call_log enable row level security;
drop policy if exists pbs_org on api_call_log;
create policy pbs_org on api_call_log to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_api_tokens(token_id)
    and pbs_sees_mcp_grants(grant_id)
    and pbs_sees_users(user_id));

grant select, insert, update, delete on api_idempotency to pbs_app;
alter table api_idempotency enable row level security;
drop policy if exists pbs_org on api_idempotency;
create policy pbs_org on api_idempotency to pbs_app using (exists (select 1 from api_tokens p where p.id = api_idempotency.token_id))
  with check (exists (select 1 from api_tokens p where p.id = api_idempotency.token_id));

grant select, insert, update, delete on invitations to pbs_app;
alter table invitations enable row level security;
drop policy if exists pbs_org on invitations;
create policy pbs_org on invitations to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_users(invited_by)
    and pbs_sees_users(revoked_by)
    and pbs_sees_users(user_id));

grant select, insert, update, delete on invitation_teamspaces to pbs_app;
alter table invitation_teamspaces enable row level security;
drop policy if exists pbs_org on invitation_teamspaces;
create policy pbs_org on invitation_teamspaces to pbs_app using (exists (select 1 from invitations p where p.id = invitation_teamspaces.invitation_id))
  with check (exists (select 1 from invitations p where p.id = invitation_teamspaces.invitation_id)
    and pbs_sees_teamspaces(teamspace_id));

grant select, insert, update, delete on onboarding_state to pbs_app;
alter table onboarding_state enable row level security;
drop policy if exists pbs_org on onboarding_state;
create policy pbs_org on onboarding_state to pbs_app using (exists (select 1 from users p where p.id = onboarding_state.user_id))
  with check (exists (select 1 from users p where p.id = onboarding_state.user_id));

grant select, insert, update, delete on workspace_exports to pbs_app;
alter table workspace_exports enable row level security;
drop policy if exists pbs_org on workspace_exports;
create policy pbs_org on workspace_exports to pbs_app using (workspace_id = (select pbs_ws()))
  with check (workspace_id = (select pbs_ws())
    and pbs_sees_users(requested_by));

-- Installation-wide tables: only what a request needs. No row level security, so the grant is the whole rule.
grant select, insert, update, delete on form_rate_limits to pbs_app;
grant select, insert on meeting_jobs to pbs_app;
grant select, insert, update on mcp_oauth_clients to pbs_app;
grant select on service_heartbeats to pbs_app;

-- Before switching on: references that cross organisations, which pbs_app could no longer update. Run as the owner:
--   select * from pbs_cross_references();
create or replace function pbs_cross_references() returns table (organisation uuid, table_name text, column_name text, row_count bigint) language plpgsql as $$
declare w uuid; c record; n bigint;
begin
  for w in select id from workspaces loop
    for c in select * from (values
      ('api_call_log', 'grant_id', 'pbs_sees_mcp_grants'),
      ('api_call_log', 'token_id', 'pbs_sees_api_tokens'),
      ('api_call_log', 'user_id', 'pbs_sees_users'),
      ('api_token_scopes', 'table_id', 'pbs_sees_pages'),
      ('api_token_scopes', 'teamspace_id', 'pbs_sees_teamspaces'),
      ('api_tokens', 'created_by', 'pbs_sees_users'),
      ('api_tokens', 'owner_id', 'pbs_sees_users'),
      ('api_tokens', 'revoked_by', 'pbs_sees_users'),
      ('audit_log', 'actor_id', 'pbs_sees_users'),
      ('audit_log', 'page_id', 'pbs_sees_pages'),
      ('calendar_events', 'calendar_id', 'pbs_sees_google_calendars'),
      ('calendar_prefs', 'default_event_calendar_id', 'pbs_sees_google_calendars'),
      ('calendar_prefs', 'task_source_id', 'pbs_sees_calendar_sources'),
      ('calendar_prefs', 'user_id', 'pbs_sees_users'),
      ('calendar_push_calendars', 'created_by', 'pbs_sees_users'),
      ('calendar_push_calendars', 'owner_connection_id', 'pbs_sees_user_connections'),
      ('calendar_push_items', 'push_calendar_id', 'pbs_sees_calendar_push_calendars'),
      ('calendar_sources', 'created_by', 'pbs_sees_users'),
      ('calendar_sources', 'push_calendar_id', 'pbs_sees_calendar_push_calendars'),
      ('calendar_sources', 'updated_by', 'pbs_sees_users'),
      ('calendar_working_hours', 'user_id', 'pbs_sees_users'),
      ('client_companies', 'created_by', 'pbs_sees_users'),
      ('client_view_scopes', 'created_by', 'pbs_sees_users'),
      ('database_forms', 'created_by', 'pbs_sees_users'),
      ('database_forms', 'row_template_id', 'pbs_sees_row_templates'),
      ('database_views', 'created_by', 'pbs_sees_users'),
      ('database_views', 'host_page_id', 'pbs_sees_pages'),
      ('database_views', 'owner_id', 'pbs_sees_users'),
      ('db_templates', 'created_by', 'pbs_sees_users'),
      ('drive_access_requests', 'notified_user_id', 'pbs_sees_users'),
      ('drive_access_requests', 'page_id', 'pbs_sees_pages'),
      ('drive_access_requests', 'requester_user_id', 'pbs_sees_users'),
      ('drive_file_links', 'first_linked_by', 'pbs_sees_users'),
      ('drive_folder_mappings', 'page_id', 'pbs_sees_pages'),
      ('drive_folder_mappings', 'set_by', 'pbs_sees_users'),
      ('drive_folder_mappings', 'teamspace_id', 'pbs_sees_teamspaces'),
      ('drive_link_pages', 'link_id', 'pbs_sees_drive_file_links'),
      ('drive_link_pages', 'page_id', 'pbs_sees_pages'),
      ('favorites', 'user_id', 'pbs_sees_users'),
      ('file_moves', 'file_id', 'pbs_sees_files'),
      ('file_moves', 'requested_by', 'pbs_sees_users'),
      ('files', 'created_by', 'pbs_sees_users'),
      ('files', 'drive_link_id', 'pbs_sees_drive_file_links'),
      ('files', 'page_id', 'pbs_sees_pages'),
      ('follows', 'page_id', 'pbs_sees_pages'),
      ('follows', 'user_id', 'pbs_sees_users'),
      ('form_submissions', 'row_id', 'pbs_sees_pages'),
      ('form_submissions', 'submitted_by', 'pbs_sees_users'),
      ('google_calendars', 'connection_id', 'pbs_sees_user_connections'),
      ('google_calendars', 'user_id', 'pbs_sees_users'),
      ('google_created_files', 'created_by', 'pbs_sees_users'),
      ('google_created_files', 'link_id', 'pbs_sees_drive_file_links'),
      ('google_created_files', 'page_id', 'pbs_sees_pages'),
      ('integration_credentials', 'updated_by', 'pbs_sees_users'),
      ('invitation_teamspaces', 'teamspace_id', 'pbs_sees_teamspaces'),
      ('invitations', 'invited_by', 'pbs_sees_users'),
      ('invitations', 'revoked_by', 'pbs_sees_users'),
      ('invitations', 'user_id', 'pbs_sees_users'),
      ('mcp_grants', 'revoked_by', 'pbs_sees_users'),
      ('mcp_grants', 'user_id', 'pbs_sees_users'),
      ('meeting_action_items', 'confirmed_by', 'pbs_sees_users'),
      ('meeting_action_items', 'created_by', 'pbs_sees_users'),
      ('meeting_action_items', 'done_by', 'pbs_sees_users'),
      ('meeting_action_items', 'owner_user_id', 'pbs_sees_users'),
      ('meeting_action_items', 'sent_by', 'pbs_sees_users'),
      ('meeting_action_items', 'suggested_teamspace_id', 'pbs_sees_teamspaces'),
      ('meeting_action_items', 'suggested_to', 'pbs_sees_users'),
      ('meeting_action_items', 'summary_id', 'pbs_sees_meeting_summaries'),
      ('meeting_action_items', 'task_row_id', 'pbs_sees_pages'),
      ('meeting_action_items', 'task_target_id', 'pbs_sees_meeting_task_targets'),
      ('meeting_action_items', 'teamspace_id', 'pbs_sees_teamspaces'),
      ('meeting_attendees', 'added_by', 'pbs_sees_users'),
      ('meeting_attendees', 'guest_user_id', 'pbs_sees_users'),
      ('meeting_attendees', 'user_id', 'pbs_sees_users'),
      ('meeting_notes', 'user_id', 'pbs_sees_users'),
      ('meeting_share_scopes', 'created_by', 'pbs_sees_users'),
      ('meeting_share_scopes', 'share_id', 'pbs_sees_page_shares'),
      ('meeting_summaries', 'edited_by', 'pbs_sees_users'),
      ('meeting_summaries', 'requested_by', 'pbs_sees_users'),
      ('meeting_task_targets', 'created_by', 'pbs_sees_users'),
      ('meeting_task_targets', 'table_id', 'pbs_sees_pages'),
      ('meeting_templates', 'created_by', 'pbs_sees_users'),
      ('meeting_templates', 'default_task_target_id', 'pbs_sees_meeting_task_targets'),
      ('meeting_templates', 'updated_by', 'pbs_sees_users'),
      ('meetings', 'consent_ack_by', 'pbs_sees_users'),
      ('meetings', 'id', 'pbs_sees_pages'),
      ('meetings', 'linked_page_id', 'pbs_sees_pages'),
      ('meetings', 'owner_user_id', 'pbs_sees_users'),
      ('meetings', 'platform_created_by', 'pbs_sees_users'),
      ('meetings', 'teamspace_id', 'pbs_sees_teamspaces'),
      ('meetings', 'template_id', 'pbs_sees_meeting_templates'),
      ('notifications', 'actor_id', 'pbs_sees_users'),
      ('notifications', 'page_id', 'pbs_sees_pages'),
      ('notifications', 'user_id', 'pbs_sees_users'),
      ('oauth_consents', 'user_id', 'pbs_sees_users'),
      ('object_links', 'created_by', 'pbs_sees_users'),
      ('object_links', 'prop_id', 'pbs_sees_database_props'),
      ('object_links', 'teamspace_id', 'pbs_sees_teamspaces'),
      ('object_links', 'user_id', 'pbs_sees_users'),
      ('outbox', 'page_id', 'pbs_sees_pages'),
      ('outbox', 'sender_id', 'pbs_sees_users'),
      ('page_access_requests', 'resolved_by', 'pbs_sees_users'),
      ('page_access_requests', 'user_id', 'pbs_sees_users'),
      ('page_person_stats', 'user_id', 'pbs_sees_users'),
      ('page_shares', 'created_by', 'pbs_sees_users'),
      ('page_shares', 'team_id', 'pbs_sees_teams'),
      ('page_shares', 'teamspace_id', 'pbs_sees_teamspaces'),
      ('page_shares', 'user_id', 'pbs_sees_users'),
      ('page_stats', 'last_edited_by', 'pbs_sees_users'),
      ('page_stats', 'last_viewed_by', 'pbs_sees_users'),
      ('page_templates', 'created_by', 'pbs_sees_users'),
      ('page_views', 'user_id', 'pbs_sees_users'),
      ('pages', 'created_by', 'pbs_sees_users'),
      ('pages', 'deleted_by', 'pbs_sees_users'),
      ('pages', 'last_edited_by', 'pbs_sees_users'),
      ('pages', 'owner_id', 'pbs_sees_users'),
      ('pages', 'page_owner_id', 'pbs_sees_users'),
      ('pages', 'parent_id', 'pbs_sees_pages'),
      ('pages', 'teamspace_id', 'pbs_sees_teamspaces'),
      ('pages', 'verified_by', 'pbs_sees_users'),
      ('proof_assets', 'created_by', 'pbs_sees_users'),
      ('proof_assets', 'page_id', 'pbs_sees_pages'),
      ('proof_comments', 'created_by', 'pbs_sees_users'),
      ('proof_pins', 'created_by', 'pbs_sees_users'),
      ('proof_pins', 'resolved_by', 'pbs_sees_users'),
      ('proof_versions', 'created_by', 'pbs_sees_users'),
      ('proof_versions', 'file_id', 'pbs_sees_files'),
      ('push_subscriptions', 'user_id', 'pbs_sees_users'),
      ('recordings', 'deletion_confirmed_by', 'pbs_sees_users'),
      ('recurrence_runs', 'row_id', 'pbs_sees_pages'),
      ('recurrences', 'database_page_id', 'pbs_sees_pages'),
      ('recurrences', 'owner_id', 'pbs_sees_users'),
      ('recurrences', 'row_id', 'pbs_sees_pages'),
      ('reminders', 'page_id', 'pbs_sees_pages'),
      ('reminders', 'user_id', 'pbs_sees_users'),
      ('row_links', 'created_by', 'pbs_sees_users'),
      ('row_links', 'prop_id', 'pbs_sees_database_props'),
      ('row_links', 'to_row_id', 'pbs_sees_pages'),
      ('row_templates', 'content_page_id', 'pbs_sees_pages'),
      ('row_templates', 'created_by', 'pbs_sees_users'),
      ('row_templates', 'view_id', 'pbs_sees_database_views'),
      ('saved_components', 'created_by', 'pbs_sees_users'),
      ('share_link_redemptions', 'user_id', 'pbs_sees_users'),
      ('share_links', 'created_by', 'pbs_sees_users'),
      ('status_transitions', 'by', 'pbs_sees_users'),
      ('table_versions', 'created_by', 'pbs_sees_users'),
      ('team_members', 'user_id', 'pbs_sees_users'),
      ('teams', 'lead_user_id', 'pbs_sees_users'),
      ('teamspace_join_requests', 'handled_by', 'pbs_sees_users'),
      ('teamspace_join_requests', 'user_id', 'pbs_sees_users'),
      ('teamspace_members', 'user_id', 'pbs_sees_users'),
      ('teamspace_resources', 'created_by', 'pbs_sees_users'),
      ('teamspace_task_tables', 'set_by', 'pbs_sees_users'),
      ('teamspace_task_tables', 'table_id', 'pbs_sees_pages'),
      ('teamspaces', 'created_by', 'pbs_sees_users'),
      ('teamspaces', 'progress_table', 'pbs_sees_pages'),
      ('transcript_segments', 'edited_by', 'pbs_sees_users'),
      ('transcript_segments', 'recording_id', 'pbs_sees_recordings'),
      ('user_connections', 'user_id', 'pbs_sees_users'),
      ('users', 'client_company_id', 'pbs_sees_client_companies'),
      ('users', 'custom_role_id', 'pbs_sees_org_roles'),
      ('view_shares', 'created_by', 'pbs_sees_users'),
      ('view_shares', 'team_id', 'pbs_sees_teams'),
      ('view_shares', 'user_id', 'pbs_sees_users'),
      ('view_shares', 'view_id', 'pbs_sees_database_views'),
      ('voice_profiles', 'user_id', 'pbs_sees_users'),
      ('workspace_exports', 'requested_by', 'pbs_sees_users'),
      ('workspace_options', 'created_by', 'pbs_sees_users')
    ) as v(t, col, fn) loop
      perform set_config('app.workspace_id', w::text, true);
      perform set_config('role', 'pbs_app', true);
      execute format('select count(*) from %I where not %I(%I)', c.t, c.fn, c.col) into n;
      perform set_config('role', 'none', true);
      if n > 0 then organisation := w; table_name := c.t; column_name := c.col; row_count := n; return next; end if;
    end loop;
  end loop;
  perform set_config('app.workspace_id', '', true);
end $$;
