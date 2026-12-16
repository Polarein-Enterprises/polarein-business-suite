# Button audit (7.1, 16 Dec 2026)

Checked on :3200 with scratch pages in the Test teamspace (since trashed). "Clicked" means the item was activated in the browser and its result seen. Table toolbar items are 7.2's area: findings are listed, not changed here.

## Page "•••" menu

| Item | Status | Action |
|---|---|---|
| Style tiles (Default, Serif, Mono) and More fonts | works | new "More fonts" list (15 faces, search) |
| Copy link, Duplicate… (opens the copy dialog), Present | works | none |
| Send… | works (dialog opens, not submitted) | now the only Send entry point; the top-bar Send button was removed (user decision) |
| Show to… | removed | user decision; the dialog's show mode, `via: "show"` on the server and `mode` on `openSend` are gone. Existing Inbox items of kind "show" still render |
| New meeting | works (opens /meetings?new=1 with the page as context) | none |
| Move to…, Save as template, Page history, Page analytics | clicked, dialogs open | none |
| Import, Import from Notion | work. Overlap: both go to /api/pages/import, but the Notion one previews tables and unticks personal data | kept both; "Import" renamed "Import Markdown" so the two read differently |
| Export, Verify page, Comments (submenus) | open | none |
| Lock page, Small text, width | work | none |
| Add to Favorites | duplicate of the top-bar star | kept only on phones (hidden from 640 px up); the star is the canonical place |
| Undo (⌘Z) | works | kept (shortcut unchanged) |
| Move to Trash | works | none |

## Top bar

| Item | Status | Action |
|---|---|---|
| Present/Edit toggle, Share, star, Comments | work | Comments got a new icon (speech bubble with lines, `IconComments`), also used on the table row comment link; the block "Comment" items are text only |
| Send | removed | see above |

## Account and workspace menus

| Item | Status | Action |
|---|---|---|
| Account: Settings, Profile, Appearance, Notifications, Help, Send feedback, Templates, Trash, Get the app, Log out | work | none |
| Account: Switch organisation | duplicate of the workspace switcher in the sidebar header | removed from the account menu (⌘⇧1-9 stays) |
| Account: Invite teammates | duplicate of Invite members in the workspace menu | removed from the account menu |
| Workspace: Log out | duplicate of the account menu's Log out | removed from the workspace menu |
| Workspace: Settings (organisation settings), Invite members, organisation list, Create organisation | work | none (the Settings here opens organisation settings, the account menu's opens personal settings: different) |

## Sidebar

| Item | Status | Action |
|---|---|---|
| Page row menu: Add to Favorites, Copy link, Duplicate… (opens /copy), Rename (F2), Change icon, Move to…, Open in new tab, Move to Trash | list checked, same actions as the page menu | none (a row menu mirrors the page menu in Notion too) |
| Teamspace menu: Rename, Change icon, Teamspace settings, Copy link, Add members, Leave teamspace, Archive | list checked | none |
| "+" menus: Page (templates), Dashboard, Import CSV / Excel…, Table, Progress bar | open; the "Add inside" menu on a page lacks Progress bar | left (not broken) |

## Editor

| Item | Status | Action |
|---|---|---|
| "/" menu: Callout, columns clicked and insert; filtering split groups and warned about duplicate keys | fixed | group order kept contiguous (Editor.tsx) |
| Block ⋮⋮ menu: Turn into, Comment, Duplicate, Move, Send…, Save as component, Colors, Delete | listed from code, Comment and Send share events with the page menu | none |
| Code block with an alias language (ts) | crashed the page | fixed (blocks.tsx) |

## Table and view toolbars (7.2, not changed)

| Observation | Note |
|---|---|
| "New" (primary) and "New row" (secondary toolbar) | same action; keep one in 7.2 |
| "Add column" (toolbar) and the "+" column header | same action |
| "Export CSV" in the toolbar and Export in the page menu | different scope (this table vs the page) |
| Filter, Sort, Group, Properties, view "+" menu, More ways to add rows (Templates…, Add people…), column header menu (Sort ascending/descending…) | open without errors |

Not covered: a click on every item of every table menu and the full slash list. Everything clicked produced no console or server error.

## Duplicates removed (rule: no default component twice on one screen)

Audited on :3200 by scanning the visible buttons and links of each screen for repeated labels, then reading the code of menus. Scratch table "ZZ dup table" in the Test teamspace, trashed (deleted_at set).

| Screen | Removed | Kept where |
|---|---|---|
| Home | "Search" button in the greeting's quick actions | sidebar Search row (⌘K) |
| Home | "New teamspace" in the Teamspaces widget header | the "+" beside Teamspaces in the sidebar (and Settings ▸ Teamspaces) |
| Home, empty (no widgets) | the top "Customize" button | "Customize home" in the empty state |
| Sidebar + page | "Add comment" hover control under the title (while the Comments button is in the top bar) | top-bar Comments button; the hover control still shows when the page's comments button is off, since it turns it on |
| Page ••• menu | "Open comments" (Comments submenu) | top-bar Comments button |
| Page ••• menu | "Lock page" while the page is locked | top-bar "Locked" button (unlocks); the menu toggle returns once unlocked |
| Teamspace page, from 1180 px | the "Pages" tree with its "Add to <teamspace>" button | the sidebar tree and its "+" (the section still shows on the rail and phones, where the sidebar has no tree) |
| Table page | "New row" in the table action bar and the "+ New" row under the grid | the primary "New" button (with its ▾) in the toolbar |
| Table page | "Add column" in the table action bar | the "+" column header |
| Table page | "Wrap all", "Grid lines", "Row height" in the table action bar | View settings (gear) |
| Table page | "Export CSV" in the table action bar | ••• ▸ Export (raw, as shown, Excel) |
| Table page | Duplicate view / Delete view in View settings | the view tab's ••• menu (Rename, Duplicate, Delete) |
| Table page | the whole action bar with nothing selected (it was empty after the above) | it still appears for a selected column, rows or cells |
| Account menu | Help ▸ "Report a bug" | "Send feedback" (same bug form) |
| Settings | the profile card at the top of the nav was a second link to Account | the "Account details" row in the nav list (the card is plain now) |

Left, not clear cut:

- Command palette (⌘K) lists Share, Present, Send, Go to Inbox/Settings/Trash and "Show or hide the sidebar", which also have buttons on screen. Treated like a shortcut list (a launcher), not changed.
- Page ••• menu: "Duplicate" and "Make a copy…" merged into one "Duplicate…" (dialog, same place preset, Enter confirms). "Customize page" removed: Backlinks, Comments button, Inline comments and Property bar are switches in the menu, with "Reset to defaults" when one is overridden.
- Page ••• "Present · Full screen" and the top-bar View/Edit switch: different actions (full-screen route vs read-only mode).
- Home Inbox and Templates widgets have "Open Inbox" and "All templates" links; the Inbox bell is an icon in the sidebar. Left as see-all links.
- Settings ▸ Teamspaces "New teamspace" button and the sidebar "+": left (the management page's natural button).
- Share popover "Copy public link" (the public URL) and "Copy link" (the page URL): different links.
