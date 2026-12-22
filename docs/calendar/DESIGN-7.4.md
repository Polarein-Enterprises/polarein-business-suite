# 7.4 Calendar: design spec

Status: **proposal for the owner's approval, no code written.** Inputs: `docs/spec/7.4.md` (PRD), `docs/spec/7.4-build-plan.md` (plan; the 8 defaults in its §9 are accepted), `DESIGN.md`, `docs/HANDOFF.md` §2 rule 9, and the existing code named in §10.
Mockups are in `docs/calendar/mock/` (HTML source and 2x PNG). They use the real tokens from `src/app/globals.css` (light theme, system font fallback in the render box), the real Google Meet and Google Calendar logos from `serviceLogos.ts`, and invented sample data. Dark theme is not rendered; it comes from the same tokens.

Rule used throughout: **nothing is specified that the PRD, the plan or HANDOFF §1 does not ask for.** Where they are silent the spec says "Open question N" (§12) and shows the PRD-literal or the smallest option.

| Mockup | File |
|---|---|
| Week, desktop, side panel | `docs/calendar/mock/01-week.png` |
| Month | `docs/calendar/mock/02-month.png` |
| Quick create on an empty slot (Event / Meeting / Task) | `docs/calendar/mock/03-quick-create.png` |
| Event detail drawer | `docs/calendar/mock/04-event-drawer.png` |
| Full event dialog (guests, Find a time, Meet, repeat) | `docs/calendar/mock/05-event-dialog.png` |
| "+ Add table" source dialog | `docs/calendar/mock/06-add-table.png` |
| Push to Google calendar dialog | `docs/calendar/mock/07-push-dialog.png` |
| My day | `docs/calendar/mock/08-my-day.png` |
| Team calendar | `docs/calendar/mock/09-team.png` |
| Phone agenda, 375 wide | `docs/calendar/mock/10-phone-agenda.png` |
| States board (loading, empty, no Google, reconnect, broken source, offline, truncated, undo, conflict) | `docs/calendar/mock/11-states.png` |

---

## 1. Research summary (what the design copies and why)

Sources are listed at the end of this section. Where a site could not be opened from this container (`fullcalendar.io`, `support.google.com` were blocked), the claim comes from search snippets or from the author's prior knowledge and is marked *unverified*.

**Google Calendar web (the stated reference).**
- The web app was refreshed to Material 3 in Oct 2024, with new dialogs, sidebars and light and dark themes [1]. A further Material 3 Expressive update in 2025 reached Android first and changed agenda-style overview screens; the event-creation UI was not part of it at the time of reporting [2]. So the layout to match is stable: top bar, left side panel with mini month and calendar lists, day/week/month/schedule views, create from an empty slot.
- Creating: click an empty slot or the top-left Create button, then choose Event or Task (Appointment schedule sits beside them) [3]. This is the origin of the Event / Meeting / Task chooser in PBS (plan P2).
- Working hours shade the grid and tell others you are unavailable when they try to schedule [4]. "Find a time" shows other people's schedules and conflicts; "Suggested times" shows when guests are free [5]. A secondary time zone shows as a second time column [6].
- Shortcuts are desktop only and need to be switched on: `c` create, `d w m a y` views, `j`/`n` next, `k`/`p` previous [7]. Whether `t` means today is not confirmed by the snippets (*unverified*).
- Mobile: the schedule (agenda) view is the phone default (PRD CA-11 already says this).

**Notion Calendar (Cron) and Apple Calendar: what they do better for ease of use.**
- Notion Calendar is keyboard-first: a command menu on Cmd/Ctrl+K reaches almost any action; `C` creates an event and `T` jumps to today [8]. It shows Notion database items with a date property next to events [8]. That is exactly PRD CA-2 ("table dates on the calendar"), so PBS is matching the best-known pattern, not inventing one.
- Quick entry by typing a sentence is the main ease-of-use gain of Fantastical and (more basically) Apple Calendar; Notion Calendar has it on desktop only [8][9]. It is **not** in the PRD or HANDOFF, so it is not designed here. See Open question 6.
- Apple Calendar and Fantastical open an editable popover on double-click that has the same fields as creation [9]. PBS equivalent: the detail drawer with an Edit button that opens the same dialog.

**FullCalendar.**
- Licence: the standard plugins and the `fullcalendar` bundle are MIT; premium plugins (resource timeline, resource time grid) need a paid or AGPL licence [10]. Under HANDOFF rule 12 only the MIT plugins are allowed.
- **FullCalendar v7 was released on 19 Jun 2026** [11]. It adds a theme system (one theme, "Monarch", is Material 3 inspired), a simplified DOM, removes the old `fc-*` class names from the default DOM, works with Tailwind, and moves premium plugins into separate scheduler packages; v7 is installed with the `@7` tag [11]. The plan says v6. This is Open question 1.
- Capabilities used (from prior knowledge of v6, *unverified here*): day grid, time grid, `selectable` (drag across slots), `editable` (drag and resize), `businessHours`, `nowIndicator`, `weekends`, `firstDay`, `dayMaxEvents` with `moreLinkClick`, custom event rendering hooks, named time zone through the luxon plugin, long-press on touch.
- **Limits that decide what is custom-built** (see §11): no Team-calendar columns without the premium resource plugins; no mini month; no second time-zone column; no Apple-like skin; no quick-create popover (it gives `select` and `dateClick` callbacks only); its list view cannot do a week strip, "Join" or pull to refresh.

Sources: [1] https://workspaceupdates.googleblog.com/2024/10/new-look-and-feel-and-dark-mode-google-calendar.html · [2] https://9to5google.com/2025/08/07/google-calendar-material-3-expressive-redesign/ · [3] https://support.google.com/calendar/answer/9901136 and https://support.google.com/calendar/answer/72143 · [4] https://support.google.com/calendar/answer/7638168 · [5] https://workspaceupdates.googleblog.com/2011/11/having-trouble-scheduling-that-event.html and https://workspaceupdates.googleblog.com/2010/09/easier-event-scheduling-and-more-in.html · [6] https://blog.google/products/calendar/make-most-your-day-7-google-calendar-tips/ · [7] https://support.google.com/calendar/answer/37034 · [8] https://www.notion.com/blog/introducing-notion-calendar and https://dev.to/pickuma/cron-vs-notion-calendar-the-comparison-that-quietly-became-one-app-bnb · [9] https://www.imore.com/how-add-event-using-natural-language-mac-os-x-calendar-app and https://thesweetsetup.com/?p=4437 · [10] https://fullcalendar.io/license (via search snippet) · [11] https://v7.fullcalendar.io/changelog and https://fullcalendar.io/docs/upgrading-from-v6 (via search snippets).

---

## 2. Design principles applied (from DESIGN.md and HANDOFF rule 9)

1. **One page.** Everything for one person is on `/calendar`. My day (`/my-day`) and Team calendar (`/calendar/team`) are separate routes because the PRD and plan make them so; Team is reached from the same header (the "My calendar | Team" switch), My day from the sidebar and phone bottom bar where it already exists.
2. **One entry point per action per screen** (rule 9, new UI). §4 proves it.
3. **No helper paragraphs in dialogs.** Explanations are tooltips. The only prose in a dialog is a PRD-mandated warning (push dialog) or an error.
4. **Logos, not names, for services.** Google Meet, Google Calendar, Zoom and Teams use `ServiceLogo`.
5. **All options visible**, no "More options" fold. The quick-create popover is a *different, lighter surface*, not a fold of the dialog (Open question 3).
6. **Flat Apple look**: tinted event fills with a 3 px bar in the tag colour, hairlines, one accent, 8 px controls, 12-14 px overlays, pill segmented controls, skeletons not spinners, 150-250 ms ease-out. No gradients or glows.
7. **Colour is never the only signal** (accessibility): table items carry a table glyph, Meet events a Meet logo, tentative events a dashed border, declined events strike-through, "Busy" blocks hatching and a lock.

### Item visual language (one `CalendarItem` component, used on every screen)

| Kind | Look | Opens |
|---|---|---|
| Google event | Tinted fill + 3 px bar in the calendar colour; Meet logo when it has a Meet link; dashed border if tentative; strike-through if declined | Event drawer |
| Table item | Same tinted pill, table glyph, source colour; all-day band or month cell; timed items as blocks | Row peek (`RowPeek`) |
| PBS meeting (plan D15) | Teal-tinted block with the video glyph; drawn once even if it also has a Google event | Meeting page |
| Busy (Team only) | Hatched grey block, lock glyph, "Busy" | Nothing |

---

## 3. Screens

### 3.1 Calendar page, week view (`docs/calendar/mock/01-week.png`) — route `/calendar`

Layout (desktop ≥ 1024 px): app sidebar (existing, 240) | side panel (248) | grid. Header 56 px.

**Header, left to right** (each control exists once):
`Today` · `‹` · `›` · range title (e.g. "21 – 27 December 2026") · *(space)* · `My calendar | Team` switch · `Day | Week | Month | Agenda` switch · Refresh (icon, tooltip "Refresh") · Settings (gear) · `+ New` (primary).

**Side panel, top to bottom:**
1. Mini month (own `‹ ›` move only the mini month; clicking a date jumps the grid; current week tinted).
2. **Tables**: heading with the one `+` (opens Add table dialog); each source = checkbox in its colour (hide for me), table glyph, label. A broken source shows a red alert glyph, its name and a **Fix** link. Hover reveals a `…` menu: Edit, Push to Google calendar… (or Push status when pushing), Stop showing on calendar, Remove.
3. **My calendars** (access_role owner) and **Other calendars**: checkbox in the calendar colour, name. Colour dot click opens the colour popover (ten tag colours + "Google's colour"). A push calendar is greyed, checkbox disabled, tooltip "Shown through tables".
4. Status line at the bottom: "Google updated 2 min ago" (text; hover or click opens a read-only popover listing per-calendar sync time and any "<source> could not load"). It has no action in it (see §4, Refresh).

**Grid:**
- Day header: weekday, date number (today = accent circle). A time-zone label at the gutter, e.g. "IST +5:30" (click: popover with the zone name and a link to Settings ▸ Preferences, PRD CA-10).
- All-day band: all-day events, date-only table items.
- Time grid: hour lines, working hours white and the rest light grey (in the viewer's zone), now line (red) redrawn each minute, side-by-side overlaps up to 4 then "+N". Events cross midnight as one block continuing.
- Empty slot: hover shows a faint "+" at the pointer's half hour (plan P5; Open question 5); click or drag opens the quick-create popover with that time. Drag selects across time.
- Drag a Google event you can edit, or a table item you can edit, to move; drag the bottom edge to resize (table items only when the source has an end field). 8-second Undo toast (existing `UndoStatus`). A recurring event asks "This event / All events" first.

### 3.2 Month view (`docs/calendar/mock/02-month.png`)
Same header and panel. 5-6 week grid, up to 4 items per day then "+N more" (popover with every item that day, `moreLinkClick`). Items: Google events as dot + title + start time; table items as the tinted pill with glyph. Today's number is the accent circle. Drag between days works for table items and editable events (all-day band behaviour). Clicking a day number is **not** specified by the PRD (Open question 7).

### 3.3 Agenda view (desktop) — no separate PNG
Same as the phone agenda list (`docs/calendar/mock/10-phone-agenda.png`) laid out in a centred column of 720 px: one shared `AgendaList` component (§10). Day headers, all-day first, then time. "Load earlier / later" are not shown on desktop: the range follows the header `‹ ›`.

### 3.4 Quick create on an empty slot (`docs/calendar/mock/03-quick-create.png`)
A 372 px popover anchored beside the selected slot; the slot shows a draft block ("(No title)", accent outline). Contents:
- Segmented `Event | Meeting | Task` (default Event).
- **Event**: title (autofocus), date, start, end, calendar (default calendar), `All details` (opens the full dialog with everything typed so far), `Save`.
- **Meeting**: choosing the tab closes the popover and opens the existing Schedule dialog (`ScheduleDialog`) with the time and title filled in. It is a hand-off, not a second scheduling form (no duplicated logic).
- **Task**: choose a switched-on table source the person can add rows to (default: the last used), title, date; `Save` adds a row with that date (plan P2). Open question 4.
- Close: Esc or the X. Enter saves. The header `+ New` opens this same popover on the next free half hour, anchored under the button.

### 3.5 Event detail drawer (`docs/calendar/mock/04-event-drawer.png`)
Right side sheet, 400 px (full screen on phone). Header icon buttons (tooltips): Edit, Delete, Open in Google Calendar (Google logo), Close. Body: colour dot, title, date and time with zone, repeat summary; **Join** (primary, Meet logo) and **Copy link**; place; guests with their answers (count summary, organiser marked); notes; calendar. Edit and Delete only when `can_edit`. Table-item rows do not use this drawer: they open `RowPeek` with the added **Change date** button (§4). A recurring event's Edit/Delete first ask "This event / All events".

### 3.6 Full event dialog (`docs/calendar/mock/05-event-dialog.png`)
Title "New event" / "Edit event". 600 px dialog. Rows, each with its leading icon:
1. Title (large input).
2. Date, start, end (15-minute steps; end follows start keeping the length), **All day** switch.
3. **Repeat** select: Does not repeat · Every day · Every weekday · Every week on <day> · Every month on <date> (PRD; custom rules are plan P4, not drawn).
4. **Guests** box (type a name or an email; list from `searchAttendees`); chips with a free or busy marker for the chosen time (clock glyph plus the word "Busy", so colour is not the only cue); **Find a time** shows up to 5 slot buttons that fit everyone; clicking one sets the time.
5. **Google Meet link** switch with the Meet logo (on by default for new events).
6. Place. 7. Notes. 8. Calendar select (writable calendars only; push calendars are not selectable).
Footer: Cancel, Save. Save twice makes one event (client request id, plan T8). Google error: dialog stays open with the input and an inline message (state board, "Conflict"). Under 768 px the dialog is a full-screen form.

### 3.7 "+ Add table" dialog (`docs/calendar/mock/06-add-table.png`)
Opened from the `+` beside Tables in the side panel, or from "Show on calendar" in a table's `•••` menu with that table preselected. Segmented `Table | Saved view`. Left: search and list of tables with a date field (name, teamspace · date fields, row count and "N no date" for the chosen table, PRD CA-12 count). Right, for the chosen table: Date field, End date field (optional), Label, Colour (ten tag colours). `Cancel`, `Add`. The Saved view tab adds a view picker between table and fields. Only tables the person has Full access on can be added (plan D8); others are not listed.

### 3.8 Push to Google calendar dialog (`docs/calendar/mock/07-push-dialog.png`)
From a source's `…` menu: "Push to Google calendar…". Source (read-only), Shared calendar select (only calendars in the Admin's list, Google Calendar logo), **Title in Google** radio (Row title · Table name and row title · Show as Busy only), preview with the row count and 5 sample titles, the PRD warning (private teamspace plus domain sharing) shown only when it applies, `Cancel`, `Start pushing`. After starting: the source shows a "Pushing" badge and its menu shows Stop pushing and Push status (counts, failed rows with **Retry**). Creating, editing, checking, taking over and removing shared calendars is Admin-only and lives in Settings ▸ Calendar (not mocked: it is a settings list, same patterns as other settings screens).

### 3.9 My day (`docs/calendar/mock/08-my-day.png`) — route `/my-day`
Title view per DESIGN (`text-title`, 26/32), today's date under it, one centred column of 720 px, plain sections, no cards: **Overdue** · **Today** (all-day items, then timed Google events, meetings and rows in time order) · **No date, changed this week**. Each row: time column, colour bar, title, source line with its glyph or logo. "Join" (primary, Meet logo) appears on a Meet item within 15 minutes of its start (the PRD gives this rule for phone, CA-11; applying it here is Open question 8). Clicking an item opens the same drawer or row peek as the Calendar page. No new entry point to create items (My day lists, it does not create).

### 3.10 Team calendar (`docs/calendar/mock/09-team.png`) — route `/calendar/team`
Same header with the switch on "Team" and the Day/Week/Month/Agenda buttons; the mock shows Day with one column per person. Side panel: mini month and **People · 3 of 10** list with a remove X per person and one "Add people or teamspace" search (the one place to pick; max 10, the 11th is refused with a message). Column header: avatar and name. All-day band: that person's due rows (a row is "due" for a person when any Person column names them, plan D17). Events: details when Google shares them with the viewer, otherwise a hatched "Busy" block with its time. Nothing is clickable on a Busy block. Phone: one person at a time with a switcher (plan D11). Week/Month with several people is not defined by the PRD (Open question 9).

### 3.11 Phone agenda (`docs/calendar/mock/10-phone-agenda.png`) — under 768 px
Top bar: menu, month, **Today | Week** switch, gear (settings sheet). 7-chip week strip with dots on days with items (tap scrolls the list). List grouped by day, all-day first; each row: time, colour bar, title, source line; **Join** within 15 minutes of a Meet event; table items open the row peek with **Change date**. `+` floating button (the only create entry on phone; the header `New` is not drawn under 768). Pull to refresh; "Load earlier / Load later" at the ends. Bottom bar is the existing one (My day, Workspace, Meetings, More); how Calendar is reached is Open question 10. Offline: a line "Offline. Showing what was saved", create and Change date disabled.

### 3.12 Settings popover (gear) — no PNG, contents only
One popover with: Week starts on (Monday/Sunday), Show weekends, Show declined events, Working hours (seven day rows with toggle and two 15-minute pickers), Default calendar for new events, Show a second time zone, and the Meet-on-by-default and event-length defaults from plan T8. Nothing here duplicates a header control (the default view is not offered; Open question 11).

---

## 4. One action, one place (duplicate-button proof)

"Gesture" rows are keyboard or pointer gestures on the grid; they are not buttons. A table row lists the **only** button or menu item for the action on the Calendar page.

| Action | The ONE control | Also reachable by (not buttons) |
|---|---|---|
| Go to today | Header `Today` | Key `T` |
| Previous / next range | Header `‹` `›` | Keys `←` `→`, `J`/`K` (§7) |
| Jump to a date | Mini month date | none |
| Change view | Header Day/Week/Month/Agenda | Keys `D W M A` |
| Switch to Team calendar | Header `My calendar | Team` switch | none |
| Create anything | Header `+ New` (opens quick create) | Click or drag an empty slot, key `N`; phone: `+` floating button instead of `New` |
| Choose Event / Meeting / Task | Segmented control inside quick create | none |
| Open the full event form | `All details` in quick create | Edit in the drawer (edit mode of the same dialog) |
| Save an event | `Save` in the dialog (create) / dialog (edit) | `Enter` in quick create |
| Edit a Google event | `Edit` icon in the drawer header | Double-click is not defined |
| Delete a Google event | `Delete` icon in the drawer header | none |
| Join a Meet | `Join` in the drawer (and agenda / My day rows within 15 min) | none |
| Copy Meet link | `Copy link` in the drawer | none |
| Open in Google Calendar | Google logo icon in the drawer header | none |
| Move an event or row | Drag | Table item: `Change date` in its peek (the keyboard path); Google event: Edit |
| Resize | Drag the bottom (or right) edge | `Change date` / Edit |
| Undo a move | `Undo` in the toast | none |
| Refresh | Header Refresh icon (re-reads events and the calendar list, Open question 12) | Pull down on phone |
| Show or hide a Google calendar | Checkbox in the side panel | none |
| Recolour a calendar or source | Colour dot (calendar) / Edit source dialog (source) | none |
| Hide a table source for me | Checkbox beside the source | none |
| Add a table source | `+` beside "Tables" | `Show on calendar` in the table's own `•••` menu (a different screen) |
| Edit / Stop showing / Remove a source | Source `…` menu | none |
| Fix a broken source | `Fix` beside the source | none |
| Push a source to Google | Source `…` ▸ Push to Google calendar… | none |
| Stop pushing / see push status / retry a row | Source `…` menu ▸ Stop pushing / Push status; `Retry` beside a failed row | none |
| Working hours, week start, weekends, declined, defaults, second zone | Settings popover (gear) | none |
| Time zone (own) | Settings ▸ Preferences (7.8 area); the zone label under the header only links there | none |
| Reconnect Google | Banner `Reconnect` (and the status popover shows state only) | none |
| Create / edit / remove shared (push) calendars | Settings ▸ Calendar (Admin) | none |
| Pick people for Team | "Add people or teamspace" in the Team side panel | none |
| See the status of sync | Status line (read-only popover) | none |

Deliberate departures from the PRD's own action tables, to avoid duplicates (the owner should confirm): the **default view is not a second control under Settings** (PRD CA-1 lists both); **"Refresh calendars" is merged into the one Refresh** (PRD CA-9 lists it separately); **"New event" and the slot click share one popover** (PRD lists them as one row anyway); the **status line is read-only** (PRD says it opens details; actions stay on Refresh).

---

## 5. PRD coverage (CA-1 … CA-14)

| ID | Feature | Where it lives |
|---|---|---|
| CA-1 | Calendar page with Day/Week/Month/Agenda, side panel, mini month, status line, Refresh, Settings, drawer, "+N more", Reconnect banner | §3.1, 3.2, 3.3, 3.5, 3.12; states board (Reconnect) |
| CA-2 | Table dates on the calendar, "+ Add table", source list, colour, hide-for-me, Edit, Stop showing, Remove, Fix, "Show on calendar" in the table menu | §3.1 (Tables group), §3.7 |
| CA-3 | Open a row, drag, resize, 8-second Undo, CONFLICT, "Change date" | §3.1 (drag), row peek with Change date, §4; states board (Undo) |
| CA-4 | New/edit Google events: title, date, times, all day, guests, Find a time, Meet link, place, notes, repeat, calendar, This/All events, Delete with Tell guests, free/busy markers, working hours | §3.4, 3.5, 3.6, 3.12 |
| CA-5 | Push to a shared calendar: create/edit/check/take over/remove (Admin), push dialog, status, retry | §3.8, Settings ▸ Calendar |
| CA-6 | One-way push rules (all-day, ranges, overwrite) | Behaviour only; surfaces in §3.8 preview ("All day · date") and the push status counts. No extra UI |
| CA-7 | Sync inside 5 minutes | Behaviour; surfaces as the status line and Refresh |
| CA-8 | Saved view as source | §3.7 "Saved view" tab; broken-source Fix offers "use the whole table" |
| CA-9 | Choose calendars: checkbox, colour, reset colour, default calendar, refresh, 25 limit, push calendars greyed | §3.1 (My/Other calendars), §3.12 (default calendar), §4 (Refresh) |
| CA-10 | Time zones: personal zone, zone label, second zone, all-day fixed | §3.1 (label), §3.12 (second zone), Settings ▸ Preferences (zone) |
| CA-11 | Phone agenda | §3.11 |
| CA-12 | Undated rows side list | **Not built (Later).** Only the "N no date" count in §3.7 |
| CA-13 | My day | §3.9 |
| CA-14 | Team calendar | §3.10 |

---

## 6. States

Mocked in `docs/calendar/mock/11-states.png` unless noted. Loading uses skeleton shapes copied from the grid after 150 ms (DESIGN "Skeletons"), never spinners; the Refresh icon spins only while a refresh runs.

| State | Behaviour |
|---|---|
| First visit | "Connecting to Google Calendar…" in place of the grid until the first events arrive (about 10 s); table items already show |
| Loading a range | Skeleton blocks in the grid; cached ranges show at once |
| Empty | "Nothing scheduled" under Today with two links: "Connect a Google calendar" and "Add a table to the calendar" |
| No Google connection | Card: Google Calendar logo, "Connect your Google account to see your events", `Connect Google`; table items still show |
| Connection broken | Banner "Reconnect Google to refresh your events" with `Reconnect`; cached events greyed |
| Broken source | Red alert row in Tables with the reason and `Fix`; status line names it ("Content plan could not load"); everything else still draws |
| Source down or slow (4 s) | Same as above, no Fix, status line only |
| Truncated (2,000) | Info banner with the PRD sentence |
| Drag result | Toast "Moved to 8 Dec" + `Undo`, 8 s; a stale move shows "changed by someone else" (CONFLICT) and snaps back; a read-only row snaps back with "You can view this row but not change it" |
| Save error (Google or CONFLICT) | Dialog stays open with input kept; inline message; `Reload` for a conflict |
| Offline (phone) | Line "Offline. Showing what was saved"; create and Change date disabled |
| Guest or non-member | No Calendar item in the sidebar; direct URL gives FORBIDDEN |
| 26th calendar | LIMIT message from the PRD in a toast |
| No invitation mail path yet | Toast on save says guests are on the Google event but no mail went out (plan risk 3) until `gmail.send` is enabled |

---

## 7. Keyboard map

Active only when no text field has focus (PRD CA-1 logic 11). All registered in `src/lib/shortcuts.ts` so they appear in the shortcuts window and are editable (plan D10).

| Key | Action | Source |
|---|---|---|
| `D` `W` `M` `A` | Day, Week, Month, Agenda | PRD |
| `T` | Today | PRD |
| `←` `→` | Previous, next range | PRD |
| `N` | New (opens quick create) | PRD ("N for new event") |
| `C` | Same as `N` | Open question 2 (Google and Notion Calendar use `C`) |
| `J` / `K` | Next / previous range | Open question 2 (Google); not PRD |
| `Esc` | Close popover, drawer or dialog; focus returns to the opener | Plan D10 / 7.3 QA rule |
| `Enter` | Save in quick create | Convention |
| `⌘K` | Existing global palette (no calendar-specific commands unless Open question 6 is yes) | Existing |
| `?` / `⌘/` | Existing shortcuts window | Existing |

Keyboard path for every drag: open the item, then `Change date` (rows) or `Edit` (events). Grid navigation inside the time grid: arrow keys move focus between events in day order, `Enter` opens the drawer (FullCalendar's event elements are focusable; verify in the build).

---

## 8. Accessibility

- Every item has a text label (title, time, source); colour never carries meaning alone (glyphs, dashes, hatching, strike-through).
- All icon buttons have tooltips and `aria-label`s; the view and scope switches are `role="radiogroup"`-style segmented controls with `aria-checked`.
- Focus ring: 3 px accent ring at 35 %. Dialogs trap focus and return it to the opener (7.3 QA rule); the drawer returns focus to the clicked item.
- Contrast: tag ink tokens are ≥ 4.5:1 on their fills in both themes (DESIGN); the now line and "Busy" hatching are decorative and have text.
- Touch targets 44 px on phone (top bar, chips, rows, FAB 56).
- `prefers-reduced-motion` and Settings ▸ Motion: popovers and drag settle become fades or nothing.
- Time announcements use the viewer's zone and name it ("11:00 to 12:00 India Standard Time").
- Live region announces "Moved to 8 Dec. Undo" for the toast.

---

## 9. Permissions (PRD CA-1..CA-14, plan D8)

| Capability | Owner | Admin | Member | Guest (client) |
|---|---|---|---|---|
| See the Calendar item and page, My day, Team calendar | yes | yes | yes | **no** (item hidden, FORBIDDEN on direct call) |
| Connect own Google, show/hide/recolour own calendars | yes | yes | yes | no |
| Read another person's Google events (cache) | no | **no** | no | no (nobody, Admin included) |
| See another person's schedule in Team | as the viewer, through Google's own sharing; "Busy" otherwise | same | same | no |
| Create, edit, delete own Google events (`can_edit` from Google) | yes | yes | yes | no |
| Add a table source (Full access on that table) | yes | yes | if Full access | no |
| See a source and its rows | only rows the person can open; the source name hidden if the table is not openable | same | same | no |
| Hide a source for me | yes | yes | yes | no |
| Drag or change a row date (Edit on that row; not a formula date) | yes | yes | if Edit | no |
| Stop showing / Remove a source | creator or Full access | yes | if Full access | no |
| Create, edit sharing, Check now, Take over, Remove a push calendar | yes | yes | **no** | no |
| Start or stop pushing a source (Full access on the table and a calendar from the Admin list) | yes | yes | if Full access | no |
| Set own time zone and calendar settings | yes | yes | yes | no |

Everything is checked on the server for every call; the UI only hides what the server would refuse. Guests must also lose the existing sidebar "My day" and bottom-bar "My day" items (they point at the same data); today the item is drawn for everyone, to be verified in T12.

---

## 10. Reuse (existing) and new components

**Reuse as is:**
`src/components/ui/{Button, Segmented, Dialog (Dialog, Sheet, DialogClose), Popover, Tooltip, DatePicker (DatePicker, DateField, parseTime), Switch, Avatar, Kbd, Skeleton, ServiceLogo, UndoStatus (useUndo), Input}`; `src/components/meetings/start/{ScheduleDialog, PeopleSelect, AttendeePicker}` (Meeting tab and the Guests box reuse the people search; check that `ScheduleDialog` accepts a prefilled time, Open question 13); `src/components/database/RowPeek.tsx` (row drawer; gains the one `Change date` button); `src/lib/views/calendar.ts` (date maths: `rowDateSpan`, `placeRowsOnDays`, `dropDate`, `todayIn`, week/month grids); `src/server/views.ts` (`runView` with a date window); `setCell` in `src/server/database-actions.ts`; `src/lib/recurrence.ts` (for plan P4 later); `src/lib/props/registry.ts` (`OPTION_COLORS`, tag colour tokens `COLOR_VAR`, `TAG_BG`, `TAG_INK`); `src/lib/shortcuts.ts`; Shell nav (`Shell.tsx` already has Calendar and My day); the Meet and invitation code in `src/server/meetings/{platforms,invite}.ts`; `src/lib/people-search.ts`; the existing `/meetings/calendar` page stays (rule 2).

**New (plan T0-T13 names, plus the sharing points that remove repeated code):**
- `CalendarGrid` (FullCalendar wrapper, one skin) — also used by the table's calendar view last (T14).
- **`CalendarItem`** — the single renderer for Google event, table item, meeting and Busy block, used by Week, Month, Agenda, My day, Team and the phone. (Not in the plan; added so five screens do not each draw items.)
- **`AgendaList`** — one grouped-by-day list used by the Agenda view, the phone agenda and My day. (The plan has `PhoneAgenda` and `MyDay` separately; they should share this list.)
- `CalendarHeader`, `MiniMonth`, `StatusLine`, `SettingsMenu`, `EventDrawer`, `RowDrawer`, `EventDialog`, `GuestsBox`, `WorkingHours`, `ZoneLabel`, `SecondZone`, `GoogleCalendarList`, `SourceList`, `AddSourceDialog`, `PushDialog`, `PushStatus`, `WeekStrip`, `PhoneAgenda`, `MyDay`, `TeamCalendar`, `PeopleColumns` (plan).
- **`QuickCreate`** popover (Event/Meeting/Task) — needed for plan P2; small, hands off to `EventDialog`, `ScheduleDialog` and `addRow`.
- Hooks: `useCalendarRange`, `useRowDrag`, `useEventDrag`, `useOnline` (plan).

---

## 11. FullCalendar: what it gives and what is custom

| Need | FullCalendar (MIT plugins) | Custom |
|---|---|---|
| Day / week / month grids, all-day band, now line, business-hours shading, overlap layout, `+N more` | Yes | Restyle to tokens (§2) |
| Drag to select, drag and resize events | Yes (`selectable`, `editable`) | Undo toast, optimistic update, CONFLICT handling, "This / All events" ask |
| Named time zone | luxon plugin | Second time-zone column (custom gutter); all-day items fixed by date |
| Apple-like look | No | All CSS: tinted fills with a left bar, 8 px radii, hairlines, system font, today circle, weekday caps. With v6 this is overriding `.fc-*`; with v7 it is the new theme system (Open question 1) |
| Quick-create popover | Gives the callback only | `QuickCreate` anchored with `Popover` |
| `+N more` popover | Built in, hard to skin | Replace via `moreLinkClick` with our `Popover` |
| Mini month | No | `MiniMonth` |
| Team columns (one per person) | **No: resource time grid is premium (paid or AGPL)** | Custom `PeopleColumns` (≤ 10 columns, one day) sharing `CalendarItem` and the time-grid CSS (Open question 9) |
| Agenda / phone list | `list` view exists but no week strip, Join, pull to refresh | Custom `AgendaList` (so the `list` plugin may not be needed) |
| Drag on phone | Long-press works | PRD says no drag on phone; disable, use `Change date` |

---

## 12. Open questions (nothing here is assumed; defaults shown are PRD-literal or smallest)

1. **FullCalendar v6 or v7?** The plan and PRD say v6; v7 shipped 19 Jun 2026 with a theme system, a different DOM and no `fc-*` classes, installed with `@7` [11]. v7 may make the Apple-like skin cheaper (Tailwind-friendly themes), v6 is what the plan was written against. Package names for the luxon plugin and React wrapper in v7 were not verified (site blocked). Suggest a one-hour spike before T0. Needs an owner decision on the version.
2. **Create key: `N` (PRD) or `C` (Google, Notion Calendar)?** And the `J`/`K` range keys. Default drawn: `N` only plus the PRD keys; `C` and `J/K` are listed in §7 as opt-in additions. Adding them is a rule-1 extra.
3. **Quick-create popover plus full dialog.** The PRD says click or drag on an empty slot opens the New event dialog. HANDOFF asks for "click or hover to add events, meetings and tasks" and plan P2 says "offer Event, Meeting or Task". The popover is the smallest way to offer the three; it makes two event-creation surfaces (popover, dialog). Is that acceptable, or should the slot click open the full dialog with a three-way choice at its top?
4. **Task creation from a slot.** The PRD is silent on: which table when several sources are on (default drawn: last used), whether the person needs Add-row permission on that table, which fields besides title and date, and where the new row opens afterwards. Needs the owner's rules.
5. **Hover "+" on an empty slot (plan P5)** is in the draft as the way to satisfy "hover to add". Confirm or drop.
6. **Command palette and typed quick-add.** Notion Calendar's ⌘K command menu and Fantastical-style typed entry ("Lunch with Rhea Tue 1pm") are the biggest ease-of-use wins found in research. Neither is in the PRD. Should calendar commands (New event, Go to date, Switch view) be added to the existing ⌘K palette, and should a typed sentence create an event? Not designed.
7. **Month view: clicking a day number.** Google goes to that day's Day view; PRD silent. Default drawn: nothing happens.
8. **"Join" on My day.** PRD gives the 15-minute Join rule for the phone agenda only. Drawn on My day too (it reuses the same list). Confirm.
9. **Team calendar shape.** Only "one column per person" is specified. Which views apply (Day only as drawn; Week with 10 people is unreadable), whether the viewer is always column one, how a teamspace expands (its members who have Calendar), and whether people from a private teamspace the viewer cannot open may be added. Also **FullCalendar's per-person columns need a premium plugin**, so this is a custom grid (§11); confirm that is acceptable.
10. **How the phone reaches Calendar.** The bottom bar in DESIGN is My day, Workspace, Meetings, More. Is Calendar under More? And the plan (contradiction 3) says phone Calendar "Today" shows the My day list: that would put the same list behind two entries. Default drawn: Calendar's phone agenda is its own page (Today | Week) reusing `AgendaList`; My day stays its own tab.
11. **Default view.** PRD CA-1 lists it both on the four-button switch and "also under Settings". One control (the switch, remembered) is drawn. Confirm.
12. **Refresh vs "Refresh calendars".** Merged into one header Refresh that re-reads events and the calendar list (PRD lists two). Confirm.
13. **Meeting tab hand-off.** The Schedule dialog today takes a `startContext` and a platform; whether it can accept a prefilled start and end was not verified in this read-only pass. If not, the Meeting tab needs a small prop added to `ScheduleDialog`.
14. **Narrow desktop (768-1023 px).** The PRD only specifies phone (< 768). Default drawn: the side panel collapses behind a header toggle below 1100 px. This adds a control the PRD does not list; alternative is to keep it fixed and let the grid shrink.
15. **Delete "Tell guests".** PRD: Delete asks "Tell guests / Don't tell". With the accepted Q2 (mail from the organiser's Gmail, `sendUpdates=none`) the choice becomes "PBS sends a cancellation from your Gmail or not". Wording of the choice and what happens before `gmail.send` is enabled need confirming.
16. **Completing a row in My day.** PRD gives no done state for rows (and 7.3 has the same open question). No checkbox is drawn.
17. **Colour of PBS meetings.** The PRD does not give meetings a colour. Drawn teal with a video glyph; confirm or choose a rule (e.g. per teamspace).
18. **Sidebar "My day" for guests.** Today the nav item may render for everyone; guests must not get it (§9). Confirm this is the intended fix, in T12.
19. **Dark theme and density settings** were not rendered; confirm acceptance by token reuse alone, or ask for dark mockups.
