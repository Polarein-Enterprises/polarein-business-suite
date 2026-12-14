# Handoff: finish PBS 7.1, then build 7.2 end to end

You are taking over the build of **PBS (Polarein Business Suite)** at `/Users/aman/Desktop/PBS`. It is a self-hosted, Notion-like workspace (pages, a block editor, tables) for Polarein Enterprises. The previous engineer ran out of time partway through. Your job:

1. Finish module **7.1**: audit and stabilise the work in progress, build what's left, polish.
2. Build module **7.2 (Tables)** completely.
3. Verify everything, commit it, and update the project tracker.

Work autonomously. Don't wait for approval on plan details. Do stop and ask the owner (Aman) before:
- pushing to GitHub;
- deleting real (non-scratch) data;
- changing his personal settings;
- anything involving passwords.

---

## 1. Read these first, in this order

1. `AGENTS.md`. **This is Next.js 16.5, not the one you know.** Before writing Next code, read the relevant guide in `node_modules/next/dist/docs/`. Route `params` and `searchParams` are Promises.
2. `DESIGN.md`: the visual system. It has a "Reckon look", plus tokens for density, theme, row heights, dividers and motion.
3. `docs/workspace-plan.md`: **the master plan**. It covers:
   - §0: decisions D1–D9;
   - §1: the full Notion feature matrix;
   - §2: the salary page worked example;
   - §3: engine contracts (property registry, formula engine, view model, relations, performance targets, schema);
   - §4: UI rules and keyboard;
   - §5: the phased packages, each with goal, owned files and acceptance checks.
4. `docs/components-catalogue.md` (prebuilt page components), `docs/7.1-feasibility-review.md` and `docs/7.1-nesting-rules.md`.
5. `reckon.tasks.json`: the historical list of all 161 PRD tasks (keys `PBS-7.x.y`, PRD refs such as `TB-11`). The live tracker is now inside PBS (see §6).
6. `README.md`: how to run the app, the scripts, and the environment.

## 2. Stack and how to run it

- **Framework:** Next.js 16.5.1 (Turbopack), React 19, Tailwind 4, TypeScript strict.
- **Data:** Postgres, local database `pbs`, through Drizzle 0.45 with postgres-js. Schema: `src/server/db/schema.ts`. Inspect it with `psql -d pbs`.
- **Editor:** BlockNote 0.57 (MPL) on Yjs, with the Hocuspocus v4 collab server `server/collab.ts` at 127.0.0.1:1234. It requires HMAC tokens signed with `COLLAB_SECRET`.
  - The editor must use `withCollaboration` and mount only after the first sync (`src/lib/collab-editor.ts`). Its test guards against an old bug that wiped page content. Never break it.
  - `keepUndoAlive` keeps undo working.
- **Libraries:** @dnd-kit for all drag and drop, `motion` for animation, fractional-indexing for order keys (always sort with `collate "C"`), zod (validated through a `run()` wrapper in server actions), and nodemailer.
- **Dev:** `pnpm dev` starts Next on **:3100** and the collab server. The collab server runs under tsx **without watch**, so restart `pnpm dev` after any change to `server/*.ts`. Pending restart: 4C added a reminders loop and 5A changed history pruning.
- **Checks:** `pnpm typecheck` and `pnpm test` (node:test, about 214 tests). Both must be green at every commit.
- **Sign-in:** there is none. The dev user comes from `PBS_DEV_USER_EMAIL`. Settings ▸ "View as" (cookie `pbs_view_as`) lets you test as another member. Use it for every permissions check, then clear it.
- **Secrets:** `.env` is gitignored and holds `APP_SECRET` and `COLLAB_SECRET`. Never print or commit it.

## 3. Hard rules (non-negotiable)

- **Licences:** never use GPL `@blocknote/xl-*` packages. New dependencies must be MIT, Apache or BSD, and you must state the licence. The repo stays **private**: it bundles the licensed Switzer font.
- **Browsers:** never launch puppeteer, playwright or Chrome for Testing. They trigger a macOS keychain password prompt that the owner can't answer. Browser checks go through a normal browser at http://localhost:3100.
- **Salary data:** never send salary or payroll data to any AI model or external service. Salary tables are `access_restricted` by default.
- **Personal data:** don't import the Job Applications or Website Enquiries databases.
- **Test data:** use scratch pages and tables in "My pages", prefixed `ZZ `, and delete them afterwards. Look at the owner's real pages ("Team Salaries", "PBS Tasks", the Vareeka and Polyvion pages) but don't edit them.
- **Reckon** (the old tracker, port 3000, read-only DB on 5433) is retired for this project. Never write to it.
- **Commits:**
  - Prefix the message with the task key, e.g. `PBS-7.2.11: forms with public share links`. Commit per package or phase.
  - End every message with your own co-author line.
  - Don't push without asking.
- **Code style:** small focused diffs. Reuse existing helpers before writing new ones. Follow §4 of the plan for UI: the existing tokens (`--row-*`, `data-density`, `data-theme`), hairlines, menus at `--row-menu`, and no one-off `text-[..]` sizes.
- **Defaults:** every new option needs a sensible default. Defaults should look like the current UI, so nothing changes visually unless someone opts in.

## 4. State at handoff (14 Dec 2026)

`origin/main` is at `c3f6d17`. **About 165 files are uncommitted** in the working tree, and several sub-agents were still writing when the session ended, so some packages may be half-finished.

### Built and verified (uncommitted)

- **Phase 1** (table engine):
  - **1A property registry:** `src/lib/props`, `cell-registry.tsx`, `PropEditor`. Covers every type except relation, rollup and button. INR currency with Indian grouping, status groups, unique IDs, durations, date ranges with time.
  - **1B formula engine:** `src/lib/formula` (Notion 2.0 syntax plus `{Field}`) and `FormulaEditor`.
  - **1C saved views:** `src/lib/views`, `src/server/views.ts`, `view-actions.ts`, `DatabaseView.tsx` shell, `views/TableView.tsx`. Nested filters, sorts, groups, calculations, personal views, Load more.
  - **1D:** `src/server/table-engine.ts` (dependency-ordered recompute in the same transaction, `rowWritten`), `database-actions.ts`, the salary template `src/lib/templates/salary.ts` (FY 2025-26 constants; a CA must confirm FY 2026-27), BulkAddDialog (add a row per person per month), CSV export with BOM and formula-injection guard.
- **Phase 2** (UI system):
  - **2A appearance tokens:** theme, density, dividers, accent, hover fill, icons, motion.
  - **2B settings layers:** workspace, then person, then page (`src/lib/workspace-settings.ts`, `settings-actions.ts`).
  - **2C:** Cmd+K command palette (`CommandPalette.tsx`), `src/lib/shortcuts.ts`, and the `?` shortcut sheet.
- **Pre-plan work:**
  - Send and Show: SendDialog, SMTP settings with an AES-GCM-encrypted password, outbox, live toasts, Present mode `/p/[id]/present`.
  - 11 prebuilt components plus saved components.
  - Video previews: oEmbed thumbnails and upload posters.
  - 46 covers, with the title and icon draggable onto the cover.
  - Progress bars opt-in per teamspace.
  - Close animations and the wide-table edge fade.
- **Skeleton loaders:** `src/components/ui/Skeleton.tsx`, 11 route `loading.tsx` files, editor and component placeholders. The Workspace page moved to `src/app/(app)/(home)/page.tsx` (a route group, URL still `/`). Note: with `loading.tsx`, `notFound()` returns HTTP 200 with a noindex 404 page (Next behaviour).
- **5A offline and history:** `y-indexeddb` (MIT) via `openPageDoc` in `src/lib/collab-editor.ts`, history "Compare with" diff (`src/lib/history-diff.ts`), and retention pruning in `server/collab.ts` (needs the collab restart).
  - **Invariant:** any code that rebuilds an existing page's `page_docs` from scratch must go through `live-doc.ts`. Otherwise old browser copies merge in a second top-level block group.
  - **Gap:** IndexedDB copies are never cleared, even for restricted or deleted pages. Clear them on page delete, on sign-out and when access is revoked, but never when a token fetch fails offline.
- **PBS Tasks:**
  - **The table:** 161 rows in the PBS teamspace, with 5 views.
  - **Progress source:** the teamspace's progress comes from it (`teamspaces.progress_table`, `src/server/teamspace-progress.ts`, `src/lib/table-progress.ts`). Re-run the import with `pnpm import:pbs-tasks`.

### In flight when the session ended: audit each against its plan package

| Package | Plan section | Status |
|---|---|---|
| 3A board, list, gallery, row peek | Phase 3 | started |
| 3B calendar, timeline, chart view (+ extract charts to `src/components/charts`) | Phase 3 | started |
| 3C relations, rollups, sub-items, Payroll months | Phase 3 | started |
| 3D grid keys, range select, TSV paste, fill down, column resize, wrap, colour rules, row templates, database lock, DatePicker (owns TableView) | Phase 3 | started |
| 4A equation (KaTeX), code highlighting, breadcrumb, link-to-page, columns 2–5 resizable | Phase 4 | nearly done |
| 4C reminders (`server/reminders.ts`), link mentions, page verification | Phase 4 | started |
| 5B HTML export, Notion zip import in-app, page analytics | Phase 5 | started |
| Customizable Workspace home (`/`): Customize mode, widgets, per-person and workspace-default layouts; fix the page count, which must exclude table rows | — | started |

**Audit procedure for each package:**
- Read its plan section.
- Diff its owned files.
- Run its acceptance checks.
- Finish anything missing.
- Fix type errors.

Where packages overlap, resolve the conflicts. Common hot spots:
- `DatabaseView.tsx` `VIEW_COMPONENTS`
- `schema.ts`
- `blocks.tsx` and `menus.tsx`
- `PageMenu.tsx`
- `TableView.tsx`

**Schema changes** were applied with explicit SQL using drizzle's naming. Before running `pnpm db:push`, check it shows no destructive diff.

### Known gaps to close

1. Row page: confirm formula, Created time and ID values show (1D says `getRowContext` now passes `computed` and `meta`).
2. `databases.ts` should use the strict `Prop` from `@/lib/props/types`. It broke a type guard in `ComponentBlock.tsx`; fix both.
3. Performance targets (1C): the row fetch takes 180–330 ms against a 120 ms budget, and the page payload is about 1 MB uncompressed. Add indexes or a narrower select (§3.5).
4. Viewers below Can edit can't apply temporary filters on shared views. Add unsaved filter state on the client.
5. Moving a page into a table, or restoring a row from Trash, doesn't recompute it.
6. Salary:
   - Model the 87A marginal relief.
   - "By month" should start with older groups collapsed.
   - The Status and Net pay trend views get a board and a chart once 3A and 3B land.
7. Search: the 200-match cap is applied before the access filter. Over-fetch or page instead.
8. Editor shortcuts from §4.7 (needs BlockNote extensions):
   - Cmd+D duplicate block
   - Cmd+/ block menu
   - Cmd+Shift+H last colour
   - Cmd+Opt+T expand toggles
   - Cmd+Shift+M comment on the selection
9. Not yet checked in a browser:
   - Send flows: to a member, to an outside email, View as toast, mailto, Present.
   - Video: play on click, upload poster, play options persisting, the public share page.
10. Cleanup:
    - Delete the scratch rows "ZZ Scratch tasks" and "Write tests".
    - Two stray page_versions on Team Salaries (`8cff865f-…`, `d13095be-…`): **ask the owner** before deleting.
    - The PBS teamspace description and its "Reckon: PBS project" resource link still mention Reckon: update them.
11. Restart `pnpm dev` (collab) once 4C and 5A land, then verify reminders reach the Inbox and pruning works.

## 5. Remaining work

### Part A: finish 7.1

1. **Audit and finish every in-flight package** (table above).
2. **Build 4B** (plan, Phase 4):
   - **Synced blocks:** a hidden `kind='synced'` page with a nested editor on its own provider; "Unsync" copies the content.
   - **Button block and button property:** insert blocks, add a row with presets, edit rows, open a URL, confirm.
   - **`/table`** creates an inline table (hidden from the sidebar).
   - **`/linked view`:** a `database_views` row with `host_page_id` and `host_block_id`. Migrate the existing "table" component to it, and keep old configs readable.
3. **Close the gaps** above.
4. **Run 5C last and alone** (plan, Phase 5):
   - Apply §4 everywhere: menus, shortcut hints, empty states, hover fill, focus rings in the accent, table header and footer typography, the `/s/[token]` public page.
   - Sweep out one-off sizes.
   - Update DESIGN.md.
   - Check / , a page, the salary table, Settings and Cmd+K at 3 densities × 3 themes × 375/768/1280 px. No clipping, no overlap.

### Part B: build 7.2 (Tables) end to end

Much of 7.2 overlaps the 7.1 engine. For each task, verify, then build the gap:

| Key | PRD | Requirement | Current coverage | What to build |
|---|---|---|---|---|
| 7.2.1 | TB-1 | Tables on their own page or inside any page; each row opens as a page with fields on top | Own page yes; rows are pages (D1) | Inline `/table` (4B); row peek (3A) |
| 7.2.2 | TB-2 | Field types incl. duration hh:mm summing in totals, files, row ID, created/edited time **and by** | 1A | Verify created by / edited by, and duration totals |
| 7.2.3 | TB-3 | Views: table, board, list, calendar, chart (bar/line/pie by any field), **number** view | 1C, 3A, 3B | A Number view type (count/sum/avg as one figure); pie in chart |
| 7.2.4 | TB-4 | Per-view filters, sorts, groups, fields; "person is me", **"my company" for clients (AC-10)**, relative dates, and/or; save as shared or personal | 1C | The "my company" filter: needs a client→company mapping (check PRD AC-10 and the schema); temporary filters for viewers |
| 7.2.5 | TB-5 | Relations, including across teamspaces, on both sides | 3C | Verify cross-teamspace links respect access |
| 7.2.6 | TB-6 | Rollups: count/sum/avg/min/max/earliest/latest, optionally filtered ("this month") | 3C | Verify |
| 7.2.7 | TB-7 | Formulas incl. values through relations; broken formula names the problem | 1B + 3C | Collect cross-table formula dependencies |
| 7.2.8 | TB-8 | Column totals per column and per group | 1C | Verify |
| 7.2.9 | TB-9 | Row templates with `me` and `today` defaults | 3D | Verify; default template per view |
| 7.2.10 | TB-10 | Linked views on any page with own filters; edits change source rows | 4B | Verify |
| 7.2.11 | TB-11 | **Forms:** one or more per table; required fields, hidden pre-filled fields, file upload, thank-you message; shareable to outsiders without sign-in | Prebuilt "form" component only (signed-in) | Full form builder: `database_forms` table, editor UI, public `/f/[token]` route (rate-limited, honeypot, size limits, uploads through `src/server/files.ts`), audit log, notify table owners |
| 7.2.12 | TB-12 | **Import CSV/.xlsx/.xls** into a new or existing table, each sheet a table, choose field types; **export CSV and .xlsx** | CSV export only | Import wizard (preview, type inference, mapping); .xlsx export. Pick a permissive xlsx library (SheetJS CE is Apache-2.0, or exceljs MIT) and note it |
| 7.2.13 | TB-13 | Deleting, renaming or retyping a field others depend on shows what breaks first | `deleteProp` marks dependents with an error | A confirm dialog listing dependent formulas, rollups, views (filters/sorts/groups), linked views, forms, templates and buttons |
| 7.2.14 | TB-14 | Dashboards: pages combining linked views, charts and numbers from several tables; shown as "Dashboard" in the sidebar | Components exist | A "Dashboard" page kind/template with its own sidebar icon and label; grid layout of linked views and charts |
| 7.2.15 | TB-15 | A change updates every formula, rollup, total and chart on **every open screen** | Recompute on write; screens refresh only on revalidate | Realtime push: reuse the Hocuspocus server (a stateless "table:<id>" channel) or SSE; clients re-run the view when notified. Meet the PRD §11 timing |
| 7.2.16 | TB-16 | Timeline and gallery views | 3A, 3B | Verify |
| 7.2.17 | TB-17 | Sub-items; filters can include or hide them | 3C | The include/hide sub-items view option |
| 7.2.18 | TB-19 | **Recurring rows:** daily/weekly/monthly/quarterly/yearly/day-of-month; each copy has its own due date, owner and sub-items from a row template | none | Recurrence config on the row or template; a scheduler in the collab process (like 4C's reminders), idempotent, with time zone Asia/Kolkata |
| 7.2.19 | TB-20 | **Workload view:** open work per person per day/week from any table with a person and a date; overloaded days marked | none | A new view type; capacity setting per person (default 8 h/day, or N tasks) |
| 7.2.20 | TB-21 | Import duplicate detection on email, phone or a chosen field: merge, skip or keep | none | A step in the import wizard |

Before starting 7.2, open the PRD v2.0 pages cited in each task description (PRD pages 28–30, §9 rabbit hole 8, §11 timing, AC-10). If you can't find the PRD, ask the owner for it rather than guessing AC-10's meaning.

**Each 7.2 task needs:**
- node:test coverage of its logic;
- a browser check on a `ZZ ` scratch table;
- a permissions check with View as;
- a commit keyed `PBS-7.2.N`.

## 6. Tracking progress (inside PBS, not Reckon)

- The tracker is the **"PBS Tasks"** table in the PBS teamspace (page `5177689a-837c-4c0c-a53b-b0efbb0080dd`). It has one row per task key and a Status column with these values:
  - Backlog, Todo
  - In progress, In review
  - Done, Cancelled
- As each task is finished and verified, set its row to **In review**. Add a short note in the row page body: what was built, what was verified, and the commit hash.
- Leave **Done** to the owner, unless he says otherwise.
- `pnpm import:pbs-tasks` only adds missing rows and refreshes metadata; it never overwrites a status.

## 7. Definition of done

- `pnpm typecheck` and `pnpm test` pass; new logic has tests.
- Every acceptance check in the plan for 7.1's packages and every 7.2 task has been run and recorded as pass, fail or not run, with the reason.
- No scratch data left. The owner's real pages and settings are unchanged.
- Work is committed per package with keys; nothing is pushed.
- PBS Tasks rows are updated.
- Final report to the owner:
  - what shipped, per task key;
  - what was verified, and how;
  - open questions: CA check of payroll, AC-10 meaning, stray versions, AI provider, the remaining feasibility items in `docs/7.1-feasibility-review.md`;
  - known gaps.
