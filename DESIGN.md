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
- **Video previews** (14 Dec 2026): thumbnails and posters of embedded or uploaded videos are user content too. On top of them only, the play button (a round 64 px button), the title and duration badge and the player tools sit on translucent black scrims so they stay legible on any picture (`.pbs-video-*` in globals.css).
- **One shadow, for dragging only** (14 Dec 2026). The copy that follows the pointer during a drag lifts with `--shadow-drag` (Reckon's `--shadow-pop`, in globals.css). Nothing else may use it; overlays, menus and dialogs keep the hairline and no shadow. Drag and drop is @dnd-kit, as in Reckon (`src/components/dnd/DndProvider.tsx`).
- **Fills for selection and drop states only** (14 Dec 2026, "the UI of drag, drop and selection must be the same as on a MacBook"). Selected rows get a 6 px rounded fill inset 4 px (`select-row`: ink at 14 % while the list has focus, 8 % when it doesn't; a run of selected rows joins into one block). Drop targets get a rounded 2 px ink outline over a faint fill (`drop-target`). The rubber band is a translucent rectangle with a 1 px border, the insertion point a 2 px ink line with a small circle, the count badge on a dragged stack an ink circle. All monochrome; nothing else may fill.
- **Skeleton loaders** (14 Dec 2026, "Skeleton loader must be there"). The one other fill: placeholder bars in ink at 7 % with a 1.6 s linear shimmer (transform only), each shown after 150 ms so fast loads never flash. Shapes copy the real layout. Reduced motion or `ui.motion` off: no shimmer. `src/components/ui/Skeleton.tsx`, "Skeleton" in globals.css, and a `loading.tsx` per route.
- **Configurable appearance, opt-in** (D5 in `docs/workspace-plan.md`, 14 Dec 2026). Reckon's look stays the default for everyone. A person or workspace may opt into another theme (graphite, paper), density, divider strength, line width, contrast, accent colour, hover fill, icon stroke and size, and motion level. Paper is the one light theme, against Reckon's black-only rule; the accent is the one colour outside data. See "Configurable appearance" below.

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
- **Menus, popovers, tooltips:** scale from 0.96 on the popover spring, from the Radix transform origin (the trigger's side), with a 150 ms fade. There is no rise. They close in 120 ms: a fade and a shrink back to 0.96 toward the trigger (`pop-in`, on Radix `data-state="closed"`). BlockNote's own menus keep their floating-ui fade, which also plays on close.
- **Dialogs and sheets:** the backdrop fades in to `canvas / 75 %` with a 4 px blur, and the panel scales from 0.96. Sheets slide 24 px in from their edge (the right from 640 px, the bottom on phones) on the layout spring. On close everything plays back in 120 ms and ignores the pointer. A close from Escape, the backdrop, × or `DialogClose` reaches the caller after the exit, so dialogs mounted only while open still animate out. Use `DialogClose` for Cancel buttons. The comments panel slides in and out the same way (motion's AnimatePresence).
- **Hover and highlight:** colour, border, opacity and outline ease over 140 ms (`cubic-bezier(0.2, 0, 0, 1)`), from one base rule plus Tailwind's default transition settings. Press is `press` (scale 0.97).
- **Sidebar tree:** children open and close with a height and opacity animation on the list spring. They are clipped only while they move. The first paint and mid-drag openings are instant.
- **Toasts:** rise 64 px on the toast spring and fade out over 150 ms (`toast-in`).
- **Progress bars:** the fill slides in with `transform` on the dial spring (no width animation).
- Use transform and opacity only, except for the tree's height animation, which was asked for. `prefers-reduced-motion` turns every movement into a short fade.

Menu and list items that are highlighted (Radix menus, listboxes) get the same 1 px `--line-strong` box as BlockNote's menus. Focus outlines inside tables are ink-3 (3:1 or more), not `--line-strong`.

## Configurable appearance

Settings ▸ Appearance (`ui.*` keys in `src/lib/appearance.ts`, workspace default < person) lands as data attributes on `<html>` (`src/app/layout.tsx`, `toDataAttrs`) plus `--icon-stroke`. Changing one never re-renders React. Every token's default equals today's value, and the rules that reach into components only apply under a non-default value, so the defaults are unchanged pixel for pixel. Options never add shadows or surface fills (the drag shadow stays the only shadow). The CSS is "Configurable appearance" at the end of `globals.css`.

| Key | Values (default first) | What it changes |
|---|---|---|
| `ui.theme` | `black` · `graphite` (canvas oklch 0.17, lines +0.04) · `paper` (canvas 0.99, ink 0.2, lighter lines, darker health and danger inks) | `data-theme`; the colour tokens |
| `ui.density` | `default` · `compact` · `comfortable` | `data-density`; the row tokens below |
| `ui.dividers` | `hairline` · `faint` · `strong` · `none` | `--row-line`, the line between table rows. Under none, header lines fall back to `--line-faint` |
| `ui.hairline` | `default` · `fine` | `--hairline`: 0.5 px on 2x screens for the `border` utilities and editor tables |
| `ui.contrast` | `normal` · `high` | ink-2, ink-3 and lines one step further from the canvas |
| `ui.accent` | `mono` · `blue` · `teal` · `green` · `amber` · `pink` · `purple` | `--accent-mark`: focus ring, text selection, checkbox and radio tick, link underlines in content, insertion line. Never a surface fill |
| `ui.hoverFill` | `off` · `on` | ink at 4 % under the hovered table row or menu item. Off keeps the no-fill rule |
| `ui.iconStroke` / `ui.iconSize` | `1.6` · `1.4` · `2` / `default` · `small` (0.875×) · `large` (1.125×) | `--icon-stroke` and `--icon-scale` on every icon from `icons.tsx`; still one hand-drawn set |
| `ui.motion` | `full` · `reduced` · `off` | `data-motion`. Reduced: fades only, like `prefers-reduced-motion` (CSS distances go to zero; `useMotionTokens` in `src/lib/motion.ts` reads the attribute). Off: every animation and transition ends at once |

Density tokens (px; `--row-table` is the row's pitch, its hairline included; today's `h-9` row with its border measures 37):

| Token | compact | default | comfortable |
|---|---|---|---|
| `--row-sidebar` | 26 | 28 | 32 |
| `--row-menu` | 28 | 32 | 36 |
| `--row-table` | 32 | 36 | 44 |
| `--row-list` | 36 | 44 | 52 |
| `--cell-x` / `--cell-y` | 8 / 4 | 12 / 8 | 14 / 10 |
| `--block-rhythm` (editor paragraph and list gaps) | 0.75 | 1 | 1.25 |
| `--page-top` (from 768 px) | 24 | 40 | 56 |

New components use the tokens directly (`h-(--row-table)`, `border-(--row-line)`, `outline-(--accent-mark)`) instead of fixed sizes and `--line`, so they follow the options without a rule in `globals.css`. A table view's `rowHeight` and `lines` override density and dividers for that view.

## Module 7.1 & 7.2 consistency (5C)

- **Menus and toolbars:** action menus (`AddMenu`, `DragHandleMenu`, toolbar popovers) follow `--row-menu`, focus outlines use `--accent-mark`, and shortcut hints align to the right using `Kbd`.
- **Table headers, groups & footers:** headers sit at 13 / 20 in `ink-3`, borders use `--row-line`, and footer/group calculations align numerically (`num`) under each column.
- **Public shares and forms:** `/s/[token]` and `/f/[token]` use the page-title/page-icon and table row tokens (`text-page-title`, `text-page-icon`, `h-(--row-table)`, `border-(--row-line)`) with zero bespoke pixel sizes (`text-[...]`).
- **Views and page blocks:** Board, List, Gallery, Calendar, Timeline, Chart, Number, Workload, Synced blocks, Button blocks/properties, Inline tables, Linked views, and Dashboards share the same hairline borders (`--line`, `--border-hairline`), surface elevation tokens (`bg-canvas`, `bg-surface`, `bg-elevated`), and 140 ms transition curve.


