# Organisation settings (PBS-7.0, 15 Dec 2026)

A workspace **is** an organisation; it holds many teamspaces. Settings ▸ Organisation (`/settings/organisation/*`) edits the organisation the `pbs_ws` cookie picks, so switching organisation switches every page there.

- **General** — name (`workspaces.name`), logo/icon, legal and contact details, address, GSTIN/CIN, founded year, financial year start, working days and hours: `workspaces.settings.org` (zod: `orgGeneralSchema`, `src/lib/org.ts`). Time zone and default currency are the existing workspace keys `workspace.timezone` and `tables.currency`, so tables and dates fall back to them.
- **Billing details** — `workspaces.settings["org.billing"]` (invoice details only, no payments).
- **Roles** — `users.role`: owner | admin | member | guest. Owners and admins edit the organisation, its members, teams and teamspaces (checked in `src/server/org-actions.ts`); everyone in it can view. An organisation always keeps one active owner. Admins can't change owners or make someone owner. Guest is stored and shown; it limits nothing yet.
- **Members** — invite by email (a `users` row in this organisation, then the existing sign-in link: emailed when Email is set up, else printed in the dev server log). Deactivate keeps memberships; Remove also sets `removed_at` and drops their team and teamspace memberships (not where they're a teamspace's only owner). Pages are never deleted or reassigned.
- **Teams** — departments: `teams`, `team_members`, per organisation. Chips show in Members and People.

## Database change (applied by hand in one transaction, like docs/sign-in.md)

```sql
begin;
create type workspace_role as enum ('owner', 'admin', 'member', 'guest');
alter table users add column role workspace_role not null default 'member';
alter table users add column removed_at timestamptz;
create table teams (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id),
  name text not null,
  description text,
  lead_user_id uuid references users(id) on delete set null,
  color text not null default 'gray',
  emoji text,
  created_at timestamptz not null default now()
);
create index teams_workspace on teams (workspace_id);
create table team_members (
  team_id uuid not null references teams(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  primary key (team_id, user_id)
);
create index team_members_user on team_members (user_id);
-- PBS_DEV_USER_EMAIL is owner in every workspace it's in.
update users set role = 'owner' where email = :'owner';
commit;
```

Run: `psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -v owner="$PBS_DEV_USER_EMAIL" -f <the block above>`.

## Owner back-fill (15 Dec 2026)

`createWorkspace` inserts the creator as `owner`. Any workspace left with no active owner gets its oldest active user as owner (idempotent; run on 15 Dec, 0 rows changed — both organisations already had one):

```sql
begin;
update users u set role = 'owner'
from (
  select distinct on (workspace_id) id from users
  where active and removed_at is null
    and workspace_id not in (select workspace_id from users where role = 'owner' and active and removed_at is null)
  order by workspace_id, created_at
) o where u.id = o.id;
commit;
```
