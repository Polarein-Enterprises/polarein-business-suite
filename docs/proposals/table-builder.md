# Table builder: Notion parity audit and unique-feature proposal

Date: 2026-12-15. Scope: PBS tables and databases (spec `docs/spec/7.2.md`). Status was decided by reading the code at commit b9ec012 plus the working tree. Two items were being built while this was written (a selection-aware table action bar, `src/components/database/views/TableActionBar.tsx`, and a row "Open" button); they are not counted. This audit reads code only; nothing was run in a browser, so "Done" means the code carries the setting, not that every pixel matches Notion.

Sources for Notion behaviour: the research notes (`notion-tables-research.md`, sections 4-10, built on [database properties](https://www.notion.com/help/database-properties), [views, filters and sorts](https://www.notion.com/help/views-filters-and-sorts), [formula syntax](https://www.notion.com/help/formula-syntax), [relations and rollups](https://www.notion.com/help/relations-and-rollups), [automations](https://www.notion.com/help/database-automations), [buttons](https://www.notion.com/help/database-buttons), [forms](https://www.notion.com/help/forms), [sharing and permissions](https://www.notion.com/help/sharing-and-permissions), [API filter objects](https://developers.notion.com/reference/post-database-query-filter), [request limits](https://developers.notion.com/reference/request-limits)). Items the help pages do not state (map, feed, lock database, Can edit content) are marked "per Notion product, not on the cited page" and should be rechecked in the app.

Short answer: PBS covers the data model, views, filters, formulas, relations, forms and import/export well. It has no automations, no outbound webhooks or API, no table locking, no page-level (row) rules driven by a property, and no Place, Verification or AI property types. Every gap is listed below.

## 1. Notion parity checklist

### 1a. Property types

| Capability | Notion behaviour | PBS status | Gap to close |
|---|---|---|---|
| Title | One per table, opens the page | Done (`src/lib/props/types.ts`, title is the row page title) | None |
| Text | Rich text in cell (bold, links, mentions) | Partial (`registry.ts`: stored as a plain string, `config.text.multiline`) | Rich text and @mentions inside a cell are not supported |
| Number | Formats, currencies, progress bar and ring | Done (`NumberFormat` in `types.ts`: commas, percent, currency, decimals, Indian grouping, bar, ring, divideBy) | None |
| Select | Coloured tags, ordered options, 10 colours | Done (`PropOption`, `optionsSchema`, max 200 options) | None |
| Multi-select | Several tags | Done (`registry.ts`) | None |
| Status | Options in To-do, In progress, Complete groups | Done (`STATUS_GROUPS`, `groupOf`, filter op `group_is`) | None |
| Date | Range, time, format, time zone, reminders | Partial (`dateConfig`: format, 12/24h, range; reminders in `DateReminder.tsx`, `reminders` table) | No per-property or per-cell time zone (one workspace zone, `TIME_ZONE`); no "end date" toggle per cell separate from the column setting |
| Person | Members and groups; notifies on assign | Partial (`config.person.limit`; users only) | Cannot tag teams or groups (PBS has `teams`, `teamMembers`); no assignment notification setting per property |
| Files and media | Upload, link, gallery cover | Done (`files` type, `config.files.max`, `card.preview "files"`) | None |
| Checkbox | Toggle | Done | None |
| URL, Email, Phone | Typed text with open action | Done (`registry.ts`) | None |
| Formula | Formulas 2.0: typed, lists, let/lets, map/filter, cross-database reads | Done (`src/lib/formula/functions.ts`: 68 functions incl. `ifs`, `let`, `lets`, `map`, `filter`, `find`, `some`, `every`, `sort`, `unique`, date functions, regex, `style`; type checker in `check.ts`) | None found; add `random` only if wanted (Notion has none) |
| Relation | One- or two-way, limit 1 or none, self relation | Done (`relation-actions.ts`, `rowLinks`, `config.relation.limit`, `pairedPropId`) | None |
| Rollup | Aggregates from relation, full function list | Partial (`CalcFn` in `types.ts` has count, sum, avg, median, min, max, range, dates, checked, show original/unique) | Missing `count_per_group` and `percent_per_group` |
| Created time, Created by, Last edited time, Last edited by | Read-only auto | Done (`RowMeta`) | None |
| Button | Click runs action chain: edit property, add page, edit pages, notify, mail, webhook, Slack, confirmation, open URL, variables | Partial (`src/lib/buttons.ts`: `add_row`, `edit_rows`, `open_url`, `insert_blocks`, `confirm`) | Missing notify, send email, webhook POST, Slack, define variables, formula values in actions, edit related/trigger page |
| ID (unique id) | `PREFIX-n`, auto, not editable | Done (`uniqueId.prefix`, `RowMeta.number`) | None |
| Place | Location with address, map | Missing (not in `PropType`) | New type with lat, lon, address; needed for a Map view |
| Verification | Verified / expired state with owner and date | Missing as a property (page verification exists, `Verify.tsx`, `pages.verified_until`) | Expose verification as a column type on tables |
| AI autofill | AI fills a property on create or edit | Missing | See section 3: local, opt-in, never for pay data |
| Duration (PBS only) | Not in Notion | Done (`duration`) | Keep |
| Property description | Tooltip on header | Done (`description`) | None |
| Duplicate property | Menu action | Missing (no action in `database-actions.ts` or `PropEditor.tsx`) | Add action |
| Restore deleted property | Deleted properties retained for restore | Missing (`deleteProp` is final; impact preview exists, `inspectPropImpact`) | Keep deleted property data for 30 days |
| Change type with preview | Converts values | Done (`changePropType`, `prop-impact.ts`) | None |
| Limits | 500 props, 250k rows | Partial (views cap 200 columns, import 5,000 rows per sheet; no documented row cap) | Publish and enforce limits |

### 1b. Views and view settings

| Capability | Notion behaviour | PBS status | Gap to close |
|---|---|---|---|
| Table view | Grid, resize, wrap, freeze, row height | Done (`TableView.tsx`, `ViewSpec.frozen`, `wrapAll`, `rowHeight`, `lines`) | None |
| Board view | Group by status/select/person, sub-group, hide empty, card layout | Done (`BoardView.tsx`, `board.ts`, `card`) | None |
| List view | Compact list | Done (`ListView.tsx`) | None |
| Gallery view | Cover, card size, fit | Done (`GalleryView.tsx`, `card.preview/size/fit`) | None |
| Calendar view | Month and week, date property, weekends | Done (`CalendarView.tsx`, `calendar` spec) | None |
| Timeline view | Zoom, table, dependency arrows, drag bars | Done (`TimelineView.tsx`, `depPropId`, drag to shift) | None |
| Chart view | Bar, line, donut, number, group, cumulative | Partial (`chart` spec: bar, hbar, line, pie, donut, number, split, cumulative, omit zero) | No stacked/100% option, no goal line, no axis range, no custom colours |
| Map view | Plots Place property (per Notion product, not on the cited page) | Missing | Needs Place type |
| Feed view | Updates feed (per Notion product, not on the cited page) | Missing | Optional |
| Dashboard view | Widget layout of linked views | Partial (`dashboards.ts`, `pages.kind "dashboard"` pages, not a view type on a table) | Fine for a company workspace; add table-level "Dashboard view" shortcut |
| Workload view (PBS only) | Not in Notion | Done (`WorkloadView.tsx`) | Keep |
| Number view (PBS only) | Not in Notion | Done (`NumberView.tsx`) | Keep |
| Multiple named views, rename, duplicate, delete, reorder | Tabs | Done (`linked-view-actions.ts`, 7.2 commits 720479f, b9ec012) | None |
| Personal views | Not in Notion | Done (`databaseViews.ownerId`) | Keep |
| Property visibility, order, width | Per view | Done (`ViewProp`, `PropertiesMenu.tsx`, hide/show all) | None |
| Open in side peek, centre peek, full page | Per view default | Done (`openIn`, `RowPeek.tsx`) | None |
| Copy link to view | Menu | Partial (URL holds `?v=`) | Explicit "Copy link to view" action |
| Search in view | Searches titles and properties | Done (`spec.search`, `?q=`) | None |
| Load limit / pagination | Load more | Done (`loadLimit` 10 to 500) | None |
| Sub-items | Parent/child rows, show nested, flat or top-level | Done (`enableSubItems`, `config.relation.parentItem`, `subItems` nested/flat/top) | None |
| Dependencies | Blocked by / blocking, timeline arrows | Done (`enableDependencies`, `blockedBy`, timeline arrows) | None |
| Row colouring | Not core in Notion | Done (`colorRules`, row or cell target) | Keep |

### 1c. Filters, sorts, groups, calculations

| Capability | Notion behaviour | PBS status | Gap to close |
|---|---|---|---|
| Simple and advanced filters | Condition per property | Done (`FilterEditor.tsx`, `OPS` in `spec.ts`) | None |
| Nested and/or groups | Up to 3 levels | Done (`MAX_DEPTH = 3`, `MAX_CONDITIONS = 50`) | None |
| Operators by type | Text, number, date, relative, people `me`, checkbox, status group | Done (`FilterOp`: is, contains, starts/ends, comparisons, before/after, between, relative, checked, `group_is`; `{token:"me"}`) | None |
| Filter by relation, rollup, formula | Wraps result type | Done (`kindOf` maps rollup and formula) | Relation filter is "contains" on ids only; no "contains page whose title..." |
| Date relative filters | Past/next week, month, N days | Done (`RELATIVE_DATES`, `past_days`, `next_days`) | None |
| Filter by created/edited timestamp and unique ID | Timestamp filters | Done (kind date and number) | None |
| Sorts | Multiple, draggable, asc/desc | Done (`ViewSort`, max 10; `SortEditor.tsx`) | None |
| Group and sub-group | Hide empty, order, collapse | Done (`GroupBy`, `subGroup`, `collapsed`, `hideEmpty`) | None |
| Date grouping buckets | Day, week, month, year, relative | Done (`Bucket`) | None |
| Calculations | Per-column aggregates in footer and groups | Done (`CALCS`, `CalcFooter.tsx`) | Notion's `count_per_group` style calcs missing (same as rollup) |
| Conditional colour | Colour by rule | Done (`colorRules`) | Keep |

### 1d. Rows, templates, forms, automation

| Capability | Notion behaviour | PBS status | Gap to close |
|---|---|---|---|
| Row page with body | Properties on top, free content below | Done (`RowPeek.tsx`, row page editor, Yjs) | None |
| Row page layout customisation | Reorder, hide, group properties on the page; property sections | Partial (`RowProps.tsx` lists properties; no per-table layout) | Per-table row layout: order, hide empty, groups, pinned properties |
| Row templates | Many per table, default, pre-filled body | Done (`rowTemplates`, `RowTemplates.tsx`, `defaultTemplateId`) | None |
| Repeating templates and recurring rows | Schedule creates rows | Done (`recurrences`, `recurrence-actions.ts`, `RepeatMenu.tsx`) | Recurrence is per row; Notion repeats a template on a schedule; PBS can repeat a row from a template, check parity |
| Table templates (whole database) | Template gallery | Done (`dbTemplates`, quick-start templates `db-templates.ts`) | None |
| Database automations | Triggers (page added, property edited, every...) and actions | Missing (no automation code in `src/` or `server/`) | Build a trigger/action engine |
| Button actions beyond edit | Notify, mail, webhook, Slack | Missing (see Button above) | Same as above |
| Forms | Form per database, questions, required, anonymous | Done (`forms.ts`, `FormBuilderDialog.tsx`, `/api/forms/[token]/submit`) | None |
| Form conditional logic | Show question by answer (Business plan) | Missing (`formFieldSchema` has no conditions) | Add `showIf` |
| Form close date, max answers, redirect, per-form link regeneration | Spec 7.2 TB-11 | Partial (`databaseForms` has `enabled`, `thankYou`, token regenerate; no `accept_until`, `max_submissions`, redirect, template link) | Spec items not built |
| Form file upload and honeypot, rate limit | Spec 7.2 | Partial (rate limit done, `formRateLimits`; file upload question not seen in `form-actions.ts`) | File question, honeypot, minimum fill time |
| Bulk add rows | Paste lines | Done (`BulkAddDialog.tsx`, `bulk-edit.ts`) | None |

### 1e. Sharing, access, data, API

| Capability | Notion behaviour | PBS status | Gap to close |
|---|---|---|---|
| Access levels | Full, Can edit, Can edit content, Can create, Can comment, Can view | Partial (`access.ts`: view, comment, edit, full) | Missing "Can edit content" (values not structure) and "Can create" (add rows without seeing others) |
| Row-level access | Page-level rules by person property (per Notion product) | Partial (a row can be restricted by hand: `pages.accessRestricted`; `narrowerAccess` guards cross-table reads) | No rule like "each person sees rows where Owner is me"; no rules by property |
| Field-level permissions | Not in Notion | Missing | See section 3 |
| Lock database | Prevents structure edits (per Notion product, not on the cited page) | Missing (no lock flag in `schema.ts`; only `meetingJobs.lockedAt`) | Lock structure and, separately, lock rows |
| Linked views | View of a source database on any page | Done (`createLinkedView`, `loadLinkedView`) | None |
| Cross-teamspace relations | Relation across spaces | Done (spec TB-5, `narrowerAccess` hides values) | None |
| CSV import | Column mapping | Done (`ImportSpreadsheetDialog.tsx`, `import-mapping.ts`) | None |
| Excel and multi-sheet import | Not in Notion | Done (`.xlsx`, one table per sheet) | Keep |
| Notion import | Notion export | Done (`notion-import.ts`) | None |
| Export | CSV (relations as URLs) | Done (`api/databases/[id]/export`: csv and xlsx, raw or formatted) | Add JSON and Markdown |
| Live updates between clients | MessageStore | Done (`api/databases/[id]/stream`, `table-engine.ts`) | None |
| Public API | REST, OAuth, tokens | Missing (no API route for tables; spec 7.7 not built) | Token API with row CRUD |
| Webhooks | Event subscriptions | Missing | Row events to HTTPS endpoints |
| Page analytics on a table | Not core | Partial (`page_events`, `PageStats.tsx` in progress) | Not a table gap |
| Audit of cell changes | Page history for rows | Missing (page body history only, `pageVersions`) | Per-cell change log |

### 1f. Editing, keyboard, mobile

| Capability | Notion behaviour | PBS status | Gap to close |
|---|---|---|---|
| Cell selection range, arrows, Shift-select | Spreadsheet-style | Done (`TableView.tsx` `onGridKeyDown`) | None |
| Copy and paste TSV from Excel and Sheets | Paste creates cells and rows | Done (`grid-clipboard.ts`, `parseTSV`) | None |
| Fill down, clear | Cmd+D | Done (`fillDownSelection`) | Fill handle drag and fill series (1, 2, 3...) missing |
| Undo and redo of cell edits | Cmd+Z | Done (`useUndo`, TableView header) | None |
| Drag rows and columns | Reorder | Done (`dnd.ts`, `moveProp`) | None |
| Bulk edit selected rows | Change property for many | Done (`BulkBar.tsx`, `bulk-edit.ts`; action bar in progress) | None |
| Row comments and mentions | Comments on page | Done (row page is a page with comments) | None |
| Mobile | Phone layout | Partial (tool strip scrolls on phones, bottom sheet for add property; board/list work) | Table on phone is a scaled grid; add card-style row editing |
| Offline | Offline mode | Missing for tables (`offline-cleanup.ts` is for pages) | Optional |

## 2. Prioritised gap list

| # | Gap | Priority | Effort |
|---|---|---|---|
| 1 | Database automations (triggers: row added, property changed, schedule; actions: edit, add row, notify) | P0 | L |
| 2 | Button actions: notify, email, webhook, Slack, variables | P0 | M |
| 3 | Access levels "Can edit content" and "Can create"; lock table structure | P0 | M |
| 4 | Rule-based row access ("sees rows where Owner is me") | P0 | L |
| 5 | Public token API and outbound webhooks for rows (spec 7.7) | P1 | L |
| 6 | Per-cell change history | P1 | M |
| 7 | Form conditional logic, close date, max answers, redirect, file question | P1 | M |
| 8 | Row page layout customisation | P1 | M |
| 9 | Person property accepts teams | P1 | S |
| 10 | Rollup `count_per_group`, `percent_per_group` | P1 | S |
| 11 | Fill handle and fill series | P1 | M |
| 12 | Duplicate property; restore deleted property | P1 | S |
| 13 | Verification property type | P1 | S |
| 14 | Place type and Map view | P2 | M |
| 15 | AI autofill (non-salary columns, opt-in) | P2 | M |
| 16 | Chart options: stacked, goal line, axis range, colours | P2 | M |
| 17 | Date time zone per property; Text rich formatting | P2 | M |
| 18 | JSON and Markdown export; explicit "Copy link to view" | P2 | S |
| 19 | Mobile card editing for tables | P2 | M |
| 20 | Offline tables | P2 | L |

## 3. Unique PBS features

All fit the stack (Postgres, Yjs, meetings module, org and teamspace permissions). None sends salary data to a model; where a model is involved it is opt-in per column and blocked on columns marked sensitive (feature 1).

1. **Sensitive columns with field-level permissions and masking.** Mark a column "restricted": only named people or roles see or edit it; others see a mask, and it is left out of exports, search, formulas run for others, charts, linked views and AI (the salary safeguard). Why: payroll-adjacent tables can sit beside ordinary task data in one table. PBS already evaluates cross-table values per viewer (`onReadIds`, `withOnRead` in `table-engine.ts`), so masking fits there. Inspired by [Grist access rules](https://support.getgrist.com/access-rules/) and Airtable's [interface field sharing](https://support.airtable.com/docs/en/interface-designer-permissions). Effort L. Risk: every read path must honour it (export, stream, search, formulas); needs a test per path.
2. **Rule-based row access.** "Sees rows where Owner is me or Team contains my team", set on the table, evaluated in SQL. Why: CRM owners see their accounts only; HR sees all. Inspired by [Grist](https://support.getgrist.com/access-rules/) (user attributes, first-match rules). Effort L. Risk: counts, totals and rollups must not leak hidden rows.
3. **Cell history and "who changed this".** Click a cell to see past values, who changed them and when, with restore. Why: disputes over dates, amounts and statuses; audit. Inspired by [Airtable revision history](https://support.airtable.com/docs/en/record-level-revision-history-overview). Effort M. Risk: storage growth; keep per-field diffs and prune by retention; hide restricted columns (1).
4. **Meeting-to-table pipeline.** Action items from a finished meeting become rows in a chosen table with owner and due date mapped, and each row keeps a link back to the transcript moment. Why: PBS already writes action items to tables (`meetingTaskTargets`); this adds a mapping UI, review step and back-link. Inspired by Notion's AI meeting notes ([Notion product](https://www.notion.com/product/ai)) but new in linking to the exact transcript segment. Effort M. Risk: wrong owner mapping; keep a review step before rows are created.
5. **Live collaborative cells with presence.** Show who is editing which cell, with Yjs-style cursors in the grid, and per-cell soft locks while typing. Why: several people update a pipeline in a call. Inspired by Coda and Google Sheets presence ([Coda updates](https://coda.io/updates)). Effort M. Risk: table cells are in Postgres, not Yjs, so presence needs a light channel on the existing stream route, not a Yjs migration.
6. **Approvals on rows.** An approval column: request, approver list, approve or reject with a comment, optional deadline and reminder; the row's status follows. Why: leave, expenses, deal discounts. Inspired by [Smartsheet approval requests](https://help.smartsheet.com/articles/2476591-working-with-approval-requests), which also locks the row while pending. Effort M. Risk: approver loses access; fall back to the table owner.
7. **SLA and age tracking.** A column type that counts time in a status or since a date, shows breach colour and fires an automation on breach. Why: support tickets, lead response, task ageing. Inspired by SLA fields in Smartsheet and monday.com ([Smartsheet help](https://help.smartsheet.com/learning-track/smartsheet-intermediate/approval-requests) for the approval side; SLA timers are new here as a native column). Effort M. Risk: needs the automation engine (gap 1) and business-hours rules.
8. **Status history column.** Automatically records time spent in each status, giving cycle-time and "stuck for N days" columns and chart fields. Why: cheap process metrics without formulas. New (builds on 3). Effort M. Risk: backfill for old rows is impossible; start from enablement date.
9. **Cross-table sync with two-way edit.** Sync a filtered slice of one table into another teamspace; edits flow back to the source with the source's permissions. Why: department tables (sales, delivery) share a project list without copying. Inspired by [Coda cross-doc](https://coda.io/resources/guides/sync-guide). Effort L. Risk: loops and permission leaks; reuse relation machinery and `narrowerAccess`.
10. **Pivot and summary bars.** A pivot view (rows by columns, with calculation) plus group-level subtotals and a sticky summary bar for selected cells (sum, average, count, like Excel's status bar). Why: Finance and PMO read totals, not lists; PBS already has calculations and charts. Inspired by Excel and Google Sheets pivot tables. Effort M. Risk: performance; compute in SQL for large tables.
11. **Fill handle, series fill and formulas that reference other rows.** Drag to fill with series; formulas get `prevRow`, `nextRow` and `rowsWhere(filter)` for running totals and "days since previous". Why: spreadsheet users migrate without losing habits. Inspired by Excel and Grist's row-aware formulas ([Grist comparison](https://www.getgrist.com/lookup/grist-vs-nocodb/)). Effort M. Risk: ordering depends on the view; define it per column.
12. **Record templates with checklists and approvals baked in.** Templates already exist; extend with sub-item skeletons, owner by rule (round robin, least workload using the Workload view), and a due date offset. Why: onboarding or deal playbooks created in one click. New (builds on `RowTemplates.tsx`, `WorkloadView.tsx`). Effort M. Risk: low.
13. **Conditional formatting with icons, data bars and badges.** Extend `colorRules` with icon sets, data bars and a "needs attention" badge on the row. Why: scan a CRM at a glance. Inspired by Excel conditional formatting. Effort S. Risk: accessibility; never rely on colour alone.
14. **Attachment preview and OCR-free file review.** Inline preview of PDF, image and office files from a Files cell, with comments pinned to a page (PBS already has proof pins and comments, `proofPins`). Why: invoices and contracts attached to rows. Inspired by [Smartsheet proofing](https://help.smartsheet.com/learning-track/smartsheet-intermediate/approval-requests) and Airtable attachment previews. Effort M. Risk: file security and virus scan.
15. **Interfaces: simple record pages for outsiders.** A designed page for a table (form, filtered list, record detail) shared with a client or contractor without exposing the table, with field choice per page. Why: clients see only their project. Inspired by [Airtable Interface Designer](https://support.airtable.com/docs/en/interface-designer-permissions). Effort L. Risk: overlaps sharing and forms; reuse forms and linked views.
16. **Table scripting and formula library.** Org-wide named formulas ("Working days between") and a safe, sandboxed script button (no network) for bulk jobs. Why: avoid copy-pasted formulas; power users stop asking for engineering help. Inspired by [Coda Packs](https://coda.io/updates) and Airtable scripting. Effort L. Risk: sandbox escape; ship the named-formula library first, scripting later.
17. **Change preview before bulk actions.** Any bulk edit, import, paste over many cells or automation run shows "this changes 214 cells in 3 columns" with a diff, then Apply, with one-click undo for 24 hours. Why: protects shared data. PBS already previews field changes (`inspectPropImpact`, TB-13); this extends the idea to data. New. Effort M. Risk: storing undo snapshots.
18. **Local AI autofill with column allow-list.** Summaries, tags and translations filled from other columns, only on columns the admin marks "AI allowed"; restricted and salary-marked columns are never sent. Why: meeting and CRM notes become structured with no manual copying. Inspired by [Notion AI autofill](https://www.notion.com/product/ai) but with the allow-list inverted (off by default). Effort M. Risk: cost, and trust; show exactly which columns go to the model.
19. **Row-level SLA inbox ("My rows needing action").** One inbox across all tables: rows assigned to me that are overdue, awaiting my approval or breached. Why: people work from one list, not 20 tables. PBS has the Inbox (7.0) and `Person` properties. New. Effort M. Risk: noisy; digest and mute per table.
20. **Table health panel.** Shows duplicates, empty required columns, broken formulas, unused columns, stale rows, and who is the owner. Why: shared tables rot; a quick clean-up tool. New. Effort S. Risk: low.

## 4. Recommended build order

**Phase 1: close the parity holes that block daily use (P0 and small P1).** Access levels "Can edit content" and "Can create", table lock, person accepts teams, rollup per-group calcs, duplicate and restore property, form logic and close date. Then the automation engine with the button actions (notify, email, webhook) so one engine serves both. Unique: 1 (sensitive columns), 17 (change preview), 20 (health panel). Reason: automations and sensitive columns are the biggest gaps and everything else leans on them.

**Phase 2: trust and process.** Rule-based row access (2), cell history (3), public API and webhooks (gap 5), approvals (6), SLA and status history (7, 8), fill handle and row-aware formulas (11), row layout. Unique: the meeting-to-table pipeline (4), "My rows needing action" (19).

**Phase 3: differentiators and reach.** Pivot and summary bar (10), cross-table sync (9), interfaces for outsiders (15), attachment review (14), conditional formatting icons (13), record template playbooks (12), live cell presence (5), AI autofill with allow-list (18), Place and Map, charts, mobile card editing, scripting (16).

Risks to track across phases: every new read path (export, stream, search, linked views, API) must respect restricted columns and row rules; automation loops need a depth limit like the existing chain depth of 10 in spec TB-15; salary tables must stay out of AI, export-all and public API by default (matching the earlier rule that "Export all content" skips restricted pages).
