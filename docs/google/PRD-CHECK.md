# Google Workspace: PRD check (7.5, GW-1 to GW-15)

Source: `docs/spec/7.5.md` (PRD), `docs/spec/7.5-build-plan.md` (plan), `docs/spec/7.5-with-decisions.md`. Marks: **Done**, **Partly**, **Not built**, **Excluded**. Nothing is checked against real Google; tests and sandboxes use fakes.

Status 22 Dec 2026: phases 1 and 2 built (connection layer, Connected apps page).

| ID | PRD item | Mark | Commit / evidence |
|---|---|---|---|
| GW-1 | Google sign-in for the firm's domain | Excluded | 7.0 row (cancelled); sign-in stays an identity-only app (21 Dec) |
| GW-2 | Connect your own Google account | Done | Phases 1 and 2: `889f8da`, `57ea194` |
| GW-3 | Save to app or to Drive | Not built |  |
| GW-4 | Drive picker | Done | Phase 3: `e3862d5`. Not yet checked against real Google |
| GW-5 | Drive folder per teamspace | Not built |  |
| GW-6 | Link Drive files on pages | Partly | Phase 4: `drive_file` block, `/drive`, paste menu for Google file addresses, Files cell Drive entries, Markdown/HTML export by name. Folders wait for phase 6. Not browser-checked |
| GW-7 | Drive files you can't open | Done | Phase 4: per-viewer cards (name only unless Google allows), Request access with an Inbox notice (sent as kind `reminder`, which toasts; the new kinds are in the union for later use), Check again; `drive-links.db.test` 7/7 |
| GW-8 | Live Drive folder on a page | Not built |  |
| GW-9 | Docs, Sheets, Slides previews | Not built |  |
| GW-10 | Picker loads in 2 seconds | Partly | Phase 3: `e3862d5`, 60 s listing cache. No timing against real Google |
| GW-11 | Create Google files from the app | Not built |  |
| GW-12 | Drive media on pages | Not built |  |
| GW-13 | Move files to or from Drive | Not built |  |
| GW-14 | Partial Google access still works | Not built |  |
| GW-15 | Gmail threads linked to pages | Excluded | Later; design only, not in v1 |

## Deviations from the PRD (accepted)

- **`invalid_grant` does not wipe the calendar cache** (GW-2 logic 6 and 7.4 CA-1 logic 12). It marks the connection needing a reconnect and keeps the person's cached events greyed under the Reconnect banner, as 7.4 built it. Only an explicit disconnect, or connecting a different Google account, removes the cache. Accepted by Aman, 22 Dec 2026.
- **No `google_oauth_states`, `google_tokens`, `GOOGLE_TOKEN_KEY`**: the existing HMAC-bound state cookie and sealed token columns on `user_connections` do the same job (plan section 2).
- **Drive tables arrive per phase**: `7.5-drive.sql` holds the links, the access cache and the access requests; folder mappings, created files and file moves come with their own phases.
