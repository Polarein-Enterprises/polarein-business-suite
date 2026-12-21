-- 7.3 Share a meeting with a team (group): page_shares gets a third kind of principal, team_id.
-- Members of the team get the share's level and scope while they are in the team (team_members); guests never do.
alter table page_shares add column if not exists team_id uuid references teams(id) on delete cascade;
alter table page_shares drop constraint if exists page_shares_one_principal;
alter table page_shares add constraint page_shares_one_principal
  check ((user_id is not null)::int + (teamspace_id is not null)::int + (team_id is not null)::int + workspace_wide::int = 1);
create unique index if not exists page_shares_team on page_shares (page_id, team_id);
create index if not exists page_shares_team_id on page_shares (team_id);
