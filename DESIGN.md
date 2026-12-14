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
