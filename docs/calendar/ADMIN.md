# Calendar: admin guide

Status as of 21 Dec 2026. **Nothing has been checked against real Google.** The steps come from the code and from Google's console. Check them against the live console when you do them. Live checks create events in the owner's own Google account; do them only with the owner's OK.

**Never commit keys.** Enter Google's client ID and secret in the app (Settings ▸ Organisation ▸ Keys & connections), not in files that go to git.

## 1. Google Cloud (the owner does this)

Use the same Google Cloud project and OAuth client as Meetings (`docs/meetings/ADMIN.md`, "Google Meet and Calendar").

1. In **APIs & Services ▸ Library**, make sure the **Google Calendar API** is enabled. The Gmail API too, for sending invitations.
2. In **OAuth consent screen ▸ Data access (Scopes)**, add the full Calendar scope:
   `https://www.googleapis.com/auth/calendar`
   It replaces `calendar.events`. The old scope cannot list calendars, read free and busy, or create and share the deadlines calendar.
3. Add `https://www.googleapis.com/auth/gmail.send` if it is not there yet. It lets PBS send invitations and cancellations from each organiser's own Gmail. Without it, events with guests save but no mail goes out. (`docs/HANDOFF.md` §4.1 has the history.)
4. Keep the existing scopes (`meetings.space.created`).
5. Save. If the app is External and in testing, each person must be a test user.
6. The redirect address stays the one Meetings already uses: `{APP_URL}/api/connections/google/callback`.

## 2. Everyone reconnects Google once

The new scope reaches a person only when they connect again.

1. Open **Calendar** (or My day, or the Connect button beside Google Meet when scheduling a meeting).
2. Press **Connect Google** (or **Reconnect** on the banner) and accept the permissions on Google's one screen. That single consent covers Calendar, Meet and Gmail; nobody needs a Google Cloud project of their own. Settings ▸ Organisation ▸ Keys & connections is for owners and admins only.

Until they do, the Calendar page shows **Reconnect Google to refresh your events**, with the cached events greyed. Table items still show. Tell people before you restart the stack.

## 3. Optional: Google notifications (webhook)

Without this the calendar polls every `CALENDAR_POLL_MINUTES` (default 3), which meets the 5-minute promise. A webhook makes changes arrive in seconds.

1. Set `CALENDAR_WEBHOOK_URL` in `.env` to the public address of PBS. **It must be https**, and Google must be able to reach it. A plain http or localhost address is ignored and the calendar polls.
2. Restart the stack (section 5).

Google cannot reach a local machine, so this cannot be tested on a laptop. The notification address is `/api/google/calendar/notify/<workspaceId>`.

Also set `APP_URL` to the public address, with no trailing slash. Pushed events link back to the table row with it.

## 4. Apply the migration to the live database

Needed once, before the first start of the new code. The file only creates tables and indexes and is safe to run twice (`create table if not exists`).

```bash
export DOCKER_HOST=unix://$HOME/.colima/default/docker.sock
docker exec -i pbs-db-1 psql -U pbs -d pbs < docs/migrations/7.4-calendar.sql
```

Check:

```bash
docker exec pbs-db-1 psql -U pbs -d pbs -Atc "select count(*) from information_schema.tables where table_name in ('google_calendars','calendar_events','calendar_sources','calendar_push_calendars','calendar_push_items','calendar_prefs','calendar_working_hours')"
```

It must print 7.

If 7.3 sharing is not applied yet, apply `docs/migrations/7.3-share-groups.sql` the same way first.

Undo: drop the seven calendar tables. Nothing else uses them.

## 5. Restart the stack

The calendar workers run inside the `collab` process, so **collab must be restarted** for a change to take effect, and `web` for the pages. The image is built from committed code (`docs/HANDOFF.md` §8, "Rebuild and restart the live app").

1. Make sure Aman is not in a meeting and no meeting job is running:
   ```bash
   docker exec pbs-db-1 psql -U pbs -d pbs -Atc "select count(*) from meeting_jobs where status in ('queued','running')"
   ```
   It must print 0.
2. Build and tag the image as in §8 of the handoff, then:
   ```bash
   docker compose up -d --no-build web collab
   ```
3. Look for the two workers in the collab log:
   ```bash
   docker logs pbs-collab-1 2>&1 | grep -i "calendar"
   ```
   Lines start with `[calendar-sync]` and `[calendar-push]`. Errors are logged there and never stop collab.

An environment change (`CALENDAR_POLL_MINUTES`, `CALENDAR_WEBHOOK_URL`, `APP_URL`) also needs `docker compose up -d web collab`.

## 6. Shared calendars for pushed dates (an Admin does this in the app)

Settings ▸ Organisation ▸ Calendar (Admins only).

1. **Create** a calendar, for example "Deadlines", and choose who can see it. PBS creates it in the Admin's Google account and shares it. No sharing mail is sent.
2. Open a table's ••• menu, **Push to Google calendar**, preview, **Start**. Rows with a date become events in that calendar only. Dates are one way: a change made in Google is overwritten by the nightly check.
3. **Check now** compares a calendar with Google at once and repairs it. **Take over** is offered when the owner has left. **Remove** deletes the calendar's pushed events.
4. **Push status** on the source's menu lists failed rows with the reason and **Retry**.

If the owner's Google connection is lost, pushing to their calendar stops, and Admins get one inbox note a day.

## 7. Troubleshooting

| What you see | Cause and fix |
|---|---|
| Banner "Reconnect Google" | The person's connection expired or lacks the new scope. They reconnect (section 2). |
| No events from one person | Check that they reconnected and that the calendar is ticked in the side panel. |
| Events slow to arrive | Webhook off means up to 3 minutes. Check the `[calendar-sync]` log lines. |
| Pushed row missing in Google | Open Push status for the source. Press **Check now** on the calendar. |
| Calendar tab missing | The person is a guest. Guests have no Calendar. |
