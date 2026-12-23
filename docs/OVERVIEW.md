# PBS: what it does and what was tested (23 Dec 2026)

**State:** modules 7.1 to 7.9 are built and in GitHub. Nothing from 7.8 or 7.9 is live yet. The Meetings module (7.3) counts as done only after one real meeting has been checked.

## A day in PBS

1. **Sign in** with Google. Home shows recent pages, tasks and the day's meetings. Each organisation sees only its own data.
2. **Write:** pages with text, files, tables, charts, comments and mentions, together with others at the same time. Old versions can be restored.
3. **Track work** in tables: grid, board, list, calendar, timeline, workload and gallery, with formulas, links between tables, forms and imports. Private columns stay hidden everywhere.
4. **Meet:** schedule with a Google Meet, Zoom or Teams link, record, and get a transcript with speakers. AI notes and action items become tasks. The recording is deleted once it's transcribed.
5. **Plan** in the calendar: meetings, tasks and Google Calendar in one place.
6. **Use Google Drive:** link files, browse folders, and create Docs, Sheets and Slides from a page.
7. **Share with clients:** they see only what was shared with them, and you can look at a page as they see it.
8. **Find and follow:** search, Inbox, phone notifications, and an API for other programs.
9. **Automate:** reminders and workflows, with Slack, GitHub, TallyPrime, webhooks, phone calls and WhatsApp.
10. **Run it:** installer, updates with a backup first, daily database dumps, health checks, export and import.

## What was tested

| Area | Result |
|---|---|
| Automatic tests | About 1,200 quick tests and 636 database tests pass |
| Clicking through the app | Every module, on computer and phone size, as owner and client; over 400 checks on Home, pages and the editor alone; faults found were fixed |
| Security | Organisations kept apart, access without permission refused, with and without the extra database separation |
| Scale | 50,000 pages: Home in 0.27 s (before: 0.79 s). Timeline with 20,000 rows: 0.3 to 0.6 s |
| Update from the live version | About 4,000 pages, no data lost |
| Transcriber | 22 Hinglish clips: about 16.5% of words wrong |
| Independent review | 42 rounds; no serious fault open |

## Not proven yet

- A real meeting, real Google accounts, and any connector with a real account
- Real phones with the on-screen keyboard, and phone notifications
- Installing on a rented server
- Backups stay on the same server and don't include uploaded files, so the host's own backups are needed

**Verdict:** ready for a supervised pilot after the steps in `docs/GO-LIVE.md`, not yet for a first firm on its own.
