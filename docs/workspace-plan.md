# Workspace plan: 7.1 at Notion grade, plus the tables it needs

Written 14 Dec 2026, from the code, the PRD v2.0 (7.1 and 7.2 specs, decisions), `reckon.tasks.json`, `DESIGN.md`, `docs/7.1-feasibility-review.md`, `docs/components-catalogue.md`, the running app, and Notion's own pages.

**Scope (Aman, 14 Dec):**
- **Build now:** all of 7.1, meaning workspace, pages, editor, page options, and the UI/UX system with its settings.
- **Also build now, from 7.2, only what the user asked for:**
  - a table inside a page with Notion-grade properties, formulas and views;
  - bulk-adding members as rows;
  - the salary template, with relations and rollups for its month totals;
  - CSV export.
- **Later:** everything else in 7.2 to 7.9.
- **No review step.** Every package below is meant to be executable as written. Where a choice was needed, the default is picked and marked **Decision**.

**How the Notion research is sourced:**
- **(w):** confirmed on notion.com on 14 Dec 2026. Pages used: pricing, pricing/ai, releases, and help articles on formula syntax, database properties, automations, buttons, sharing, shortcuts, views, charts and forms.
- **(k):** from memory, so it may be out of date.
- The per-plan split is my reading of the pricing page's "Everything in X, and" chain, because the comparison table came back flattened.

---

## 0. Decisions taken (defaults; change them before Phase 1 starts if you disagree)

| # | Decision | Why |
|---|---|---|
| D1 | **Keep today's table model and extend it.** A table is `pages.kind='database'`. Its rows are its child pages, cells live in `pages.props`, and columns live in `database_props`. Add `database_props.config`, `pages.computed`, `pages.row_number`, `database_views` and `row_links`. Don't migrate to the PRD's `data_tables / fields / rows` split. Name map: data_tables→database page, fields→`database_props`, rows.cells→`pages.props`, rows.computed→`pages.computed`. | Access (`src/lib/access.ts`), duplicate, trash, components and row pages already work on this model. A migration would rewrite all of them for no user-visible gain. |
| D2 | **Formula syntax is Notion's Formulas 2.0:** `prop("X")`, method chaining, `let`/`lets`, `current`/`index`. The PRD's `{X}` is accepted as shorthand for `prop("X")`. `&` and `+` both join text, and `=` and `==` both compare. Formulas are stored as an AST of property ids, so renaming a property never breaks one. | It matches Notion, so people can paste Notion formulas, and it still meets TB-7. |
| D3 | **One pure TypeScript engine (registry, formula and view) runs on both sides.** The server is authoritative and stores results. The client uses the same code for instant previews and optimistic display. No job queue: recompute runs inside the write, in batches. | No new infrastructure. The 10k-row target fits in memory (§3.5). |
| D4 | **Views follow Notion's "load limit + Load more" model** instead of a virtualised grid. Filtering, sorting, grouping and totals run on the server over every row; the client gets the first N rows per group. | It is Notion's own behaviour, needs no virtualisation library, and keeps payloads small. |
| D5 | **Reckon's look stays the default.** Density, divider style, accent, theme (black/graphite/paper), contrast, icon stroke and motion become opt-in settings. Each one is written into DESIGN.md as a PBS-only exception. | DESIGN.md says Reckon wins. The user asked for "configurable". Defaults satisfy the first, options the second. |
| D6 | **Payroll rules in the salary template:** PF is 12% on a ₹15,000 cap, ESI applies up to ₹21,000 gross, PT covers Karnataka and Maharashtra, and TDS uses new-regime slabs (Budget 2025) with a ₹75,000 standard deduction, the 87A rebate up to ₹12 lakh, and 4% cess. Every constant sits in one formula, so a CA can change it. A callout on the page says "Estimates; verify with your CA". | Accurate for FY 2025-26. FY 2026-27 rules must be checked by a person. |
| D7 | **New dependencies allowed:** `katex` (MIT, equations), `@blocknote/code-block` (licence checked at install; if it isn't MIT or MPL, ship the language picker without highlighting) and `y-indexeddb` (MIT, offline). Nothing else, never `@blocknote/xl-*`, and no chart library: the hand-drawn SVG charts in `ComponentBlock.tsx` are extracted and reused. | Ponytail ladder. The licence rules come from the feasibility review. |
| D8 | **Privacy for salary:** the template creates the table with `access_restricted = true` and a full-access share for its creator. Hidden fields (AC-25) were cancelled with 7.0, so the whole table is the unit of privacy. | Only the creator and teamspace owners can open it (`access.ts` keeps owners at full). |
| D9 | **AI and enterprise identity are not built.** AI waits on a provider decision; SSO, SCIM and the full audit log wait on sign-in. | See §6. |

---

## 1. Feature matrix

**Legend:**
- **Plan:** the Notion plan that has the feature. "All" means Free and up; "Plus+" and "Biz+" mean that plan and up.
- **PBS today:**
  - "done" means it is in the code;
  - "partial" means some of it is;
  - "missing" means it isn't.
- **Pri:**
  - P0 is a must for sale;
  - P1 is expected by Notion users;
  - P2 is nice to have.
- **Eff:** S is under 1 agent-day, M is 1 to 3, L is more than 3.
- **Phase:** a §5 phase, or Later (with its module), or Blocked.

### 1.1 Blocks and editor
| Feature | Plan | PRD/Reckon | PBS today | Pri | Eff | Phase |
|---|---|---|---|---|---|---|
| Text, H1–H3, bullet/numbered/to-do lists, quote, divider | All (w) | WS-4, PBS-7.1.4 | done, BlockNote defaults (`src/components/page/Editor.tsx`) | P0 | – | – |
| Heading 4 | All (w, Mar 2026) | beyond PRD | missing | P2 | S | 4 |
| Toggle list | All | WS-4 | done (BlockNote; `>> ` shortcut in `editor/menus.tsx`) | P0 | – | – |
| Toggle headings | All (k) | WS-4 | partial: BlockNote 0.57 supports `isToggleable`; not checked in the "/" menu | P1 | S | 4 |
| Callout (icon, colour) | All | WS-4 | done (`editor/blocks.tsx` calloutBlock) | P0 | – | – |
| Columns | All (k) | WS-4 | partial: 2 or 3 fixed (`blocks.tsx` columnList, `menus.tsx`). Missing: up to 5, resize | P1 | M | 4 |
| Simple table, header row/column | All | WS-4 | done (BlockNote table) | P0 | – | – |
| Table cell merge | All (w, May 2026) | beyond PRD | missing | P2 | M | Later |
| Code block, language picker, highlighting, wrap, caption | All (k) | WS-4 | partial: code block with no highlighting | P1 | S | 4 |
| Mermaid preview in code | All (k) | beyond PRD | missing | P2 | M | Later |
| Equation, block and inline (KaTeX) | All (w) | beyond PRD | missing | P1 | M | 4 |
| Synced block | All (w) | beyond PRD | missing | P1 | L | 4 |
| Button block (insert blocks, add or edit table rows, open page, confirm) | All (w); mail/webhook Plus+ | beyond PRD | missing | P1 | M | 4 |
| Table of contents | All (w) | WS-4 | done (component `toc`, `editor/components/ComponentBlock.tsx`) | P0 | – | – |
| Breadcrumb block | All (w) | beyond PRD | missing | P2 | S | 4 |
| Link to page block | All | WS-7 | partial: page mention chip only | P1 | S | 4 |
| Mentions of person, page, date | All (w) | WS-7, PBS-7.1.7 | done (`blocks.tsx` mentionSpec, `src/lib/mentions.ts`, Inbox) | P0 | – | – |
| Reminders (`@remind`, date-time, notify) | All (w) | beyond PRD | missing | P1 | M | 4 |
| Link previews and mention-style links | All (k) | WS-14 | partial: embed card plus unfurl (`src/server/unfurl.ts`); no inline link chip | P1 | S | 4 |
| Embeds (YouTube, Figma, Loom…) on an allow-list | All | WS-14, PBS-7.1.14 | done (`blocks.tsx` embedBlock, `src/lib/embeds.ts`) | P1 | – | – |
| Image, video, audio, file, PDF; HEIC | All (w) | WS-6, PBS-7.1.6 | done (`src/app/api/files`, `src/server/heic.ts`) | P0 | – | – |
| Text colour and background | All | WS-4 | done (BlockNote) | P0 | – | – |
| "/" menu, markdown shortcuts, drag, turn into | All | WS-5 | done (`editor/menus.tsx`) | P0 | – | – |
| Tabs block | All (w, Mar 2026) | beyond PRD | missing | P2 | M | Later |
| Board block, components, saved components | – (PBS only) | TB-14 | done (`page/Board.tsx`, `editor/components/*`) | – | – | – |
| Database inline in a page, linked view block | All | TB-1, TB-10 | partial: linked "table" component with its own filters | P0 | M | 4 |

### 1.2 Page features
| Feature | Plan | PRD/Reckon | PBS today | Pri | Eff | Phase |
|---|---|---|---|---|---|---|
| Font Default/Serif/Mono, small text, full width | All | beyond PRD | done (`src/lib/page-options.ts`, `page-tools/PageMenu.tsx`) | P0 | – | – |
| Page width presets (default/wide/full) | – | beyond PRD | partial (full width only) | P2 | S | 2 |
| Page lock | All | beyond PRD | done (`page-options.locked`) | P1 | – | – |
| Icon and cover (gallery, upload, reposition) | All | WS-15 | done (`page-tools/Cover.tsx`) | P0 | – | – |
| Backlinks, page comments display | All | beyond PRD | done (`src/server/page-data.ts`, "Customize page") | P1 | – | – |
| Comments on page and block, files, resolve/reopen | All | WS-8 | done (`editor/comments.tsx`) | P0 | – | – |
| Suggested edits (suggesting mode) | All (w, Aug 2026 line-level) | beyond PRD | missing | P2 | L | Later |
| Page history, view, restore | 7/30/90 days/custom (w) | WS-10 | done; keeps hourly for 30 days, then daily (`page-tools/HistoryPanel.tsx`, `server/collab.ts`) | P0 | – | – |
| History diff (compare two versions) | All (k) | WS-10 | missing | P1 | M | 5 |
| History retention setting | per plan (w) | beyond PRD | missing (fixed) | P2 | S | 5 |
| Page verification (wiki: owner, expiry) | Wiki all; any page Biz+ (w) | beyond PRD | missing | P1 | S | 4 |
| Page analytics (views, viewers, editors) | Basic all; editors Biz+ (w) | beyond PRD | missing | P1 | M | 5 |
| Presentation mode | Plus+ beta (w) | beyond PRD | done (`page/Present.tsx`) | P2 | – | – |
| Export page as Markdown (zip with subpages), PDF by print | All | WS-12 | done (PageMenu, `PrintButton.tsx`) | P0 | – | – |
| Export page as HTML; zip includes assets | All (k) | WS-12 | missing | P1 | S | 5 |
| Workspace export (MD/HTML all; PDF Biz+) | (w row) | beyond PRD | missing | P2 | M | Later |
| Import Markdown/zip | All | WS-12 | done (PageMenu ▸ Import) | P0 | – | – |
| Import Notion export (in the app) | All | WS-12 | partial: script only (`scripts/import-notion.ts`) | P1 | S | 5 |
| Import HTML, Word, Confluence, Evernote… | All (k) | beyond PRD | missing | P2 | M | Later |
| Offline: edits survive reload | Pick pages free; auto paid (w) | WS-13 | partial: shows status only, no local store | P1 | M | 5 |
| Page templates, template gallery | All | WS-9 | done (`page_templates`, `/templates`) | P0 | – | – |
| Duplicate, Trash, restore, move | All | WS-11 | done (`src/server/actions.ts`) | P0 | – | – |
| Database page layout (pinned properties, sections) | All (k) | TB-1 | partial: properties on top (`database/RowProps.tsx`) | P1 | M | 3 |
| Page archive (hidden from search and sidebar) | All (w, 3.4) | beyond PRD | missing | P2 | S | Later |
| Quick capture, proofing | – | WS-17, WS-18 | done (`/capture`, `/proof`) | – | – | – |
| Live co-editing, cursors | All | WS-16 | done (Hocuspocus) | P1 | – | – |

### 1.3 Database properties
| Feature | Plan | PRD/Reckon | PBS today | Pri | Eff | Phase |
|---|---|---|---|---|---|---|
| Title, text, select, multi-select, person, checkbox, URL | All (w) | TB-2, PBS-7.2.2 | done (`src/lib/db-props.ts`, `database/cells.tsx`) | P0 | – | – |
| Number formats: commas, percent, 40+ currencies incl. ₹, decimals, Indian grouping, bar/ring | All (k) | TB-2 (spec config) | missing (plain number) | P0 | S | 1 |
| Status with groups To-do / In progress / Complete | All (w) | TB-2 | partial (options without groups) | P0 | S | 1 |
| Date: range, time, 12/24 h, date format, timezone | All (w) | TB-2 | partial (date only) | P0 | M | 1 |
| Date reminder | All (w) | beyond PRD | missing | P1 | S | 4 |
| Email, phone | All (w) | TB-2 | missing | P0 | S | 1 |
| Files and media | All; 5 MB free (w) | TB-2 | missing | P1 | S | 1 |
| Created/edited time and by | All (w) | TB-2 | missing (data exists on `pages`) | P0 | S | 1 |
| Unique ID with prefix | All (w) | TB-2 "row ID" | missing | P0 | S | 1 |
| Formula | All (w) | TB-7 | missing | P0 | L | 1 |
| Relation, two-way, limit 1, self-relation | All (w) | TB-5 | missing | P0 | M | 3 |
| Rollup (all functions, filter) | All (w) | TB-6 | missing | P0 | M | 3 |
| Button property | All (w) | beyond PRD | missing | P1 | S | 4 |
| Duration hh:mm | – | TB-2 (decision #5) | missing | P1 | S | 1 |
| Place/location and map | All (w, 3.2) | beyond PRD | missing | P2 | M | Later (needs a tiles decision) |
| Verification property | Wiki (k) | beyond PRD | missing | P2 | S | 4 |
| AI autofill property | Biz+ (w) | beyond PRD | missing | P2 | M | Blocked (AI provider) |
| Property description, hide in view | All (k) | TB-2 | missing | P1 | S | 1 |

### 1.4 Formulas 2.0
| Feature | Plan | PRD/Reckon | PBS today | Pri | Eff | Phase |
|---|---|---|---|---|---|---|
| Operators `+ - * / % ^ == != < <= > >= and or not ? :` | All (w) | TB-7 | missing | P0 | in 1B | 1 |
| Logic: if, ifs, empty, equal, unequal | All (w) | TB-7 | missing | P0 | in 1B | 1 |
| Text: length, substring, contains, test, match, replace, replaceAll, lower, upper, repeat, padStart, padEnd, format, trim, join, split, toNumber | All (w; pad (k)) | TB-7 | missing | P0 | in 1B | 1 |
| Style: style, unstyle, link (rich output) | All (w) | beyond PRD | missing | P1 | in 1B | 1 |
| Math: add, subtract, multiply, divide, mod, pow, min, max, sum, mean, median, abs, round, ceil, floor, sqrt, cbrt, exp, ln, log10, log2, sign, pi, e, formatNumber | All (w) | TB-7 | missing | P0 | in 1B | 1 |
| Dates: now, today, timestamp, fromTimestamp, parseDate, formatDate, minute, hour, day, date, week, month, year, dateAdd, dateSubtract, dateBetween, dateRange, dateStart, dateEnd | All (w) | TB-7 | missing | P0 | in 1B | 1 |
| Lists: at, first, last, slice, concat, sort, reverse, unique, includes, find, findIndex, filter, some, every, map, flat, length, join, sum | All (w) | TB-7 | missing | P0 | in 1B | 1 |
| Variables: let, lets; lambdas: current, index | All (w) | beyond PRD | missing | P0 | in 1B | 1 |
| People/page: name, email, id; values through relations `prop("Rel").map(current.prop("X"))` | All (w) | TB-7 | missing | P0 | in 1B + 3C | 1/3 |
| Errors with position and suggestions, cycle detection | – | TB-7 | missing | P0 | in 1B | 1 |

### 1.5 Views and view options
| Feature | Plan | PRD/Reckon | PBS today | Pri | Eff | Phase |
|---|---|---|---|---|---|---|
| Table view | All | TB-3 | done (`database/DatabaseView.tsx`) | P0 | – | – |
| Saved views as tabs; personal views | All | TB-4 | missing (one unsaved view, kept in the URL) | P0 | M | 1 |
| Board (group by select/status/person) | All | TB-3 | missing (a free board block exists) | P0 | M | 3 |
| List, gallery | All | TB-3, TB-16 | missing | P1 | M | 3 |
| Calendar | All | TB-3 | missing | P0 | M | 3 |
| Timeline with dependencies | All (w) | TB-16 | missing | P1 | L | 3 |
| Chart view: bar, line, donut, number | 1 free, unlimited Plus+ (w) | TB-3 | partial: chart and number components (`ComponentBlock.tsx`) | P0 | M | 3 |
| Dashboard view | Biz+ (w, Mar 2026) | TB-14 (dashboard page) | partial: a page of components | P1 | – | 4 (via linked views) |
| Form view | Basic free; logic Biz+ (w) | TB-11 | partial: form component | P1 | – | Later (7.2.11) |
| Feed | All (k, 2025) | beyond PRD | missing | P2 | S | Later |
| Map | All (k, 2026) | beyond PRD | missing | P2 | M | Later |
| Filters: nested and/or groups, depth 3, all operators, "me", relative dates | All (w) | TB-4 | partial: one-level AND, 6 operators | P0 | M | 1 |
| Sorts: several, drag to reorder | All (w) | TB-4 | partial: single sort | P0 | S | 1 |
| Group by and sub-group, date buckets, hide empty, order | All (w) | TB-4 | missing | P0 | M | 1 |
| Calculations per column and per group (all functions) | All (k) | TB-8 | missing (row count only) | P0 | M | 1 |
| Property visibility and order per view | All (w) | TB-4 | missing | P0 | S | 1 |
| Column width, wrap cells, vertical lines, freeze columns | All (w,k) | beyond PRD | missing (fixed widths) | P1 | M | 3 |
| Conditional colour (incl. formula/rollup) | All (w-search) | beyond PRD | missing | P1 | M | 3 |
| Card preview, size, fit; card properties | All (k) | TB-16 | missing | P1 | S | 3 |
| Open rows in side peek / centre / full page | All (w) | TB-1 (`row_open_mode`) | partial (full page only) | P0 | M | 3 |
| Load limit 10/25/50/100 + Load more | All (k) | beyond PRD | missing (all rows) | P0 | S | 1 |
| Search inside a table | All (w) | beyond PRD | missing | P1 | S | 1 |
| View tabs show icon, text or both | All (w) | beyond PRD | missing | P2 | S | 3 |
| Keyboard grid: arrows, Enter, Esc, range select, paste from Excel, fill down | All (k) | beyond PRD | missing | P0 | M | 3 |

### 1.6 Rows and databases
| Feature | Plan | PRD/Reckon | PBS today | Pri | Eff | Phase |
|---|---|---|---|---|---|---|
| Table templates (columns, views) | All | beyond PRD | done for columns (`src/lib/db-templates.ts`); views missing | P0 | S | 1 |
| Salary / Payroll template | – | user ask | missing (empty "Team Salaries" page in the app) | P0 | M | 1 |
| Add rows from people (teamspace/workspace/picked), per month | – | user ask | missing | P0 | M | 1 |
| Row templates with "me"/"today", default per view | All | TB-9 | partial: new-row component presets | P0 | M | 3 |
| Repeating templates and recurring rows | All (k) | TB-19, PBS-7.2.18 | missing | P1 | M | Later (needs a scheduler) |
| Sub-items | All (w) | TB-17 | missing | P1 | M | 3 |
| Dependencies (blocked by/blocking) | All (w) | beyond PRD | missing | P1 | S | 3 |
| Linked views of a table on any page | All | TB-10 | partial (component) | P0 | M | 4 |
| Database lock (schema and views) | All (k) | beyond PRD | missing | P1 | S | 3 |
| Per-database permissions | All | AC-3 | done (page shares, `src/lib/access.ts`) | P0 | – | – |
| "Can edit content" level | All (w) | AC (7.6) | missing | P1 | M | Later (7.6) |
| Row-level access rules by person property; "can create" | Biz+ (w) | AC (7.6) | partial: a row share can only add access | P2 | L | Later (7.6) |
| Property (column) access | Biz+ (w, 3.8) | AC-25 (cancelled) | missing | P2 | L | Later |
| CSV export of a view | All | TB-12 | missing | P0 | S | 1 |
| CSV/Excel import, merge into table | All | TB-12, TB-21 | missing | P1 | M | Later (7.2.12) |
| Formulas, rollups and charts update on every screen | All | TB-15 | partial: same-tab reload (`components/data.ts` `tableChanged`) | P1 | M | Later (7.2.15, SSE) |
| Multiple data sources per database | All (k, 3.0) | beyond PRD | missing | P2 | L | Later |

### 1.7 Automations and buttons
| Feature | Plan | PRD/Reckon | PBS today | Pri | Eff | Phase |
|---|---|---|---|---|---|---|
| Database automations (triggers: page added, property edited, schedule; actions: edit, add, notify, mail, webhook, Slack) | Slack-only free; custom paid (w) | beyond PRD; 7.9 AU/connectors | missing | P1 | L | Later (7.9) |
| Buttons, block and property: in-app actions | All (w) | beyond PRD | missing | P1 | M | 4 |
| Button actions: mail, webhook, Slack | Paid (w) | 7.9 | missing | P2 | M | Later (7.9) |

### 1.8 Workspace
| Feature | Plan | PRD/Reckon | PBS today | Pri | Eff | Phase |
|---|---|---|---|---|---|---|
| Teamspaces open/closed; private | Private Biz+ (w) | WS-1 | partial: stored, not enforced | P0 | M | Later (7.6) |
| Sidebar, My pages, Favorites, breadcrumbs | All | WS-2 | done (`components/shell/PageTree.tsx`) | P0 | – | – |
| Nesting without limit, drag anywhere | All | WS-3 | done (`src/lib/tree.ts`) | P0 | – | – |
| Levels: full/edit/comment/view | All (w) | AC-4 | done (`src/lib/access.ts`) | P0 | – | – |
| Guests, groups | Guests 10/100/250 (w/k) | AC (7.6) | partial (guest teamspace role) | P1 | M | Later (7.6) |
| Public link with expiry | All (w) | AC-12 | done (`share_links`, `/s/[token]`) | P0 | – | – |
| Sites, custom domain, SEO | $8–10/domain (w) | beyond PRD | missing | P2 | L | Later |
| SAML SSO / SCIM | Biz+ / Ent (w) | AC-1 (7.0 cancelled) | missing | P2 | L | Blocked (sign-in) |
| Audit log | Ent (w) | AC-17 | partial: sharing and export only | P1 | M | Later (7.6) |
| Workspace analytics | Ent (w) | beyond PRD | missing | P2 | M | Later |
| Settings: personal appearance | All | 7.8 | done (`src/lib/appearance.ts`) | P0 | – | – |
| Workspace defaults for appearance, pages and tables | – | 7.8 | missing | P0 | M | 2 |
| Density, dividers, accent, theme, icon stroke, motion | Notion: dark/light, high contrast (w) | beyond PRD | missing | P0 | M | 2 |
| Keyboard shortcuts (Notion set) and shortcut sheet | All (w) | beyond PRD | partial (`Cmd+\`, `Cmd+,`) | P0 | M | 2 |
| Command palette / quick find (title search, recent first) | All (w) | SN-3 | missing | P0 | M | 2 |
| Full-text search with filters | All | SN-1, SN-2 | missing | P1 | L | Later (7.7) |

### 1.9 Add-ons
| Add-on | Notion | PBS mapping | Phase |
|---|---|---|---|
| Notion AI (Agent, autofill, notetaker, enterprise search, custom agents) | In Biz+, credits (w) | Needs a model provider decision (§6) | Blocked |
| Notion Mail | Free app on Gmail (k) | 7.5 GW-15 (Later in PRD) | Later |
| Notion Calendar | Free (w) | 7.4 calendar + 7.5 Google; table calendar view in Phase 3 | Later / 3 |
| Sites / publishing | Paid domains (w) | `share_links` covers read-only links | Later |
| Forms | Plan-gated (w) | Form component exists; public forms 7.2.11 | Later |
| Charts | 1 free (w) | Chart view, Phase 3 (no limit) | 3 |
| Automations | Paid (w) | Buttons in Phase 4; automations 7.9 | 4 / Later |
| Projects (sub-items, dependencies, sprints) | All (w) | Phase 3 (sub-items, dependencies), sprint template in Phase 3 | 3 |

---

## 2. Worked example: salary page, end to end

**What the user does:**
1. Opens "Polarein Payroll racker" and picks **+ ▸ Table ▸ Salary / Payroll**.
2. The table opens restricted. It already has its views and formulas.
3. Clicks **New ▾ ▸ Add people…** and picks the teamspace, December 2026 and "copy amounts from each person's last row".
4. One row per member appears, already titled.
5. Types Basic, HRA and Special for each person. Gross, PF, ESI, PT, TDS and Net fill in as they type. They can also paste a column from Excel (Phase 3).
6. The "By month" view shows totals per month. "Payroll months" (Phase 3) shows one row per month with rollups.
7. **⋯ ▸ Export CSV** downloads the view.

### 2.1 Template `src/lib/templates/salary.ts` (new, Phase 1, package 1D)
Properties. ₹ means number, currency INR, 0 decimals, Indian grouping. *Italic* means formula.

| Property | Type and config |
|---|---|
| Name | title. Bulk add sets "<person> · Dec 2026" |
| Employee | person, limit 1 |
| Month | date, format `month` (shows "Dec 2026"); stored as the 1st of the month |
| Status | status: Draft (to-do), Approved (in progress), Paid (complete) |
| Basic, HRA, Special allowance, Bonus, Other deductions, TDS override | ₹ |
| LOP days | number, 0 decimals |
| PT state | select: Karnataka, Maharashtra, None |
| PF on full basic | checkbox (unchecked = capped at ₹15,000) |
| Paid on | date |
| Notes | text |
| *Days in month* | `if(empty(prop("Month")), 30, dateBetween(dateAdd(prop("Month"), 1, "months"), prop("Month"), "days"))` |
| *Gross* ₹ | `round((prop("Basic") + prop("HRA") + prop("Special allowance")) * (1 - prop("LOP days") / prop("Days in month")) + prop("Bonus"))` |
| *PF wage* ₹ | `round(prop("Basic") * (1 - prop("LOP days") / prop("Days in month")))` |
| *PF* ₹ | `round(if(prop("PF on full basic"), prop("PF wage"), min(prop("PF wage"), 15000)) * 0.12)` |
| *Employer PF* ₹ | same expression as PF |
| *ESI* ₹ | `if(prop("Gross") <= 21000, ceil(prop("Gross") * 0.0075), 0)` |
| *Employer ESI* ₹ | `if(prop("Gross") <= 21000, ceil(prop("Gross") * 0.0325), 0)` |
| *PT* ₹ | `ifs(prop("PT state") == "Karnataka", if(prop("Gross") >= 25000, 200, 0), prop("PT state") == "Maharashtra", ifs(prop("Gross") <= 7500, 0, prop("Gross") <= 10000, 175, month(prop("Month")) == 2, 300, 200), 0)` |
| *TDS estimate* ₹ | `lets(taxable, prop("Gross") * 12 - 75000, slab, ifs(taxable <= 400000, 0, taxable <= 800000, (taxable - 400000) * 0.05, taxable <= 1200000, 20000 + (taxable - 800000) * 0.10, taxable <= 1600000, 60000 + (taxable - 1200000) * 0.15, taxable <= 2000000, 120000 + (taxable - 1600000) * 0.20, taxable <= 2400000, 200000 + (taxable - 2000000) * 0.25, 300000 + (taxable - 2400000) * 0.30), round(if(taxable <= 1200000, 0, slab) * 1.04 / 12))` |
| *TDS* ₹ | `if(empty(prop("TDS override")), prop("TDS estimate"), prop("TDS override"))` |
| *Total deductions* ₹ | `prop("PF") + prop("ESI") + prop("PT") + prop("TDS") + prop("Other deductions")` |
| *Net pay* ₹ | `prop("Gross") - prop("Total deductions")` |
| *CTC (month)* ₹ | `prop("Gross") + prop("Employer PF") + prop("Employer ESI")` |

`month()` returns 1 to 12. Empty numbers count as 0 in arithmetic (TB-7 rule 2).

**Checked values (these are the 1D unit tests):**

| Case | Inputs | Expected |
|---|---|---|
| A | Basic 50,000, HRA 20,000, Special 10,000, Karnataka, Dec 2026 | Gross 80,000 · PF 1,800 · ESI 0 · PT 200 · TDS 0 · Net 78,000 · CTC 81,800 · Days 31 |
| B | Basic 1,00,000, HRA 40,000, Special 20,000, Karnataka | Gross 1,60,000 · TDS 14,647 · Net 1,43,353 |
| C | Basic 12,000, HRA 4,000, Special 2,000, Maharashtra, Feb 2027 | Gross 18,000 · PF 1,440 · ESI 135 · Employer ESI 585 · PT 300 · Net 16,125 |
| D | Basic 30,000, LOP 3, Nov 2026 | Gross 27,000 · PF 1,800 |

**Views, stored in the template as `ViewSpec`s (§3.4):**

| View | Settings |
|---|---|
| This month | table; filter Month is relative `this_month`; sort Employee ascending; Sum on every ₹ formula; Count on Name. Hidden: Days in month, PF wage, TDS estimate, TDS override, Employer PF, Employer ESI, Notes. Freezes 2 columns |
| By month | table grouped by Month (month bucket, newest first, older groups collapsed); group sums |
| By person | table grouped by Employee; sort Month descending; group sums |
| Status | board grouped by Status; cards show Employee, Month, Net pay. Renders as a table until 3A lands |
| Net pay trend | chart: bar, x = Month (month bucket), y = sum of Net pay. Renders as a table until 3B lands |

- **Page around the table:** a callout says "Restricted: only you and teamspace owners can open this. Amounts are estimates; verify PF, ESI, PT and TDS with your CA."
- **Payroll months (added in Phase 3, package 3C):** a second table, one row per month.
  - Fields: Month (title "Dec 2026"), Lines (two-way relation to Salary ▸ Payroll month), Headcount (rollup count), Total gross, Total net, Total PF, Total employer PF, Total TDS (rollup sum).
  - A *Total cost* formula adds the rollups.
  - Status.
  - Bulk add per month links each new row to that month's Payroll months row, creating it if it is missing.

### 2.2 Bulk add rows from people (generic, any table with a person property)
- **Server action:** `addRowsFromPeople(databaseId, { personPropId, source: {kind:"teamspace", teamspaceId} | {kind:"workspace"} | {kind:"people", userIds}, months?: string[] /* "2026-12" */, monthPropId?, copyFromPrevious: boolean, skipExisting: boolean })` in `src/server/database-actions.ts`.
- **What it does:**
  1. Builds one row for each person, or for each person and month.
  2. Sets the title, the person and the month (the 1st of that month).
  3. With `copyFromPrevious`, copies the editable cells of that person's latest earlier row. Formula and auto cells are never copied.
  4. Skips a pair that already has a row.
- **Limits:** 1,000 rows per call. Requires edit access. Runs in one transaction, then recompute.
- **UI:** `src/components/database/BulkAddDialog.tsx`, opened from **New ▾ ▸ Add people…**.
  - Pick the source: a teamspace, the whole workspace, or chosen people (checkboxes, all ticked).
  - Pick the person property. It is chosen automatically when there is only one.
  - Optionally pick "one row per month" with a from/to range.
  - Optionally tick "Copy amounts from each person's last row".
  - A live summary reads "Adds 14 rows (7 people × 2 months). Skips 3 that already exist."

### 2.3 Privacy
- **Restricted by default:** the template sets `restricted: true`. `createDatabase` then sets `pages.access_restricted = true` and inserts a `page_shares` row giving the creator full access. Only the creator and teamspace owners can open it (`effectiveAccess` in `access.ts`). The Share popover shows this.
- **No hidden columns:** AC-25 (hidden fields) was cancelled with 7.0, so you can't hide a salary column from someone who can open the table. The rule is "keep salary in its own restricted table". The page callout says so.
- **Rules that must hold:**
  - Linked views and components check access per viewer. They already do: `requirePage` in `src/server/component-actions.ts`.
  - Send and Show to someone for a row must quote only the title and link, never cell values. This is a check in `src/lib/send.ts`.
  - Every CSV export writes an `audit_log` row `table.export`.

### 2.4 Export
- **Route:** `GET /api/databases/[id]/export?view=<viewId>&values=raw|formatted` in `src/app/api/databases/[id]/export/route.ts`.
- **Access:** `requirePage` at view level. Rows go through the view's filter, sort and visible columns.
- **Values:**
  - `raw` (the default) means plain numbers, ISO dates, option names and person names, which is what Excel wants.
  - `formatted` means "₹1,23,456".
- **File:** UTF-8 with a BOM, so Excel opens Indian text correctly. The audit row is written here.
- **Later:** XLSX comes with TB-12 (ExcelJS). PDF uses print (already built).

### 2.5 Engine pieces it needs
| Piece | Where |
|---|---|
| Property registry; currency/percent/Indian grouping; date `month` format; status groups; person limit | `src/lib/props/*`, `src/lib/number-format.ts` (1A) |
| Formula engine: lets, ifs, dateBetween, dateAdd, month, min, round, ceil | `src/lib/formula/*` (1B) |
| Views: relative date filter, group by month bucket, sums per group, frozen columns, hidden properties | `src/lib/views/*`, `src/server/views.ts` (1C) |
| Recompute on write; batched backfill | `src/server/table-engine.ts` (1D) |
| Template with views and restricted flag; bulk add; CSV | `src/lib/templates/salary.ts`, `src/server/database-actions.ts`, `BulkAddDialog.tsx`, export route (1D) |
| Relation and rollup for Payroll months | `src/server/relations.ts`, `row_links` (3C) |
| Board and chart rendering | `database/views/BoardView.tsx` (3A), `ChartView.tsx` (3B) |
| Paste a column from Excel | `src/lib/grid-clipboard.ts` (3D) |

---

## 3. Engine architecture

### 3.1 Contracts (1A writes `src/lib/props/types.ts` from this first; 1B, 1C and 1D code against it)
```ts
export type PropType = "title"|"text"|"number"|"select"|"multi_select"|"status"|"date"|"person"|"files"|"checkbox"
  |"url"|"email"|"phone"|"duration"|"formula"|"relation"|"rollup"|"created_time"|"created_by"|"edited_time"|"edited_by"|"unique_id"|"button";
export type OptionColor = "gray"|"blue"|"pink"|"olive"|"teal"|"green"|"amber"|"red"|"purple"; // as today
export type PropOption = { id: string; name: string; color: OptionColor; group?: "todo"|"in_progress"|"complete" };
export type NumberFormat = { kind: "number"|"commas"|"percent"|"currency"; currency?: string /* ISO 4217 */; decimals?: number|null /* null = auto */;
  grouping?: "indian"|"international"|"none"; display?: "number"|"bar"|"ring"; divideBy?: number; color?: OptionColor };
export type FType = "number"|"text"|"boolean"|"date"|"person"|"page"|"list"|"empty";
export type PropConfig = {
  number?: NumberFormat;
  date?: { format: "full"|"dmy"|"mdy"|"ymd"|"relative"|"month"; time: "none"|"12h"|"24h"; range: boolean };
  person?: { limit: 1|null };
  text?: { multiline: boolean };
  files?: { max: number };
  uniqueId?: { prefix: string };                       // A–Z0–9, 0–8 chars
  formula?: { text: string; ast: unknown; deps: string[]; type: FType; volatile: boolean; error: string|null; format?: NumberFormat };
  relation?: { databaseId: string; pairedPropId: string|null; limit: 1|null };            // Phase 3
  rollup?: { relationPropId: string; targetPropId: string; fn: CalcFn; filter?: FilterGroup; format?: NumberFormat }; // Phase 3
  button?: { label: string; actions: unknown[] };                                         // Phase 4
};
export type Prop = { id: string; name: string; type: PropType; options: PropOption[]; config: PropConfig; description: string|null };
export type RowMeta = { createdAt: string; createdBy: string; editedAt: string|null; editedBy: string|null; number: number|null };
export type Row = { id: string; title: string; props: Record<string, unknown>; computed: Record<string, unknown>; meta: RowMeta };
export type CalcFn = "count_all"|"count_values"|"count_unique"|"count_empty"|"count_not_empty"|"percent_empty"|"percent_not_empty"
  |"sum"|"average"|"median"|"min"|"max"|"range"|"earliest"|"latest"|"date_range"|"checked"|"unchecked"|"percent_checked"|"percent_unchecked"|"show_original"|"show_unique";
```

### 3.2 Property type registry (`src/lib/props/registry.ts`, 1A)
- **Shape:** `REGISTRY: Record<PropType, PropDef>`. Each `PropDef` has:
  - `label`, `group` (basic/advanced/auto), `editable`;
  - `configSchema` (zod) and `valueSchema`;
  - `clean(prop, v)` (the trust boundary; replaces `cleanValue`);
  - `read(row, prop)` (auto types read `row.meta`, formula and rollup read `row.computed`);
  - `text(prop, v, ctx)`, `compare(prop, a, b)`, `ops`, `calcs`;
  - `toFormula(prop, v, ctx)` (the FValue a formula sees);
  - `csvOut` / `csvIn`;
  - `defaultWidth`;
  - `convert(from, to, values)` (moved from `convertColumn`);
  - `remapIds(config, idMap)` (used by duplicate and templates; formula ASTs, rollups and views store property ids).
- **Compatibility:** `src/lib/db-props.ts` becomes a re-export layer, so existing imports keep working. Remove it once its callers move over.
- **Cell UI:** `src/components/database/cell-registry.tsx` maps a type to `{Display, Editor, ConfigEditor}`, so a new type is one entry in each registry.
- **Number display:** `formatNumber(v, fmt)` in `src/lib/number-format.ts` uses `Intl.NumberFormat`. Indian grouping is locale `en-IN`; international is `en-US`. That is native, so no library. The default format comes from workspace settings (`tables.currency` "INR", `tables.numberLocale` "en-IN").

### 3.3 Formula engine (`src/lib/formula/`, 1B; pure, runs on client and server)
| File | Job |
|---|---|
| `lexer.ts` | Tokens with source offsets. Strings, numbers, identifiers, `prop("…")`, `{Name}` sugar, operators |
| `parser.ts` | Pratt parser to an AST. Precedence: `? :` < `or` < `and` < `==` / `!=` < `<` `<=` `>` `>=` < `+` `-` `&` < `*` `/` `%` < `^` < unary `not -` < call/member. Method chaining `x.f(a)` is the same as `f(x, a)` |
| `functions.ts` | One table: `name → {params: FType[], variadic?, returns, lazy?, impl}`. It holds the full §1.4 list. `if` / `ifs` / `let` / `lets` / `map` / `filter` and the other lambdas are lazy |
| `check.ts` | Type check, plus dependencies (property ids), `volatile` (uses `now`/`today`) and result type. Errors: `{start, end, message}` in plain English. Unknown names suggest the closest match within 2 edits. Explicit messages for wrong argument counts and type mismatches |
| `eval.ts` | `evaluate(ast, ctx)`, where `ctx = { row, props, people: Map<id, {name, email}>, related(propId): Row[], now }`. Runtime errors such as dividing by zero or a bad `toNumber` become `{error}` for that cell only |
| `render.ts` | AST to text with current property names (rename-safe) |
| `index.ts` | `compile(text, props)`, `evaluate`, `render` |

- **Types:** number, text (with optional style runs: bold, italic, underline, strikethrough, code, 10 colours and backgrounds, link), boolean, date (`{start, end?, time}`), person, page, list of any, empty.
- **Empty values:** empty becomes 0, "" or false in arithmetic, text and logic (TB-7 rule 2). Date functions return empty on an empty date.
- **No silent type conversion:** text to number needs `toNumber` (TB-7 rule 3).
- **Limits:** 2,000 characters per formula, lists capped at 500 items, recursion depth 64.

**Dependency graph and recalculation (`src/server/table-engine.ts`, 1D; extended in 3C):**
- **Graph:** per table, built in memory from `database_props`, with at most about 100 properties.
  - Nodes: properties. Edges: `formula.deps`, rollups (`relationPropId` plus the target property in the other table), and relation pairs.
  - Topological order. Cycles are refused when a formula or rollup is saved, using DFS across tables with depth up to 10: "Hours left reads itself through Total hours: Hours left › Total hours › Hours left."
- **On a cell write** (`setCell`, bulk paste, bulk add):
  1. Find the dirty properties: everything downstream of the changed property in this table.
  2. Evaluate them in topological order for the changed rows.
  3. Write `pages.computed` in the same transaction.
  4. If any rollup elsewhere reads a dirty property (Phase 3): find the linked rows through `row_links`, recompute those rows' rollups and downstream formulas, and repeat. Stop at depth 10 and keep a visited set.
  5. Return `{rows: [{id, computed}]}` for every touched row.
- **Backfill** (creating or editing a formula or rollup): evaluate every row in memory, then `UPDATE pages SET computed = jsonb_set(...) FROM (VALUES …)` in chunks of 1,000.
- **Volatile formulas** (`now()`, `today()`) are not stored. They are evaluated when a view is read (`queryView`), so there is no cron job. Ponytail note: store them and add a scheduler if the read cost shows up.
- **Client:**
  - The formula editor previews on a chosen row with `compile` plus `evaluate` locally, with no round trip. The PRD's `validateFormula` becomes this local call; the server re-checks on save.
  - After a cell edit, the client re-evaluates same-row formulas at once (optimistic), then merges the server's `computed`.
  - Rollups and cross-row values arrive with the server reply.
- **Charts, totals and other views (TB-15):**
  - Every write calls the existing `tableChanged(id)` (`editor/components/data.ts`). Each view, chart and number on the open page re-fetches its `queryView`, so totals and charts update in the same tab within one round trip.
  - Other screens update on focus today. Postgres `LISTEN/NOTIFY` with an SSE route (`/api/databases/[id]/stream`) is **Later (PBS-7.2.15)**. `pages.updated_at` is already the version signal it needs.

### 3.4 View model (`src/lib/views/spec.ts` and `apply.ts`, 1C)
```ts
type Condition = { propId: string; op: FilterOp; value?: unknown };   // value may be {token:"me"} | {relative:"today"|"tomorrow"|"yesterday"|"this_week"|"last_week"|"next_week"|"this_month"|"last_month"|"next_month"|"this_year"|"past_days"|"next_days", n?:number}
type FilterGroup = { op: "and"|"or"; children: (Condition|FilterGroup)[] };   // depth ≤ 3, ≤ 50 conditions
type GroupBy = { propId: string; bucket?: "day"|"week"|"month"|"quarter"|"year"|"relative"|{ size: number }; hideEmpty: boolean; order: "asc"|"desc"|"manual"; manual?: string[]; collapsed: string[] };
type ViewType = "table"|"board"|"list"|"gallery"|"calendar"|"timeline"|"chart";
type ViewSpec = {
  type: ViewType; filter: FilterGroup; sorts: { propId: string; dir: "asc"|"desc" }[] /* ≤ 10 */;
  group: GroupBy|null; subGroup: GroupBy|null;
  props: { id: string; visible: boolean; width?: number; wrap?: boolean }[]; calcs: Record<string, CalcFn>;
  frozen: number; wrapAll: boolean; lines: "rows"|"grid"|"none"; rowHeight: "compact"|"default"|"tall";
  loadLimit: 10|25|50|100|500; openIn: "side"|"center"|"full"; search: string;
  card?: { preview: "none"|"cover"|"content"|"files"; filesPropId?: string; size: "s"|"m"|"l"; fit: boolean };
  calendar?: { datePropId: string; weekends: boolean; start: "monday"|"sunday" };
  timeline?: { startPropId: string; endPropId?: string; zoom: "day"|"week"|"month"|"quarter"|"year"; showTable: boolean; depPropId?: string };
  chart?: { kind: "bar"|"hbar"|"line"|"donut"|"number"; x?: { propId: string; bucket?: GroupBy["bucket"] }; y: { fn: CalcFn; propId?: string };
            split?: string; cumulative: boolean; omitZero: boolean; height: "s"|"m"|"l"|"xl"; labels: boolean; grid: boolean };
  colorRules: { filter: FilterGroup; color: OptionColor; target: "row"|string }[];
};
```

**Filter operators per type** (registry `ops`):

| Type | Operators |
|---|---|
| Text, URL, email, phone | is, is not, contains, does not contain, starts with, ends with, empty, not empty |
| Number | = ≠ > < ≥ ≤, empty |
| Select, status | is, is not, empty; status also "group is" |
| Multi-select, person, relation, files | contains, does not contain, empty |
| Date | is, before, after, on or before, on or after, between, relative, empty |
| Checkbox | is checked |
| Formula, rollup | the operators of their result type |

**Apply and query:**
- `applyView(rows, props, spec, ctx) → { total, calcs, groups: [{ key, label, count, calcs, rows, sub? }] }`.
- It is pure and shared by the server, the CSV export, components and tests. It replaces `applyView` in `db-props.ts`.
- `ctx` carries the viewer id for "me", the workspace time zone and week start, and `now`.
- **Storage, `database_views`:**
  - Columns: `id`, `database_page_id`, `host_page_id` (null means a tab on the table's page; set means a linked view placed on another page), `host_block_id`, `owner_id` (set means a personal view, TB-4), `name`, `spec jsonb`, `position`, `created_by`, `created_at`, `updated_at`.
  - The spec is validated with `viewSpecSchema` (zod) on every write. Reads are lenient (`readViewSpec`), the same pattern as `readSettings`.
- **Query** (`src/server/views.ts` `queryView(user, viewId, {groupKey?, offset?})`):
  1. `requirePage(view)`.
  2. Load every live row of the table: one indexed query on `parent_id`, selecting id, title, props, computed and meta columns.
  3. Evaluate volatile formulas.
  4. `applyView`.
  5. Return per group the first `loadLimit` rows plus counts and calculations. "Load more" calls again with an offset.

### 3.5 Performance targets and indexing
| Target (10,000 rows × 30 properties, local dev) | Budget |
|---|---|
| `queryView` server time, p95 | ≤ 250 ms (fetch ≤ 120 ms, apply ≤ 60 ms) |
| Table page first paint | ≤ 1 s; payload ≤ 300 KB (50 rows per group) |
| Cell edit visible / server reply with same-row recompute | ≤ 16 ms / ≤ 150 ms |
| Rollup fan-out to 500 linked rows | ≤ 500 ms |
| New formula backfill over 10k rows | ≤ 2 s |
| Bulk add 200 people | ≤ 1 s |

- **Indexes:** add `pages_rows on (parent_id, position) where deleted_at is null`, the `row_links` indexes (§3.6), and a unique `(parent_id, row_number)`.
- **Not yet:** JSONB expression indexes and SQL pushdown are left out until a table passes about 50k rows, the PRD's JSONB rule. A `ponytail:` comment in `views.ts` names that limit.
- **Perf check:** `scripts/seed-perf.ts` (1C) makes a 10k-row table, and a test times `applyView` on synthetic rows.

### 3.6 Relations and rollups (3C)
- **Storage:** `row_links (id, prop_id → database_props cascade, from_row_id → pages cascade, to_row_id → pages cascade, position, created_by, created_at)`, unique `(prop_id, from_row_id, to_row_id)`, index `(prop_id, to_row_id)`.
- **Two-way:** linking writes both sides, one row for the property and one for its paired property, in one transaction. Both sides are always read with a single indexed lookup.
- **No relation values in cells:** relation cell values are never kept in `pages.props`.
- **Sub-items and dependencies** are self-relations. Sub-items pair "Parent item" with "Sub-items"; dependencies pair "Blocked by" with "Blocking". There is no new column. Views get "show sub-items: nested / flat / top-level only".
- **Across teamspaces:** allowed (TB-5). The picker lists only rows the person can view. A row the viewer can't open shows as "Restricted row".

### 3.7 Schema changes
Each change goes in `src/server/db/schema.ts`, in the owning package's section, then `pnpm db:push`.

| Phase / package | Change |
|---|---|
| 1D (lands first, day 0) | `database_props.config jsonb not null default '{}'`, `database_props.description text`; `pages.computed jsonb`, `pages.row_number integer`, unique index `(parent_id, row_number)`, index `pages_rows`; table `database_views` |
| 3C | table `row_links` |
| 3D | table `row_templates` (PRD 7.2 shape: `defaults` with `me`/`today` tokens, `content_page_id`, `is_default`, `position`); `pages.page_options.dbLocked` used for the database lock (no column) |
| 4B | `pages.kind` gains `"synced"` (a synced block's hidden body page; left out of the sidebar, search and tree queries) |
| 4C | table `reminders (id, workspace_id, user_id, page_id, source_id, remind_at, sent_at)`; `pages.verified_by uuid`, `pages.verified_until timestamptz` |
| 5B | table `page_views (page_id, user_id, day date, count int)`, primary key `(page_id, user_id, day)` |

---

## 4. UI/UX system (extends DESIGN.md; 2A writes these rules into it)

### 4.1 Principles
- Reckon is the default in every case.
- Every option is a CSS variable or a data attribute on `<html>`, so changing one never re-renders React.
- Options never add shadows. The only exception is the existing drag shadow.

### 4.2 Typography (keep, plus these rules)
- **Fonts:** keep Switzer and the §Type scale. The per-region family and size settings already exist (`src/lib/appearance.ts`).
- **Numbers in tables, totals and charts:** `font-variant-numeric: tabular-nums` (the `num` class), right-aligned, with the currency sign attached and Indian grouping by default.
- **Column header:** `text-sm` in ink-3 with a 14 px type icon.
- **Group header:** `text-sm`, weight 560, with the count in ink-3.
- **Calculation footer:** the label (e.g. "Sum") in `text-xs` ink-3, the value in `text-sm` ink. An empty cell shows "Calculate" only on hover (Notion's behaviour).
- **Formula editor:** code font at 0.875 em. Errors get a wavy underline in `--danger` under the exact span, with the message below in `text-sm`.

### 4.3 Lines and dividers
| Token | Value (black theme) | Use |
|---|---|---|
| `--line` | oklch(0.28 0 0) | structure: sidebar edge, table header, row separators (default) |
| `--line-faint` (new) | oklch(0.22 0 0) | row separators under `ui.dividers = faint`; list and gallery card edges |
| `--line-strong` | oklch(0.37 0 0) | highlighted menu item box, focus inside tables, drop lines |
| `--hairline` (new) | `1px`; `0.5px` when `ui.hairline = fine` and `min-resolution: 2dppx` | every border width |

- `ui.dividers`: `hairline` (default) | `faint` | `strong` | `none`. Under `none`, rows are separated by space, and header lines fall back to faint.
- Table lines are set per view (`spec.lines`): `rows` (default) | `grid` (adds vertical lines) | `none`.

### 4.4 Density (`ui.density`; a view's `rowHeight` overrides it for that view's table)
| Token | compact | default (today) | comfortable |
|---|---|---|---|
| `--row-sidebar` | 26 | 28 | 32 |
| `--row-menu` | 28 | 32 | 36 |
| `--row-table` | 32 | 36 | 44 |
| `--row-list` | 36 | 44 | 52 |
| `--cell-x` / `--cell-y` | 8 / 4 | 12 / 8 | 14 / 10 |
| `--block-rhythm` (editor paragraph gap multiplier) | 0.75 | 1 | 1.25 |
| `--page-top` | 24 | 40 | 56 |

### 4.5 The other options
| Key | Values (default first) | Applies to |
|---|---|---|
| `ui.theme` | `black` · `graphite` (canvas oklch(0.17), lines raised 0.04) · `paper` (light: canvas oklch(0.99), ink oklch(0.2), mirrored lines) | all tokens in `globals.css` under `[data-theme]` |
| `ui.contrast` | `normal` · `high` (ink-2/ink-3 and lines raised one step) | text and lines |
| `ui.accent` | `mono` · `blue` · `teal` · `green` · `amber` · `pink` · `purple` (the series and health tokens) | focus ring, text selection, active tab underline, checkbox tick, links in content, progress fill, drop line. **Never a surface fill** |
| `ui.hoverFill` | `off` · `on` (ink at 4 %) | row and menu hover. Off keeps Reckon's no-fill rule |
| `ui.iconStroke` / `ui.iconSize` | `1.6` · `1.4` · `2` / `default` · `small` · `large` | `icons.tsx` uses `strokeWidth="var(--icon-stroke)"`. Still one hand-drawn set; no icon library (Reckon rule) |
| `ui.motion` | `full` · `reduced` (fades only, like `prefers-reduced-motion`) · `off` | `[data-motion]` in CSS and `src/lib/motion.ts` |
| `ui.sidebarWidth` | 240 (200–360, drag to resize) | shell |
| `tables.dateFormat`, `tables.timeFormat`, `tables.weekStart`, `tables.peek` | `dmy` · `24h` · `monday` · `side` | table cells, calendar, row open |
| `tables.currency`, `tables.numberLocale` | `INR` · `en-IN` | new number properties |

### 4.6 Who can set what
| Layer | Stored in | Keys | Resolution |
|---|---|---|---|
| Built-in | code | all | last fallback |
| Workspace | `workspaces.settings` (Settings ▸ Workspace) | every `ui.*`, `pages.*`, `tables.*` default; plus workspace-only `workspace.timezone` (Asia/Kolkata), `workspace.historyDays` (0 = keep all), `workspace.embedHosts` | overrides built-in |
| Person | `users.settings` (Settings ▸ Appearance, Pages, Tables) | `ui.*`, fonts, `pages.*` defaults, `tables.*` | overrides workspace |
| Page | `pages.page_options` (page ⋯) | `font`, `smallText`, `width` (default/wide 960/full; replaces `fullWidth`, which is still read), `locked`, `showBacklinks`, `showComments`, `showInlineComments`, `showProperties` | overrides person |
| View | `database_views.spec` | `lines`, `rowHeight`, `wrapAll`, `frozen`, `loadLimit`, `openIn`, `card` | overrides person |

- One resolver, `resolveSettings(builtin, workspace, user)`, goes in `src/lib/appearance.ts`.
- `resolvePageOptions` gains the workspace layer.
- Until roles arrive in 7.6, anyone who can open Settings can edit workspace defaults. A `ponytail:` comment marks this.

### 4.7 Keyboard and menus
- **Command palette** (`Cmd/Ctrl+K` and `Cmd/Ctrl+P`):
  - Pages by title, recent first (from `page_views`; until 5B lands, by `last_edited_at`).
  - Typing `>` switches to commands: new page, new table, theme, density, settings, templates, trash.
  - `Cmd+Enter` opens a page in a new tab.
- **Shortcuts** (Notion's set, Mac form):
  - `Cmd+N` new page; `Cmd+[` / `Cmd+]` back and forward; `Cmd+Shift+U` parent; `Cmd+L` copy link.
  - `Cmd+Shift+L` theme; `Cmd+Opt+0–9` turn into; `Cmd+D` duplicate block; `Cmd+Shift+↑/↓` move block; `Cmd+/` block menu.
  - `Cmd+Shift+M` comment; `Cmd+E` inline code; `Cmd+Shift+S` strikethrough; `Cmd+Shift+H` last colour.
  - `Cmd+Opt+T` expand toggles; `Cmd+Opt+P` present; `?` opens the shortcut sheet.
- **Table grid:**
  - Arrows move; `Enter` edits; `Esc` leaves; `Tab` goes to the next cell.
  - `Shift+click` or `Shift+arrows` selects a range; `Cmd+C` / `Cmd+V` copies and pastes as TSV (Excel and Sheets); `Cmd+D` fills down; `Delete` clears.
  - `Space` opens the row in peek; `Cmd+Enter` opens it in full.
- **Menus:**
  - Item height `--row-menu`, with the shortcut hint right-aligned in a ink-3 `Kbd`.
  - Type-ahead.
  - The hairline highlight box is kept (DESIGN.md).
- **Date cells** use a Popover calendar like Notion's, replacing the native `<input type="date">` and its browser icon (seen in the running app).

---

## 5. Phased build plan

**Rules for every package:**
- **Before coding:** read `AGENTS.md` and the matching guide in `node_modules/next/dist/docs/`. Next 16.5 has breaking changes.
- **Dependencies:** none outside D7. Never `@blocknote/xl-*`.
- **Server actions:** zod first, then `requirePage` / `requireTeamspace`, one transaction. Return `Result`, as in `database-actions.ts`.
- **Styling:** DESIGN.md tokens only; no one-off `text-[…]` values.
- **Schema:** edit only your own section of `schema.ts`, between `/* <package>: … */` and `/* end <package> */`, then run `pnpm db:push`.
- **Checks:** `pnpm test` and `pnpm typecheck` must pass. Browser checks run on http://localhost:3100. Never start or stop the dev server; it hot-reloads.
- **Commit messages** carry the Reckon key (`PBS-7.x.y: …`, README).
- **Shared files:** a package may touch a file listed under another package's "Owns" only as its "Shared" line allows. Additions there are append-only, and merges keep both sides.

**Running phases in parallel:**
- Phase 2 shares no files with Phase 1, so Phases 1 and 2 run **in parallel**.
- Phase 3 needs Phase 1.
- Phase 4 needs Phase 1 (1C views, for the linked view block).
- Phase 5 needs Phase 2 (settings layer).

### Phase 1: table engine core and salary (user's explicit ask)

**1A Property registry, new types, number formats**
- **Goal:** every property type in §1.3 except relation, rollup, button and place, with Notion's config options, and the cell UI for each.
- **Keys:** PBS-7.2.2 (TB-2), PBS-7.2.1.
- **Owns:**
  - `src/lib/props/types.ts` (verbatim from §3.1, first commit)
  - `src/lib/props/registry.ts`, `src/lib/props/registry.test.ts`
  - `src/lib/number-format.ts`, `src/lib/number-format.test.ts`
  - `src/lib/db-props.ts` (turned into re-exports)
  - `src/components/database/cells.tsx`, `src/components/database/cell-registry.tsx` (new), `src/components/database/PropEditor.tsx` (new: per-type config, option editor with status groups)
  - `src/components/database/RowProps.tsx`
- **Shared:** `src/components/database/DatabaseView.tsx`. Only swap the column-menu "Edit property" entry to open `PropEditor`. 1C owns the rest of the file; keep the change to one JSX block.
- **Acceptance (tests):**
  - `clean` accepts and rejects for every type.
  - `formatNumber(1234567.5, {kind:"currency",currency:"INR",decimals:0,grouping:"indian"}) === "₹12,34,568"`.
  - Percent and international grouping.
  - Status group defaults.
  - Unique IDs format "PAY-7".
  - Duration "07:30" round-trips to 450.
  - `convert` keeps today's behaviour (the existing `db-props.test.ts` passes unchanged).
- **Acceptance (browser):**
  - On "ZZ Scratch tasks", add an Email, a Phone, a Created time and a Unique ID (prefix TASK) column.
  - Set Hours to currency ₹ with Indian grouping; 123456 shows "₹1,23,456".
  - The Status option editor shows the three groups.
  - The date property toggles end date and time.
- **Effort:** M.

**1B Formula engine and formula editor**
- **Goal:** Notion Formulas 2.0 as in §3.3, with an editor that previews live.
- **Keys:** PBS-7.2.7 (TB-7).
- **Owns:**
  - `src/lib/formula/{lexer,parser,functions,check,eval,render,index}.ts`, `src/lib/formula/formula.test.ts`
  - `src/components/database/FormulaEditor.tsx` (new):
    - a code area with property and function suggestions (one-line help each);
    - a "Preview on row" picker;
    - an error list with spans;
    - an output format picker for number results.
- **Shared:** none. 1A's `PropEditor` imports `FormulaEditor` for type `formula`; 1A leaves a placeholder slot.
- **Acceptance (tests):**
  - At least one assertion per function in §1.4.
  - Precedence.
  - `{Basic}` equals `prop("Basic")`.
  - `lets` scoping; `map`/`filter` with `current` and `index`.
  - `dateBetween(2027-01-01, 2026-12-01, "days") == 31`; `month()` is 1–12.
  - `style()` gives rich runs.
  - Error messages:
    - an unknown property suggests the closest name ("Did you mean Basic?");
    - a wrong argument count says what is missing;
    - a type mismatch suggests `toNumber`.
  - A cycle is reported with its path.
  - Rename-safe `render`.
  - Evaluating one formula over 10,000 synthetic rows takes 200 ms or less.
- **Acceptance (browser):**
  - Add a formula `prop("Hours") * 2` on "ZZ Scratch tasks"; the preview shows the value before saving.
  - A typo shows an underlined span and a suggestion, and Save stays disabled.
- **Effort:** L.

**1C View spec, saved views, table view UI**
- **Goal:** the §3.4 model with saved and personal tabs, and the table view with all of its options.
- **Keys:** PBS-7.2.4 (TB-4), PBS-7.2.8 (TB-8), PBS-7.2.3 (table half).
- **Owns:**
  - `src/lib/views/{spec,apply}.ts`, `src/lib/views/views.test.ts`
  - `src/server/views.ts` (`queryView`), `src/server/view-actions.ts` (create, update, duplicate, reorder, delete, make personal)
  - `src/components/database/DatabaseView.tsx`:
    - split into a shell (header and view tabs);
    - add `views/TableView.tsx`;
    - add a `VIEW_COMPONENTS` map, where unknown types fall back to the table with a one-line note.
  - `src/components/database/toolbar/{FilterEditor,SortEditor,GroupEditor,PropertiesMenu,ViewSettings,CalcFooter}.tsx`
  - `scripts/seed-perf.ts`
- **Shared:** `src/server/databases.ts`. Add `meta` and `computed` to the `getDatabase` select only (1D owns the file).
- **Acceptance (tests):**
  - Nested and/or filters at depth 3; the 50-condition limit is rejected.
  - Every operator for every type.
  - Relative dates in Asia/Kolkata across a month boundary; "me".
  - Group by month bucket; sub-groups.
  - Every calculation function, including percent and median.
  - Spec validation rejects unknown property ids and keeps the other fields (lenient read).
  - `applyView` on 10k rows takes 60 ms or less.
- **Acceptance (browser):**
  - On "ZZ Scratch tasks", create the view "By status": grouped by Status, Sum on Hours, Assignee hidden, first column frozen.
  - Reload: the view persists as a tab.
  - A personal view is visible only to its owner. Check with Settings ▸ View as (`src/components/settings/ViewAs.tsx`).
  - Load limit 10 with "Load more" works on a seeded 10k-row table. First paint takes 1 s or less (DevTools timing).
- **Effort:** L.

**1D Engine wiring, salary template, bulk add, CSV export**
- **Goal:** recompute on write; the template format with views and privacy; the salary template; add rows from people; CSV export. Lands the Phase 1 schema on day 0.
- **Keys:** PBS-7.2.7, PBS-7.2.15 (same-tab half), PBS-7.2.12 (export half), PBS-7.1.9 (templates).
- **Owns:**
  - `src/server/db/schema.ts` (Phase 1 section, §3.7)
  - `src/server/table-engine.ts` (new), `src/server/database-actions.ts`, `src/server/databases.ts`
  - `src/lib/db-templates.ts` (Definition v2: `props[].config`, `props[].description`, `views[]`, `restricted`; `instantiate` remaps ids inside formulas and views through the registry's `remapIds`)
  - `src/lib/templates/salary.ts`, `src/lib/templates/salary.test.ts`
  - `src/components/database/BulkAddDialog.tsx`, `src/components/database/AddMenu.tsx`
  - `src/app/api/databases/[id]/export/route.ts`
- **Shared:**
  - `src/server/actions.ts` `duplicatePage`: add the `remapIds` call and copy `config`, `computed` and `row_number`. One block.
  - `src/lib/send.ts`: rows quote the title only.
- **Acceptance (tests):**
  - `salary.test.ts` evaluates cases A–D in §2.1 through the 1B engine and gets exactly the values in the table.
  - Recompute order follows the dependencies.
  - Bulk add skips existing (person, month) pairs and copies only editable cells.
  - CSV escapes commas, quotes and newlines and starts with a BOM.
  - Duplicating a table remaps formula ASTs.
- **Acceptance (browser):**
  1. In the "Polarein Payroll racker" teamspace, + ▸ Table ▸ Salary / Payroll. The page shows the restricted callout; Share shows "Only people invited".
  2. New ▸ Add people ▸ teamspace ▸ Dec 2026: the row count equals the member count, and titles read "<name> · Dec 2026".
  3. Enter case A on one row. Gross, PF, PT and Net show ₹80,000, ₹1,800, ₹200 and ₹78,000 within a second, with no reload.
  4. The "This month" footer Sum of Net pay uses Indian grouping.
  5. Run Add people again: 0 rows added, all skipped.
  6. Export CSV opens in Numbers or Excel with correct columns. An `audit_log` row `table.export` exists (check with `psql postgres://localhost:5432/pbs`).
  7. The empty "Team Salaries" page stays untouched.
- **Effort:** L.

### Phase 2: UI/UX system and configurability (runs in parallel with Phase 1)

**2A Tokens: theme, density, dividers, accent, icons, motion**
- **Goal:** §4.3–4.5 as CSS variables and data attributes, defaults identical to today.
- **Keys:** PBS-7.1.4 (editor rhythm), beyond PRD.
- **Owns:**
  - `src/app/globals.css`
  - `src/components/ui/icons.tsx` (stroke variable)
  - `src/lib/motion.ts`
  - `DESIGN.md` (new sections "Configurable appearance" and PBS-only exceptions D5)
- **Shared:** `src/app/layout.tsx`. Set `data-theme`, `data-density`, `data-motion` and `data-accent` on `<html>` from the resolved settings: one attribute block.
- **Acceptance (tests):** `appearance.test.ts` (2B) covers the keys.
- **Acceptance (browser):**
  - Defaults are pixel-identical: compare screenshots of /, a page and "ZZ Scratch tasks" before and after.
  - Density compact makes table rows measure 32 px (`getComputedStyle`).
  - Theme paper turns the canvas light with text contrast of 7:1 or more.
  - `ui.dividers = none` removes row lines.
  - Accent blue changes only the focus ring and checkbox, with no surface fills.
  - Motion off removes transitions.
- **Effort:** M.

**2B Settings layers: workspace defaults, page width, settings UI**
- **Goal:** the §4.6 resolution chain and UI.
- **Keys:** PBS-7.8 (settings), beyond PRD.
- **Owns:**
  - `src/lib/appearance.ts` (new keys and `resolveSettings`), `src/lib/appearance.test.ts`
  - `src/lib/page-options.ts` (`width`; keeps reading `fullWidth`), `src/lib/page-options.test.ts`
  - `src/lib/workspace-settings.ts` (new)
  - `src/server/settings-actions.ts`
  - `src/app/(app)/settings/page.tsx`, `src/components/settings/SettingsEditor.tsx` (adds a Workspace tab and a live preview)
- **Shared:**
  - `src/app/(app)/layout.tsx`: pass the workspace layer into `toCssVars`.
  - `src/components/page-tools/PageMenu.tsx`: one width radio group.
- **Acceptance (tests):**
  - Resolution order is page > person > workspace > built-in.
  - A strict schema rejects unknown keys.
  - The lenient read clamps values.
  - Old `fullWidth: true` reads as `width: "full"`.
- **Acceptance (browser):**
  - Set the workspace default density to comfortable: a person with no override sees comfortable.
  - A person override to compact wins.
  - A page set to Wide renders at 960 px.
- **Effort:** M.

**2C Command palette, shortcuts, shortcut sheet**
- **Goal:** §4.7 navigation and keyboard. Title search only; full-text search stays in 7.7.
- **Keys:** SN-3 (quick search part), beyond PRD.
- **Owns:**
  - `src/components/shell/CommandPalette.tsx`, `src/components/shell/ShortcutSheet.tsx`
  - `src/lib/shortcuts.ts`, `src/lib/shortcuts.test.ts`
  - `src/server/search.ts` (title `ILIKE`, access-filtered with the sidebar's visible set, limit 20)
- **Shared:** `src/components/shell/Shell.tsx`. Mount both components: two lines.
- **Acceptance (tests):**
  - The shortcut map has no duplicates, per platform.
  - Search never returns a page the user can't open (restricted salary table vs a non-owner, through View as).
- **Acceptance (browser):**
  - `Cmd+K`, type "sal", Enter opens Team Salaries.
  - `>dens` runs the density command.
  - `?` shows the sheet.
  - `Cmd+[` goes back.
- **Effort:** M.

### Phase 3: views, relations, grid (after Phase 1)

**3A Board, list, gallery, row peek**
- **Goal:** three view types with card options. Rows open in side peek, centre or full page, set per view.
- **Keys:** PBS-7.2.3, PBS-7.2.16 (gallery), PBS-7.2.1 (`row_open_mode`).
- **Owns:**
  - `src/components/database/views/{BoardView,ListView,GalleryView}.tsx`
  - `src/components/database/RowPeek.tsx` (renders the row page's properties and editor in a sheet or dialog)
  - `src/components/database/views/cards.tsx`
- **Shared:** `DatabaseView.tsx` `VIEW_COMPONENTS` (add three entries).
- **Acceptance (tests):** board drag between groups writes the group property (`views.test.ts` additions in a new file `board.test.ts`).
- **Acceptance (browser):**
  - The salary "Status" board drags a card from Draft to Approved, and the status cell changes in the table view.
  - Gallery size L shows the cover.
  - Side peek opens with Space and closes with Esc.
- **Effort:** M.

**3B Calendar, timeline, chart view**
- **Goal:** calendar (month/week, drag to reschedule); timeline (zoom, show table, dependency arrows read from the 3C relation when present); chart view (bar, horizontal bar, line, donut, number) using extracted renderers.
- **Keys:** PBS-7.2.3, PBS-7.2.16, TB-14.
- **Owns:**
  - `src/components/database/views/{CalendarView,TimelineView,ChartView}.tsx`
  - `src/components/charts/{Bars,Line,Donut,Number}.tsx` (extracted from `ComponentBlock.tsx`)
- **Shared:**
  - `ComponentBlock.tsx`: replace the inline chart functions with imports. No behaviour change.
  - `DatabaseView.tsx` `VIEW_COMPONENTS` (three entries).
- **Acceptance (tests):**
  - Calendar week bucketing with a Monday start.
  - Chart aggregation reuses `applyView` group calculations (test in `charts.test.ts`).
- **Acceptance (browser):**
  - The salary "Net pay trend" shows one bar per month, matching the "By month" group sums.
  - Dragging a task on the calendar changes its Due date.
  - The existing chart component looks unchanged.
- **Effort:** L.

**3C Relations, rollups, sub-items, dependencies, Payroll months**
- **Goal:** §3.6; rollups with every calculation function and a filter; the formula `prop("Rel")` returns pages with `.prop()`.
- **Keys:** PBS-7.2.5, PBS-7.2.6, PBS-7.2.17.
- **Owns:**
  - `schema.ts` (Phase 3C section)
  - `src/server/relations.ts`, `src/server/relation-actions.ts`
  - `src/server/table-engine.ts` (cross-table recompute)
  - `src/components/database/RelationCell.tsx`
  - `src/lib/templates/salary.ts` (Payroll months)
  - `src/lib/props/relation.test.ts`
- **Shared:**
  - `src/lib/props/registry.ts` and `cell-registry.tsx`: add entries for relation and rollup.
  - `src/lib/formula/eval.ts`: wire `ctx.related`, as one function.
- **Acceptance (tests):**
  - Two-way links on both sides.
  - Removing a link updates rollups on both tables.
  - A cycle across tables is refused.
  - Rollup with the filter "this month".
  - Fan-out to 500 rows takes 500 ms or less.
- **Acceptance (browser):**
  - The salary template gets a Payroll months table.
  - Changing one person's Basic changes Dec 2026 Total net on Payroll months after the edit, with no reload.
  - Sub-items show nested in Tasks with a toggle.
- **Effort:** L.

**3D Grid interaction, row templates, view polish, database lock**
- **Goal:**
  - §4.7 table keyboard, range selection, TSV copy and paste, fill down, bulk edit of a selection;
  - column resize, wrap, grid lines, conditional colour rules;
  - row templates (TB-9) with `me` and `today` tokens and a default per view;
  - database lock;
  - the Popover date picker.
- **Keys:** PBS-7.2.9, PBS-7.2.8, beyond PRD.
- **Owns:**
  - `src/components/database/views/TableView.tsx` (from 1C, handed over at the end of Phase 1)
  - `src/lib/grid-clipboard.ts`, `src/lib/grid-clipboard.test.ts`
  - `src/server/template-actions.ts`, `src/components/database/RowTemplates.tsx`
  - `src/components/ui/DatePicker.tsx`
  - `schema.ts` (Phase 3D section)
- **Shared:** `cells.tsx`. Swap the date input for `DatePicker`: one component.
- **Acceptance (tests):**
  - TSV parse of quoted cells and Excel line endings.
  - Paste coerces through `clean` and reports rejected cells.
  - Template tokens resolve in Asia/Kolkata.
- **Acceptance (browser):**
  - Copy 7 Basic amounts from a spreadsheet and paste into the salary "Basic" column: 7 rows fill and Net updates.
  - `Cmd+D` fills down.
  - Locking the table hides "Add property".
  - New ▸ "Monthly salary" template prefills PT state and Status.
- **Effort:** L.

### Phase 4: editor completeness (after Phase 1)

**4A Blocks**
- **Goal:** heading 4 and toggle headings in "/"; code languages with highlighting (D7); equation block and inline (KaTeX); breadcrumb block; link-to-page block; columns 2–5 with drag-resize; markdown shortcuts `$$` and `[[`.
- **Keys:** PBS-7.1.4, PBS-7.1.5.
- **Owns:**
  - `src/components/editor/blocks/{equation,breadcrumb,linkToPage}.tsx` (new folder)
  - `src/components/editor/columns.tsx` (moved out of `blocks.tsx`)
  - `package.json` (`katex`, `@blocknote/code-block`)
- **Shared:** `src/components/editor/blocks.tsx` and `menus.tsx`. Register specs and slash items, append-only.
- **Acceptance (tests):**
  - Markdown export of an equation gives `$$…$$` (`src/lib/md-tree.test.ts` addition).
  - Columns at 5 respect the limit.
- **Acceptance (browser):**
  - `/equation` renders E=mc², and inline `$x^2$` renders.
  - `/code` picks TypeScript with highlighting.
  - Resizing a column persists after reload.
  - A breadcrumb shows the path.
- **Effort:** M.

**4B Synced blocks, buttons, table blocks in pages**
- **Goal:**
  - Synced block: a hidden `kind='synced'` page edited by a nested BlockNote on its own provider. Edits show everywhere; "Unsync" copies the content.
  - Button block and button property: insert blocks, add a row to a table with presets, edit rows in the current table, open page or URL, show a confirmation.
  - "/table" makes an inline table (`createDatabase` with the host as parent, hidden from the sidebar).
  - "/linked view" places a `database_views` row with `host_page_id` and `host_block_id`. The existing "table" component migrates to it, keeping old configs readable.
- **Keys:** PBS-7.2.1, PBS-7.2.10, TB-14, beyond PRD.
- **Owns:**
  - `src/components/editor/blocks/{synced,button,tableBlock}.tsx`
  - `src/server/synced-actions.ts`, `src/server/button-actions.ts`
  - `schema.ts` (Phase 4B note)
- **Shared:**
  - `blocks.tsx` and `menus.tsx`: append.
  - `ComponentBlock.tsx`: "table" kind renders `TableView` with a view id.
  - `src/server/pages.ts` sidebar query: exclude `kind='synced'`. One condition.
- **Acceptance (tests):**
  - A synced page is excluded from tree and sidebar queries.
  - Button actions are validated with zod.
  - A linked view's filters don't change the source view.
- **Acceptance (browser):**
  - Edit a synced block on page A and it changes on page B live.
  - A button "Add salary row" adds a row with Month set to this month.
  - A linked salary view on a dashboard page shows the group sums, and a non-owner sees "No access" (View as).
- **Effort:** L.

**4C Reminders, link mentions, verification**
- **Goal:**
  - `@remind` and date reminders on date properties, delivered to the Inbox (and email if set up) by a 60-second interval in the collab process.
  - Pasting a URL offers "Mention" (inline chip with favicon and title from `unfurl.ts`).
  - Page verification (verified by, until, expired badge) in PageMenu.
- **Keys:** PBS-7.1.7, beyond PRD.
- **Owns:**
  - `server/reminders.ts` (new; started from `server/collab.ts` with one line)
  - `src/lib/reminders.ts`, `src/lib/reminders.test.ts`
  - `src/components/editor/blocks/linkMention.tsx`
  - `src/components/page-tools/Verify.tsx`
  - `schema.ts` (Phase 4C section)
- **Shared:**
  - `src/lib/mentions.ts`: reminder kind.
  - `PastePrompt.tsx`: one option.
  - `PageMenu.tsx`: one item.
- **Acceptance (tests):**
  - Due-reminder selection is idempotent (sent once).
  - Time-zone math.
- **Acceptance (browser):**
  - `@remind` in 1 minute produces an Inbox item within 2 minutes.
  - A verified page shows the badge, and it expires in the past.
- **Effort:** M.

### Phase 5: page tools and finish (after Phase 2)

**5A Offline and history**
- **Goal:**
  - `y-indexeddb` keeps edits across reload while offline, and the status text stops promising more than that.
  - History diff (side by side, added and removed blocks marked) and a retention setting (`workspace.historyDays`) applied by the collab pruning.
- **Keys:** PBS-7.1.13, PBS-7.1.10.
- **Owns:**
  - `src/components/page-tools/HistoryPanel.tsx`
  - `src/lib/history-diff.ts`, `src/lib/history-diff.test.ts`
- **Shared:**
  - `src/components/page/Editor.tsx`: add the IndexedDB provider in `useProvider`, one block.
  - `server/collab.ts`: the pruning reads the setting.
- **Acceptance (tests):** block diff on the add, remove and change cases.
- **Acceptance (browser):**
  - Go offline in DevTools, type, reload, come back online: the text is kept and syncs.
  - The diff of two versions highlights a changed paragraph.
- **Effort:** M.

**5B Export, import, analytics**
- **Goal:** HTML export (page or subtree zip with assets); Notion export zip import in the app (reusing `src/lib/notion-import.ts`); page analytics (views, viewers, editors over 7, 30 or 90 days) in the page ⋯ menu.
- **Keys:** PBS-7.1.12, beyond PRD.
- **Owns:**
  - `src/server/page-tools.ts` (export/import functions)
  - `src/server/analytics.ts`, `src/components/page-tools/Analytics.tsx`
  - `schema.ts` (Phase 5B section)
- **Shared:**
  - `PageMenu.tsx`: two items.
  - `src/server/page-data.ts`: record a view, one upsert.
- **Acceptance (tests):**
  - The HTML export escapes content.
  - The zip holds images.
  - The view upsert de-dupes per day.
- **Acceptance (browser):**
  - Export a page with an image as HTML and open it offline: the image shows.
  - Import a Notion zip: the pages appear.
  - Analytics shows 1 view after opening the page.
- **Effort:** M.

**5C Polish and consistency pass**
- **Goal:** apply §4 everywhere:
  - menus at `--row-menu`;
  - shortcut hints in menus;
  - empty states;
  - hover rules from `ui.hoverFill`;
  - header and footer typography in tables;
  - focus rings in the accent;
  - the `/s/[token]` public page in the new tokens;
  - a sweep of one-off sizes.
  - Ends with DESIGN.md brought up to date.
- **Keys:** PBS-7.1.19 (feasibility follow-up), beyond PRD.
- **Owns:** no single file. Runs **alone**, after every other package has merged.
- **Acceptance (tests):** `grep -rn "text-\[" src` returns nothing new.
- **Acceptance (browser):** at three densities × three themes, screenshot /, a page, the salary table, Settings and the command palette. No clipped text and no overlaps at 375, 768 and 1280 px.
- **Effort:** M.

### Later and blocked

**Later**, outside this plan:
- PBS-7.2.11 forms (public);
- PBS-7.2.12 import and XLSX;
- PBS-7.2.13 impact warnings. Until then, delete and retype show a simple "used by" list from the dependency graph in 1D. That part is cheap and included.
- PBS-7.2.14 dashboard sidebar kind;
- PBS-7.2.15 cross-screen SSE;
- PBS-7.2.18 recurring rows (needs a scheduler);
- PBS-7.2.19 workload;
- PBS-7.2.20 duplicate merge;
- 7.3 to 7.9;
- teamspace open/closed enforcement, guests, groups, "can edit content", row-level rules (7.6);
- full-text search (7.7);
- automations, Slack and webhooks (7.9);
- map view, feed, tabs block, suggested edits, Sites.

**Blocked:**
- 7.5 Google and 7.6 client sign-in;
- SSO/SCIM;
- AI features.

---

## 6. What not to copy (and what to do instead)

| Notion feature | Why not now | Proposal |
|---|---|---|
| Notion AI (Agent, AI autofill, meeting notes / Notetaker, enterprise search, custom agents) | Needs a model provider, a data policy and costs. Salary data must never reach a model | **Decision needed:** a provider (Anthropic API with a workspace key is the simplest) or local models, in line with PRD decision #11's preference for open source. Build later behind `src/server/ai.ts`, off by default, never reading restricted pages. First feature: AI autofill property (summary, extract, translate), then summarise page, then Q&A once 7.7 search exists. Meeting notes belong to 7.3 (Whisper per the PRD) |
| SAML SSO, SCIM, domain management, advanced audit log | No sign-in yet; 7.0 is cancelled | **Blocked.** Keep writing `audit_log` rows for share, export and delete now, so history exists when the admin UI arrives (7.6, 7.8) |
| Notion Mail | A mail client is a product of its own | Map to 7.5 (GW-15, Later in the PRD): Gmail threads linked to pages. Don't build a client |
| Notion Calendar | Needs Google | 7.4 and 7.5. The Phase 3 table calendar view covers database dates |
| Sites and custom domains | Hosting, SEO and domain work, beyond the PRD | Keep `/s/<token>` read-only links (built, no-index). Sites later |
| Forms with conditional logic, public forms | Public forms need the 7.6 public-access rules | The form component stays for members. Public forms come with PBS-7.2.11 |
| Database automations with Slack, webhooks or Gmail | Beyond the PRD; external connectors are 7.9 | Phase 4 buttons cover in-app actions. Automations are designed with 7.9 alerts so there is one rule engine |
| Property (column) access, row-level access rules | AC-25 was cancelled with 7.0; row rules belong to 7.6 | Restricted tables (D8) now. Revisit with 7.6 |
| Map view and Place property | Needs a map tiles provider and its usage policy | Later: MapLibre (BSD) with a chosen tile host |
| Credits and plan gating | PBS is one firm's suite, not tiered SaaS | Ship every feature to every user; no 1-chart limit and no 7-day history |
| BlockNote `xl-*` (multi-column, PDF, DOCX exporters, AI) | GPL-3.0 | Never. Own columns (built), print to PDF (built), HTML and Markdown export |
