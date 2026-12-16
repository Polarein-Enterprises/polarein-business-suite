# Button audit (7.1, 16 Dec 2026)

Checked on :3200 with scratch pages in the Test teamspace (since trashed). "Clicked" means the item was activated in the browser and its result seen. Table toolbar items are 7.2's area: findings are listed, not changed here.

## Page "•••" menu

| Item | Status | Action |
|---|---|---|
| Style tiles (Default, Serif, Mono) and More fonts | works | new "More fonts" list (15 faces, search) |
| Copy link, Duplicate, Present | works | none |
| Send… | works (dialog opens, not submitted) | now the only Send entry point; the top-bar Send button was removed (user decision) |
| Show to… | removed | user decision; the dialog's show mode, `via: "show"` on the server and `mode` on `openSend` are gone. Existing Inbox items of kind "show" still render |
| New meeting | works (opens /meetings?new=1 with the page as context) | none |
| Move to…, Save as template, Customize page, Page history, Page analytics | clicked, dialogs open | none |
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
| Page row menu: Add to Favorites, Copy link, Duplicate, Rename (F2), Change icon, Move to…, Open in new tab, Move to Trash | list checked, same actions as the page menu | none (a row menu mirrors the page menu in Notion too) |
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
