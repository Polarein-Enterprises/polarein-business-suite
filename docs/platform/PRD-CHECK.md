# Search, notifications and API: PRD check (7.7, SN-1 to SN-17)

Source: `docs/spec/7.7.md` (PRD, with the v2 box), `docs/spec/7.7-build-plan.md` (plan). Marks: **Done**, **Excluded**. Tests use fakes and the dev database; nothing is checked against real Google, Apple or Mozilla push services, or real AI apps.

Status 22 Dec 2026: phases 0 to 12 built on branch `7.7`; the close-out is `7e94f2a`. 105 DB test files pass when run one at a time. Re-read 23 Dec: SN-3, SN-15, SN-16 and SN-17 rows corrected against the code.

| ID | PRD item | Mark | Commit / evidence |
|---|---|---|---|
| SN-1 | Search across the workspace and palette | Done | `ca64058` (index and query), `6a838e1` (search page) |
| SN-2 | Hindi and English search text | Done | `2f5b4a0` (text rules), `ca64058` (query) |
| SN-3 | Quick search and recent pages (Ctrl+K) | Partly | `src/server/search/quick-search.ts` returns up to 8 matches, pages and rows, plus up to 3 meetings, with the sidebar's Recent list first. Missing: no `recent_items` table (the sidebar list is used instead, see deviations); no open-count or days weighting in the ranking (no `Math.log` or `Math.exp` in `src/server/search/`). `docs/DECISIONS-LOG.md` records the weighting as not built ("Quick search doesn't put pages you open often higher up"). Palette: `src/components/shell/CommandPalette.tsx`. Not checked in a browser |
| SN-4 | Search speed on 100,000 documents | Done | `ca64058`, `764bf7b` (perf script and figures below) |
| SN-5 | Inbox categories and live unread count | Done | `bc294b3` (core), `f34c892` (tabs, stream, title) |
| SN-6 | Browser push | Done | `f9d0bdc` (Web Push, send loop), `b9ee82a` (outbound safety). Code: `src/server/push/webpush.ts`, `src/server/push-actions.ts`. Not checked with a real push service |
| SN-7 | Email alerts after a delay and a daily digest | Done | `fae1026` (email and digest), `99b0c97` (timing), `4af499c` (platform settings) |
| SN-8 | Follow and mute | Done | `bc294b3` (follows), `99b0c97` (mutes) |
| SN-9 | Notification settings per person | Done | `f9d0bdc` (push), `99b0c97` (routing), `b1f3234` (screen) |
| SN-10 | API tokens | Done | `4fef3c4` (hashed tokens, scopes), `53baafb` (errors), `bb97681` (routes), `3053d4d` (screen) |
| SN-11 | REST API with idempotency and a call log | Done | `4fef3c4` (idempotency, rate limits, call log), `bb97681` (routes), `3053d4d` (activity) |
| SN-12 | Claude connector (MCP) with OAuth | Done | `f9c4873` (MCP tools), `f5ed754` (OAuth), `c6d8451` (connector screens), `4af499c` (switches) |
| SN-13 | Signed email unsubscribe | Done | `fae1026`, `99b0c97` |
| SN-14 | Folding and review notices | Done | `bc294b3` (folding), `f34c892` (rows and buttons). Review notices do not fold (see deviations) |
| SN-15 | Date reminders | Moved to 7.9 | The PRD's v2 box moves it to 7.9 as alert rules (AU-1). Built there; see `docs/automations/PRD-CHECK.md` |
| SN-16 | Saved-view subscriptions | Moved to 7.9 | The PRD's v2 box moves it to 7.9 as alert rules (AU-1). Built there; see `docs/automations/PRD-CHECK.md` |
| SN-17 | Outgoing webhooks | Moved to 7.9 | The PRD's v2 box moves it to 7.9 as AU-9, built there (`src/server/connectors/webhooks-out.ts`). See `docs/automations/PRD-CHECK.md`. `b9ee82a` is the outbound safety helper for SN-6 only |

Done means built and tested against the dev database; nothing is on the live database until Aman says so.

## Audit gaps closed (22 Dec, F10 to F12; not committed when written)

| Id | What was added | Test |
|---|---|---|
| SN-4 | Teamspace filter takes several; "Custom range" for Edited; meetings follow the date filter and the sort; "Rebuild search" moved to Settings, Search and alerts, with a confirm dialog | `src/server/search-filters.db.test.ts` |
| SN-5 | 30 items a page; a folded item rises with its last alert and its chevron lists the targets; "Mark all as read" covers the open tab; the bell opens a menu of the latest 10; the "Unread" tab hides read items and the open tab is kept in this browser per person (no separate "Unread only" toggle: the tab does the same, DECISIONS-LOG); items of trashed pages show "In Trash"; Reviews shows the open count | `src/server/inbox-pages.db.test.ts` |
| SN-10 | Token description, expiry 30 days / 90 days / 1 year / Never, calls a minute 10 to 600 | `src/server/api/api-gaps.db.test.ts` |
| SN-11 | `/api/v1/openapi.json`; row writes by field name or id; row query `filter`, `sort`, `search` (200 rows at most); `GET /pages/{id}` returns JSON `blocks` (type, text, level, checked, children; a page chip shows a title only if the person can open that page); `PUT /pages/{id}/blocks` with `baseVersion`, refused (422, names them) when the body holds anything the API can't write; the field rename and delete dialog names the API tokens | `src/server/api/api-gaps.db.test.ts` |

- A page's `version` is a hash of its body (no new column). A replace checks it on the live document; typing still in flight from an open editor merges in beside the new blocks.
- Browser-checked 22 Dec at 1440x900 and 375x812 on a dev server and a database clone, with no collab server (so no page body was read or written there). On phones the Inbox is under More; there is no bell.
- The unread badge does not count items of trashed pages, which the list now shows (`src/server/notify/stream.ts`).

## Search performance (`764bf7b`, `scripts/perf-search.ts`)

The run used 100,000 documents, half Hindi and half English, with 200 timed queries per path and language. Worst p95:

| Path | Language | p95 |
|---|---|---|
| searchWorkspace | English | 196 ms |
| searchWorkspace | Hindi | 173 ms |
| quickSearch | English | 143 ms |
| quickSearch | Hindi | 243 ms |

The slowest single query was 381 ms (Hindi prefix). The target is p95 under 1 s, so it passes. A Hindi misspelling is not corrected: there is no Hindi spelling fallback.

## Deviations and decisions

- `web-push` is MPL-2.0, which the licence rule does not allow. Web Push (RFC 8291 encryption and RFC 8292 VAPID) is written on Node crypto with no package.
- `@modelcontextprotocol/sdk` (MIT) is the only new package.
- Tokens and the Claude connector act as the person, narrowed to the Member view, so hidden fields are never visible to them.
- Hidden fields are searchable by owners and admins only.
- The existing notification writers are untouched. A delivery evaluator adds push and email to their rows, and only rows from the last 30 minutes are sent.
- The PRD's `recent_items` table is not built. The sidebar Recent list is kept.
- The existing Inbox tabs keep their places. The new tabs (Assigned, Reviews, Comments, Other) come after them.
- Review notices do not fold.
- Connector tools: 7 read and 7 write. None deletes, moves, renames, shares or restores. Items Claude creates show "Created by Claude (for <person>)".
- One shared SQL access rule (`src/server/access-sql.ts`) now serves the socket recheck, notifications, push and email. It is checked against `pageAccess`.
- After sign-in a person returns to the connector page (`?next=`, relative paths only).
