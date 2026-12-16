-- 7.2 Forms (TB-11) per docs/spec/7.2.md: status, access, limits, template, notify list, soft delete, and form_submissions.
-- Existing forms keep working: they were all public links, so they become access = 'public'; enabled maps to open/closed.
alter table database_forms
  add column if not exists name text,
  add column if not exists access text not null default 'public',
  add column if not exists status text not null default 'open',
  add column if not exists submit_label text not null default 'Submit',
  add column if not exists redirect_url text,
  add column if not exists accept_until timestamptz,
  add column if not exists max_submissions integer,
  add column if not exists submissions_count integer not null default 0,
  add column if not exists row_template_id uuid references row_templates(id) on delete set null,
  add column if not exists notify_user_ids uuid[] not null default '{}',
  add column if not exists deleted_at timestamptz;
update database_forms set name = title where name is null;
update database_forms set status = case when enabled then 'open' else 'closed' end;
alter table database_forms alter column name set not null;
alter table database_forms
  add constraint database_forms_access_chk check (access in ('members', 'public')),
  add constraint database_forms_status_chk check (status in ('draft', 'open', 'closed')),
  add constraint database_forms_max_chk check (max_submissions is null or max_submissions > 0),
  add constraint database_forms_notify_chk check (cardinality(notify_user_ids) <= 20);

create table if not exists form_submissions (
  id uuid primary key default gen_random_uuid(),
  form_id uuid not null references database_forms(id) on delete cascade,
  row_id uuid references pages(id) on delete set null,
  submitted_by uuid references users(id),
  ip_hash text,
  outcome text not null check (outcome in ('accepted', 'spam_blocked')),
  created_at timestamptz not null default now()
);
create index if not exists form_submissions_form on form_submissions (form_id, created_at desc);
create index if not exists form_submissions_ip on form_submissions (ip_hash, created_at);

-- A row made by a form records where it came from (source = 'form', source_id = the form), next to meeting rows.
alter table page_origins drop constraint if exists page_origins_source;
alter table page_origins add constraint page_origins_source check (source in ('meeting', 'form'));
