# PBS design

The public marketing page (`/product`) has a look of its own, described in `docs/site/PLAN.md`. Nothing below applies to it, and nothing of it applies to the app.

## Decision, 16 Dec 2026: an Apple-like look

The owner (Aman, 16 Dec 2026): *"font, UI, bg effects — none of them look professional."* He chose an **Apple-like** look for all of PBS. This **replaces** the Inter look below: the system font (San Francisco on Apple devices), a 13 / 15 / 17 / 20 / 28 / 34 px scale, `#f5f5f7` and `#1d1d1f` in light, true-dark `#000` / `#1c1c1e` / `#2c2c2e` in dark, one system-blue accent, flat surfaces with no gradients, glows, grain or lift effects, translucent sidebar and top bar, radii of 8 (controls) and 12–14 (cards, popovers, dialogs), pill segmented controls, and short ease-out motion. Wherever the older text below disagrees (Inter, 6 px radii, glow, sheen, lift, top highlight), this section and the tables marked "16 Dec" win. Everything still lives in the token block at the top of `src/app/globals.css`.

## Decision, 15 Dec 2026

The owner (Aman, 15 Dec 2026): *"improve the UI to next level, modern, the best UI for such kinds of apps — fonts, colors, UI, UX, configurability and everything must be enhanced. Right now it looks like a baby developed it."*

This **replaces** the 14 Dec rule that PBS looks like Reckon (one black theme, monochrome ink, no fills, no shadows, Switzer). The target is the polish of Notion, Linear, Height, Attio and Craft: calm, dense but airy, precise. Reckon's motion springs and the navigation model (sidebar apps, page tree, breadcrumbs, phone drawer and bottom bar) stay. Everything visual is defined below and lives in **one place**: the token block at the top of `src/app/globals.css` and the `@theme inline` block under it. Change a token there, never a one-off value in a component.

## Type

- **System font stack** (free, no licence, native on Apple): `-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, system-ui, sans-serif`; mono `ui-monospace, "SF Mono", Menlo, monospace`. It is `--font-sans` in `@theme`, so the app ships no UI font file. Settings ▸ Appearance ▸ Font family defaults to "System (San Francisco)" and still offers Inter, Switzer, serif and mono; page fonts (`src/lib/page-fonts.ts`) stay a per-page option for the page body. Inter and Switzer stay bundled in `src/app/fonts.ts` only for those choices (Switzer's licence keeps this repo private).
- Numbers: `num` (tabular, lining) on every column of figures, totals, dates, counts and kbd.
- Weights: 400 body, 500 labels and buttons, 600 headings and titles. No 700 (`font-bold` is 600).
- Headings get slightly negative tracking (more as they grow); body copy about −0.008em; line heights are generous (about 1.5 for body).

One scale, defined once in `src/app/globals.css`: the steps are the `--ts-*` numbers in the "Type steps" block (phones under 640 px get their own), and `@theme` turns them into the `--text-*` tokens. Values are px at the default 14 px font size; every size is a step times a Settings variable (`--fs-r` for the region, `--fs-h` for titles), so Settings ▸ Font size scales everything. `--fs-h` is the Headings size from Settings, never under 14 px: a small Headings setting cannot shrink titles below this table, a larger one still grows them. Line heights sit on the 4 px grid.

| Role | Token | Desktop | Phone (<640) | Weight |
|---|---|---|---|---|
| Page and table titles | `text-page-title` | 32 / 38 | 26 / 32 | 600 |
| View titles (Home, Meetings, Inbox, People, Settings, a teamspace) | `text-title` | 26 / 32 | 22 / 28 | 600 |
| Section heads, dialog titles | `text-lg` | 17 / 24 | 17 / 24 | 600 |
| Row titles, emphasis | `text-md` | 15 / 22 | 16 / 22 | 500 |
| UI body: sidebar rows, table cells, inputs | `text-base` | 14 / 20 | 15 / 22 | 400 |
| Meta, breadcrumbs, buttons, menus | `text-sm` | 13 / 18 | 14 / 20 | 400 / 500 |
| Captions, column heads, badges, section labels (the minimum) | `text-xs` | 12 / 16 | 12 / 16 | 500 |
| Editor body | `--fs-editor` | 16 / 26 | 17 / 27 | 400 |
| Editor H1 / H2 / H3 | | 28 / 34, 22 / 28, 18 / 24 | 24 / 30, 20 / 26, 17 / 24 | 600 |

- `text-xl` (20 / 26), `text-2xl` (28 / 34), `text-3xl` and `text-stat` (34 / 40, the one headline number of a view) exist for content exceptions only.
- Weights are 400, 500 and 600 only; `font-bold` is 600.
- Size and weight utilities work on `button`, `input`, `select` and `textarea`: the control reset (`font: inherit`, weight 400) lives in `@layer base`. Never add an unlayered font rule for controls; it would beat every utility.
- Table column heads are `text-xs font-medium text-ink-3`.
- Touch screens raise fields to 16 px so iOS does not zoom on focus; title fields keep `text-page-title`.

Headings are type only: no dots, icons, emoji or accent bars in front of them, no eyebrow labels above them, no explainer subtitle under every heading. A view has one `text-title` h1; sections use `text-md font-semibold`; labels inside a section `text-xs font-medium text-ink-3`.

## Colour

All OKLCH, neutral greys with a very faint cool cast (hue 286, Apple's grey). Every colour exists in light and dark.

| Group | Tokens (Tailwind name) | Notes |
|---|---|---|
| Surfaces | `sidebar` · `canvas` · `surface` · `surface-raised` · `overlay` | Light: canvas white, sidebar and surface `#f5f5f7`, raised and overlay white. Dark: canvas `#000`, sidebar and surface `#1c1c1e`, raised and overlay `#2c2c2e` |
| Ink | `ink` · `ink-2` · `ink-3` · `ink-4` | Light `#1d1d1f` · `#424245` · `#6e6e73` · `#a1a1a6`; dark `#f5f5f7` and lower steps. `ink-4` is for icons, placeholders and disabled only |
| Lines | `line-faint` · `line` · `line-strong` · `line-input` | Black (light) or white (dark) at 5 / 8 / 14 / 16 % (dark 6 / 10 / 17 / 20 %): hairlines that sit on any surface |
| States | `hover` · `active` · `field` · `scrim` | Hover and pressed fills (ink at 5 % / 9 %), an input's subtle fill (ink at 3.5 %), the dialog backdrop |
| Accent | `accent` · `accent-hover` · `accent-ink` · `accent-soft` · `--accent-mark` · `--accent-ring` | ONE accent, system blue (`#0071e3` light, `#0a84ff` dark). Primary buttons, selection, checkboxes, links, progress, the insertion line, active tab underline. `accent-soft` (12 %) for selected rows; `--accent-ring` (35 %) for the 3 px focus ring |
| Semantic | `success` · `warning` · `danger` · `info`, each with `-ink` (text ≥ 4.5:1) and `-soft` (tinted background) | System green, orange, red, blue. Always paired with a word or icon |
| Tags | `--tag-{c}` (dot, bar, chart), `--tag-{c}-bg` and `--tag-{c}-ink` (chip) for gray, blue, pink, olive, teal, green, amber, red, purple, orange | Chip text ≥ 4.5:1 on its fill in both themes. `COLOR_VAR`, `TAG_BG`, `TAG_INK` in `src/lib/props/registry.ts`; `OptionChip` in `cells.tsx` is the one chip |
| Charts | `series-1…4`, `series-other` | The tag dots, fixed order |

Themes are `data-theme` on `<html>`: `system` (default; follows `prefers-color-scheme` in CSS alone, so no flash), `light`, `dark`, `black` (dark with every surface on pure black, for OLED). Whatever theme a person already chose stays; only the values behind it changed. Accents are `data-accent`: blue (default), indigo, purple ("Violet"), pink ("Rose"), teal, green, amber, mono ("Graphite"). The `dark:` Tailwind variant matches the dark themes and system-in-dark.

## Surfaces and depth

Flat. No gradients, glows, sheens, grain or lift animations anywhere in the app chrome (page covers and video posters are user content). Depth comes from fill steps, hairlines and, for things that float, one soft layered shadow.

| Level | Fill | Shadow | Radius | Use |
|---|---|---|---|---|
| Sidebar | `sidebar` at 80 % over a 24 px blur (solid where `backdrop-filter` is missing) | none, a `line` rule on its right | — | App shell sidebar, phone drawer (drawer adds `shadow-lg`) |
| Top bar and sticky headers | `canvas` at 78 % over a 20 px blur (`.frost`, solid `bg-canvas` fallback) | none | — | Top bar, table and view headers |
| Page | `canvas` | none | — | Content sits directly on it, grouped by spacing and hairlines |
| Raised | `surface-raised` + `line` | `shadow-xs` at most | `md` 12 px | A card the user acts on as a whole (gallery card, board card, dashboard widget). Hover darkens the hairline; nothing moves |
| Overlay | `overlay` | `shadow-md` (a 0.5 px ring, then two soft layers) | `md` 12 px | Menus, popovers, selects, the command palette, BlockNote menus. Applied to every Radix popper by one unlayered rule in globals.css |
| Modal | `overlay` | `shadow-lg` | `lg` 14 px | Dialogs and sheets, over `scrim` with a 2 px blur |
| Tooltip | `tooltip` (inverted ink) | `shadow-md` | `sm` 8 px | `text-xs font-medium`, with an inverse `Kbd` |

No nested cards: a card never sits in a card, and whole sections or page bodies are never wrapped in one.

Radius scale (`--radius-*`): `xs` 5 (chips, kbd), `sm` 8 (buttons, inputs, rows, menu items), `md` 12 (cards, menus, popovers), `lg` 14 (dialogs, sheets), `xl` 18, `full` (avatars, toggles, dots, segmented controls).

## Components

- **Buttons** (`src/components/ui/Button.tsx`): heights 28 / 32 / 40 (`sm`/`md`/`lg`), radius 8, `font-medium`, flat, press scale 0.97. `primary` filled accent with `accent-ink` text (one per screen); `secondary` a grey tint (`active` fill, no border); `ghost` plain text that gains the hover fill; `danger` red fill. Icon buttons are square at the same heights with a tooltip. Keyboard focus: a 3 px accent ring (35 %) with a 2 px offset.
- **Inputs** (`Input.tsx`, `fieldClass`; `selectClass` and `selectAutoClass` for native selects; `checkClass` for checkboxes and radios): a subtle `field` fill, `line-input` hairline, radius 8, 32 px (44 on phones). Focus: accent border, canvas fill and a 3 px accent ring. Errors: `danger` border and a `danger-ink` message with an icon.
- **Switch** (`Switch.tsx`): the one on/off control, a native checkbox with `role="switch"`, 32 × 20, accent when on; `SwitchTrack` is the same picture for a menu item. **Avatar** (`Avatar.tsx`): the one avatar (photo, or initials on the accent tint, or with `seed` on one of four tag tints), sizes xs 20 · sm 24 · md 28 · lg 32 · xl 56.
- **Segmented controls**: a pill (`rounded-full bg-active p-0.5`) whose chosen item is a raised pill (`bg-surface-raised shadow-sm`). The app switcher in the sidebar is the same control.
- **Menus**: overlay level, 4 px padding, items `--row-menu` tall with radius 8 and the `hover` fill when highlighted (pointer or keyboard). Shortcuts right-aligned in `Kbd`. Separators `line`.
- **Rows** (sidebar, lists, tables): `hover` fill on hover; selected rows `accent-soft` (`select-row`); focus ring `--accent-ring`.
- **Tabs** (view tabs, settings): text `ink-3`, active `ink` with a 2 px accent underline.
- **Tags / chips**: `OptionChip` — soft tag fill, tag ink, radius 5, 20 px tall, `font-medium text-sm`.
- **Kbd**: key cap on `surface` with a `line` border.
- **Skeletons**: `active`-tone bars with a 1.6 s shimmer, after 150 ms; shapes copy the real layout.
- **Toasts**: inverted tooltip colours or overlay with `shadow-lg`, bottom centre.
- **Empty states**: one short line saying what is missing and one primary action. No illustrations in circles.

## Editor

- Body 16 / 26 (`--fs-editor`, `--lh-editor`), the system font (or the page font). Column 720 px unless the page is wide (960) or full width.
- Headings H1 28 / 34, H2 22 / 28, H3 18 / 24 (phones 24 / 30, 20 / 26, 17 / 24), weight 600, 32 / 24 / 16 px above and 4 px below. A heading that opens the page sits under the title.
- Menus (slash, formatting toolbar, block menu) are overlay level. Text and background colours use the tag palette. Block selection is `accent-soft`.
- Quotes: a 3 px ink rule. Callouts and code blocks: `surface` with a `line` border, radius 8. Inline code: hover fill, red tag ink.
- Tables 14 / 20 with `--cell-y` × `--cell-x` cells, header 13 / 20 in `ink-3`, hairline rows.

## Spacing and layout

- 4 px grid (Tailwind's unit stays 4 px when the font size changes). Gaps and paddings come from 4, 8, 12, 16, 24, 32, 48.
- Row heights from density tokens (below): sidebar 28, menu 32, table 36, list 44.
- Page padding: 16 px phones, 20 px tablets, 32 px desktop; `--page-top` above the content: 24 px, 16 px on phones, the same in every density.
- Pages (the editor) centre at 720 px; every other view is left-aligned with its own max width.
- Text columns `min-w-0` and truncate; media and action columns fixed. No horizontal page scroll at any width.

## Motion

Short and quiet: 150–250 ms ease-out (`cubic-bezier(0.25, 0.1, 0.25, 1)` for CSS transitions, 180 ms by default). The spring tokens in `src/lib/motion.ts` stay for rows, the tree and the sidebar pill.

- **Page enter:** `RouteEnter`, 8 px rise and a 200 ms fade; rows inside 8 px, 30 ms apart, capped at 180 ms.
- **Menus, popovers, tooltips:** scale from 0.96 from the trigger side, 150 ms fade; close in 120 ms.
- **Dialogs and sheets:** scrim fades in, panel scales from 0.96; sheets slide 24 px. Use `DialogClose` for Cancel.
- **Hover:** colour, fill and border ease over 180 ms. Press is `press` (0.97). No lift, glow or sheen.
- **Sidebar tree:** height and opacity on the list spring.
- Transform and opacity only (except the tree). `prefers-reduced-motion` and Settings ▸ Motion turn movement into short fades or nothing.

## Configurable appearance

Settings ▸ Appearance (`ui.*` keys in `src/lib/appearance.ts`; layers built-in < workspace < person) lands as data attributes on `<html>` (`src/app/layout.tsx`, `toDataAttrs`) plus CSS variables on `:root` (`toCssVars`, server-rendered in `src/app/(app)/layout.tsx`), so the first paint is already right: no flash. Workspace admins set the workspace defaults (theme, accent, density, page width …) under Settings ▸ Workspace; a person's own choice wins.

| Key | Values (default first) | What it changes |
|---|---|---|
| `ui.theme` | `system` · `light` · `dark` · `black` | `data-theme`. Old values map on read: graphite → dark, paper → light |
| `ui.accent` | `blue` · `indigo` · `purple` · `pink` · `teal` · `green` · `amber` · `mono` | `data-accent` → `--accent-h`/`--accent-c` |
| `ui.density` | `default` · `compact` · `comfortable` | `data-density`; the row tokens below |
| `global.fontFamily` / `global.fontSize` | `system` / 14 (12–20) | `--font-global` (default: the system stack), `--fs-global`; sections (sidebar, editor, tables, headings, code, UI) can override |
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

A table view's own `rowHeight` and `lines` override density and dividers for that view.

## Navigation

- **Sidebar** (`src/components/shell/Shell.tsx`, `PageTree.tsx`): translucent `sidebar` fill (blur) with a `line` rule on its right; resizable by dragging its edge from 1180 px; collapses to a 64 px rail between 768 and 1179 px and to an off-canvas drawer under 768 px.
- **Sidebar grid** (globals.css "Sidebar grid", `--sb-*`): every row is `[chevron gutter 18][icon box 20][8][label][actions]` with `sb-row`, `sb-chev`, `sb-ico`, `sb-label`; rows without a chevron leave the gutter empty, so icons share one left edge and labels one text start. Nesting adds `--sb-step` (16 px) per level; pages under a teamspace row sit one level in. Row height `--row-sidebar` (44 px on phones); rail centres icons. Section labels (`sb-section`) are 12 px uppercase, tracked, at the icon edge, with hover actions at the right edge. Header (mark, workspace name, collapse) and pinned footer (Templates, Trash, Settings, you) sit on the same grid. Surface `--sb-bg`: the sidebar grey with 3 % accent.
- **Current row:** `sb-pill` (`accent-soft`) that glides between rows by layoutId (`SidebarPill`, one per sidebar), accent icon, `ink` 500. Long titles fade out (mask), full title on hover; the tree chevron shows on hover.
- **Collapse (⌘\\):** the grid column snaps and the main panel glides by transform (FLIP, `SidebarCollapse.tsx` `glide`); collapsed, hovering the left edge or the open button peeks the sidebar as a floating panel (radius 12, `shadow-lg`).
- **App switcher** at the top: Workspace, Meetings and Calendar in a bordered card; the active app grows to icon + label, the others are 36 px icons; the raised pill slides by layoutId. Then Search (⌘K), My day and Inbox, then Favorites, Teamspaces with their page trees, My pages, Shared with me and People. Hover actions (add, ⋯) float over the end of the row.
- **Top bar**: breadcrumbs `Workspace / Teamspace / Page` in `text-sm`, search (⌘K) and page actions on the right.
- **Phone**: top bar plus a 56 px bottom bar (My day, Workspace, Meetings, More) above the safe area; sheets come up from the bottom; menu rows 44 px; fields 16 px (no iOS zoom).

## Content exceptions

- Page icons and covers, and video posters (with their translucent black scrims and the 64 px round play button, `.pbs-video-*`) are user content.
- Drag and drop (@dnd-kit, `src/components/dnd/DndProvider.tsx`): the lifted copy uses `--shadow-drag`; drop targets get a 2 px accent outline over an 8 % accent fill; the insertion point is a 2 px accent line with a small circle.
