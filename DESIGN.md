# PBS design

## Decision, 15 Dec 2026

The owner (Aman, 15 Dec 2026): *"improve the UI to next level, modern, the best UI for such kinds of apps — fonts, colors, UI, UX, configurability and everything must be enhanced. Right now it looks like a baby developed it."*

This **replaces** the 14 Dec rule that PBS looks like Reckon (one black theme, monochrome ink, no fills, no shadows, Switzer). The target is the polish of Notion, Linear, Height, Attio and Craft: calm, dense but airy, precise. Reckon's motion springs and the navigation model (sidebar apps, page tree, breadcrumbs, phone drawer and bottom bar) stay. Everything visual is defined below and lives in **one place**: the token block at the top of `src/app/globals.css` and the `@theme inline` block under it. Change a token there, never a one-off value in a component.

## Type

- **Inter** (SIL OFL 1.1), variable weight with the optical-size axis, self-hosted by `next/font/google` in `src/app/fonts.ts` (`--font-inter` → `--font-sans`). Large titles get Inter Display's shapes automatically (`font-optical-sizing: auto`). Features: `cv05` (tailed l) and `cv08` (serifed I) so Il1 never look alike.
- Switzer stays bundled as a choice in Settings ▸ Appearance ▸ Font family (its licence keeps this repo private). System, serif and mono stacks are also offered.
- Numbers: `num` (tabular, lining) on every column of figures, totals, dates, counts and kbd.
- Weights: 400 body, 500 labels, buttons and chips, 600 headings and view titles, 700 page titles.

One scale, defined once in `@theme` (`--text-*`). Values are px at the default 14 px font size; every size is a multiple of a Settings variable (`--fs-r` for the region, `--fs-headings` for titles), so Settings ▸ Font size scales everything.

| Token | Size / line height | Tracking | Use |
|---|---|---|---|
| `text-xs` | 12 / 16 | +0.002em | Column headers, badges, captions, tooltips, section labels |
| `text-sm` | 13 / 20 | −0.003em | Secondary text, meta, breadcrumbs, buttons, menu items |
| `text-base` | 14 / 20 | −0.006em | UI body: sidebar rows, table cells, inputs |
| `text-md` | 15 / 24 | −0.009em | Row titles, section headings (600), phone body |
| `text-lg` | 16 / 24 | −0.011em | Dialog titles, emphasis |
| `text-xl` | 20 / 28 | −0.017em | |
| `text-2xl` | 24 / 32 | −0.019em | |
| `text-3xl` | 30 / 36 | −0.021em | |
| `text-title` | 24 / 32 | −0.021em | View titles (Workspace, Inbox, People, Settings, a teamspace), weight 600 |
| `text-page-title` | 40 / 48 (32 / 40 under 640 px) | −0.026em | Page and table titles, weight 700 |
| `text-stat` | 32 / 40 | −0.028em | The one headline number of a view (number view, dashboard KPI) |

Headings are type only: no dots, icons, emoji or accent bars in front of them, no eyebrow labels above them, no explainer subtitle under every heading. A view has one `text-title` h1; sections use `text-md font-semibold`; labels inside a section `text-xs font-medium text-ink-3`.

## Colour

All OKLCH, neutral greys with a faint cool cast (hue 265). Every colour exists in light and dark.

| Group | Tokens (Tailwind name) | Notes |
|---|---|---|
| Surfaces | `sidebar` < `canvas` < `surface` < `surface-raised` < `overlay` | Light: sidebar 0.977, canvas white, overlay white with shadow. Dark: sidebar 0.18, canvas 0.20, raised 0.235, overlay 0.25 |
| Ink | `ink` · `ink-2` · `ink-3` · `ink-4` | Text 16:1, 8:1, ≥ 4.5:1. `ink-4` is for icons, placeholders and disabled only |
| Lines | `line-faint` · `line` · `line-strong` · `line-input` | Hairlines between rows; `line-strong` for control outlines |
| States | `hover` · `active` · `field` · `scrim` | Hover and pressed fills (ink at ~5 % / ~9 %), an input's fill, the dialog backdrop |
| Accent | `accent` · `accent-hover` · `accent-ink` · `accent-soft` · `--accent-mark` | ONE brand accent (blue, hue 262). Primary buttons, focus ring, selection, checkboxes, links, progress, the insertion line, active view tab underline. `accent-soft` (12 %) for selected rows and the active nav item |
| Semantic | `success` · `warning` · `danger` · `info`, each with `-ink` (text ≥ 4.5:1) and `-soft` (tinted background) | Always paired with a word or icon. Reckon's `on-track` / `at-risk` / `off-track` / `stale` names map onto them |
| Tags | `--tag-{c}` (dot, bar, chart), `--tag-{c}-bg` and `--tag-{c}-ink` (chip) for gray, blue, pink, olive, teal, green, amber, red, purple, orange | Chip text ≥ 4.5:1 on its fill in both themes. `COLOR_VAR`, `TAG_BG`, `TAG_INK` in `src/lib/props/registry.ts`; `OptionChip` in `cells.tsx` is the one chip |
| Charts | `series-1…4`, `series-other` | The tag dots, fixed order |

Themes are `data-theme` on `<html>`: `system` (default; follows `prefers-color-scheme` in CSS alone, so no flash), `light`, `dark`, `black` (the dark theme on a true-black canvas, the pre-15 Dec look). Accents are `data-accent`: blue (default), indigo, purple ("Violet"), pink ("Rose"), teal, green, amber, mono ("Graphite"). The `dark:` Tailwind variant matches the dark themes and system-in-dark.

## Surfaces and depth

| Level | Fill | Shadow | Radius | Use |
|---|---|---|---|---|
| Sidebar | `sidebar` | none, a `line` rule on its right | — | App shell sidebar, phone drawer (drawer adds `shadow-lg`) |
| Page | `canvas` | none | — | Content sits directly on it, grouped by spacing and hairlines |
| Raised | `surface-raised` + `line` | `shadow-xs` | `md` 8 px | A card the user acts on as a whole (gallery card, board card, dashboard widget, secondary button) |
| Overlay | `overlay` | `shadow-md` (its first layer is the hairline ring) | `md` 8 px | Menus, popovers, selects, the command palette, BlockNote menus. Applied to every Radix popper by one unlayered rule in globals.css |
| Modal | `overlay` | `shadow-lg` | `lg` 12 px | Dialogs and sheets, over `scrim` with a 2 px blur |
| Tooltip | `tooltip` (inverted ink) | `shadow-md` | `sm` 6 px | `text-xs font-medium`, with an inverse `Kbd` |

No nested cards: a card never sits in a card, and whole sections or page bodies are never wrapped in one.

Radius scale: `xs` 4 (chips, kbd), `sm` 6 (buttons, inputs, rows, menu items), `md` 8 (cards, menus, popovers), `lg` 12 (dialogs, sheets), `full` (avatars, toggles, dots).

## Components

- **Buttons** (`src/components/ui/Button.tsx`): heights 28 / 32 / 40 (`sm`/`md`/`lg`), radius 6, `font-medium`, press scale 0.97. `primary` accent fill with `accent-ink` text (one per screen); `secondary` raised surface, `line-strong` border, `shadow-xs`; `ghost` text that gains the hover fill; `danger` red fill. Icon buttons are square at the same heights with a tooltip. On touch every control gets an invisible 44 × 44 hit area.
- **Inputs** (`Input.tsx`, `fieldClass`): `field` fill, `line-input` border, radius 6, 32 px (44 on phones). Focus: accent border plus a 3 px `accent-soft` ring. Errors: `danger` border and a `danger-ink` message with an icon.
- **Menus**: overlay level, 4 px padding, items `--row-menu` tall with radius 6 and the `hover` fill when highlighted (pointer or keyboard). Shortcuts right-aligned in `Kbd`. Separators `line`.
- **Rows** (sidebar, lists, tables): `hover` fill on hover; selected rows `accent-soft` (`select-row`); focus ring `--accent-mark`.
- **Tabs** (view tabs, settings): text `ink-3`, active `ink` with a 2 px accent underline.
- **Tags / chips**: `OptionChip` — soft tag fill, tag ink, radius 4, 20 px tall, `font-medium text-sm`.
- **Kbd**: key cap on `surface` with a `line` border and a 1 px bottom edge.
- **Skeletons**: `active`-tone bars with a 1.6 s shimmer, after 150 ms; shapes copy the real layout.
- **Toasts**: inverted tooltip colours or overlay with `shadow-lg`, bottom centre, rise on the toast spring.
- **Empty states**: one short line saying what is missing and one primary action. No illustrations in circles.

## Editor

- Body 16 / 26 (`--fs-editor`, `--lh-editor`), Inter. Column 720 px unless the page is wide (960) or full width.
- Headings H1 30 / 38, H2 24 / 32, H3 20 / 28, weight 600, 32 / 24 / 16 px above and 4 px below. A heading that opens the page sits under the title.
- Menus (slash, formatting toolbar, block menu) are overlay level. Text and background colours use the tag palette. Block selection is `accent-soft`.
- Quotes: a 3 px ink rule. Callouts and code blocks: `surface` with a `line` border, radius 8. Inline code: hover fill, red tag ink.
- Tables 14 / 20 with `--cell-y` × `--cell-x` cells, header 13 / 20 in `ink-3`, hairline rows.

## Spacing and layout

- 4 px grid (Tailwind's unit stays 4 px when the font size changes). Gaps and paddings come from 4, 8, 12, 16, 24, 32, 48.
- Row heights from density tokens (below): sidebar 28, menu 32, table 36, list 44.
- Page padding: 16 px phones, 20 px tablets, 32 px desktop; `--page-top` above the content from 768 px.
- Pages (the editor) centre at 720 px; every other view is left-aligned with its own max width.
- Text columns `min-w-0` and truncate; media and action columns fixed. No horizontal page scroll at any width.

## Motion

Reckon's spring tokens stay (`src/lib/motion.ts`, "Motion" in globals.css):

- **Page enter:** `RouteEnter`, 8 px rise and a 200 ms fade; rows inside 8 px, 30 ms apart, capped at 180 ms.
- **Premium effects** (`src/app/effects.css`): top highlight (`--edge-hi`) on raised surfaces, `lift` (2 px rise + `--shadow-hover`) on cards, `frost` on sticky bars, focus glow and primary glow on `.btn`, `sheen` once on hover for number cards, `toast-timer` bars, `NumberTicker` for changing figures, gliding (layoutId) view-tab and settings-nav indicators. Grain is off unless `html[data-grain]`.
- **Menus, popovers, tooltips:** scale from 0.96 on the popover spring from the trigger side, 150 ms fade; close in 120 ms.
- **Dialogs and sheets:** scrim fades in, panel scales from 0.96; sheets slide 24 px on the layout spring. Use `DialogClose` for Cancel.
- **Hover:** colour, fill, border and shadow ease over 140 ms. Press is `press` (0.97).
- **Sidebar tree:** height and opacity on the list spring.
- Transform and opacity only (except the tree). `prefers-reduced-motion` and Settings ▸ Motion turn movement into short fades or nothing.

## Configurable appearance

Settings ▸ Appearance (`ui.*` keys in `src/lib/appearance.ts`; layers built-in < workspace < person) lands as data attributes on `<html>` (`src/app/layout.tsx`, `toDataAttrs`) plus CSS variables on `:root` (`toCssVars`, server-rendered in `src/app/(app)/layout.tsx`), so the first paint is already right: no flash. Workspace admins set the workspace defaults (theme, accent, density, page width …) under Settings ▸ Workspace; a person's own choice wins.

| Key | Values (default first) | What it changes |
|---|---|---|
| `ui.theme` | `system` · `light` · `dark` · `black` | `data-theme`. Old values map on read: graphite → dark, paper → light |
| `ui.accent` | `blue` · `indigo` · `purple` · `pink` · `teal` · `green` · `amber` · `mono` | `data-accent` → `--accent-h`/`--accent-c` |
| `ui.density` | `default` · `compact` · `comfortable` | `data-density`; the row tokens below |
| `global.fontFamily` / `global.fontSize` | `inter` / 14 (12–20) | `--font-global`, `--fs-global`; sections (sidebar, editor, tables, headings, code, UI) can override |
| `ui.sidebarWidth` | 240 (drag the sidebar edge to resize; the dragged width is kept per device) | `--sidebar-w` |
| `pages.width` | `default` (720) · `wide` (960) · `full` | Page column for pages without their own choice |
| `ui.motion` | `full` · `reduced` · `off` | `data-motion` |
| `ui.contrast` | `normal` · `high` | ink-2, ink-3 and lines one step further from the canvas, per theme |
| `ui.dividers` / `ui.hairline` | `hairline` · `faint` · `strong` · `none` / `default` · `fine` | `--row-line`, `--hairline` |
| `ui.iconStroke` / `ui.iconSize` | `1.6` · `1.4` · `2` / `default` · `small` · `large` | `--icon-stroke`, `--icon-scale` |

Density tokens (px):

| Token | compact | default | comfortable |
|---|---|---|---|
| `--row-sidebar` | 26 | 28 | 32 |
| `--row-menu` | 28 | 32 | 36 |
| `--row-table` | 32 | 36 | 44 |
| `--row-list` | 36 | 44 | 52 |
| `--cell-x` / `--cell-y` | 8 / 4 | 12 / 8 | 14 / 10 |
| `--block-rhythm` | 0.75 | 1 | 1.25 |
| `--page-top` | 24 | 40 | 56 |

A table view's own `rowHeight` and `lines` override density and dividers for that view.

## Navigation

- **Sidebar** (`src/components/shell/Shell.tsx`, `PageTree.tsx`): `sidebar` fill with a `line` rule on its right; resizable by dragging its edge from 1180 px; collapses to a 64 px rail between 768 and 1179 px and to an off-canvas drawer under 768 px.
- **Sidebar grid** (globals.css "Sidebar grid", `--sb-*`): every row is `[chevron gutter 18][icon box 20][8][label][actions]` with `sb-row`, `sb-chev`, `sb-ico`, `sb-label`; rows without a chevron leave the gutter empty, so icons share one left edge and labels one text start. Nesting adds `--sb-step` (16 px) per level; pages under a teamspace row sit one level in. Row height `--row-sidebar` (44 px on phones); rail centres icons. Section labels (`sb-section`) are 12 px uppercase, tracked, at the icon edge, with hover actions at the right edge. Header (mark, workspace name, collapse) and pinned footer (Templates, Trash, Settings, you) sit on the same grid. Surface `--sb-bg`: the sidebar grey with 3 % accent.
- **Current row:** `sb-pill` (`accent-soft`) that glides between rows by layoutId (`SidebarPill`, one per sidebar), accent icon, `ink` 500. Long titles fade out (mask), full title on hover; the tree chevron shows on hover.
- **Collapse (⌘\\):** the grid column snaps and the main panel glides by transform (FLIP, `SidebarCollapse.tsx` `glide`); collapsed, hovering the left edge or the open button peeks the sidebar as a floating panel (radius 12, `shadow-lg`).
- **App switcher** at the top: Workspace, Meetings and Calendar in a bordered card; the active app grows to icon + label, the others are 36 px icons; the raised pill slides by layoutId. Then Search (⌘K), My day and Inbox, then Favorites, Teamspaces with their page trees, My pages, Shared with me and People. Hover actions (add, ⋯) float over the end of the row.
- **Top bar**: breadcrumbs `Workspace / Teamspace / Page` in `text-sm`, search (⌘K) and page actions on the right.
- **Phone**: top bar plus a 56 px bottom bar (My day, Workspace, Meetings, More) above the safe area; sheets come up from the bottom; menu rows 44 px; fields 16 px (no iOS zoom).

## Content exceptions

- Page icons and covers, and video posters (with their translucent black scrims and the 64 px round play button, `.pbs-video-*`) are user content.
- Drag and drop (@dnd-kit, `src/components/dnd/DndProvider.tsx`): the lifted copy uses `--shadow-drag`; drop targets get a 2 px accent outline over an 8 % accent fill; the insertion point is a 2 px accent line with a small circle.
