-- 7.2 Status history column: every change of a Status cell, kept so a row can show the time it spent in each status.
-- A trigger writes the rows, so every way a cell can change (cell edit, paste, button, form, import) is covered.
create table if not exists status_transitions (
  id uuid primary key default gen_random_uuid(),
  page_id uuid not null references pages(id) on delete cascade,
  prop_id uuid not null,
  from_option text,
  to_option text,
  at timestamptz not null default now(),
  by uuid references users(id) on delete set null
);
create index if not exists status_transitions_page on status_transitions (page_id, at);

create or replace function status_transitions_log() returns trigger language plpgsql as $$
declare p record;
begin
  if new.parent_id is null or new.props is not distinct from old.props then return new; end if;
  for p in select id from database_props where database_page_id = new.parent_id and type = 'status' loop
    if (old.props ->> p.id::text) is distinct from (new.props ->> p.id::text) then
      insert into status_transitions (page_id, prop_id, from_option, to_option, by)
      values (new.id, p.id, old.props ->> p.id::text, new.props ->> p.id::text, new.last_edited_by);
    end if;
  end loop;
  return new;
end $$;

drop trigger if exists pages_status_transitions on pages;
create trigger pages_status_transitions after update of props on pages for each row execute function status_transitions_log();
