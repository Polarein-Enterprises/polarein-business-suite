-- 7.4 decision 21: each person's own Task table for tasks made from an empty calendar slot.
begin;
alter table calendar_prefs add column if not exists task_source_id uuid references calendar_sources(id) on delete set null;
commit;
