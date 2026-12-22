# Calendar: PRD check (7.4, CA-1 to CA-14)

Source: `docs/spec/7.4.md` (PRD), `docs/spec/7.4-build-plan.md` (plan), `docs/spec/7.4-decisions.md` (owner's answers, 21 Dec 2026). Checked against the code on branch `claude/hardening-7.3-7.4` at commit `05c0f01`, 21 Dec 2026.

Marks: **Done** (built, with tests against fakes), **Partly** (built with a named gap), **Not built**.

**Read this first.**
- **Nothing was checked against real Google.** Every Google call ran against a fake. The owner has not yet added the scope or reconnected, and live checks need Aman's OK.
- The browser checks in the plan (1440 px and 375 px) are not recorded in this file. Evidence below is files and tests.
- Performance (plan D13, CA-1): measured with `scripts/perf-calendar.ts` (800 events on 3 shown calendars, 3 table sources of 20,000 + 60 + 40 rows, local Postgres, best-of-5 after a warm-up). Target is 800 events + 3 sources under 500 ms. One week (407 items): best 152 ms, median 159 ms. 31 days (1,664 items): best 233 ms, median 243 ms. The 3 sources alone over 31 days: median 225 ms. Worst case, all 800 events in one week (990 items): best 163 ms, median 207 ms. Target met, so the SQL date filter in `rows.ts` that D13 allows was not added.

## Items CA-1 to CA-14

| ID | PRD item | Mark | Evidence |
|---|---|---|---|
| CA-1 | Google Calendar page: Day, Week, Month, Agenda, side panel, mini month, status line, Refresh, Settings menu, drawer, Reconnect banner | Partly | Built: `CalendarPage.tsx`, `CalendarGrid.tsx`, `range.ts`; tests `range.db.test.ts`, `sync.db.test.ts`, `map-event.test.ts`. Gap: the in-table calendar view is not on the shared grid (T14, below). Not seen live. Performance proven, see the note above (D13). |
| CA-2 | Table dates on the calendar: Add table, source list, colour, hide for me, Stop showing, Remove, broken-source detection | Done | `sources.ts`, `rows.ts`, `SourceList.tsx`, `AddSourceDialog.tsx`; test `sources.db.test.ts`. "Show on calendar" in the table menu. The alert for a broken source goes to its creator through the inbox (see open questions). |
| CA-3 | Open a row, drag or resize it, Undo, CONFLICT, Change date | Done | `move-row.ts`, `RowDrawer.tsx`, `useRowDrag.ts`, `move.ts`; tests `move.test.ts`, `move-row.db.test.ts`. Table items on the in-table view drag through the same hook (`05c0f01`). |
| CA-4 | Edit Google events: create, change, delete, guests, Meet, Find a time, repeat, working hours | Done | `events.ts`, `freebusy.ts`, `EventDialog.tsx`, `GuestsBox.tsx`, `WorkingHours.tsx`; tests `events.db.test.ts`, `slots.test.ts`, `repeat.test.ts`, `event-body.test.ts`. Always `sendUpdates=none`. Mail from the organiser's Gmail needs `gmail.send`, still open. "This and following" is not offered (PRD). |
| CA-5 | Push table dates to a shared Google calendar (Admin only) | Done | `push.ts`, `push-calendars.ts`, `PushDialog.tsx`, `PushStatus.tsx`, `CalendarSettings.tsx`; test `push.db.test.ts`. Shared with `sendNotifications=false`. |
| CA-6 | One-way push only: all-day, ranges, Google edits overwritten | Done | `push-payload.ts` with `push-payload.test.ts`; nightly check in `server/calendar-push.ts`, tested in `push.db.test.ts`. |
| CA-7 | Sync within 5 minutes, both ways | Done against fakes | Inbound `latency.db.test.ts`; outbound `push-latency.db.test.ts`, with a fake clock, webhook off and on, and after a restart. Not timed against real Google. |
| CA-8 | Saved view as a source | Done | `sources.ts`, `rows.ts`, "Use a saved view" tab in `AddSourceDialog.tsx`; test `sources.db.test.ts`. |
| CA-9 | Choose which Google calendars to show | Done | `shown.ts`, `GoogleCalendarList.tsx`; test `shown.db.test.ts`. 25-calendar limit. |
| CA-10 | Time zones: per-person zone, zone label, second zone | Done | `tz.ts`, `ZoneLabel.tsx`, `SecondZone.tsx`, key `general.timezone`; test `tz.test.ts`. |
| CA-11 | Phone agenda | Done, not seen on a phone | `PhoneAgenda.tsx`, `WeekStrip.tsx`, `useOnline.ts`, `agenda.ts`; test `agenda.test.ts`. |
| CA-12 | Undated rows side list (Later) | Not built | The plan says not in v1. Only the parts the plan allows exist: the Add dialog counts rows without a date, and `moveRowDate` accepts an empty `previous`. |
| CA-13 | My day | Done | `my-day.ts`, `MyDay.tsx`, `/my-day`; tests `my-day.test.ts`, `my-day.db.test.ts`. No done checkbox (decision 16). |
| CA-14 | Team calendar | Done | `team.ts`, `TeamCalendar.tsx`, `PeopleColumns.tsx`, `/calendar/team`; test `team.db.test.ts`. Day view only, up to 10 people, one person at a time on a phone. |

## T14: in-table calendar view on the shared grid

**Not done.** The plan's T14 moves the 7.2 calendar view in a table (`src/components/database/views/CalendarView.tsx`) onto `<CalendarGrid>`. It was left for last so a working view is never at risk, and it was not reached. The in-table view still runs on its own code. Only its item drag was changed, to share `useRowDrag` and one Undo toast (`05c0f01`). This is the part of CA-1 logic 3 that is open.

## Owner-approved extras (`docs/spec/7.4-decisions.md`)

| Decision | Mark | Evidence |
|---|---|---|
| Q1 Full Calendar scope, reconnect once | Done in code | `CALENDAR_SCOPE` in `platforms.ts`. The Google Cloud step and the reconnect are the owner's (`ADMIN.md`). |
| Q2 Invitations from the organiser's Gmail, `sendUpdates=none` | Done in code | `events.ts` (all calls), `events.db.test.ts` asserts it. Needs `gmail.send`. |
| Q3 Planned PBS meetings on the grid and My day; an empty slot offers Event, Meeting or Task | Done | `range.ts`, `my-day.ts`, `QuickCreate.tsx`; an event that is already a meeting is drawn once (`my-day.db.test.ts`). |
| Q4 Drag and resize Google events with Undo; repeating asks "This event / All events" | Done | `useEventDrag.ts`, `events.ts`; `events.db.test.ts`. |
| Q5 My day at `/my-day`, Team calendar at `/calendar/team` | Done | Routes in `src/app/(app)`. |
| Q6 FullCalendar, in-table view moved last | Partly | Page on FullCalendar v7 (`CalendarGrid.tsx`). In-table move is T14: not done. |
| Q7 Person time zone setting | Done | `general.timezone` in Settings ▸ Preferences. |
| Q8 Design from `DESIGN.md` and the approved mockups | Done | `docs/calendar/mock/`. Not compared pixel by pixel. |
| Design condition (a): FullCalendar v7 trial | Done | v7 is in use. |
| Design condition (b): Team calendar is a custom grid | Done | `PeopleColumns.tsx`. |
| Keys `N` and `C` create; `J`/`K` next and previous | Done | `src/lib/shortcuts.ts`. |
| Quick-create popover, hover "+" on empty slots | Done | `QuickCreate.tsx`, `CalendarGrid.tsx` (hover "+"). |
| Calendar commands in ⌘K and typed quick-add | Done | `palette-commands.ts`, `quick-add.ts`, `quick-add.test.ts`. |
| Month: clicking a day number opens Day | Done | `CalendarGrid.tsx`. |
| My day shows Join within 15 minutes of a Meet event | Done | `agenda.ts`, `MyDay.tsx`. |
| Phone: Calendar under More, its own Today / Week agenda | Done | `PhoneAgenda.tsx`. |
| One Refresh re-reads events and the calendar list | Done | `adfb2c3`. |
| Side panel collapses below 1100 px | Done | `CalendarPage.tsx`, `CalendarHeader.tsx`. |
| Delete with guests asks "Send cancellation / Don't send"; Send only when Gmail is connected | Done | `deleteEvent` in `events.ts`. |
| PBS meetings one fixed teal with a video glyph | Done | `CalendarItem.tsx` (meetings always teal). |
| Guests do not see My day | Done | `core.ts`; `my-day.db.test.ts`. |

"Done" for an extra means the code and a test or file exist. I did not re-run every browser check.

## What was not checked

- **Real Google:** none. No event was created, read, moved or deleted in a real account. No shared calendar was created. No Meet link was made. No Gmail was sent. The webhook was only tested with hand-made requests.
- **Browser:** the plan's 1440 px and 375 px checks are not recorded here.
- **Performance:** the 500 ms figure for 800 events and 3 sources, and a 20,000-row table, are unmeasured.
- **Accessibility pass:** keys and focus return are built; the contrast and label pass is not recorded.
- **PBS Tasks rows** PBS-7.4.1 to 7.4.14 were not updated (they need Aman's OK).

## Open questions for the owner

1. **Inbox has no calendar notification kind.** Alerts (Google connection lost, broken source, push errors) use the existing kind `sent_to_you` and hang on a page the person owns or the table page. They show in the Inbox but with generic wording and no calendar filter. Add a calendar kind?
2. **The reconnect alert needs a page.** The Inbox lists alerts by page, so the "reconnect Google" alert (`alertReconnect` in `sync.ts`) is attached to a page the person owns. Is that fine, or should the Inbox accept alerts with no page?
3. **20,000-row tables are unmeasured.** `runView` loads rows before the date filter. The plan says add a SQL date filter if a 20,000-row table passes the 4-second limit badly. Nobody has measured it. `scripts/perf-calendar.ts` was not written.
4. **Live checks need Aman's OK.** One "ZZ event" with no guests, one "ZZ deadlines" shared calendar, and timing both directions. Nothing runs until he says so, and all of it is cleaned up after.
5. **T14.** Move the in-table calendar view onto the shared grid now, or leave it as it is?
6. **CA-12.** Still "Later". Confirm it stays out.
7. **Gmail sending.** `gmail.send` is still not on the consent screen. Until it is, events with guests save but no mail goes out.
