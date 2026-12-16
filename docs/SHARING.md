# Sharing (7.1): PBS against Google Docs and Sheets

Google-style sharing on the existing 7.6 model (`src/lib/access.ts`, `src/server/pages.ts`, `src/server/share-actions.ts`): one set of rules, no second system.
Levels are still `view < comment < edit < full`; the picker calls them Viewer, Commenter, Editor (and Full access for people who already hold it).

| Google feature | Before 7.1 | Now |
| --- | --- | --- |
| Viewer / Commenter / Editor | Levels existed (Can view/comment/edit, Full access) | Same levels, Google names in the picker |
| Owner | Only on My pages; teamspace pages had none | Owner row on every page; `pages.page_owner_id` for teamspace pages |
| Per-person role dropdown, Remove access | Yes | Yes, renamed; Full access can't be given or taken by an Editor |
| Transfer ownership | No | Owner (or teamspace owner / org admin) with confirm; old owner stays Editor; My pages subtree moves |
| Add people: search, pick role first | Yes | Yes |
| Notify people + message | Only through the separate Send dialog | Checkbox + message in the Share dialog: Inbox notification, email only through the workspace's opt-in email setup |
| Access expiration (Viewer, Commenter) | Only meetings | `page_shares.expires_at`; filtered on every access read, so it stops by itself |
| General access: Restricted / Anyone in the workspace / Anyone with the link | Only link (view, comment) | Three modes, one choice, each with Viewer / Commenter / Editor. Workspace mode is a share with no person (inherits like others) |
| Link at Editor | No | Signed-in members edit in the app; signed-out visitors get Commenter (no anonymous writes) |
| Editors can change permissions and share (toggle) | No (Full access only) | `pages.editors_can_share`, default off; Full access/owner turns it on |
| Viewers and commenters can download, print, copy (toggle) | No | `pages.viewers_can_download`, default on; off blocks export, print, Make a copy, and copy/cut in the page |
| Duplicate… (name "<title> (copy)", folder, subpages, comments, same people) | Instant Duplicate only | Page menu "Duplicate…" opens the dialog (same place preset, Enter duplicates); one action for Duplicate and Make a copy; copier owns it |
| `/copy` link | No | `/p/<id>/copy` opens "Make a copy of …?" |
| Request access | 404 for no access | "You need access" screen; Inbox request, approve as Viewer/Commenter/Editor or Deny, also in the Share dialog |
| Copy link | Yes | Yes (page URL; public link separately) |
| Who has access in the top bar | No | Lock / building / globe and a people count |
| Shared with me | Sidebar and Home | Same; pages open only through "Anyone in the workspace" are not listed |
| Version history from Share | Page menu | "See version history" in the Share dialog (editors, pages) |

## Where it is enforced

- Access level: `pageAccess` (every `requirePage`, collab token, comments, exports, API). Shares are read through `sharesFor` (`shareLive()` drops ended ones, adds the workspace-wide share for non-guests); `pageLevels` (sidebar) does the same. A live link lifts a signed-in member to the link's level (`linkLevelFor`, off when the organisation turns public links off).
- Share rights: `requireSharer` (Full access, or Editor with the toggle). Download rights: `requireDownload` (pages export, table export, print view, Make a copy).
- Collab websocket: the token carries the level from `pageAccess`, so Commenter and Viewer connections stay read-only.
- Other readers of `page_shares` that build their own chain (meetings, recurrence worker) also drop ended shares.

## Not done, and why

- Anonymous editing through a link (self-hosted internal app; anonymous Yjs writes need their own abuse controls).
- Blocking file downloads of uploads embedded in a page (needed to render the page); table cell copy is not blocked in the browser.
- Email for access requests (in-app only).
- Send dialog still gives access only at Full access; it doesn't use the Editor-can-share toggle.
