# Inbox design (15 Dec 2026)

The owner asked for the Inbox to look and work like the notification pages of Notion, Google and other professional apps. This note records what those apps do and which pattern PBS took.

## What the references do

| App | Layout | Grouping | Row | Filters | Triage |
|---|---|---|---|---|---|
| Notion Inbox | Single list in a sidebar panel; opening a row opens the page | Newest first | Actor avatar, "X mentioned you in Page", quoted comment text, relative time, blue unread dot | Unread and read / Unread only / Archived | Mark read or unread, archive, "Archive read" / "Archive all"; long swipe left archives on mobile |
| GitHub notifications | Full-page list | By repository or by date | Type icon, title, reason ("mention", "review requested"), time; bold when unread | Inbox / Saved / Done; queries such as `is:unread` | Hover actions; E = done, Shift+U = unread, Shift+I = read |
| Linear Inbox | Split view: list left, issue right | Newest first | Avatar, issue, what changed, time, unread dot | Unread, by type | J/K to move, H to snooze, Backspace to delete; no archive |
| Slack Activity | Single panel | Newest first | Avatar, verb, channel, message snippet | All / Mentions / Threads / Reactions, unread toggle | Click marks read; mark all read |
| Gmail and Google Workspace bell | Full-page list (Gmail) or a bell panel (Drive, Docs) | Today / Yesterday / Earlier in the bell panels | Sender bold when unread, snippet, time on the right; hover icons replace the time | Tabs and labels | J/K, E archive, Shift+U unread, hover archive and mark-read |
| Figma notifications | Bell panel | Newest first | Avatar with a small type badge, file name, comment text | All / Unread, by file | Mark all read, hover mark read |

The shared pattern is: bold plus a dot for unread; the actor's avatar; a sentence of who, what and which page; the comment or message text quoted under it; relative time on the right; hover icons that cover the time; filter tabs; Mark all as read; J/K and E on desktop; short empty states that say you're caught up.

## What PBS does

- **Single list, not split view.** A notification opens a PBS page, and the page needs the full width. Linear's split view suits small issue previews. Notion also uses a single list.
- **Header:** the "Inbox" title, then a ghost "Mark all as read" button (off when nothing is unread).
- **Tabs:** All, Unread (with a count), Mentions (mentions and comment mentions), Sent to you (sent and "Show to…"), Archived. The underline slides between tabs on the layout spring.
- **Day groups:** Today, Yesterday, Last 7 days, Older, by calendar day in the reader's time zone (`dayGroups` in `src/lib/inbox.ts`).
- **Rows:** an unread dot in the gutter; a 32 px avatar (initials on a tint picked from the person's id) with a badge for the type (@, comment, sent, shown, meeting); a clock or page glyph when there is no actor (reminders, form submissions); the sentence "**Actor** verb **📄 Page**", semibold when unread; the snippet (the block or comment that mentions you, or the sender's note) quoted with a 2 px rule; relative time on the right.
- **Hover actions** (desktop): a small floating toolbar over the time, with Mark as read / Mark as unread (U) and Archive (E), or Move to Inbox on the Archived tab. Touch screens always show the two icon buttons.
- **Open:** a click goes to `/p/<page>#<block>`, so the page scrolls to the mention and flashes it, or to `/meetings/<id>` for meeting alerts. It also marks the row read.
- **Keyboard:** J/K (or ↓/↑ inside the list) move focus, Enter opens, E archives or unarchives, U toggles read. Focus moves to the next row after an archive. A key hint line sits under the list on desktop.
- **Empty states:** one line and a sub-line for each tab ("You're all caught up", "No mentions", "Nothing archived"), with "Show all notifications" when other tabs have items.
- **Phone:** the tabs scroll sideways, the time sits inline after the sentence, and the action buttons are always visible.
- **Archive** is `notifications.archived_at` (`docs/migrations/inbox-archive.sql`). Archiving also marks the row read. The Home Inbox widget leaves archived rows out and uses the same sentence and link helpers.
- **Mentions carry context.** New mention notifications store the block id and the text around the mention (`personMentions` and `server/notify-mentions.ts`). So mention rows get a snippet and a deep link. Rows written before this change have neither.

## Sources

- Notion, Inbox & notifications: https://www.notion.com/help/updates-and-notifications
- GitHub, Managing notifications from your inbox: https://docs.github.com/en/subscriptions-and-notifications/how-tos/viewing-and-triaging-notifications/managing-notifications-from-your-inbox
- GitHub, Keyboard shortcuts (Notifications): https://docs.github.com/en/get-started/accessibility/keyboard-shortcuts
- Linear, Inbox: https://linear.app/docs/inbox
- Linear, Snooze: https://linear.app/docs/snooze
- Slack, Gmail, Google Drive and Figma: from the products' current UIs (Activity tabs, the Gmail list and shortcuts, the bell panels).
