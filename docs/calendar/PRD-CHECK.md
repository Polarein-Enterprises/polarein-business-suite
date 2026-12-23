# Calendar: PRD check (7.4, CA-1 to CA-14)

Source: `docs/spec/7.4.md` (PRD), `docs/spec/7.4-build-plan.md` (plan), `docs/spec/7.4-decisions.md` (owner's answers, 21 Dec 2026). Checked against the code on branch `claude/hardening-7.3-7.4` at commit `c9bd347`, 21 Dec 2026. Re-read 23 Dec 2026: every named source file exists; the CA-6 path was corrected. No behaviour was re-tested.

Marks: **Done** (built, with tests against fakes or a browser check), **Partly** (built with a named gap), **Not built**.

**Read this first.**
- **Nothing was checked against real Google.** Every Google call ran against a fake. The owner has not yet added the Calendar scope and `gmail.send`, or had everyone reconnect. Live checks need Aman's OK.
- The browser checks are summarised in "Browser checks" below. They ran in a sandbox with a fake Google.
- Performance (plan D13, CA-1): measured with `scripts/perf-calendar.ts` (800 events on 3 shown calendars, 3 table sources of 20,000 + 60 + 40 rows, local Postgres, best-of-5 after a warm-up). Target is 800 events + 3 sources under 500 ms. One week (407 items): best 152 ms, median 159 ms. 31 days (1,664 items): best 233 ms, median 243 ms. The 3 sources alone over 31 days: median 225 ms. Worst case, all 800 events in one week (990 items): best 163 ms, median 207 ms. Target met, so the SQL date filter in `rows.ts` that D13 allows was not added. The figures are from local Postgres, not the Docker database.

## Items CA-1 to CA-14

| ID | PRD item | Mark | Evidence |
|---|---|---|---|
| CA-1 | Google Calendar page: Day, Week, Month, side panel, mini month, status line, Settings menu, drawer, Reconnect banner. The Agenda tab and the Refresh button were removed on purpose (Rohit's review, 21 Dec, `fccfd8f`; live updates replace Refresh) | Done | Built: `CalendarPage.tsx`, `CalendarGrid.tsx`, `range.ts`; tests `range.db.test.ts`, `sync.db.test.ts`, `map-event.test.ts`. The in-table calendar view now uses the same grid (T14, `d869527`). Performance proven, see the note above (D13). Not seen on a real phone. |
| CA-2 | Table dates on the calendar: Add table, source list, colour, hide for me, Stop showing, Remove, broken-source detection | Done | `sources.ts`, `rows.ts`, `SourceList.tsx`, `AddSourceDialog.tsx`; test `sources.db.test.ts`. "Show on calendar" in the table menu. The alert for a broken source goes to its creator through the inbox (see open questions). |
| CA-3 | Open a row, drag or resize it, Undo, CONFLICT, Change date | Done | `move-row.ts`, `RowDrawer.tsx`, `useRowDrag.ts`, `move.ts`; tests `move.test.ts`, `move-row.db.test.ts`. The Calendar page's table items drag through `useRowDrag` and share one Undo toast (`05c0f01`). The in-table view drags through the shared grid (`d869527`). |
| CA-4 | Edit Google events: create, change, delete, guests, Meet, Find a time, repeat, working hours | Done | `events.ts`, `freebusy.ts`, `EventDialog.tsx`, `GuestsBox.tsx`, `WorkingHours.tsx`; tests `events.db.test.ts`, `slots.test.ts`, `repeat.test.ts`, `event-body.test.ts`. Always `sendUpdates=none`. Mail from the organiser's Gmail needs `gmail.send`, still open. "This and following" is not offered (PRD). |
| CA-5 | Push table dates to a shared Google calendar (Admin only) | Done | `push.ts`, `push-calendars.ts`, `PushDialog.tsx`, `PushStatus.tsx`, `CalendarSettings.tsx`; test `push.db.test.ts`. Shared with `sendNotifications=false`. The push worker was not run in the QA pass. |
| CA-6 | One-way push only: all-day, ranges, Google edits overwritten | Done | `push-payload.ts` with `push-payload.test.ts`; nightly check in `src/server/calendar/push.ts` (section "nightly check"), tested in `src/server/calendar/push.db.test.ts`. |
| CA-7 | Sync within 5 minutes, both ways | Done against fakes | Inbound `latency.db.test.ts`; outbound `push-latency.db.test.ts`, with a fake clock, webhook off and on, and after a restart. Not timed against real Google. |
| CA-8 | Saved view as a source | Done | `sources.ts`, `rows.ts`, "Use a saved view" tab in `AddSourceDialog.tsx`; test `sources.db.test.ts`. |
| CA-9 | Choose which Google calendars to show | Done | `shown.ts`, `GoogleCalendarList.tsx`; test `shown.db.test.ts`. 25-calendar limit. |
| CA-10 | Time zones: per-person zone, zone label, second zone | Done | `tz.ts`, `ZoneLabel.tsx`, `SecondZone.tsx`, key `general.timezone`; test `tz.test.ts`. |
| CA-11 | Phone agenda | Done, not seen on a phone | `PhoneAgenda.tsx`, `WeekStrip.tsx`, `useOnline.ts`, `agenda.ts`; test `agenda.test.ts`. |
| CA-12 | Undated rows side list ("Later" before decision 20) | Done, not browser-checked | Decision 20 (21 Dec) puts it in 7.4. `c9bd347`: `UndatedPanel.tsx` opens from the "Undated" button in `CalendarHeader.tsx`. Rows are grouped by source, 50 per page, with a title filter. The source ticks reuse `calendar_prefs.hidden_source_ids`, so they also hide that source on the grid. A row dropped on the grid goes through `moveRowDate` with an empty previous date. If someone dated it meanwhile, the server returns CONFLICT. Undo clears the date. Locked rows show grey with a lock. On a phone it is an icon button and a full-screen list. Tapping a row opens the row drawer, with "Change date". Test: `move-row.db.test.ts`. |
| CA-13 | My day | Done | `my-day.ts`, `MyDay.tsx`, `/my-day`; tests `my-day.test.ts`, `my-day.db.test.ts`. No done checkbox (decision 16). |
| CA-14 | Team calendar | Done | `team.ts`, `TeamCalendar.tsx`, `PeopleColumns.tsx`, `/calendar/team`; test `team.db.test.ts`. Day view only, up to 10 people, one person at a time on a phone. The per-person task table (decision 21) does not change this. The phone shows each person once (`492114a`). |

## T14: in-table calendar view on the shared grid

**Done** (`d869527`). The 7.2 calendar view in a table now renders on `<CalendarGrid>`.

- `src/components/database/views/CalendarView.tsx` is a small dynamic wrapper. It loads `CalendarViewImpl.tsx`, and FullCalendar loads only when a calendar view is shown.
- The rest of the view's code is in `CalendarViewImpl.tsx`.
- **Kept:** all features of the old view. Drag and resize use the shared hook and one Undo toast.
- **Changed:** a new "New row today" button on phones (when the table is writable).
- **Kept (owner, 21 Dec: "keep today"):** the phone agenda always shows today; with no rows it reads "No rows today".
- **Not verified:** the view embedded in a page, and clicking Undo.
- `src/lib/views/calendar.test.ts` has never existed. The view has no unit test of its own.

## Owner-approved extras (`docs/spec/7.4-decisions.md`)

| Decision | Mark | Evidence |
|---|---|---|
| Q1 Full Calendar scope, reconnect once | Done in code | `CALENDAR_SCOPE` in `platforms.ts`. The Google Cloud step and the reconnect are the owner's (`ADMIN.md`). |
| Q2 Invitations from the organiser's Gmail, `sendUpdates=none` | Done in code | `events.ts` (all calls), `events.db.test.ts` asserts it. Needs `gmail.send`. |
| Q3 Planned PBS meetings on the grid and My day; an empty slot offers Event, Meeting or Task | Done | `range.ts`, `my-day.ts`, `QuickCreate.tsx`; an event that is already a meeting is drawn once (`my-day.db.test.ts`). A meeting from a slot keeps the typed title (`98f4f1a`). |
| Q4 Drag and resize Google events with Undo; repeating asks "This event / All events" | Done | `useEventDrag.ts`, `events.ts`; `events.db.test.ts`. |
| Q5 My day at `/my-day`, Team calendar at `/calendar/team` | Done | Routes in `src/app/(app)`. |
| Q6 FullCalendar, in-table view moved last | Done | Page on FullCalendar v7 (`CalendarGrid.tsx`). The in-table view moved onto the grid in T14 (`d869527`). |
| Q7 Person time zone setting | Done | `general.timezone` in Settings ▸ Preferences. |
| Q8 Design from `DESIGN.md` and the approved mockups | Done | `docs/calendar/mock/`. Not compared pixel by pixel. |
| Design condition (a): FullCalendar v7 trial | Done | v7 is in use. |
| Design condition (b): Team calendar is a custom grid | Done | `PeopleColumns.tsx`. |
| Keys `N` and `C` create; `J`/`K` next and previous | Done | `src/lib/shortcuts.ts`. |
| Quick-create popover, hover "+" on empty slots | Done | `QuickCreate.tsx`, `CalendarGrid.tsx` (hover "+"). |
| Calendar commands in ⌘K and typed quick-add | Done | `palette-commands.ts`, `quick-add.ts`, `quick-add.test.ts`. Typed quick-add refreshes an open Calendar page (`66f8b81`). |
| Month: clicking a day number opens Day | Done | `CalendarGrid.tsx`. |
| My day shows Join within 15 minutes of a Meet event | Done | `agenda.ts`, `MyDay.tsx`. |
| Phone: Calendar under More, its own Today / Week agenda | Done | `PhoneAgenda.tsx`. |
| One Refresh re-reads events and the calendar list | Removed | Replaced by live updates (21 Dec review, `fccfd8f`). |
| Side panel collapses below 1100 px | Done | `CalendarPage.tsx`, `CalendarHeader.tsx`. |
| Delete with guests asks "Send cancellation / Don't send"; Send only when Gmail is connected | Done | `deleteEvent` in `events.ts`. |
| PBS meetings one fixed teal with a video glyph | Done | `CalendarItem.tsx` (meetings always teal). |
| Guests do not see My day | Done | `core.ts`; `my-day.db.test.ts`. |
| Decision 20: CA-12 built in 7.4 | Done | See CA-12. |
| Decision 21: a Task from an empty slot goes to one table per person, chosen in the calendar settings gear | Done | `calendar_prefs.task_source_id` (`docs/migrations/7.4-calendar-task-table.sql`, `src/server/db/schema.ts`); `TaskTableSelect.tsx` in `SettingsMenu.tsx`; the slot popover has no picker (`QuickCreate.tsx`, `492114a`). A task opens in the row peek (`66f8b81`). |

"Done" for an extra means the code and a test or file exist, or the browser check in "Browser checks" passed.

## Browser checks

Run on 21 Dec 2026 in a sandbox with a fake Google. Nothing called real Google, Anthropic or Gmail. The checks ran against `f6a333e` unless noted.

**Passed:**
- Step-1 checks at 375 px: one top bar, Working hours fits, drawer Edit, Delete and Open in Google work, plain text.
- Desktop, member: all views, quick create, drag and Undo for events and rows, repeating This / All, keys N, C, J, K, second zone, settings, ⌘K commands, My day, Team (the 11th person is refused).
- Admin: created a shared calendar and started pushing work against the fake. The push worker itself was not run.
- Guest: every calendar route redirects. No calendar entry in the nav, the More sheet or ⌘K.

**Not checked:**
- Phone: add a table source, quick-create a Task or Meeting, the side panel toggle, ⌘K.
- A full admin click-through.
- The actual push to Google.
- CA-12 in the browser: the locked-row look, dropping onto Day and Month views, touch drag, the phone bottom-offset fix.
- T14: the view embedded in a page, and clicking Undo.

## What was not checked

- **Real Google:** none. No event was created, read, moved or deleted in a real account. No shared calendar was created. No Meet link was made. No Gmail was sent. The webhook was only tested with hand-made requests.
- **Performance on the live database:** the D13 figures are from local Postgres. The Docker database was not timed.
- **Accessibility pass:** keys and focus return are built; the contrast and label pass is not recorded.
- **PBS Tasks rows** PBS-7.4.1 to 7.4.14 were not updated (they need Aman's OK).

## Open questions for the owner

1. **Inbox has no calendar notification kind.** Alerts (Google connection lost, broken source, push errors) use the existing kind `sent_to_you` and hang on a page the person owns or the table page. They show in the Inbox but with generic wording and no calendar filter. Add a calendar kind?
2. **The reconnect alert needs a page.** The Inbox lists alerts by page, so the "reconnect Google" alert (`alertReconnect` in `sync.ts`) is attached to a page the person owns. Is that fine, or should the Inbox accept alerts with no page?
3. **Live checks need Aman's OK.** One "ZZ event" with no guests, one "ZZ deadlines" shared calendar, and timing both directions. Nothing runs until he says so, and all of it is cleaned up after.
4. **Gmail sending.** `gmail.send` is still not on the consent screen. Until it is, events with guests save but no mail goes out.
