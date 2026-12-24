# Google Workspace: PRD check (7.5, GW-1 to GW-15)

Source: `docs/spec/7.5.md` (PRD), `docs/spec/7.5-build-plan.md` (plan), `docs/spec/7.5-with-decisions.md`. Marks: **Done**, **Partly**, **Not built**, **Excluded**. Nothing is checked against real Google; tests and sandboxes use fakes.

Status 23 Dec 2026: phases 1 to 11 built and reviewed. Review fixes (`55155a7`, `6178cbc`), browser QA on phone and desktop (`8353527`) and the audit (`fae60de`) are done. Everything is tested with fake Google only. Live Google checks and a real phone check are still open.

| ID | PRD item | Mark | Commit / evidence |
|---|---|---|---|
| GW-1 | Google sign-in for the firm's domain | Excluded | 7.0 row (cancelled); sign-in stays an identity-only app (21 Dec) |
| GW-2 | Connect your own Google account | Done | Phases 1, 2 and 11, and the Inbox notice kinds: `889f8da`, `57ea194`, `61252bf`, `1a1678d` |
| GW-3 | Save to app or to Drive | Done | Phase 8 and integration B: `2155ba9`, `b2a730a`, `2d9d72e` |
| GW-4 | Drive picker | Done | Phase 3: `e3862d5`. Phase 7 "Jump to default folder": `8541bf1`. Not yet checked against real Google |
| GW-5 | Drive folder per teamspace | Done | Phase 7: `8541bf1` |
| GW-6 | Link Drive files on pages | Done | Phase 4 and integration A/B: `a74f946`, `b7824d6`, `1a1678d`, `2d9d72e`. Not browser-checked |
| GW-7 | Drive files you can't open | Done | Phase 4 and integration A: per-viewer cards (name only unless Google allows), Request access with an Inbox notice, Check again; `a74f946`, `b7824d6`, `1a1678d`; `drive-links.db.test` 7/7 |
| GW-8 | Live Drive folder on a page | Done | Phases 6 and 9 and integration B: `5f99488`, `07a3065`, `2d9d72e`. "Show toolbar" toggle in the block menu: `src/components/editor/menus.tsx` (DriveItems), saved as `show_toolbar` on the block, read in `src/components/editor/blocks/driveFolder.tsx`. Not checked against real Google |
| GW-9 | Docs, Sheets, Slides previews | Done | Phase 5: `47e6bec`. "Show previews as pictures" is a per-viewer browser setting: `src/components/drive/pictures.ts`, toggle in the block menu (`menus.tsx`) and on the card (`DriveCards.tsx`). Not checked against real Google |
| GW-10 | Picker loads in 2 seconds | Done | Phase 3: `e3862d5`, 60 s listing cache. `scripts/perf-drive.ts` (22 Dec, fake Drive, 5,000 items, 300 ms per Google call, 30 runs, cache bypassed): picker open p95 685 ms, folder block p95 376 ms, Show more p95 745 ms; target 2,000 ms, pass. No timing against real Google |
| GW-11 | Create Google files from the app | Done | Phase 9 and integration B: `07a3065`, `2d9d72e` |
| GW-12 | Drive media on pages | Done | Phase 5: `47e6bec` |
| GW-13 | Move files to or from Drive | Done | Phase 10: `2a1974f`; integration A: `1a1678d`; dialogs, client confirmation on the server, large files, images: `00b6af2`; no second Drive copy, blocks switched on the server: `f8079e5`; audit: `fae60de`. Worker in `src/server/google/drive-moves.ts`; dialog with clients tick box in `src/components/drive/FileMoveMenu.tsx`. `drive-moves.db.test` 16/16 (fake Google). Not checked against real Google |
| GW-14 | Partial Google access still works | Done | Greyed Save to Drive and `/google` items, and the "Allow saving to Drive" links: `e3862d5`, `b2a730a`, `07a3065`, `2d9d72e` |
| GW-15 | Gmail threads linked to pages | Excluded | Later; design only, not in v1 |

Done means built and tested with fake Google; browser and live Google checks are still open.

## Deviations from the PRD (accepted)

- **`invalid_grant` does not wipe the calendar cache** (GW-2 logic 6 and 7.4 CA-1 logic 12). It marks the connection needing a reconnect and keeps the person's cached events greyed under the Reconnect banner, as 7.4 built it. Only an explicit disconnect, or connecting a different Google account, removes the cache. Accepted by Aman, 22 Dec 2026.
- **No `google_oauth_states`, `google_tokens`, `GOOGLE_TOKEN_KEY`**: the existing HMAC-bound state cookie and sealed token columns on `user_connections` do the same job (plan section 2).
- **Drive tables arrive per phase**: `7.5-drive.sql` holds the links, the access cache and the access requests; folder mappings, created files and file moves come with their own phases.
- Moves and copies follow the organisation's upload limit (GP-12: 1 to 100 MB, default 25), not the PRD's 1 to 500 MB.
- If a move or copy finishes but the page can't be updated at that moment (co-editing service down or restarted, or edit access just lost), the person normally gets a notice and the block is not switched later. If the card is deleted during a copy, the copied file stays on the page's file list with no block.
- A retry finds an upload whose answer was lost through a private marker on the Drive file. Google's search can lag, so a very quick retry could still miss it.
- `files` has no `sha256` or thumbnails column, so moves skip de-duplication and thumbnail clearing.
- The moves worker checks for jobs every 5 s, not every 60 s, so the 2 s progress toast doesn't wait a minute.
- The upload route takes the raw file body, with the name and size in `x-pbs-name` and `x-pbs-size` headers, not multipart. The true type is read from the first bytes.
- Clients, and people with no working Google connection, skip the "Where should this go?" dialog and save to the app. The note for clients is not shown.
- "Saved to Drive: <folder>" shows in a toast, not on the card. An image saved to Drive shows as an image (served through Drive), not as a Drive card. HEIC conversion is skipped on the Drive path.
- "Ask for access" on a mapped folder opens Google's own folder page. PBS access requests exist for files only.
- The daily sweep's "ran today" memory is in memory, so a restart after 03:00 can run one extra, harmless pass.
- The folder block draws its own rows. It shares the picker's icons, but not the picker's row, because it needs an "Add to page" menu and grid tiles.
- Drive link ids are scoped to the pages that hold them (Aman, 22 Dec). A viewer gets a link's name or content only through a page they can open that holds the link. Links in page bodies made before this change are recorded the first time an editor opens the page.

## Beyond the PRD, 24 Dec

**Meeting notes as a Google Doc** (asked by Aman, not a PRD item). Built and tested with fake Google only; not tried with a real account.

- Where: the meeting's ••• menu and Share ▸ Export, "Export Google Doc", with the same transcript question as the other formats. Hidden for people who never connected Google; without the saving permission the row is "Allow saving to Drive".
- What: `exportToGoogleDoc` in `src/server/google/notes-doc.ts`. The content is what the PDF holds, clipped to the person's rights. The Doc always goes to the person's own My Drive, never to a folder mapped for the page or teamspace: it holds what this one person may read, and that folder's readers may not be allowed to. Sharing is never touched. Guests are refused.
- Again: the same person's next export fills the same Doc. A Doc edited in Google is left as it is and a new one is made. A trashed or read-only one is replaced.
- No migration: the Doc carries a private mark (`appProperties`), and `google_created_files` remembers it for when Drive's search lags.
- Tests: `src/server/google/notes-doc.db.test.ts` (12, run alone).
- To check with real Google: that Drive keeps the `modifiedTime` we send with the content (if not, the code writes Google's own time back and allows 5 seconds), and how the converted Doc looks.

## 4. Owner steps before live checks

1. In Google Cloud, enable the Google Drive API and add the scopes `drive.readonly` and `drive` to the Internal consent screen (see `docs/google/ADMIN.md`).
2. Restart the collab container, so the sweep and the moves worker load.
3. Apply the migrations `7.5-google-connection.sql`, `7.5-drive.sql`, `7.5-drive-rest.sql` and `7.5-drive-link-pages.sql` to the live database (`pbs-db-1`), then rebuild the image.
4. Everyone reconnects Google, then presses "Allow viewing Drive" and "Allow saving to Drive".
5. Live checks run only after Aman says yes, with "ZZ" files and no sharing changes.
