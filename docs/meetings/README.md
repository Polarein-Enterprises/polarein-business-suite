# Meetings: user guide

Status as of 16 Dec 2026 (phases A to F built). Several features need keys that are not set yet. The section "Not available yet" lists them. Admins set keys; see `ADMIN.md`.

## What Meetings does

- Plans, starts, records and writes up meetings in one place.
- Records while you take notes, and writes the transcript after you stop.
- Writes AI notes: summary, key points, decisions, action items and open questions.
- Turns action items into rows in each teamspace's task table, after you review them.
- Creates a video link on Jitsi, Google Meet, Zoom or Teams.
- Shares a meeting with people, teamspaces and clients, with limits you choose.

Without any keys you can still take notes, add decisions and action items by hand, create Jitsi links, share meetings and send action items to tasks.

## Start a meeting

Open **Meetings** and press **New meeting**. The arrow next to the button lists the video link choices.

| Choice | What it needs | If it is not ready |
|---|---|---|
| Jitsi | Nothing | Always works |
| Google Meet | An admin sets up Google, and you connect your Google account | Shows **Connect Google** |
| Zoom | An admin sets up Zoom | Shows **Add keys in Settings** (admins) or a plain message (others) |
| Microsoft Teams | An admin sets up Microsoft | Same as Zoom |
| No video link (in person) | Nothing | Always works |

The main button uses your default platform. The organisation sets that default; the admin default is Jitsi. Your last choice is remembered in this browser.

### Where the meeting lives (context)

| Context | Who can open it |
|---|---|
| Teamspace | Every member of the teamspace, including people added later, at their teamspace role. Leaving the teamspace removes access. Guests in a teamspace get nothing from it. |
| Page or row (a client, deal or task) | By default, everyone who can open that page can view the meeting's summary and action items. If the page is shared with a guest, or is restricted (for example salary data), the default is invitees only. You can change it for each meeting. |
| Client | Invitees only. Guests linked to the client can be invited. Never automatic. |
| Personal | You, the attendees, and anyone you share with. |

A calendar event cannot be a meeting's context yet (see "Not available yet").

### Start now or later

- **Start** begins a meeting now. Recording starts only when you agree to the consent notice.
- **Notes only** writes notes without recording audio.
- **Upload recording** adds an existing audio file. The transcript is written once a speech key is set.
- The **Phone call** tab in Upload says the phone connector is not set up yet.

## Schedule, reschedule, cancel and move

- **Schedule** (press `S`, or use the button) sets the title, place, date, start time, length, type, video link, attendees and agenda. Times use the workspace time zone. Past times are refused. There are no repeating meetings.
- **Reschedule** (More menu) changes the time or title. For Google, Zoom and Teams links, the change is pushed to the provider. If the provider fails, your change is kept and the link shows what was not updated. A later sync clears the message.
- **Cancel** (More menu) cancels the meeting. For Zoom and Google, the provider meeting is deleted. Teams cannot delete these meetings through PBS, so the link simply stops being used.
- **Move** changes where the meeting lives (click the context chip). Before you confirm, the dialog shows who gains and who loses access. Only the owner can move a meeting. Attendees and explicit shares stay. Action items already sent stay where they are.
- **Begin recording** starts a scheduled meeting. It asks for the consent tick first. Nothing records on its own.
- If someone deletes or declines your Google event, PBS cancels the meeting. This check covers your own Google meetings that start within 48 hours.

### Join links

The link chip shows **Copy**, **Open**, **Share**, **Regenerate**, **Change platform** and **Remove**.

- The **Join** button appears 15 minutes before the start, runs until the planned end, and stays while the meeting is live.
- Drag the link chip onto attendees to invite them. They get an in-app note.
- Only people who can open the meeting see the link.

## Attendees

Use the people picker like a Mac list:

| Action | Keys or mouse |
|---|---|
| Pick one | Click |
| Add or remove one | Cmd or Ctrl plus click |
| Pick a range | Shift plus click |
| Pick all visible | Cmd or Ctrl plus A |
| Move the selection | Shift plus arrow keys |
| Toggle the focused person | Space |

You can add a whole teamspace in one click. Clients are marked with a badge.

### Roles

| Role | What it means |
|---|---|
| Owner | Full control: share, change owner, move, delete, audio |
| Editor | Edits notes, transcript, summary and action items |
| Attendee | Members can edit. Guests and external people see only what their scope allows. |
| Viewer | Sees the summary and the parts the scope allows |

Older "host" entries show as Editor.

### RSVP and owner transfer

- Each attendee can answer **Yes**, **Maybe** or **No**. You can answer from the meeting page or the Inbox note.
- The owner can transfer ownership from the More menu.
- You can add a client by email. This adds an invitation in the app. No email is sent.
- Admins can take over a meeting. The take-over is written to the admin log.

## Sharing with clients and guests

Open **Share** on the meeting.

- Share with people, with a teamspace, or copy the link. The link opens only for people who already have access. There is no public link.
- For each person, choose what they see:

| Part | Default for a guest |
|---|---|
| Summary | Always on |
| Action items | On |
| Agenda and place | On |
| Join link | On (visible only while scheduled or live) |
| Attendee names | On |
| Enhanced notes | Off |
| Transcript | Off |
| Audio | Off (the dialog warns that audio contains everyone's voice) |

- Set an end date if the share should stop on a day.
- **View as client** shows the meeting as that guest would see it, before you share.
- Removing a share ends access at once.
- Teamspace shares never reach a guest account.
- An outside person with no account is an external attendee. Nothing is sent to them unless you press **Email the link**. That button appears only when email is set up, and it is never automatic.

### Organisation limits (Settings, Security)

| Setting | Default | Effect |
|---|---|---|
| Allow guests | On | Off stops new guest invitations. Existing guests keep access. |
| Members can share with guests | On | Off means only owners and admins can share with a guest. |
| Highest access for guests | Comment | Caps what any guest can get on a page or meeting. |

## Notes, transcript and AI notes

- **Notes** is the notepad. Type while the meeting runs.
- **Enhance** merges your notes with the transcript. AI blocks are marked, and you can keep or remove each one.
- **Transcript** lines show the speaker. Click a speaker to name them. You can label "Us" and "Them". Attendees show their company from their email domain.
- Edit a transcript line at any time. You can revert the edit.
- **Pause** and **Resume** work during the meeting.
- **Regenerate** writes a new version of the AI notes. Text you edited is marked and kept as a new version.
- Audio is deleted after the retention period set by the organisation, once the owner confirms. The owner or an admin can extend it or delete it now.

### AI notes need an Anthropic key

Without the key, the Summary tab shows "AI notes need an Anthropic key" with a link. Nothing is written. Your own notes, decisions, questions and action items still work.

With the key, each meeting gets:

| Part | Notes |
|---|---|
| Title | Used only if you left the title blank |
| Summary | One to three sentences |
| Key points | The result in bold, with one sentence |
| Decisions | Only things agreed. A suggestion nobody accepted is not a decision. |
| Action items | Each has an owner (if said), due date (if said) and priority (if stated) |
| Open questions | Questions left unanswered |
| Discussion | An outline by subject, with details as sub-points. Each point has a clock time that opens the transcript at that line. |

The exact template: `NOTES-TEMPLATE.md`.

### Note types

The note type adds sections after the common part. Pick a template in Start, or change the type with the **Type** menu on the Notes tab. If you pick nothing, rules choose the type (for example, a client guest in the room means a client call).

| Type | Extra sections |
|---|---|
| Standup | Done since last time, Doing next, Blockers |
| Review | What was reviewed, Feedback and changes asked, Approved, Needs rework |
| Client call | Client asks, What we promised, Open commercial points, Next step and date |
| Planning | Goals, Scope in, Scope out, Estimates and owners, Risks and dependencies |
| One-to-one | Updates, Feedback given, Feedback received, Growth and goals, Follow-ups |
| Retro | What went well, What did not, Ideas, Agreed experiments |
| General | Discussion by topic only |

### Export PDF

More menu, then **Export PDF**. The browser prints the page. The file contains only what you may see, without the transcript unless you chose to add it (asked once, then Settings ▸ Organisation ▸ Meetings ▸ Your notes). A client's file has no transcript or private notes. The export is recorded in the audit log.

## Decisions, action items and tasks

### Review and create tasks

1. After the notes are ready, open the **Action items** tab and press **Review and create tasks**. You can also add items by hand.
2. For each item, check the assignee, teamspace, due date and priority. PBS suggests these. Edit any of them inline, or dismiss the item.
3. Press **Confirm and create tasks**. One confirm can create rows in several teamspaces.

### Where each item goes

PBS picks the teamspace in this order:

1. The meeting's own teamspace.
2. A project or client name in the item that matches a teamspace you can see.
3. The assignee's teamspaces, if exactly one fits. Otherwise the first one with a task table.
4. None. You choose.

The review step shows a short reason, for example "Meeting is in Vareeka; Neha is a member."

Each teamspace needs a task table. An admin or owner maps it in the teamspace's Edit details. If there is none, you can:

- **Create a Tasks table** (owners and admins only), or
- **Send to another table**.

Items without a table stay in review with a plain message. They are never lost.

### Your access to the destination

- If you can edit the destination teamspace, the rows are created at once.
- If you cannot, nothing is created. The item becomes a suggestion to a teamspace owner or admin, who sees **Accept** or **Dismiss** in their Inbox.
- An assignee gets an in-app notice when a task is created for them, even if they were not in the meeting.
- An assignee who cannot see the teamspace is refused at review, with a message.
- Pressing Confirm twice does not create duplicates.

### Finding the rows

- Each task row has a "From meeting" link back to the meeting. The link opens the exact transcript line when there is one.
- The table shows a **New from meetings today** strip above the normal rows. It lists rows created from meetings today. Your saved views and sorts do not change. The strip can be collapsed for each view.

## Meetings home

Open **Meetings** from the sidebar.

| Part | What it shows |
|---|---|
| Live now | Meetings that are recording |
| Today | Today's meetings |
| Upcoming | Scheduled meetings, by day |
| Recent | Past meetings by day. **Load more** shows older ones. |
| Rail: My action items | Open items assigned to you |
| Rail: Waiting for you | Notes to review and failed summaries |

### Filters

Mine or All I can see. Then context type, teamspace, platform and dates. Under **More**: type, person, status and page.

Row status chips: Scheduled, Live, Paused, Ended, Summary pending, Summary failed, Not held, Cancelled, Failed.

### Keyboard shortcuts

| Key | Action |
|---|---|
| `/` | Focus search |
| `N` | New meeting |
| `S` | Schedule a meeting |
| `J` or Down arrow | Next row (focus must be on a row) |
| `K` or Up arrow | Previous row |

Shortcuts do nothing while you type in a field or a dialog.

### Search

Search matches titles, notes, summaries, transcripts and speaker names. Speaker search finds the first line a speaker said. Meetings also appear in the command palette, which opens the matching line.

### Calendar week view and .ics

- **Meetings, Calendar** shows a Monday to Sunday week of meetings you can open (up to 50).
- **Add to calendar (.ics)** on a meeting downloads an invitation file. The file lists no attendees, so your calendar app invites nobody.

### Ask across meetings

A box on the Meetings home answers questions from past meetings you can open. Each answer cites numbered passages. If nothing matches, it says "I couldn't find that in your meetings."

- Without an Anthropic key, you see the matching passages and a note that answers need the key.
- An admin can turn this off.
- Guests cannot use it.

### Trash

Deleted meetings go to **Trash**. You can **Restore** a meeting or **Delete forever**. Delete forever cannot be undone.

## Settings each person chooses

- **Settings, Notifications, Ask me to record planned meetings** (off by default). A pop-up appears before a meeting you planned starts, with a link to Begin recording. It never starts recording on its own.

## Not available yet

### Deferred in the checklist

| ID | What | Why |
|---|---|---|
| MT-9 | Real-recording comparison of English, Hindi and Hinglish speech | Needs speech keys and real recordings. The script `scripts/stt-compare.ts` is ready. |
| MT-15 | Timing targets (words in 3 seconds, notes in 2 minutes) | Needs real speech and AI keys to measure. |
| MT-20 | Native phone app | A separate project. The web app works in phone browsers. |
| MT-21 | Voice profiles | Done: local sherpa speaker model, no external service. |
| MT-22 | Phone calls become meetings automatically | Stub only. The phone connector is a separate module (7.9). Upload still works. |

### Not built

| Item | Why |
|---|---|
| Repeating meetings | The PRD has none. Recurring Calendar events will create meetings later. |
| Present and Edit toggle | Meetings are not editor pages. |
| Calendar events as a context | The calendar event tables (7.4) do not exist yet. |
| Sync of events made in other calendar apps | Waits for 7.4. |
| Instant Meet links with no calendar event | Not built. Meet links come from calendar events. |
| Google calendar invitations | Off by design. Google does not email attendees (`sendUpdates=none`). |
| Personal Microsoft connection | Teams links come from one organisation app. |
| Share button on the Start dialog | Use Share on the meeting page. |
| Email limits (25 per click, 30 per hour) | Waits. Email goes only to people who already have access. |

Each deferred item waits on a key, a service or another module. None is missing code that can be written now.
