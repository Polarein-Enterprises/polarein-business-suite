# Meetings: PRD check (7.3, MT-1 to MT-22)

Source: `docs/spec/7.3.md` (PRD), `docs/spec/7.3-build-plan.md` (section 12 final status), checked against the code on branch 7.3, 16 Dec 2026; updated 18 Dec 2026 (see the section at the end).
Marks: **Present** (built as the PRD says), **Built now** (was missing, built in the UX pass), **Excluded** (needs a paid key or an outside service; kept out on purpose), **Different** (built another way; reason given).

## Items MT-1 to MT-22

| ID | PRD item | Mark | Where / note |
|---|---|---|---|
| MT-1 | Meetings section, Start at top, newest first, filters, Trash, Load more | Present | `list/MeetingsHome.tsx`. View simplified (Upcoming / Past tabs, 2 visible filters, the rest under More filters). Every PRD filter is still there: Type, Person, Project or client, Status, Mine / All. Trash link sits at the bottom of the list, as the PRD says. |
| MT-2 | Live transcript and notepad side by side | Present | `live/LiveMeeting.tsx` |
| MT-3 | Enhance merges notes with transcript, AI marked | Present | `meeting/Notes.tsx`; needs the Anthropic key to run |
| MT-4 | Summary: key points, decisions, action items (plus title, TL;DR, open questions, follow-ups) | Present | `meeting/Summary.tsx` |
| MT-5 | Templates per meeting type | Present | Settings, Organisation, Meetings |
| MT-6 | In-person via device mic | Present | `live/capture.ts`, `live/recorder.ts` |
| MT-7 | Speakers: separate, name in one click, Us / Them, company from email domain | Present | `meeting/Transcript.tsx`; voices are separated at Stop on the machine (sherpa-onnx), no speech key needed |
| MT-8 | Upload a recording | Present | `start/UploadDialog.tsx` (now in the New meeting menu) |
| MT-9 | English, Hindi, Hinglish speech comparison | Excluded | Needs speech keys and real recordings. `scripts/stt-compare.ts` is ready. |
| MT-10 | Date, attendees, type, link to project or client | Present | Details tab. Date of a held meeting is now editable (Built now, below). |
| MT-11 | Action items to tasks in any table | Present | `meeting/ActionItems.tsx`, `meeting/ReviewTasks.tsx` |
| MT-12 | Search by title, notes, transcript, speaker | Present | Search box, palette. No 7.7 index exists to feed (live search instead). |
| MT-13 | Share by link, what-they-can-see, PDF export | Present | `meeting/MeetingShare.tsx`, export under the ••• menu |
| MT-14 | Consent notice; audio deleted after period on confirm | Different | Consent notice as the PRD says. Audio is not kept for a period: it is deleted as soon as transcription and speaker separation finish (Aman's rule, 17 Dec); only the transcript stays. The one old recording kept on purpose is 343b84c3. | Start dialog, `meeting/Audio.tsx` |
| MT-15 | Timing targets (words in 3 s, notes in 2 min) | Excluded | Speech is local Whisper now; the notes need Aman's Claude key. Not measured. |
| MT-16 | No audio lost on drop; gaps marked | Present | `live/recorder.ts`, `live/safety-store.ts` (IndexedDB copy, 500 MB cap), `live/RecoverRecording.tsx` |
| MT-17 | Pause, resume, edit transcript, regenerate | Present | Live bar, Transcript tab, Notes tab |
| MT-18 | Prompt to record when a planned meeting begins | Present | In-app prompt for PBS-planned meetings (7.4 synced events arrive with 7.4) |
| MT-19 | Ask across past meetings | Present | `list/AskBox.tsx`; key-gated |
| MT-20 | Phone app | Excluded | Separate native project (decision D8); web app works in phone browsers |
| MT-21 | Voice profiles | Done | Enrolment and matching run locally on the sherpa speaker model; live and uploaded transcripts name matched people |
| MT-22 | Calls on company numbers become meetings | Excluded | Stub only (`POST /api/meetings/phone` answers 501); the phone connector is 7.9 AU-10 |

Counts (18 Dec): Present or done 18 (MT-21 is done), Different 1 (MT-14, audio), Excluded 4 (MT-9, MT-15, MT-20, MT-22).

## Options on the MT-1 feature card

| PRD option | Mark | Note |
|---|---|---|
| "Start new meeting" top right | Present | Button reads "New meeting"; menu: Start now, Schedule for later, Upload a recording |
| Load more | Present | Past tab |
| Search 300 ms, hit says where it matched, Transcript at mm:ss opens that line | Present | |
| Filter chips Type, Person, Project or client, Status, Mine / All | Different (view only) | Mine / All and Teamspace are visible; Type, Person, Project or client, Status, Context, Platform and dates are under More filters. Same query, same URL parameters. |
| Click a row opens the meeting | Present | |
| Title on the meeting page, saved on blur | Present | |
| Type on the meeting page asks "Also change the note sections?" (Keep sections / Switch sections) | Built now | `meeting/Details.tsx`; the server already supported `switchSections` |
| Attendees chip with people picker and outside names | Present | Details tab, Add people (header shows an avatar stack) |
| Project or client chip | Present | Details tab, Project |
| Date chip, date-time picker, moves the meeting in the list | Built now | Details tab, Date, for held meetings (planned ones use Reschedule). A held meeting cannot be dated in the future. |
| ••• menu, Delete with confirm | Present | "Move to Trash" in the ••• menu |
| Trash link at the bottom of the list, Restore | Present | |
| Meetings list in the "/" menu of a page | Present | `meeting_list` block |
| Grouping "Today, Yesterday, This week, then by month" | Different (older) | Grouped by day (Today, Tomorrow, Yesterday, weekday and date). Unchanged by this pass. |
| Recording badge, Failed with reason, "Page not available", "Untitled meeting" | Present | |

## Added after the PRD (kept, reachable, not new in this pass)

Scheduling before a meeting is held, guests and clients as invitees, context model (teamspace, page, client, personal), Jitsi, Google Meet, Zoom, Teams, Webex and "Other link" providers, repeating meetings, waiting room, reminders, transcribe prompt, dial-in, .ics export, structured note types, task routing per teamspace, Keys and connections. See `DECISIONS.md` (D1 to D30) and `PROVIDERS.md`. Not built by design: calendar events as a context (needs 7.4), Present / Edit toggle.

## Where each option sits after the UX pass

| Screen | Visible | Behind a control |
|---|---|---|
| Meetings list | Search, Upcoming / Past, Mine / All, Teamspace, New meeting, Calendar | More filters (Context, Platform, Type, Person, Status, Project or client, dates, Clear); Trash at the bottom |
| Schedule dialog | Title, date, start, length, video platform (and link for "Other"), attendees | More options: kind, type, place or dial-in, where it lives, agenda, clients, repeat, reminder, time zone, waiting room, transcribe prompt |
| Start dialog | Title, video link, how it is recorded, consent | More options: attendees, clients, where it lives, waiting room, capture help |
| Meeting page | Title, time, place, avatars, Join, Start transcribing, Share, ••• | Tabs: Notes, Transcript, Action items, Details (agenda, join link, type, language, project, owner, attendees, audio retention). Link options and ••• hold the rare actions. |

## One create entry point, no duplicate actions (PBS-7.3)
- /meetings "Nothing planned" state: removed its "Schedule a meeting" button (New meeting menu in the header covers it; S shortcut kept).
- /meetings empty state: removed "Start a meeting" button (header New meeting is always visible when the person can start).
- /meetings filtered-empty state: removed "Clear filters" button (the "Clear" button sits in the filter bar).
- Meeting page Details tab: removed "Open" on the video link (the header "Join" button opens it).
- Meeting page More menu: removed "Move to another place..." (the where-it-lives chip in the header moves it).
- Schedule dialog: removed "Type" select (server uses the workspace default type when none is sent; the type stays editable in the meeting page Details tab).
- Schedule dialog: removed "Copy recording notice for the call chat"; it now lives once in the meeting page More menu.
- Start dialog: removed "Type" and "Language" selects (server uses the workspace's most used type, same rule as Schedule, and the template or workspace default language; the default is now "Automatic", which Whisper detects for English, Hindi and Hinglish). Both stay editable on the meeting page and in Settings.
- Start dialog: removed "Copy recording notice for the call chat"; it lives once in the meeting page More menu.

## 18 Dec 2026 update

- **Done:** adding or removing an attendee on a planned Google Meet meeting updates the calendar event (`pushAttendees`, sendUpdates=none, no mail from Google or PBS; ••• Send invitation emails people). "Version history" of the notes page is offered to everyone who can edit the meeting, not only the owner.
- **Schedule dialog:** the "Kind of meeting" select (Video call, In person, Phone) is not the PRD's meeting type (template) and it is how an in-person or dial-in meeting is planned, so it stays. The type select is already gone (see above).
- **Built on Aman's 18 Dec decision ("implement every logic of notes as the claudes note taker does"; beyond the PRD, recorded in `INSTRUCTIONS.md` section 15):**
  - Action items are one list. Each checkbox on the notes page is linked by block id to its Action items row (the Next steps copy and the Full notes copy both). Ticking on the page marks the item done in the tab (collab hook `server/meeting-actions-sync.ts`); ticking in the tab (`setActionDone`) ticks both boxes on the page, and is undone if the page can't be reached. `done_at` is separate from Proposed / Sent / Dismissed (migration `7.3-action-item-done.sql`).
  - Action lines read "Task · @Owner · date · mm:ss": owner chip, due date, and a timestamp that opens the transcript there.
  - @names become person chips only for attendees and workspace members; unknown names stay text. Chips from the notes generator carry `by = notes-generator` and never notify (`personMentions` skips them); a person typing @name notifies as before.
  - Regenerate keeps matching items (same row, id, tick); done, sent, dismissed and hand-added items are never dropped; only unmatched, unticked AI items are replaced.
  - Not done: editing an item's text in the tab does not rewrite its line on the page; free-form edits to the page body are replaced by Regenerate (the old body stays in History).
- **Notes about the PRD:** the PRD's separate Summary and Enhanced tabs are now one notes page (the meeting's own page, editable and shared like any page; History holds earlier versions). `listSummaryVersions` and `setCurrentSummary` still exist on the server.
- **Page History restore** (`restorePageVersion`, 7.1) is checked: `requireVersion` calls `requirePage`, which needs edit access by default, so viewers cannot restore.

## 17 Dec 2026 update

- **Gaps fixed** (`8e7ae66`, `91e7438`): notes-only meetings can be summarized and end ready; Try again on a failed upload; Enhance retries for 30 minutes; Add destination inside Send to tasks; Add to project page in the menu; default attendees in the template editor; warning 10 minutes before the max recording length; transcript toggles (text size, auto-scroll, timestamps, Show edits, Jump to latest); Stop confirm only under 30 s; Switch microphone; 5 s no-frames gap in the gateway; keep-screen-on note.
- **Restart needed:** the max-length warning and the gateway gap live in the collab process.
- **Not browser-tested yet.**
- **Still open:** consent default wording (still says audio is kept N days); "More filters" and "Link options" folds against the keep-all-visible rule; chunking for 2-hour meetings; share to groups; about 10 dead wrapper functions in `src/server/meeting-actions.ts` (uploadProgress, findTranscriptHit, addManualPoint, updateSummary, listSummaryVersions, setCurrentSummary, createTasksTable, listShareScopes, setShareScope).
