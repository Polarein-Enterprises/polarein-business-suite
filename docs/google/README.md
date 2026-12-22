# Google Workspace (7.5): what exists

PRD: `docs/spec/7.5.md`. Plan: `docs/spec/7.5-build-plan.md`. Status per item: `docs/google/PRD-CHECK.md`. Owner steps: `docs/google/ADMIN.md`.

Each person connects their own Google account once. One connection serves Calendar, Meet, Gmail and Drive. What it can do depends on the permissions granted.

## What is built

- **Connection layer.** `src/server/google/connection.ts`: one token refresh at a time per connection, the needs-reconnect state (with one Inbox notice, then at most one a week), explicit disconnect (revokes at Google, wipes cached Drive access and the calendar cache). Permission sets and what they switch on: `src/lib/google-scopes.ts`. Tokens never leave the server.
- **Connected apps page** in Settings: Google row with email, status, the feature list, Reconnect, Disconnect.
- **Drive.** `src/server/google/drive-client.ts` (requests, retries, no permission-changing calls), `drive-list.ts` (folder listings, cached 60 s in memory), `drive-links.ts` (links to Drive files and their access states), `drive-action.ts`. UI: `src/components/drive/DrivePicker.tsx` and `DriveCards.tsx`.
- **Shared retry loop** `src/server/google/fetch.ts`, used by Calendar and Drive.
- **Daily sweep and purge**, below.

## Background loops

All run in the collab process, as 60-second loops started from `server/collab.ts`, like `server/reminders.ts`. **They do not hot-reload: restart the stack after changing a file in `server/`.**

`server/google-sweep.ts` (`startGoogleSweep`):

- **03:00 workspace time, purge.** Deletes expired `drive_access_cache` rows.
- **03:30 workspace time, sweep.** For each `connected` Google connection not used for 30 days, asks for a token. If Google answers `invalid_grant`, the connection is marked needs-reconnect (`markConnectionBroken`) and the person gets the Inbox notice. The calendar cache is not wiped. A refresh that fails any other way changes nothing.
- Each step runs once per workspace per day. The "ran today" memory is in the process; both steps are safe to repeat, so a restart at worst runs one extra pass. A successful refresh sets `last_used_at`, so the same connection is not checked again.
- `purgeGoogle(now)` and `sweepGoogleConnections(now, { fetch })` are exported for tests: `src/server/google/sweep.db.test.ts` (run alone with `pnpm exec tsx --env-file=.env --test <file>`).
