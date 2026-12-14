# Page components catalogue

Prebuilt components anyone can drop onto a page, from the "/" menu (group "Components") or the "+ Component" gallery under the editor. Each one is a single `component` block (`src/components/editor/components/`) whose settings live in its block props, so they sync through Yjs like any other block.

Read from PRD v2.0 (PRD Explorer, 8 Dec 2026), its build specs 7.0 to 7.9, `reckon.tasks.json` and the code on 14 Dec 2026. The PRD never says "component"; it says a dashboard is "a page made of views from several tables" (Section 6, TB-14) and that pages hold "live table views" and embedded Google files (7.1). The list below is what that implies across every module.

Status:
- **Built**: buildable now and in the app.
- **Needs module X**: the data it shows doesn't exist yet.
- **Needs Google**: needs Google sign-in and Drive, Calendar or Gmail scopes (7.5, DR-7).

## The components

| Component | PRD / Reckon keys | Data it needs | Exists today? | Status |
|---|---|---|---|---|
| Linked table view | TB-10 (PBS-7.2.10), TB-14, TB-4 | A table's columns and rows, with the block's own filters, sort and fields | Yes: `database_props`, rows as child pages | Built. Rows are editable in place for people who can edit the table. Board, list and calendar layouts wait for TB-3 views |
| Chart | TB-3 chart (PBS-7.2.3), TB-14, DR-10 | Rows grouped by a field, counted or summed | Yes | Built: bar, line, donut; count, sum, average |
| Number (KPI) | TB-3 number, TB-8, TB-14 | Count, sum, average, min or max of a column, with filters | Yes | Built |
| Progress | TB-14, Section 6 "project progress %", teamspace progress | A typed value, or done vs total in a table, or Reckon | Yes (`teamspaces.progress`, `reckon_project`, `src/server/reckon.ts`) | Built: manual, from a table, from Reckon (teamspace link or project link) |
| My tasks | TB-4 "person is me", Section 6 views ("My tasks"), CA-13 (table half) | Rows where a person field holds me and the status isn't done, across every table I can open | Yes | Built |
| Agenda of a table's dates | CA-2, CA-11, CA-13 (table half) | Rows with a date in the next N days | Yes | Built. Google events alongside need Google |
| People / team list | WS-1, GP-9, AC-1 | Teamspace members with role and title, or everyone | Yes (`teamspace_members`) | Built |
| Child pages | WS-2, WS-3 | The page's subpages I can open | Yes | Built |
| Table of contents | WS-4 | The page's headings | Yes (client side) | Built |
| New-row button | TB-9 (PBS-7.2.9), TB-1 | A table, preset values with "me" and "today" | Partly: presets live in the block; stored row templates (TB-9) don't exist yet | Built with presets |
| Form that adds a row | TB-11 (PBS-7.2.11) | A table, chosen and required fields, hidden pre-filled values, a thank-you message | Yes for signed-in people who can edit the table | Built. Public forms for people who don't sign in, file upload, and form-only access wait for TB-11's sharing half and 7.6 |
| Saved components ("My components") | WS-9 (templates), TB-14 | Any blocks, saved by a person | Yes (`saved_components`) | Built. Also listed on /templates |
| Reckon project progress | Teamspace overview, PBS review 14 Dec | Reckon's read-only database | Yes | Built (inside Progress) |
| Meeting notes list | MT-1, MT-10, MT-12 | Meetings with date, type, attendees | No: 7.3 isn't built. A linked view of a "Meeting notes" table works as a stand-in | Needs module 7.3 |
| Meeting recorder / transcript | MT-2, MT-4, MT-11 | Recording, transcript, summary | No | Needs module 7.3 |
| Approval / sign-off | AC-7, AC-17, Section 4 lifecycle | Who may approve, client actions, an audit row per approval | No: client actions and the full audit log (7.6) aren't built | Needs module 7.6 |
| My day | CA-13 | Today's Google events, meetings, tasks due and overdue | Table half only (see My tasks, Agenda) | Needs Google and 7.3 |
| Team calendar | CA-14 | People's schedules and due work side by side | Due work yes; schedules no | Needs Google |
| Workload | TB-20 | Open work per person per day from a person and a date field | Yes | Needs module 7.2 (TB-20 view); buildable next |
| Timeline | TB-16 | Rows with start and end dates | Yes | Needs module 7.2 (TB-16 view); buildable next |
| Drive folder | GW-8, GW-5 | A Drive folder listed live with the viewer's own Google access | No | Needs Google |
| Google Doc, Sheet or Slides preview | GW-9, GW-11 | The file, opened with the viewer's Google access | No (the Embed block shows public links only) | Needs Google |
| Gmail thread | GW-15 (Later) | A Gmail thread | No | Needs Google; Later in the PRD |
| Alerts / activity feed | AU-1, AU-4, SN-5, AC-17 | Alert rule runs, row changes, audit events | Barely: `audit_log` holds sharing only, `notifications` holds mentions only | Needs modules 7.7 and 7.9 |
| "Tell me when a row matches" | SN-16, AU-1 | Alert rules | No | Needs module 7.9 |
| Client company view | AC-10, AC-23 | "My company" filter, client companies | No | Needs module 7.0 / 7.6 |

## How a component respects access

- A component shows rows only from tables the viewer can open: every load goes through `requirePage(user, tableId, "view")`, per viewer, so two people on the same page can see different numbers. Charts and numbers count only those rows (DR-10).
- Writes (editing a cell, the new-row button, the form) go through `requirePage(..., "edit")` and the same `cleanValue` check as the table itself.
- On a public link page (`/s/<token>`) a component shows as a placeholder naming it; there is no signed-in viewer to check access for.

## Gaps: what the app doesn't cover yet

The "options for everything" review: important PRD areas with no code today, by module. All 158 Reckon tasks are still `todo` or `backlog`; this lists what is missing in the code, not task status.

- **7.0 Tenancy:** one seeded workspace, no sign-in, no roles or custom roles (AC-1, AC-19, AC-20), no client companies (AC-23), no hidden fields (AC-25), no RLS. Deferred by the 14 Dec review.
- **7.1 Pages:** Markdown import and export exist; server PDF export (WS-12) doesn't. The page converter (`server/blocknote-worker.mjs`) uses the default schema, so callouts, boards, columns and embeds drop out of exports, templates' previews and public links. Components are the exception (placeholder).
- **7.2 Tables:** only table layout and URL filters. Missing: saved and personal views (TB-4), board, list, calendar, chart and number views (TB-3), relations, rollups, formulas (TB-5 to TB-7), column totals (TB-8), row templates (TB-9), forms as their own shareable thing (TB-11), CSV and Excel import and export (TB-12), field-dependency warnings (TB-13), dashboards in the sidebar (TB-14), live updates across screens (TB-15), recurring rows (TB-19), field types duration, email, phone, files, row ID, created and edited (TB-2).
- **7.3 Meetings:** nothing beyond a "Not built yet" page.
- **7.4 Calendar:** nothing beyond a placeholder; My day and team calendar too.
- **7.5 Google Workspace:** nothing: no sign-in, picker, Drive folders, previews or save-to-Drive.
- **7.6 Access and clients:** page shares, public links and a minimal audit log exist. Missing: open and closed teamspace rules, groups, clients and guests, client actions and approvals (AC-7), internal comments (AC-11), "View as client" (AC-13 is dev-only "View as"), client home (AC-14), full audit log (AC-17).
- **7.7 Search, notifications, API:** no search (SN-1 to SN-4), the inbox has mentions only, no push or email, no follow or mute, no API, tokens or MCP connector (SN-10 to SN-12, Track B).
- **7.8 Platform:** no invitations, first sign-in, workspace settings groups, time zones or language files; personal appearance settings exist.
- **7.9 Alerts and connectors:** nothing: no alert rules, Slack, webhooks, Tally, GitHub, phone or WhatsApp.
