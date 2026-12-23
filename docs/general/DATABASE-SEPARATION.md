# Database separation between organisations (GP-1)

Aman, 22 Dec 2026: build it. PRD source: 7.0 (row level security), 7.8 v2 box. It ships **switched off** (`PBS_RLS`), so nothing changes until it is turned on.

## Why

Every query filters by organisation in code. If one query forgets, one organisation could see another's rows. The isolation suite looks for that; this makes the database refuse it.

## Design

1. **Migration** `docs/migrations/7.8-rls.sql`, written by `scripts/make-rls.ts` from `src/server/general/manifest.ts` and the database's foreign keys: a role `pbs_app` (no login), grants, `pbs_ws()` (reads `app.workspace_id`) and one policy, `pbs_org`, per organisation-owned table.
   - A table with its own organisation column: the row's organisation is the current one.
   - A table that belongs through a parent: the parent row is visible.
   - Writes also check every foreign key to another organisation-owned table (`pbs_sees_<table>()`): the target must be visible. This replaces the PRD's composite foreign keys.
   - Installation-wide tables: only the grants in `src/server/db/rls-grants.ts`. `sessions`, `login_tokens`, `setup_state` and `schema_migrations` have none.
   - Enabled, not forced. The owner is not limited, so with the switch off the app behaves as before.
2. **Connections.** With `PBS_RLS=1`, `db` (and `db.$client`) use a pool per organisation: at most 5 connections each, 8 pools, idle ones close. At most 3 of the 5 run transactions, so one that also asks `db` for a query always gets a connection. Each connection starts with `role=pbs_app` and `app.workspace_id`, fixed for its life. With the switch off `db` is the same object as before.
3. **Which organisation.** `src/instrumentation.ts` gives every HTTP request its own holder (`src/server/db/tenant.ts`). `currentUser()`, API tokens, MCP, public links and forms, calendar callbacks and setup say whose it is once they know.
4. **Before it is known** every table returns nothing and writes are refused. That includes work in the web server that has no request. A query placed before `getCurrentUser()` in a new server action therefore finds nothing.
5. **Across organisations** only through `asSystem()` or `crossOrg()`. `src/server/db/rls-allow.test.ts` lists every file that may, with why. This includes checks that look for **other** organisations' ids in what someone sends (`outsiders.ts`, dashboard widgets, rollup targets): separated, they would find nothing and store the foreign id.
6. **Collab** finds work with the owner connection. Meeting jobs, recurring rows, Trash retention and the search sweep then run as their organisation (`withWorkspace`). Everything else in collab stays on the owner connection: Yjs load and save, realtime, reminders, form openings, notifications, push, email, access sweeps, calendar sync and push, Drive moves, exports and purges, the search index pass, and the meetings housekeeping jobs. The meetings purge must stay there: it deletes audio folders whose recording row it can't see.
7. A callback from a process-wide listener keeps the organisation of whoever created the listener. It must name its own (`withWorkspace`), as the live inbox count does.

Differences from the PRD: the login is still the owner and drops to `pbs_app` at connect, so no second password; policies replace composite foreign keys; there are no `/w/{slug}` addresses.

## Turning it on

1. Back up, then run the migrations (`scripts/migrate.ts`; on the local Docker install `psql -f docs/migrations/7.8-rls.sql`). The login must own the tables or be a superuser. This step applies the policies even with the switch off.
2. Check for rows that already point across organisations: `select * from pbs_cross_references();`. Such a row **can't be updated** by the app once the switch is on. The dev copy has 30 pages whose "last edited by" is the same person's account in another organisation (15 to 17 Dec). This repairs that column (checked on the dev copy and rolled back):
   ```sql
   update pages p set last_edited_by = (select t.id from users u join users t on t.email = u.email and t.workspace_id = p.workspace_id where u.id = p.last_edited_by limit 1)
    where exists (select 1 from users u where u.id = p.last_edited_by and u.workspace_id <> p.workspace_id);
   ```
3. With many organisations busy at once, web and collab together can open more than 100 connections, Postgres's default limit: raise `max_connections` on `db` first. One or two organisations don't need this.
4. Set `PBS_RLS=1` in `.env` and restart `web` and `collab`. Both refuse to start if the role or a policy is missing.
5. To turn it off, unset it and restart. Nothing in the database has to change.

## Looking after it

- A new table needs its manifest entry, its grant and its policy in a new migration (`scripts/make-rls.ts` shows the SQL). There are no default table privileges, so a forgotten table is closed, and `rls-schema.db.test.ts` fails.
- `pnpm db:push` on a migrated database **drops every policy** and migrate will not run a recorded file again: apply `7.8-rls.sql` with `psql` afterwards. The startup check catches it.
- A dump restored into a new database cluster needs the role `pbs_app` first. `deploy/polarein restore` restores into an installed server, which has it.

## Proof

- `src/server/db/rls.db.test.ts`: queries with no organisation filter get only their own rows, through `db` and `db.$client`; parallel requests never mix.
- `PBS_RLS=1 pnpm exec tsx --env-file=.env scripts/isolation-parallel.ts`: the isolation suite with each call in a request holder. CI runs it both ways.

## Cost

Measured on 22 Dec with 5 organisations of 4,000 pages each, medians, off → on: sidebar 12 → 13 ms, a 2,000-row table 10 → 9 ms, search 10 → 6 ms (common word) and 2 → 3 ms (rare), title typo search 1 → 6 ms. Postgres does not use the text and trigram indexes under a policy, so search reads all of one organisation's documents: it grows with that organisation's size. No index was added.
