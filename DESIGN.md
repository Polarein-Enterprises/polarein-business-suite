# PBS design

PBS looks and navigates like Reckon (Aman, 14 Dec 2026). Reckon's `DESIGN.md` is the source of truth, pinned at [Polarein-Enterprises/reckon@74070ca](https://github.com/Polarein-Enterprises/reckon/blob/74070ca/DESIGN.md). Where this file and Reckon's differ, Reckon wins. Write down every PBS-only exception here.

## Reuse, don't redraw

| What | Take from Reckon | Notes |
|---|---|---|
| Font | `apps/web/src/app/fonts.ts` plus `fonts/switzer/*.woff2` and `FFL.txt` | Switzer, one family, weights 400/500/560/600, italic only for forecasts. Copy the WOFF2 files byte for byte: the licence forbids subsetting or conversion. **This repo must stay private** while it holds the files. |
| Tokens | `apps/web/src/app/globals.css` | One black theme (`#000`), monochrome ink, 1 px hairlines, no fills, no shadows, type scale with 14 px base |
| Icons | `apps/web/src/components/ui/icons.tsx` | Hand-drawn on a 20 × 20 grid with a 1.6 stroke. New PBS icons (pages, tables, meetings, Drive and so on) are drawn the same way and added to the same file. No icon library. |
| Navigation shell | `apps/web/src/components/app/nav.tsx` and the `(app)` layout | Desktop sidebar 240 px with no fill or border; icon rail 64 px from 768 to 1179 px; phone bottom bar with 4 targets of 44 px. Floating search pill top right (Ctrl K). Active item: ink colour and weight 600, no pill or fill. Settings sits at the bottom of the sidebar. |
| Primitives | `apps/web/src/components/ui/*` | Buttons as outlines or text, overlays with a hairline and no shadow, 2 px underline on the active tab |

## PBS navigation, in Reckon's shell

- **Sidebar top:** Workspace, Meetings and Calendar side by side in one row, icon over label, Notion-style. These are the three main views from the PBS review meeting on 14 Dec. The active app is ink and weight 600, with no underline. My day and Inbox follow as normal rows. In the rail the three apps stack as icons.
- **Sidebar edge:** unlike Reckon, the sidebar ends in a 1 px `--line` vertical rule on its right side (asked for on 14 Dec).
- **Sidebar below:** teamspaces and their nested pages, then My pages and Favorites (WS-2). The sidebar collapses to the rail.
- **Top of each view:** breadcrumbs (the "module path"), Reckon style: `Workspace / Teamspace / Page`.
- **Phone bottom bar:** My day, Workspace, Meetings, More.

## PBS-only exceptions

- Page icons and cover images (WS-15) are user content inside a page, not app chrome. They are the only pictures allowed. Reckon's "no imagery" rule still applies to everything else.
- **One shadow, for dragging only** (14 Dec 2026). The copy that follows the pointer during a drag lifts with `--shadow-drag` (Reckon's `--shadow-pop`, in globals.css). Nothing else may use it; overlays, menus and dialogs keep the hairline and no shadow. Drag and drop is @dnd-kit, as in Reckon (`src/components/dnd/DndProvider.tsx`).
- **Fills for selection and drop states only** (14 Dec 2026, "the UI of drag, drop and selection must be the same as on a MacBook"). Selected rows get a 6 px rounded fill inset 4 px (`select-row`: ink at 14 % while the list has focus, 8 % when it doesn't; a run of selected rows joins into one block). Drop targets get a rounded 2 px ink outline over a faint fill (`drop-target`). The rubber band is a translucent rectangle with a 1 px border, the insertion point a 2 px ink line with a small circle, the count badge on a dragged stack an ink circle. All monochrome; nothing else may fill.

## Type scale

One scale, defined once in `src/app/globals.css` (`@theme`, `--text-*`). Values are px at the default 14 px font size. Every size is a multiple of a Settings variable (`src/lib/appearance.ts`), so Settings ▸ Appearance still scales everything:

- UI sizes use `--fs-r`, the base size of the region the text sits in. The sidebar, tables, menus and dialogs set their own; everywhere else it is `--fs-global`.
- View and page titles use `--fs-headings`.

| Token | Size / line height | Tracking | Use |
|---|---|---|---|
| `text-xs` | 12 / 16 | +0.01em | Column headers, badges, captions |
| `text-sm` | 13 / 20 | +0.004em | Secondary text, meta lines, sub-labels, breadcrumbs |
| `text-base` | 14 / 20 | 0 | UI body: sidebar rows, menus, table cells, buttons |
| `text-md` | 15 / 24 | -0.003em | Row titles, section headings (weight 600), phone body |
| `text-lg` | 16 / 24 | -0.006em | Emphasis in UI |
| `text-xl` | 20 / 28 | -0.012em | |
| `text-2xl` | 24 / 32 | -0.016em | |
| `text-3xl` | 30 / 38 | -0.02em | |
| `text-title` | 24 / 32 | -0.016em | View titles (Workspace, Inbox, People, Settings, a teamspace), weight 600 |
| `text-page-title` | 40 / 48 (32 / 40 under 640 px) | -0.022em | Page and table titles above the content, weight 600 |
| `text-page-icon` | 48, line height 1 | | A page's emoji |

Headings: a view has one `text-title` h1. Its sections use `text-md font-semibold text-ink`, with a count in `text-sm text-ink-3`. Labels inside a section use `text-sm text-ink-3`. No one-off `text-[…]`, `leading-[…]` or `tracking-[…]` values.

## Editor

- Body 16 / 26 (`--fs-editor`, default 16/14 of `--fs-global`; `--lh-editor`, default 1.625). The column is 720 px unless the page is full width. At 16 px Switzer that is about 85 to 95 characters a line, the same measure as Notion's 708 px.
- Block rhythm scales with the body size (`--editor-fs`): paragraphs 4 px top and bottom (8 px apart), list items 2 px (4 px apart).
- Headings: H1 30 / 38, H2 24 / 32, H3 20 / 28, weight 600. They have 32, 24 and 16 px above and 4 px below, so each heading sits with the text it introduces. A heading that opens the page has no extra space above it.
- Tables 14 / 20 with 8 × 12 px cells. The header is 13 / 20 in ink-3. Code is 0.875 em.

## Spacing

- 4 px grid; Tailwind's spacing unit is 4 px and stays in px when the font size changes.
- Row heights: sidebar rows 28 px (the rail's icon links 36 px), menu items 32 px, table rows 36 px, list rows 44 px or more (two-line rows grow).
- Page padding: 16 px on phones, 20 px on tablets, 32 px on desktops; 40 px above the content from 768 px.
- Every view except a page is left-aligned to the content edge, with its own max width. Pages (the editor) are centred at 720 px.
- Sidebar hover actions float over the end of the row on the canvas colour. They don't reserve width, so titles use the full row.

## Motion

Reckon's spring tokens stay as they are (`src/lib/motion.ts`, "Motion (from Reckon)" in globals.css). On top of them:

- **Page enter:** `RouteEnter` plays `enter` with a 4 px rise and a 200 ms fade. Rows inside play their own 8 px `enter`, 30 ms apart, capped at 180 ms. The editor fades in over 200 ms when its content arrives after the sync, so it doesn't pop.
- **Menus, popovers, tooltips:** scale from 0.96 on the popover spring, from the Radix transform origin (the trigger's side), with a 150 ms fade. There is no rise. BlockNote's own menus keep their floating-ui fade.
- **Dialogs:** the backdrop fades in to `canvas / 75 %` with a 4 px blur, and the panel scales from 0.96.
- **Hover and highlight:** colour, border, opacity and outline ease over 140 ms (`cubic-bezier(0.2, 0, 0, 1)`), from one base rule plus Tailwind's default transition settings. Press is `press` (scale 0.97).
- **Sidebar tree:** children open and close with a height and opacity animation on the list spring. They are clipped only while they move. The first paint and mid-drag openings are instant.
- **Toasts:** rise 64 px on the toast spring and fade out over 150 ms (`toast-in`).
- **Progress bars:** the fill slides in with `transform` on the dial spring (no width animation).
- Use transform and opacity only, except for the tree's height animation, which was asked for. `prefers-reduced-motion` turns every movement into a short fade.

Menu and list items that are highlighted (Radix menus, listboxes) get the same 1 px `--line-strong` box as BlockNote's menus. Focus outlines inside tables are ink-3 (3:1 or more), not `--line-strong`.
