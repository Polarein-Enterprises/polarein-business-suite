-- 7.2 Forms: scheduled opening for chosen people. opens_at = the next time the form opens by itself (cleared after it
-- fires, or moved to the next repeat); chosen_user_ids = who is told, and who may answer when access = 'chosen'.
alter table database_forms
  add column if not exists opens_at timestamptz,
  add column if not exists opens_repeat text,
  add column if not exists chosen_user_ids uuid[] not null default '{}';
alter table database_forms drop constraint if exists database_forms_access_chk;
alter table database_forms add constraint database_forms_access_chk check (access in ('members', 'public', 'chosen'));
alter table database_forms drop constraint if exists database_forms_repeat_chk;
alter table database_forms add constraint database_forms_repeat_chk check (opens_repeat is null or opens_repeat in ('daily', 'weekly', 'monthly'));
alter table database_forms drop constraint if exists database_forms_chosen_chk;
alter table database_forms add constraint database_forms_chosen_chk check (cardinality(chosen_user_ids) <= 100);
create index if not exists database_forms_opens on database_forms (opens_at) where opens_at is not null and deleted_at is null;
