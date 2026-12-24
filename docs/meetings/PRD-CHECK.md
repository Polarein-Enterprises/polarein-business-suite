# Meetings: PRD check (7.3, MT-1 to MT-23)

Source: `docs/spec/7.3.md` (PRD), `docs/spec/7.3-build-plan.md` (section 12 final status), checked against the code on branch 7.3, 16 Dec 2026; updated 18 Dec 2026 (see the section at the end).
Marks: **Present** (built as the PRD says), **Built now** (was missing, built in the UX pass), **Excluded** (needs a paid key or an outside service; kept out on purpose), **Different** (built another way; reason given).

## Items MT-1 to MT-23

| ID | PRD item | Mark | Where / note |
|---|---|---|---|
| MT-1 | Meetings section, Start at top, newest first, filters, Trash, Load more | Present | `list/MeetingsHome.tsx`. View simplified (Upcoming / Past tabs, 2 visible filters, the rest under More filters). Every PRD filter is still there: Type, Person, Project or client, Status, Mine / All. Trash link sits at the bottom of the list, as the PRD says. |
| MT-2 | Live transcript and notepad side by side | Different | Notepad while recording; the transcript is made after Stop (live text only with `MEETINGS_LIVE_TRANSCRIPT=1`). `live/LiveMeeting.tsx` |
| MT-3 | Enhance merges notes with transcript, AI marked | Present | `meeting/Notes.tsx`; needs the Anthropic key to run |
| MT-4 | Summary: key points, decisions, action items (plus title, TL;DR, open questions, follow-ups) | Present | `meeting/Summary.tsx` |
| MT-5 | Templates per meeting type | Present | Settings, Organisation, Meetings |
| MT-6 | In-person via device mic | Present | `live/capture.ts`, `live/recorder.ts` |
| MT-7 | Speakers: separate, name in one click, Us / Them, company from email domain | Present | `meeting/Transcript.tsx`; voices are separated at Stop on the machine (sherpa-onnx), no speech key needed |
| MT-8 | Upload a recording | Present | `start/UploadDialog.tsx` (now in the New meeting menu) |
| MT-9 | English, Hindi, Hinglish speech comparison | Partly | Free engines compared on public clips (`SPEECH-BENCHMARK.md`, 23 Dec): Hinglish errors, loosely scored, Apex 16.5%, turbo 36.5%. Not done: the team's own recordings, paid services. |
| MT-10 | Date, attendees, type, link to project or client | Present | Details tab. Date of a held meeting is now editable (Built now, below). |
| MT-11 | Action items to tasks in any table | Present | `meeting/ActionItems.tsx`, `meeting/ReviewTasks.tsx` |
| MT-12 | Search by title, notes, transcript, speaker | Present | Search box, palette. No 7.7 index exists to feed (live search instead). |
| MT-13 | Share by link, what-they-can-see, PDF export | Present | `meeting/MeetingShare.tsx` (people, groups and teamspaces in one picker), export under the ••• menu |
| MT-14 | Consent notice; audio deleted after period on confirm | Different | Consent notice as the PRD says. Audio is not kept for a period: it is deleted as soon as transcription and speaker separation finish (Aman's rule, 17 Dec); only the transcript stays. The one old recording kept on purpose is 343b84c3. The retention controls are gone from the UI (owner decision, 21 Dec): no "Keep audio for N days" in Settings ▸ Meetings, no "Keep longer" or "Audio kept until" on the meeting page; "Delete audio now" shows only while audio still exists. The server still stamps `deleteAfter` from the (hidden) `audioRetentionDays` setting and the daily reminder job reads it, until the worker deletes audio straight after transcription. | Start dialog, `meeting/Audio.tsx` |
| MT-15 | Timing targets (words in 3 s, notes in 2 min) | Partly measured (21 Dec) | Real speech and the real 2-minute notes target can not be measured here (see "21 Dec 2026 update"). Measured: PBS's own part, 7 ms median from the engine's line to saved in the database; Stop to notes ready in 5.5 to 10.6 s with an instant stand-in for Claude. `scripts/timing-mt15.ts`. 24 Dec: meetings are transcribed in the background while they run, so only the end is left after Stop (74 s for the last 46 s of a made-up meeting on the Mac, voices included; `SPEECH-BENCHMARK.md` section 13). No real call yet. |
| MT-16 | No audio lost on drop; gaps marked | Present | `live/recorder.ts`, `live/safety-store.ts` (IndexedDB copy, 500 MB cap), `live/RecoverRecording.tsx` |
| MT-17 | Pause, resume, edit transcript, regenerate | Present | Live bar, Transcript tab, Notes tab |
| MT-18 | Prompt to record when a planned meeting begins | Present | In-app prompt for PBS-planned meetings (7.4 synced events arrive with 7.4) |
| MT-19 | Ask across past meetings | Present | `list/AskBox.tsx`; key-gated |
| MT-20 | Phone app | Excluded | Separate native project (decision D8); web app works in phone browsers |
| MT-21 | Voice profiles | Present, not proven on a real meeting | Consent, about 30 s once, encrypted, delete any time, removed when the person leaves (removal: `src/server/user-removed.ts` calls `dropRemovedVoices` in `src/server/meetings/voice-removed.ts`, for a removed person only, as the PRD says). A match names an invited person directly and anyone can change it. Matching uses its own model (ERes2Net), separation another (23 Dec). On public recordings: 4 of 5 present people named, none wrongly; absent people named 3 times in 126 tries. |
| MT-22 | Calls on company numbers become meetings | Built in 7.9 (AU-10), never run live | Exotel and Knowlarity connectors (`src/server/connectors/phone.ts`): "Phone call" meeting linked by number, two channels give Us and Them (`phone-sides.ts`). The old stub `POST /api/meetings/phone` is removed. |
| MT-23 | Polarein Notetaker (bot in the call) | Built, partly proven | Since 24 Dec our own notetaker for Google Meet (`server/notetaker`, `NOTETAKER-PLAN.md`): tried only in a test room of ours, no real meeting yet; Teams and Zoom are left out for now (Aman). Before it, with Vexa: `src/server/meetings/notetaker.ts`; tests use a fake bot. 23 Dec: in a real Google Meet the bot was admitted, recorded a test clip, left after 10 minutes of silence, and the transcript with speakers followed (72 s). 24 Dec: a real call of 20 minutes with nine people: joined, recorded, left on Stop, nine voices named, notes written; transcript and speakers took 0.88 of its length (since then most of it is done during the call; not yet tried in a real one). It also put false "voice N" lines into the transcript when stopped from PBS: fixed with a test, not yet seen working in a real call. Vexa's second copy of the sound is deleted and switched off, to be checked at the next call (`ADMIN.md`, "When the call ends"). |

Re-read 23 Dec: MT-21 and MT-23 paths corrected; MT-22 row already says built in 7.9. Counts (23 Dec, 23 items): Present 16 (MT-21 included, not proven on a real meeting), Different 2 (MT-2, MT-14), Partly 2 (MT-9, MT-15), built and not proven live 2 (MT-22, MT-23), Excluded 1 (MT-20).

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

## 21 Dec 2026 update (finishing 7.3)

- **Consent wording (MT-14): done.** The default notice (`DEFAULT_CONSENT`, `src/lib/meetings/settings.ts`) reads "The audio is deleted as soon as the transcript is ready. Only the transcript and notes are kept." (commit bdef361; a db test checks a new meeting carries it). Notices an organisation saved itself are unchanged. The Settings hint and the Settings and Details retention controls are removed (7.3 polish, 21 Dec).
- **Dead wrappers removed** from `src/server/meeting-actions.ts` (each proven unused by a grep of src, server, scripts and tests): `uploadProgress`, `findTranscriptHit`, `addManualPoint`, `updateSummary`, `listSummaryVersions`, `setCurrentSummary`, `createTasksTable`, `listShareScopes`, `setShareScope`. The service functions under them stay. Now unused outside tests: `findTranscriptHit`, `addManualPoint`, `listSummaryVersions`, `setShareScope`. Unused everywhere: `updateSummary`, `setCurrentSummary`, `listShareScopes` (and the 18 Dec note above that `listSummaryVersions` and `setCurrentSummary` "still exist" stays true).
- **Share to groups: done.** One picker with People, Groups (organisation teams) and Teamspaces; each access row has a kind icon and member count. A group share is a `page_shares` row with the new `team_id` (migration `docs/migrations/7.3-share-groups.sql`). Members get the share's level, "what they see" and end date; leaving the team or teamspace ends access at once (checked on every read, nothing is copied). Guests are never reached through a group or teamspace; they are shared with by name and stay capped by the organisation's client level. `src/server/meetings/sharegroups.db.test.ts`. Not changed (files outside this pass): the list's "show attendees / join link" flags in `service.ts` (lines ~985, ~990) and the "who gains and loses access" preview in `context.ts` (~100) and `admin.ts listShareScopes` still look at teamspaces only; use `shareHolderSql` from `core.ts`.
- **MT-15 timing check.** Run: `pnpm exec tsx --env-file=.env scripts/timing-mt15.ts` (scratch workspace, local Postgres, 4 CPUs, 3 runs).
  - *Speech engine:* none is installable here. The sandbox blocks huggingface.co and github.com, so whisper.cpp and its model can not be fetched; there is no whisper binary or model on the machine. Real "words in 3 s" is therefore NOT measured. It needs `scripts/setup-transcription.sh` on the owner's Mac, then `scripts/stt-live.ts <audio>` (it prints the time of the first words and each line's lag).
  - *Words, PBS's part:* 36 s of audio streamed in real time into the dev-fake engine; each finished line saved the way the gateway saves it. Hand-over to saved: median 6 to 7 ms, p95 10 to 12 ms, max 12 ms (12 lines per run). The fake's own first words come at 1.40 s, but that is scripted, not an engine result. Not included: the WebSocket hop to the browser (loopback, expected a few ms) and Whisper's own decode time, which is the part that decides the 3 s.
  - *Notes, PBS's part:* Stop, then the job queue (finalize, summarize), prompt building, parsing, saving, and writing the notes page through a local collab server, with a local stand-in that answers the Claude request at once. A 30 minute transcript (360 lines): Stop call 47 to 60 ms; Stop to notes ready 7.1, 10.4, 10.6 s. A 60 minute transcript (720 lines): 5.5, 5.6, 5.6 s. The spread is the queue's fixed waits (the 5 s retry while the transcript is not ready), not computing; the "ready" time is an upper bound of the overhead. The real model's time (a 30 minute meeting is a long prompt) is NOT in these numbers. Aman's key is needed for a real run: record a real 10 minute meeting and read Stop to ready on the meeting page. No Anthropic key was used.
  - *Reading:* nothing here suggests PBS adds more than about 11 s to the 2-minute notes target or more than about 12 ms to the 3-second words target; whether the targets are met depends on Whisper on the owner's machine and the real model.

## 18 Dec 2026 update

- **Done:** adding or removing an attendee on a planned Google Meet meeting updates the calendar event (`pushAttendees`, sendUpdates=none, no mail from Google or PBS; ••• Send invitation emails people). "Version history" of the notes page is offered to everyone who can edit the meeting, not only the owner.
- **Schedule dialog:** the "Kind of meeting" select (Video call, In person, Phone) is not the PRD's meeting type (template) and it is how an in-person or dial-in meeting is planned, so it stays. The type select is already gone (see above).
- **Built on Aman's 18 Dec decision ("implement every logic of notes as the claudes note taker does"; beyond the PRD, recorded in `INSTRUCTIONS.md` section 15):**
  - Action items are one list. Each checkbox on the notes page is linked by block id to its Action items row (notes written before prompt version 10 have two copies, and both are linked). Ticking on the page marks the item done in the tab (collab hook `server/meeting-actions-sync.ts`); ticking in the tab (`setActionDone`) ticks the box on the page, and is undone if the page can't be reached. `done_at` is separate from Proposed / Sent / Dismissed (migration `7.3-action-item-done.sql`).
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
- **Still open (consent wording, share to groups and the dead wrappers were closed on 21 Dec, see above):** "More filters" and "Link options" folds against the keep-all-visible rule; chunking for 2-hour meetings. 

## 7.9: transcriber

- Speaker separation: new model, lines cut where the voice changes, no line over 30 s (from word times). Numbers in `docs/DECISIONS-LOG.md`, "Who spoke".
- A 14-minute recording made from public clips (two Hinglish speakers, Indian English) went through the whole path with the real engine and a fake Claude: 8.7% of words wrong (loose), no passage lost, nothing invented at length, chunk join clean.

- faster-whisper with word times, temperature fallback, names as hints, overlap at cuts, a filter for invented lines, a clean-up pass before the notes with guards, optional Groq (off), nothing lost when a step fails (`src/server/meetings/pipeline.db.test.ts`, `audio-kept.db.test.ts`). See `ADMIN.md`, "Speech to text".
- Tests use a fake engine, a fake voice separator and a fake Claude. Not done against a real meeting, a real Claude key or Groq.
