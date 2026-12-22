-- 7.8 GP-2: CHECK constraints that the 7.2 to 7.5 migrations write inside "create table if not exists". On a new install
-- drizzle-kit has already made those tables, so the checks were skipped. Adds the ones a database lacks; run it again
-- any time. A database that ran those migrations by hand already has them all, and nothing changes there.
do $$
declare r record;
begin
  for r in select * from (values
    ('calendar_events', 'calendar_events_attendees', $c$((jsonb_typeof(attendees) = 'array'::text) AND (jsonb_array_length(attendees) <= 200))$c$),
    ('calendar_events', 'calendar_events_description', $c$((description IS NULL) OR (char_length(description) <= 20000))$c$),
    ('calendar_events', 'calendar_events_location', $c$((location IS NULL) OR (char_length(location) <= 1024))$c$),
    ('calendar_events', 'calendar_events_title', $c$(char_length(title) <= 1024)$c$),
    ('calendar_prefs', 'calendar_prefs_hidden', $c$(cardinality(hidden_source_ids) <= 200)$c$),
    ('calendar_push_calendars', 'calendar_push_calendars_emails', $c$(cardinality(shared_with_emails) <= 100)$c$),
    ('calendar_push_calendars', 'calendar_push_calendars_name', $c$((char_length(name) >= 1) AND (char_length(name) <= 80))$c$),
    ('calendar_push_calendars', 'calendar_push_calendars_reason', $c$((status_reason IS NULL) OR (char_length(status_reason) <= 500))$c$),
    ('calendar_push_items', 'calendar_push_items_error', $c$((last_error IS NULL) OR (char_length(last_error) <= 500))$c$),
    ('calendar_sources', 'calendar_sources_name', $c$((char_length(name) >= 1) AND (char_length(name) <= 80))$c$),
    ('calendar_sources', 'calendar_sources_push_reason', $c$((push_status_reason IS NULL) OR (char_length(push_status_reason) <= 500))$c$),
    ('calendar_sources', 'calendar_sources_reason', $c$((status_reason IS NULL) OR (char_length(status_reason) <= 500))$c$),
    ('drive_access_cache', 'drive_access_cache_state_check', $c$(state = ANY (ARRAY['open'::text, 'no_access'::text, 'trashed'::text]))$c$),
    ('drive_access_requests', 'drive_access_requests_message_check', $c$((message IS NULL) OR (char_length(message) <= 300))$c$),
    ('drive_access_requests', 'drive_access_requests_status_check', $c$(status = ANY (ARRAY['sent'::text, 'no_recipient'::text, 'resolved'::text]))$c$),
    ('drive_file_links', 'drive_file_links_kind_check', $c$(kind = ANY (ARRAY['file'::text, 'folder'::text]))$c$),
    ('drive_file_links', 'drive_file_links_name_check', $c$(char_length(name) <= 255)$c$),
    ('drive_file_links', 'drive_file_links_preview_kind_check', $c$(preview_kind = ANY (ARRAY['doc'::text, 'sheet'::text, 'slides'::text, 'form'::text, 'image'::text, 'pdf'::text, 'video'::text, 'audio'::text, 'office'::text, 'folder'::text, 'other'::text]))$c$),
    ('drive_folder_mappings', 'drive_folder_mappings_folder_name_check', $c$(char_length(folder_name) <= 255)$c$),
    ('drive_folder_mappings', 'drive_folder_mappings_folder_path_check', $c$(char_length(folder_path) <= 500)$c$),
    ('drive_folder_mappings', 'drive_folder_mappings_scope_type_check', $c$(scope_type = ANY (ARRAY['teamspace'::text, 'page'::text]))$c$),
    ('file_moves', 'file_moves_direction_check', $c$(direction = ANY (ARRAY['to_drive'::text, 'to_app'::text]))$c$),
    ('file_moves', 'file_moves_status_check', $c$(status = ANY (ARRAY['queued'::text, 'running'::text, 'done'::text, 'failed'::text, 'cancelled'::text]))$c$),
    ('form_submissions', 'form_submissions_outcome_check', $c$(outcome = ANY (ARRAY['accepted'::text, 'spam_blocked'::text]))$c$),
    ('google_calendars', 'google_calendars_name', $c$(char_length(name) <= 255)$c$),
    ('google_calendars', 'google_calendars_sync_error', $c$((sync_error IS NULL) OR (char_length(sync_error) <= 500))$c$),
    ('google_created_files', 'google_created_files_kind_check', $c$(kind = ANY (ARRAY['doc'::text, 'sheet'::text, 'slides'::text]))$c$),
    ('google_created_files', 'google_created_files_name_check', $c$((char_length(name) >= 1) AND (char_length(name) <= 255))$c$),
    ('object_links', 'object_links_one_target', $c$(num_nonnulls(teamspace_id, user_id) = 1)$c$),
    ('workspace_options', 'workspace_options_kind_check', $c$(kind = ANY (ARRAY['select'::text, 'status'::text]))$c$)
  ) as c(tbl, name, expr) loop
    if not exists (select 1 from pg_constraint where conrelid = r.tbl::regclass and conname = r.name) then
      execute format('alter table %I add constraint %I check (%s)', r.tbl, r.name, r.expr);
    end if;
  end loop;
end $$;
