# Reckon in PBS

Type "/" on a page with a task table, pick Reckon: the report shows right after the table, and Reckon's logo stands beside the page's title. Read only. Asked for by Aman, 26 Dec 2026.

**Two halves.** Reckon (its own repository) recognises the columns, works out the report and draws it. PBS only hands over the table as the person may see it, and gives the report a place. No calculation, column guess or chart belongs in this folder.

**State: off.** Reckon's own folder isn't in PBS yet. Until then `engine/` holds two `null`s, so there is no "/" item, no badge and no report.

## Rules it keeps

- The table is read through `requirePage` and `getDatabase` for the person asking. Columns hidden from them, and columns worked out from those, reach neither the numbers nor the history.
- Guests see nothing, and the server doesn't read the table for them. Public links and exports show one plain line.
- The whole table counts, not the view's filter. Rows in Trash don't.
- Numbers about other people by name are for people with Full access to the table ("lead"). Everyone else gets their own.
- The server keeps the last 50 reports in memory for at most an hour, each for one person and one exact state of the table.
- The page stores the table's id and the person's corrections, never a number.
- Status changes are known from `status_transitions`. PBS keeps no history of dates, so nothing may claim there was no change.
- More than 10,000 rows: no report (`MAX_ROWS`), because it is worked out inside the request.

## Putting Reckon in

1. Copy the folder Reckon exports to `engine/connect/`, unchanged, with its version stamp and notices.
2. `engine/server.ts`: set `reckonEngine` to its `buildReport`. `engine/client.ts`: set `reckonParts` to its three components, with their words from `messages/en/reckon.json`.
3. Map its `--reckon-*` colours in `reckon.css`. Replace `contract.ts` by its types.
4. Check that no model file is in the browser's bundle, then run the tests in this folder and click through a page, a table's own page, a phone and a guest.

## Switching it off, or deleting it

Off: set both constants in `engine/` to `null`. Blocks already in pages stay and show nothing.

Deleted: remove this folder, `src/app/api/databases/[id]/reckon/` and `messages/en/reckon.json`, then the lines `git grep -il reckon` finds in these files:

| File | What is there |
|---|---|
| `src/components/editor/blocks.tsx` | the block type |
| `src/components/page/Editor.tsx` | the "/" item |
| `src/components/page/PageView.tsx` | the badge |
| `src/components/database/DatabaseView.tsx` | the badge, the place under the grid, the description's "empty" check |
| `src/components/database/views/TableView.tsx` | the grid keeps its height when a report follows |
| `src/lib/doc-refs.ts`, and `...newCol` in `src/server/duplicate.ts` | a copied page's block follows its copied table and columns |
| `src/server/public-share.ts`, `server/blocknote-worker.mjs` | the plain line in public links and exports |
| `src/server/test-support/isolation-cases.ts` | the test case of the route |

There is no migration and no package. A page that still holds a block loses only that block the next time someone opens it. `src/server/reckon.ts`, `src/lib/reckon-progress.ts` and the Progress component's Reckon source are older and separate: leave them.
