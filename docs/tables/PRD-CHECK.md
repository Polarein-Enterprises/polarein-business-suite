# Table builder: PRD check (7.2, TB-1 to TB-21)

Source: `docs/spec/7.2.md` (PRD, with the v2 box), `docs/spec/7.2-with-decisions.md`, `docs/DECISIONS-LOG.md`. Marks: **Done**, **Partly**.

Written 23 Dec 2026. Each row was checked by reading the code and, where a test is named, by that test. "Done" means the card's parts are there; it does not mean every "Done when" line was measured, and screen behaviour without a named test has no automated proof. Paths are under `src/`. Database tests run one file at a time.

| ID | PRD item | Mark | Where | Tests | Differences and what is open |
|---|---|---|---|---|---|
| TB-1 | Tables and row pages | Done | `server/database-actions.ts`, `server/databases.ts`, `components/database/{DatabaseView,RowPeek,RowProps}.tsx` | `server/table-writes.db.test.ts`, `server/trashed-writes.db.test.ts`, `server/locked-writes.db.test.ts` | Rows are pages, not a separate `rows` table |
| TB-2 | Field types (with duration) | Done | `lib/props/{types,registry}.ts`, `components/database/{cells,cell-registry}.tsx`; "Share this row?" for an assignee who can't open it: `server/row-assign.ts`, `ShareRowPrompt.tsx`; "Replace with" for a deleted option: `OptionMenu.tsx` | `lib/props/registry.test.ts`, `server/field-types.db.test.ts`, `server/row-assign.db.test.ts`, `server/table-gaps.db.test.ts` | |
| TB-3 | Views: table, board, list, calendar, chart, number | Done | `server/{views,view-actions}.ts`, `components/database/views/*`; Unscheduled rows dragged onto a day: `CalendarViewImpl.tsx`; chart split and number comparison: `lib/views/charts.ts` | `lib/views/{views,board,views-72,chart-split,charts}.test.ts`, `server/{views-stored,view-concurrent}.db.test.ts` | Charts use Recharts, not ECharts (decisions log). Totals are worked out in the server process after the access filter, not in SQL. The calendar drag has no automated test |
| TB-4 | Filters, sorts, groups, visible fields | Done | `components/database/toolbar/*`, `lib/views/{apply,draft,spec}.ts`, "Save as my view" in `DatabaseView.tsx` | `lib/views/{tb-fixes,views}.test.ts`, `components/database/toolbar/logic.test.ts`, `server/{views-sql,client-filter,view-save,search-filters}.db.test.ts` | 24 Dec: is any of, is none of, contains any of, contains all of, N days ago and N days from now were missing and are built; linked rows are picked by title. Checked in the browser at 1440 and 375 px. A saved filter on a relation to any object shows "Hidden row" until picked again. |
| TB-5 | Relations | Done | `server/{relations,relation-actions}.ts`, `RelationCell.tsx` | `server/relations.db.test.ts`, `server/row-links.db.test.ts`, `lib/props/relation.test.ts` | |
| TB-6 | Rollups | Done; set-up reworked 24 Dec (adds the missing relation, names the column, takes over the number format) | `server/table-engine.ts`, `RollupEditor` in `components/database/cell-registry.tsx` | `server/rollups.db.test.ts`, `server/table-engine.db.test.ts`, `lib/views/calc-groups.test.ts` | A rollup saved before 24 Dec keeps its plain number until its column or calculation is picked again |
| TB-7 | Formulas | Done; editor and column reworked 24 Dec (coloured text, errors with a one-click fix, examples from the table's own columns, result as the cell shows it) | `lib/formula/*` (`assist.ts` for suggestions and examples), `FormulaEditor.tsx`, `formula-pieces.ts` | `lib/formula/*.test.ts`, `formula-pieces.test.ts`, `server/formulas.db.test.ts` | |
| TB-8 | Column totals | Done | `lib/views/apply.ts`, `components/database/views/TableView.tsx`, `components/database/toolbar/CalcFooter.tsx` (grouped list, totals in the column's own format) | `lib/props/registry.test.ts`, `server/views-stored.db.test.ts`, `lib/views/calc-groups.test.ts` | |
| TB-9 | Row templates | Done | `lib/row-templates.ts` (me, today plus or minus N days, now, start of month; 09:00 in a column with time), `RowTemplates.tsx`, `server/template-actions.ts` | `lib/row-templates.test.ts` | |
| TB-10 | Linked views and dashboards | Done | `server/{linked-view-actions,dashboard-actions}.ts`, `EmbeddedDatabaseView.tsx`, `lib/dashboards.ts` | `lib/{linked-views,dashboards}.test.ts`, `server/share-hidden.db.test.ts` | |
| TB-11 | Forms | Done | `server/{form-actions,form-submit}.ts`, `lib/forms.ts`, `FormBuilderDialog.tsx`, `PublicFormClient.tsx`, `app/f/[token]` | `lib/forms.test.ts`, `server/{form-submit,form-save,form-full}.db.test.ts` | Extended by Aman's decisions (Chosen people, opening on a schedule) |
| TB-12 | CSV import and export | Done | `server/{import-actions,spreadsheet}.ts`, `ImportSpreadsheetDialog.tsx`, `app/api/databases/[id]/export` | `server/{import-limits,import-duplicates,view-concurrent,table-writes}.db.test.ts`, `lib/import-mapping.test.ts` | Old `.xls` is refused (decisions log) |
| TB-13 | Changing fields safely | Partly | `server/{prop-impact,database-actions,table-work}.ts`, `lib/prop-impact.ts`, `PropLabel.tsx`: preview, confirm token ("Things changed while you were looking"), text to person by name or e-mail, a formula or rollup keeps its results, "Replace with", restore | `server/{table-gaps,table-writes,table-work}.db.test.ts`, `server/column-changes.test.ts` | A delete that affects more than 10 items asks for the word “delete”. **Open:** (1) the items listed in "What will change" are names, not links to where they are; (2) the delete dialog gives no count of values affected. Deleted columns come back from Page history, not a "Deleted fields" list (decisions log) |
| TB-14 | Dashboards | Done | A dashboard is a page of views (`pages.kind = 'dashboard'`): `server/dashboard-actions.ts`, `lib/dashboards.ts` | `lib/dashboards.test.ts`, `server/platform-home-moves.db.test.ts` | |
| TB-15 | Recalculation and live updates | Done | `server/{table-engine,table-work,table-stream}.ts`, `app/api/databases/[id]/stream`, `UpdatingNote.tsx`; "Recalculate all" in the table's menu (`recalculateAll`) | `server/{table-engine,table-work,table-gaps}.db.test.ts`, `server/table-stream.test.ts` | One database channel carrying the table id, not one per workspace. Work that keeps failing is set aside after 5 tries and the table's editors are told, with Retry (decisions log); Admins get no separate alert. The 2-second and 50-people lines were not measured here. The menu entry was not clicked in a browser |
| TB-16 | Timeline and gallery views | Done | `components/database/views/{TimelineView,GalleryView}.tsx` | `lib/views/date-resize.test.ts`, `lib/views/workload.test.ts` | Rows without a date stay in the timeline, marked "No date", instead of a separate list. The gallery has no test of its own |
| TB-17 | Sub-items | Done | `server/sub-items.ts`, `lib/views/sub-items.ts`, `components/database/views/SubItems.tsx` (drag onto a row, "Make sub-item of", "Move out", parent in grey) | `lib/views/sub-items.test.ts`, `server/table-writes.db.test.ts` | |
| TB-18 | Charts | Done | Merged into TB-3 by the v2 box | as TB-3 | |
| TB-19 | Recurring rows | Done | `lib/recurrence.ts`, `server/recurrence-actions.ts` | `lib/recurrence.test.ts`, `server/recurrence.db.test.ts` | Own rule format and the app's worker, not `rrule` and pg-boss |
| TB-20 | Workload view | Done | `components/database/views/WorkloadView.tsx`, `lib/views/workload.ts` | `lib/views/workload.test.ts` | |
| TB-21 | Excel import and duplicate check | Done | `server/spreadsheet.ts`, `server/import-actions.ts`, `lib/import-mapping.ts` | `server/import-duplicates.db.test.ts`, `server/import-limits.db.test.ts` | `.xlsx` only (decisions log) |

## Limits and v2 rules

| Rule | Mark | Where and test |
|---|---|---|
| 100 columns and 30 views a table | Done | `server/table-limits.ts`; `server/table-gaps.db.test.ts` |
| Indexes for sorts and filters above about 10,000 rows | Done | `server/views-sql.ts`; `server/{view-indexes,view-indexes-rls,views-sql}.db.test.ts` |
| Hidden columns never reach views, totals, exports or clients (7.6) | Done | `server/hidden-props.ts`; `server/hidden-columns-guard.test.ts`, `server/*hidden*.db.test.ts` |

## Who can do what

The PRD asks for "full access" to add columns and views and to press Save; members with "Can edit" keep these (decisions log, for Aman to decide).
