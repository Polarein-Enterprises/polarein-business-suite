# Calendar (7.4): what it does and where it lives

Status as of 21 Dec 2026. Built on branch `claude/hardening-7.3-7.4` (draft PR #39). **Nothing has been checked against real Google.** Every Google call is tested against a fake. See `PRD-CHECK.md` for the item-by-item status and `ADMIN.md` for the setup steps.

The PRD is `docs/spec/7.4.md`. The plan is `docs/spec/7.4-build-plan.md`. The owner's answers of 21 Dec are in `docs/spec/7.4-decisions.md` and win where they differ from the plan. The approved design and mockups are in `DESIGN-7.4.md` and `mock/`.

## What it does

- **Calendar** (`/calendar`): your Google events and the dates of PBS tables on one grid. Views: Day, Week, Month, Agenda. Keys: `D W M A T`, `N` or `C` for a new event, arrows or `J`/`K` for the next and previous range.
- **Table dates on the calendar.** A table, or a saved view of a table, is added as a source. Its rows with a date show as items. Open a row in a drawer, drag it to a new day or time, resize it, or press **Change date**. Every move has an 8-second Undo.
- **Google events.** Create, change, move and delete them in PBS, with guests, a Meet link, a place, notes and repeat. Free and busy markers, **Find a time**, working hours.
- **Quick create.** Click or drag on an empty slot: Event, Meeting or Task. Planned PBS meetings show on the grid as their own items.
- **Choose calendars.** Tick which of your Google calendars to show. Up to 25.
- **My day** (`/my-day`): today's meetings, Google events, rows due today and overdue, and your undated rows changed this week.
- **Team calendar** (`/calendar/team`): one day, one column per person, up to 10 people.
- **Phone agenda.** Under 768 px the Calendar is an agenda with Today and Week.
- **Time zones.** A zone per person (`general.timezone`), a zone label under the header and an optional second zone column.
- **Push to a shared Google calendar.** Admins create shared calendars. A table's dates are pushed there one way. Edits made in Google are overwritten.
- **Commands.** New event, Go to date and Switch view in the ⌘K palette. Typed quick-add ("Lunch with Rhea Tue 1pm") creates an event.

## The pieces and their files

| Piece | Files |
|---|---|
| Calendar page and grid | `src/components/calendar/CalendarPage.tsx`, `CalendarGrid.tsx` (FullCalendar v7), `CalendarHeader.tsx`, `MiniMonth.tsx`, `StatusLine.tsx`, `SettingsMenu.tsx`, `calendar.css` |
| Page data | `src/server/calendar/range.ts`, `src/server/calendar-actions.ts`, `src/components/calendar/useCalendarRange.ts` |
| Google access | `src/server/calendar/google.ts` (`calendarFetch`: refresh, backoff, reconnect), `src/server/meetings/platforms.ts` (scope), `src/lib/calendar/tz.ts` |
| Choose calendars | `src/server/calendar/shown.ts`, `src/server/calendar-google-actions.ts`, `GoogleCalendarList.tsx` |
| Google events | `src/server/calendar/events.ts`, `freebusy.ts`, `src/server/calendar-event-actions.ts`, `EventDialog.tsx`, `EventDrawer.tsx`, `GuestsBox.tsx`, `WorkingHours.tsx`, `useEventDrag.ts`, `src/lib/calendar/slots.ts`, `repeat.ts`, `event-body.ts`, `map-event.ts` |
| Table sources | `src/server/calendar/sources.ts`, `rows.ts`, `src/server/calendar-source-actions.ts`, `SourceList.tsx`, `AddSourceDialog.tsx` |
| Open and move rows | `src/server/calendar/move-row.ts`, `src/server/calendar-row-actions.ts`, `RowDrawer.tsx`, `useRowDrag.ts`, `src/lib/calendar/move.ts` |
| Push | `src/server/calendar/push.ts`, `push-calendars.ts`, `src/server/calendar-push-actions.ts`, `PushDialog.tsx`, `PushStatus.tsx`, `src/components/settings/CalendarSettings.tsx`, `src/lib/calendar/push-payload.ts` |
| Inbound sync | `src/server/calendar/sync.ts`, `server/calendar-sync.ts`, `src/app/api/google/calendar/notify/[workspaceId]/route.ts` |
| Outbound worker | `server/calendar-push.ts` |
| My day | `src/server/calendar/my-day.ts`, `src/server/calendar-myday-actions.ts`, `MyDay.tsx`, `src/lib/calendar/my-day.ts`, route `src/app/(app)/my-day/page.tsx` |
| Team calendar | `src/server/calendar/team.ts`, `src/server/calendar-team-actions.ts`, `TeamCalendar.tsx`, `PeopleColumns.tsx`, route `src/app/(app)/calendar/team/page.tsx` |
| Phone agenda | `PhoneAgenda.tsx`, `WeekStrip.tsx`, `useOnline.ts`, `src/lib/calendar/agenda.ts` |
| Commands | `src/server/calendar-palette-actions.ts`, `src/components/calendar/palette-commands.ts`, `src/lib/calendar/quick-add.ts` |
| Shared | `src/server/calendar/core.ts` (guest gate), `action.ts` (one wrapper for every action), `src/lib/calendar/config.ts` (limits), `contracts.ts`, `src/lib/shortcuts.ts` (keys) |

The routes: `/calendar`, `/calendar/team`, `/my-day`, and Settings ▸ Organisation ▸ Calendar (Admins).

## Data tables

One migration, `docs/migrations/7.4-calendar.sql`, mirrored in `src/server/db/schema.ts`. It only creates tables and indexes. Dropping the seven tables undoes it.

| Table | Holds |
|---|---|
| `google_calendars` | Each person's Google calendars: shown or not, colour, sync state |
| `calendar_events` | The cache of each person's Google events (90 days back, 400 ahead) |
| `calendar_sources` | A table or saved view shown on the calendar, with its date fields and colour |
| `calendar_push_calendars` | The shared Google calendars Admins made for pushed dates |
| `calendar_push_items` | One row per pushed table row: its Google event, state and retries |
| `calendar_prefs` | A person's calendar settings (week start, weekends, second zone, defaults) |
| `calendar_working_hours` | A person's working hours |

Not stored: the Team calendar (read live from Google, kept 60 seconds in memory), My day (a query), and the person's time zone (a key in `users.settings`).

## Workers

Two loops start inside the **collab** process (`server/collab.ts`). They are not separate containers. **A change to either needs a collab restart** (`ADMIN.md`).

| Worker | Does |
|---|---|
| `server/calendar-sync.ts` | Every minute: sweeps removed people and lost connections, starts new ones, reads calendars older than `CALENDAR_POLL_MINUTES`. Hourly: renews Google notification channels. Daily: purges deleted events, refreshes calendar lists. Sundays 03:00 UTC: rolls the sync window. |
| `server/calendar-push.ts` | Every minute: picks up changed rows of pushed tables and pushes what is due. Every 5th minute: retries what is waiting. Nightly, once per calendar: compares with Google and repairs. |

Both catch and log their own errors. A restart loses nothing; all state is in Postgres.

## Environment

| Variable | Meaning |
|---|---|
| `CALENDAR_POLL_MINUTES` | How often a calendar is re-read. Default 3. Anything that is not a positive number falls back to 3. |
| `CALENDAR_WEBHOOK_URL` | Public **https** address where Google can reach PBS. Empty means polling only, which still meets the 5-minute promise. |
| `APP_URL` | Public address of PBS. Pushed events carry a link back to the row, built from it. Without it the link is left out in production. |

`.env.example` lists the first two. Google client ID and secret are the ones from Keys & connections (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` as fallback).

## Security rules

- **Guests (clients) have no Calendar.** No tab, no My day, and a direct call is refused (`requireCalendarUser`).
- **Your Google events are yours.** Reads filter by your own user in SQL. No role, Admin included, reads another person's events. The Team calendar asks Google live as the viewer; other people's events show details only if Google shares them, otherwise "Busy".
- **Table access is never widened.** A source shows only the rows the viewer can open, at the viewer's own access. A source's name is hidden from people who cannot open the table. Adding a source needs Full access on the table. Moving a date needs Edit on the row.
- **Push is Admin-only.** Only Admins create, share, take over or remove a shared calendar. A source can only push to a calendar on the Admin's list. Pushed events carry no guests and no reminders, and never go to anyone's personal calendar.
- **No mail from Google.** Every Google event call uses `sendUpdates=none`, and every share call uses `sendNotifications=false`. Invitations, updates and cancellations are sent by PBS from the **organiser's own Gmail** (`gmail.send`), so they sit in that person's Sent folder. Without Gmail sending connected, the event still saves with its guests, no mail goes out, and the dialog says so.
- **Writes use the person's own connection.** A 401 from Google marks it as needing a reconnect and shows the Reconnect banner.

## Limits

Range at most 62 days. 2,000 events per range and 1,000 items per source, each with a banner past the limit. 25 shown calendars. 10 people on the Team calendar. Each table source loads with a 4-second limit. These are constants in `src/lib/calendar/config.ts`.

## Tests

Pure logic: `src/lib/calendar/*.test.ts`. Against a fake Google and Postgres: `src/server/calendar/*.db.test.ts`, run one file at a time, for example `pnpm exec tsx --env-file=.env --test src/server/calendar/push.db.test.ts`. Every Google call in a test goes to a fake. No test sends mail.

## Not done

See `PRD-CHECK.md`: CA-12 (undated rows side list) is not built, T14 (the table's own calendar view on the shared grid) is not done, and nothing has been tried against real Google.
