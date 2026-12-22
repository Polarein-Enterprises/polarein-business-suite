# Organisation settings (PBS-7.0, 15 Dec 2026)

A workspace **is** an organisation; it holds many teamspaces. The target design is `docs/org-settings-spec.md`. Settings (`/settings/[[...section]]` for Account, `/settings/organisation/<page>` for the organisation; nav and who sees what in `src/lib/settings-nav.ts`, 404 gate in `src/server/org-gate.ts`) edits the organisation the `pbs_ws` cookie picks, so switching organisation switches every page there.

- **Account** — My account (photo `users.settings.avatarUrl`, name, job title, Log out of all devices; guests also get Leave here), Preferences, Notifications (`SettingsEditor` scope "me").
- **General** — name, logo/icon, contact details, time zone, currency, financial year, working days and hours; then Export all content (`/api/organisation/export`) and the danger zone (Leave, Transfer ownership, Delete). Saves per field: `src/server/org-details-actions.ts`.
- **Company details** — legal/trade name, entity type, GSTIN (check character, state code, PAN match), PAN, TAN, CIN or LLPIN by entity type, Udyam, incorporation date, registered address with the GST state list (`src/lib/org.ts` validators, `org.test.ts`). Audited as `org.company` with key names only.
- **Billing details** — `workspaces.settings["org.billing"]` (invoice details only, no payments); "Same as registered address" on by default.
- **Roles** — `users.role`: owner | admin | member | guest, every rule checked on the server (`org-actions.ts`, `org-details-actions.ts`, `org-lifecycle-actions.ts`, `security-actions.ts`, `actions.ts`). An organisation always keeps one active owner. Guests see only teamspaces they're in, no People page and no other people's emails.
- **People** — Members / Guests / Teams tabs; multi-email invite (`InviteDialog.tsx`, opened anywhere by the `pbs:invite` event), default teamspaces joined on invite and reactivate. Deactivate keeps memberships; Remove also sets `removed_at` and drops team and teamspace memberships (not where they're a teamspace's only owner). Pages are never deleted or reassigned.
- **Teamspaces** — every teamspace for owners and admins, Default toggle (`teamspaces.is_default`, always Open), Archived section. Teamspace settings and people need a teamspace owner or an organisation owner/admin.
- **Security** — `workspaces.settings["org.security"]` (`src/lib/org-security.ts`): who can invite, who can create teamspaces, who can create new organisations (`createOrganisations`: owners / owners and admins (default) / members and above; guests never; with several organisations the strictest wins; enforced in `createWorkspace`, rule in `canCreateOrganisation`, `organisationCreation` in `src/server/org-security.ts`), guests, public links, public forms, page export. Owners edit; each change audited as `org.security`.
- **Leave / transfer / delete** — `src/server/org-lifecycle.ts`. Delete sets `workspaces.deleted_at`: members lose it at once, owners see "Deletes {date}" and a Cancel deletion screen. Nothing is hard-deleted; there is no purge script yet.
- **Audit log** — `/settings/organisation/audit`, owners and admins.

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

## Deleting organisations and default teamspaces (15 Dec 2026)

Applied to postgres://localhost:5432/pbs by hand in one transaction:

```sql
begin;
alter table workspaces add column if not exists deleted_at timestamptz;
alter table teamspaces add column if not exists is_default boolean not null default false;
commit;
```
