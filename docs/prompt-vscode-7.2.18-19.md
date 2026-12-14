# Prompt for Claude in VS Code: build PBS 7.2.18 (recurring rows) and 7.2.19 (workload view)

You're working on **PBS (Polarein Business Suite)**, a self-hosted, Notion-like workspace at `/Users/aman/Desktop/PBS`. Build two missing table features end to end: **recurring rows** and the **workload view**. Other agents are editing this repo at the same time, so stay inside the boundaries below.

## Read first
1. `AGENTS.md`. This is **Next.js 16.5, which has breaking changes**. Read the guide in `node_modules/next/dist/docs/` before writing Next code. Route `params` are Promises.
2. `DESIGN.md`, the visual system: Reckon look, tokens in `src/app/globals.css` (`--row-*`, `data-density`, `data-theme`), hairlines, no card fills or shadows, and no one-off `text-[..]` sizes.
3. `docs/workspace-plan.md`, in particular §3 (engine contracts) and §4 (UI rules).
4. The engine you build on:
   - `src/lib/props/types.ts` and `registry.ts` (property types, `clean()`)
   - `src/lib/views/spec.ts` and `apply.ts` (view model and filters)
   - `src/server/views.ts` (`runView`)
   - `src/server/database-actions.ts` (row writes with recompute)
   - `src/server/template-actions.ts` and `src/components/database/RowTemplates.tsx` (row templates with `me`/`today` tokens)
   - `src/server/relations.ts` (sub-items)
   - `server/reminders.ts` (an example of a scheduler running inside the collab process, which is started from `server/collab.ts`)
   - `src/components/database/DatabaseView.tsx` (`VIEW_COMPONENTS`)
   - the existing views in `src/components/database/views/` (CalendarView and TimelineView are the closest models)

## What to build

### PBS-7.2.18: recurring rows (PRD TB-19)
"A row repeats on a schedule (daily, weekly, monthly, quarterly, yearly, or a set day of the month), each copy with its own due date, owner and sub-items from a row template."

- **Setting a schedule:**
  - Add a **Repeat** option on a row (row page ⋯ menu, and the row peek) that reads like Notion's: Every N days / weeks (pick weekdays) / months (on day N, or on the "2nd Tuesday") / quarters / years.
  - Also offer a start date, an optional end date or count, and the date property that holds the due date.
  - The copy is built from a chosen row template, or from the row itself, and inherits owner and sub-items.
- **Storage:** a new `recurrences` table in your own marked section of `src/server/db/schema.ts`. Apply it with explicit SQL in drizzle's naming, and run `pnpm db:push` only if it shows nothing else.
- **Scheduler:** `server/recurrence.ts`, started from `server/collab.ts` with **one line**, like reminders.
  - It runs every 60 s and creates the next copy when it's due, for example N days before the due date, configurable (default: on the day).
  - It must be **idempotent**: a unique key per (recurrence, occurrence date), so a restart or a double run never makes duplicates.
  - It uses Asia/Kolkata time.
  - It writes through the same row-creation path as the app, so formulas, row numbers and rollups recompute.
  - It copies sub-items through the existing sub-item relation.
- **Display:**
  - Rows with a schedule show a small repeat icon next to the title, with the next date in its tooltip.
  - "Stop repeating" and "Skip next" are available.
  - Editing the schedule affects future copies only.
- **Permissions:** only users who can edit the table can set a schedule. Copies are created as the schedule's owner. If the owner loses edit access, the schedule pauses and says why.
- **Tests (node:test):**
  - next-occurrence maths for every frequency, including month-end (31st → 30 Feb-safe) and "2nd Tuesday"
  - time-zone edges
  - idempotency
  - end-after-count

### PBS-7.2.19: workload view (PRD TB-20)
"Open work per person per day or week, from any table with a person and a date field, with overloaded days marked."

- **View type:** add a new view type `workload` to the view spec. Append to the union in `spec.ts`, and give it a lenient read. Register it with **one entry** in `VIEW_COMPONENTS`.
- **Component:** `src/components/database/views/WorkloadView.tsx`.
  - **Layout:** rows are people; columns are days or weeks (a toggle), defaulting to the next 2 weeks; cells show count or effort.
  - **Settings:** pick the person property, the date property (a single date or a range spread across days), an optional effort property (number or duration), and what counts as "open": status not in the Complete group, by default.
  - **Capacity:** per person, defaulting to 8 h/day or 5 items/day, editable in view settings. Overloaded cells are marked with the danger token, with a tooltip showing load / capacity.
  - **Interaction:** clicking a cell lists its rows and opens them in the row peek.
  - **Grouping:** reuse `applyView` filters, so the view's filters apply.
  - **Mobile:** the person column stays frozen, the grid scrolls sideways, and it works by touch.
- **Server:** aggregate in `src/server/views.ts` only if needed. That file is being edited by another agent, so prefer a new `src/server/workload.ts`.
- **Tests:** bucketing per day and week (weeks start Monday, Asia/Kolkata), range spreading, effort sums, capacity flags, and filters applied.

## Boundaries (other agents are working right now)
**You own:**
- `server/recurrence.ts` and `src/lib/recurrence.ts` (+ test)
- `src/server/recurrence-actions.ts`
- `src/components/database/RepeatMenu.tsx`
- `src/components/database/views/WorkloadView.tsx`
- `src/server/workload.ts`
- `src/lib/views/workload.ts` (+ test)
- your schema section

**Shared files, small appends only:** re-read each one right before every edit, keep the change to one block, and redo just your part if an edit fails.
- `server/collab.ts`: one start line. It has the owner's uncommitted `COLLAB_HOST` edit; keep it.
- `spec.ts`: the union entry.
- `DatabaseView.tsx`: one `VIEW_COMPONENTS` entry.
- The row page or peek menu: one item.

**Don't touch** (others are fixing them):
- `TableView.tsx`, `table-engine.ts`, `relations.ts`, `views.ts` (except reading it)
- form and import files
- dashboard files and `prop-impact.ts`
- synced, button and table blocks, `menus.tsx`, `Editor.tsx`
- `Shell` and sidebar layout (a mobile agent)

## Rules
- **Dev server:** it's already running on :3100 and hot-reloads. Don't start a second one. `server/collab.ts` changes only take effect after the owner restarts `pnpm dev`. Say so; test the scheduler with unit tests and a one-off script.
- **Browser:** never launch puppeteer, playwright or Chrome for Testing; they trigger a macOS keychain prompt.
- **Scratch data:** test on a scratch table in My pages named `ZZ recur test`, and delete it afterwards. Don't edit the owner's real pages ("Team Salaries", "PBS Tasks", Vareeka, Polyvion).
- **Dependencies:** no new ones unless needed, and only MIT/Apache/BSD. Never `@blocknote/xl-*`.
- **Passing:** `pnpm typecheck` and `pnpm test` must pass.
- **Commits:** the working tree has other agents' uncommitted work, so **commit only your own files** with `git add <your paths>`, never `git add -A`.
  - Messages: `PBS-7.2.18: …` and `PBS-7.2.19: …`
  - End each message with your co-author line.
  - **Don't push.**
- **Tracking:** when done, set rows PBS-7.2.18 and PBS-7.2.19 in the **PBS Tasks** table (PBS teamspace) to **In review**, with a note in the row body: what was built, what was tested, and the commit hash.

## Report back
- What works.
- How you verified it.
- Files changed.
- The schema change.
- What needs the collab restart.
- Gaps.
