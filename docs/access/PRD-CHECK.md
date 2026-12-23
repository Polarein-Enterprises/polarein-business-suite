# Access and clients: PRD check (7.6, AC-1 to AC-25)

Source: `docs/spec/7.6.md` (PRD), `docs/spec/7.6-build-plan.md` (plan), `docs/spec/7.6-with-decisions.md`. Marks: **Done**, **Partly**, **Excluded**. Tests use fakes; nothing is checked against real Google or Microsoft. AC-9 was removed from the PRD and has no row.

Status 23 Dec 2026: phases 0 to 13 built on branch `7.6`. A later audit found gaps behind several Done marks. The fixes are in the commits after `987dde7` ("Audit fixes" below); `src/server/access-audit.db.test.ts` holds them. Checked by reading the code on 23 Dec; no test was run on this pass.

| ID | PRD item | Mark | Commit / evidence |
|---|---|---|---|
| AC-1 | Roles per workspace | Done | Existed (`users.role` per organisation); pinned by phase 1 `547dba6`. A client label is derived (`isClient`, `336263b`). Audit: "Restore access" for removed people and moving a leaver's My pages were missing; added |
| AC-2 | Open, closed, private teamspaces | Done | Browse, join, ask and Inbox grant or dismiss: `6024f6a`, `teamspace-join` tests; join requests need no anchor page (`f4c3d3c`) |
| AC-3 | Page access levels | Done | Default level for members (`teamspaces.member_level`): `3db2de9`, `336263b`, `6024f6a`; regression `547dba6`. Audit: meetings, tasks and recurring rows ignored the member default level and team shares; they now use the one resolver |
| AC-4 | Share with people and groups | Done | Teams as groups, include subpages, 200-share cap: `138a4da`, `336263b`. Audit: no clients group could be created; Teams now has a Kind. A meeting shared with a clients group now reaches its guests (list, page, search, notice), with the guest scope and cap |
| AC-5 | Rows follow table | Done | Existed; pinned by `547dba6` |
| AC-6 | Clients see only shared items | Done | Exact shares only for clients: `336263b`, `7288336`, `4530295`, `f4c3d3c` |
| AC-7 | Client actions | Done | Client actions per share and approve through a view scope: `3db2de9`, `138a4da`, `a528231` |
| AC-8 | Invite clients, sign in without passwords | Done | "Add client" invite, sign-in link kept: `138a4da`. Emergency Admin sign-in (the PRD keeps it): `scripts/emergency-admin.ts` (link for 15 minutes, signs in for 2 hours, Audit log line, other admins told), `src/server/emergency.ts` (Audit log when used), red bar on every screen in `src/app/(app)/layout.tsx`. Not checked on a real dedicated install |
| AC-10 | Table views for clients | Done | Shared views with scope, company rows, field list, export: `a528231`, `a3f9c41`. Code: `src/components/database/ClientViewDialog.tsx` (an empty filter shows "Every row will be visible" and needs a second click, "Share all rows"); `src/server/client-view-actions.ts`; `src/server/client-views.ts`. Not checked in a browser |
| AC-11 | Internal comments by default | Done | Derived client document, client-visible threads, member comment path refuses clients: `7288336`, `248ddac`, `f4c3d3c` |
| AC-12 | Public links | Done | 256-bit tokens, identical failure page, no-store and noindex, robots, rate limit, view count: `4287245`, `4448396`. Audit: tables and rows could get a link and the per-address limit was 120; now refused and 60 a minute |
| AC-13 | View as client | Done | Same resolver and client views, read-only: `bd0f28a`. Code: `src/server/preview-as-client.ts` (`previewTargets` lists clients with the page, any client with an account, and client companies; "A client with nothing else shared" is a made-up client with no company, line 63); `src/components/share/ViewAsClient.tsx`. Not checked in a browser |
| AC-14 | Client home | Done | Client shell, "This page isn't available" for unshared links: `7288336`, `4448396` |
| AC-15 | Instant removal | Done | Sockets closed, Google revoked, 60 s recheck, Origin check, nightly sweep: `28f4035`, `4530295` |
| AC-16 | Visibility banner | Done | Audience summary and banner, shown to members only, also in the 7.5 move and upload dialogs: `fba9b8f`, `d814167`, `bb48af1` |
| AC-17 | Admin log | Done | `writeAudit` in its own transaction, labels, filters, formula-safe CSV, append-only trigger: `75846b9`, `cd8c723`, `57bfbc6`, `3db2de9`. Audit: sharing changes logged outside their transaction; fixed |
| AC-18 | Client last opened | Excluded | Later, design only. No table, no function |
| AC-19 | Role permission matrix | Done | Read-only matrix generated from `ROLE_RULES`: `85e357f` |
| AC-20 | Custom roles | Done | Six capabilities that add to Members only: `85e357f`, `3db2de9` |
| AC-21 | Guests | Done | Existed; guests keep their rules and get the client cap; pinned by `547dba6`. Guests and clients are one role (see deviations). Audit: guests still reached some workspace lists; closed |
| AC-22 | Why can they see this | Done | `explainAccess` and the access report: `fba9b8f` |
| AC-23 | Client companies | Done | Companies and the "my company" view scope: `138a4da`, `a528231`. Audit: "View as this client" and "What this client can see" were not on the client list; added |
| AC-24 | Per-company sign-in | Excluded | Later, design only |
| AC-25 | Hidden fields | Done | `hiddenPropIds` at every reader, including rollups, search, exports and public links: `6d5f4bd`, `a3f9c41` |

Done means built and tested against the dev database; nothing is on the live database until Aman says so.

## Deviations and decisions

- **Guest and client are one role** (Aman, 22 Dec). Every guest gets the client rules: exact shares only, a read-only derived comment document, the client sidebar, no templates, profiles show names only. A client company is an optional label.
- **Guest share cap.** Direct, team and link shares are capped at Comment and at the organisation's guest maximum. The PRD makes Comment the highest level for clients.
- **Comment checkbox.** A guest can comment only when the share's "comment" box is ticked.
- **Public links follow the PRD.** They show only comments marked for clients. Visitors can't comment, and tables and inline views are hidden on public pages.
- **Teamspace join requests** reach owners even when the teamspace has no pages, because `notifications.page_id` is now nullable (migration `7.6-notifications-teamspace.sql`).
- **Sign-in stays as it is:** the one-time link plus Google. No client passwords and no 6-digit code (Aman, 15 Dec).
- **Custom roles** only add six named powers to Members. They never manage teamspace people.
- **Removal:** open sockets are rechecked every 60 s and closed at once on removal, and Google is disconnected.
- **Admin log** is append-only through a database trigger. A purge flag exists for tests only. The table-owning role can still drop the trigger (accepted, `docs/SECURITY.md`).

## Audit fixes (22 Dec)

- **Session lengths** are now settings (Settings ▸ Organisation ▸ Security ▸ Sessions): members 14 days unused and 90 at most, guests 7 and 30. Before, every session lasted 30 days with no unused limit. One sign-in covers every organisation of an email, so the strictest applies.
- **Switching public links off** stops existing links when they are opened. It does not delete them, so switching it back on revives them (PRD: "stops all existing links").
- **Teams and guests:** a team share reaches a guest only through a clients group, everywhere. A guest left in a members team from before gets nothing through it.
- **A teamspace gives a guest nothing:** no reading, writing or listing, at any "Clients can at most" level. A teamspace's name is not offered to them.
- **Senior review, round 3 (22 Dec):** fixed. Moving a leaver's pages keeps meetings private and is logged; crossing the guest line leaves the other kind of team; the Move to list, the editor directory and "What this client can see" name only what the person may know; guests create no pages; an unaccepted invitation doesn't set session lengths and an ended session is deleted; public links never serve a table or row; guests are not restored while guests are off.
- `src/server/guest-sweep.db.test.ts` calls every entry point as a guest and as a Can view member and fails on any write that isn't the caller's own. It takes about 2 minutes, so it runs only with `SWEEP=1`.
