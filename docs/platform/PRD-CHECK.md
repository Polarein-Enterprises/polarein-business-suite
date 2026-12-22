# Search, notifications and API: PRD check (7.7, SN-1 to SN-17)

Source: `docs/spec/7.7.md` (PRD, with the v2 box), `docs/spec/7.7-build-plan.md` (plan). Marks: **Done**, **Excluded**. Tests use fakes and the dev database; nothing is checked against real Google, Apple or Mozilla push services, or real AI apps.

Status 22 Dec 2026: phases 0 to 12 built on branch `7.7`; the close-out is `7e94f2a`. 105 DB test files pass when run one at a time.

| ID | PRD item | Mark | Commit / evidence |
|---|---|---|---|
| SN-1 | Search across the workspace and palette | Done | `ca64058` (index and query), `6a838e1` (search page) |
| SN-2 | Hindi and English search text | Done | `2f5b4a0` (text rules), `ca64058` (query) |
| SN-3 | Search results with snippets and filters | Done | `ca64058`, `6a838e1` |
| SN-4 | Search speed on 100,000 documents | Done | `ca64058`, `764bf7b` (perf script and figures below) |
| SN-5 | Inbox categories and live unread count | Done | `bc294b3` (core), `f34c892` (tabs, stream, title) |
| SN-6 | Browser push | Done | `f9d0bdc` (Web Push, send loop), `b9ee82a` (outbound safety) |
| SN-7 | Email alerts after a delay and a daily digest | Done | `fae1026` (email and digest), `99b0c97` (timing), `4af499c` (platform settings) |
| SN-8 | Follow and mute | Done | `bc294b3` (follows), `99b0c97` (mutes) |
| SN-9 | Notification settings per person | Done | `f9d0bdc` (push), `99b0c97` (routing), `b1f3234` (screen) |
| SN-10 | API tokens | Done | `4fef3c4` (hashed tokens, scopes), `53baafb` (errors), `bb97681` (routes), `3053d4d` (screen) |
| SN-11 | REST API with idempotency and a call log | Done | `4fef3c4` (idempotency, rate limits, call log), `bb97681` (routes), `3053d4d` (activity) |
| SN-12 | Claude connector (MCP) with OAuth | Done | `f9c4873` (MCP tools), `f5ed754` (OAuth), `c6d8451` (connector screens), `4af499c` (switches) |
| SN-13 | Signed email unsubscribe | Done | `fae1026`, `99b0c97` |
| SN-14 | Folding and review notices | Done | `bc294b3` (folding), `f34c892` (rows and buttons). Review notices do not fold (see deviations) |
| SN-15 | Date reminders | Excluded | Moved to 7.9 (alert rules, AU-1) by the v2 box in the PRD |
| SN-16 | Saved-view subscriptions | Excluded | Moved to 7.9 (alert rules, AU-1) by the v2 box in the PRD |
| SN-17 | Outgoing webhooks | Excluded | Later, now AU-9 in 7.9. No build. `b9ee82a` is the outbound safety helper for SN-6 only, not webhooks. Security design is in plan §4d |

Done means built and tested against the dev database; nothing is on the live database until Aman says so.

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
