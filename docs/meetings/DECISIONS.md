# Meetings: decisions with defaults

For Aman. Each decision shows the default that was built, so the app works now. Tick one box per decision. If you tick "Change", write the new choice on the line below it and tell the build what to change.

Sources: plan section 11 (D1 to D9), and the decisions made in phase status notes (D10 onward), in `docs/spec/7.3-build-plan.md`.

---

## From the plan (section 11)

### D1. Client model
Default built: a guest (`users.role = guest`) is the client. The app has no separate client role; the PRD's 7.6 client companies are not built.
- [ ] Confirm
- [ ] Change: ____________________

### D2. Emails to guests
Default built: in-app notices by default. "Email the link" is a per-share button. It shows only when email mode is SMTP or Log, and it is never automatic. Google does not email attendees (`sendUpdates=none`).
- [ ] Confirm
- [ ] Change: ____________________

### D3. Page context grants access
Default built (`defaultContextAccess` in `src/lib/meetings/access.ts`): a meeting on a page or row gives view access (summary and action items) to everyone who can open that page. If the page is shared with a guest, or is restricted, the default is invitees only. The creator can change it per meeting. The plan proposed off for client pages and on for internal rows, which is close to this, but the build's trigger is "shared with a guest or restricted", not "client page".
- [ ] Confirm the built rule
- [ ] Change to: plan version (off for client pages, on for internal rows)
- [ ] Change: ____________________

### D4. Google connection per person
Default built: each person connects their own Google account. The OAuth client is set once by an admin. Scope is `calendar.events` only.
- [ ] Confirm
- [ ] Change: ____________________

### D5. New tasks at the top
Default built: a pinned "New from meetings today" strip above the table tabs. Saved views and sorts do not change. Only today's rows from meetings show in the strip.
- [ ] Confirm
- [ ] Change to: default sort "Created, newest first" on new task tables only
- [ ] Change: ____________________

### D6. Upcoming meetings source
Default built: "Upcoming" shows meetings created in PBS, with a future date and a Google or Zoom or Teams link if one was made. Calendar events from other apps are not synced, because the 7.4 event tables are not built.
- [ ] Confirm
- [ ] Change: ____________________

### D7. Test credentials and keys
Default built: no real key is set. Tests use fakes and stubs. No outbound call to a real provider runs in tests. Development does not use an Anthropic key in this repo.
- [ ] Confirm
- [ ] Change: tell the build when keys exist for a live check at the end of a phase: ____________________

### D8. MT-20 phone app
Default built: not planned. The web app works in phone browsers. Status: Deferred.
- [ ] Confirm it stays Later
- [ ] Change: ____________________

### D9. Teamspace guests
Default built: a guest who is a teamspace member gets no automatic access to that teamspace's meetings. They see only explicit shares.
- [ ] Confirm
- [ ] Change: ____________________

---

## Decided during the build (phases A to F)

### D10. Context types and default access
Default built: teamspace meetings follow the teamspace. Every member at their teamspace role gets access, including people added later. Page meetings follow the page unless it is shared with a guest or restricted (see D3). Client and personal meetings are invitees only (client: plus explicit shares).
- [ ] Confirm
- [ ] Change: ____________________

### D11. Calendar event as a context
Default built: refused for now ("Calendar events can't be a meeting's place yet"). It waits for the 7.4 event tables.
- [ ] Confirm
- [ ] Change: ____________________

### D12. Zoom and Teams use one organisation app
Default built: Zoom and Microsoft Teams use one app for the whole organisation. The plan proposed a per-person connection. Meetings are created for people whose email matches a user in your Zoom account or tenant. Per-person Microsoft is not built.
- [ ] Confirm
- [ ] Change to: per-person connections (more work; each person connects)
- [ ] Change: ____________________

### D13. Platform link creation and provider updates
Default built: a link is created after the meeting is saved, with status `pending`. If a provider is slow or fails, the meeting is kept and the link shows "failed" with a retry button. Reschedule and cancel are pushed to Google, Zoom and Teams. A provider failure keeps the change and shows the message. Teams cannot delete meetings, so cancel only stops using the link.
- [ ] Confirm
- [ ] Change: ____________________

### D14. Google event changes and declines
Default built: if someone deletes or declines the organiser's event, PBS cancels its meeting. The check covers the person's own Google meetings starting within 48 hours, at most 10, at most once every 5 minutes.
- [ ] Confirm
- [ ] Change: ____________________

### D15. Calendar view and .ics instead of calendar invitations
Default built: a Monday to Sunday week view at `/meetings/calendar`, and a per-meeting .ics file with no attendees. PBS does not send calendar invitations, so no calendar app invites anyone.
- [ ] Confirm
- [ ] Change: ____________________

### D16. Reminder to record (MT-18)
Default built: an off-by-default setting for each person, "Ask me to record planned meetings". A pop-up sends the person to Begin recording with the consent tick. Recording never starts without a click.
- [ ] Confirm
- [ ] Change: ____________________

### D17. Ask across meetings
Default built: keyword retrieval over summaries and transcript lines the person can open, with Claude answering from up to 20 numbered passages. No pgvector. Restricted-page meetings are left out. Guests cannot use it. On by default; admins can turn it off.
- [ ] Confirm
- [ ] Change to: install pgvector and use embeddings
- [ ] Change: ____________________

### D18. Note model
Default built: the repo's pinned default model (`claude-sonnet-5-5`), set under Settings, Organisation, Meetings. Prompt version `meeting-notes-2`.
- [ ] Confirm
- [ ] Change to: a different model: ____________________

### D19. Guest security defaults
Default built: Allow guests on. Members can share with guests on. Highest access for guests: Comment.
- [ ] Confirm
- [ ] Change: ____________________

### D20. Join link and drag onto people
Default built: the join link shows only to people who may open the meeting. Dragging it onto a person sends an in-app note and nothing else. Adding a person who is not an attendee asks first.
- [ ] Confirm
- [ ] Change: ____________________

### D21. Organisation default video platform
Default built: Jitsi. Changed under Keys and connections, "Default video platform". Each person's last choice is kept in their browser.
- [ ] Confirm
- [ ] Change to: Google Meet or Zoom or Teams: ____________________

### D22. Secrets storage
Default built: keys are sealed with `APP_SECRET` (AES-256-GCM) in the database. A saved key wins over the environment variable. Lost `APP_SECRET` means keys must be entered again.
- [ ] Confirm
- [ ] Change: ____________________

### D23. Recording storage
Default built: local disk only (`MEETINGS_DATA_DIR`), as the PRD says. No cloud storage.
- [ ] Confirm
- [ ] Change: ____________________

### D24. Ask across meetings default
Default built: on for everyone, unless an admin turns it off.
- [ ] Confirm
- [ ] Change: ____________________

### D25. Phone calls (MT-22)
Default built: a stub. `POST /api/meetings/phone` accepts the connector's payload shape and answers "Phone connector not set up" (501). Calls still come in through upload. Superseded in 7.9: the stub is removed and calls come in through the Exotel and Knowlarity connectors.
- [ ] Confirm
- [ ] Change: ____________________

### D26. Repeating meetings
Default built: none. The PRD has no repeats. Recurring Calendar events will create meetings once 7.4 is built.
- [ ] Confirm
- [ ] Change: ____________________

### D27. Instant Meet links without a calendar event
Default built: not built. Meet links come from calendar events only.
- [ ] Confirm
- [ ] Change: ____________________

### D28. Task-table mapping place
Default built: the teamspace's **Edit details** holds the task-table choice. Column mapping is automatic (by name and type). The plan proposed a separate Task table screen under Teamspaces.
- [ ] Confirm
- [ ] Change to: a separate Task table screen with manual column mapping
- [ ] Change: ____________________

### D29. Suggestions when the confirmer cannot edit
Default built: nothing is created. The item becomes a suggestion to an owner or admin of that teamspace, who accepts or dismisses it in the Inbox.
- [ ] Confirm
- [ ] Change: ____________________

### D30. Email rate limit
Default built: not built. The plan's 25-per-click limit waits for the email step.
- [ ] Confirm
- [ ] Change: ____________________

---

## Open items to decide before the first live run

| # | Item | Needed for |
|---|---|---|
| 1 | Pick the Google consent type (Internal or External) | D4, Google setup |
| 2 | Confirm Zoom and Teams accounts that will host links | D12 |
| 3 | ~~Speech provider order~~ Settled 16 Dec 2026: see D-STT below | MT-9, MT-15 |
| 4 | Choose a monthly spend limit for the Anthropic key | D18 |

### D-STT. Speech engine (16 Dec 2026)
Decided: speech to text is local Whisper (whisper.cpp, kept loaded as whisper-server) plus sherpa-onnx (Silero VAD, 3D-Speaker voices, pyannote clean-up). Deepgram and Sarvam were removed with their keys, settings and logos (migration `docs/migrations/7.3-i-whisper-only.sql` turns stored choices into Whisper), and so was the external voice-profile service. Reasons: no paid service or key, audio never leaves the server, English, Hindi and Hinglish all measured acceptable. A paid engine can return later as one more adapter in `server/stt`.

### D-NT2. Polarein Notetaker: our own bot in place of Vexa (24 Dec 2026)

Aman's decision: replace Vexa, with a memory need in MB. `server/notetaker`, plan and results in `NOTETAKER-PLAN.md`. Vexa (below) stays as the fallback until three real calls have gone right.

### D-NT. Polarein Notetaker: self-hosted Vexa as the bot, PBS Whisper as the speech engine (16 Dec 2026)
Decided: a bot called "Polarein Notetaker" joins every scheduled online meeting with a link. The bot is the self-hosted open-source Vexa (Apache-2.0, github.com/Vexa-ai/vexa) run as its own Docker stack and driven only through its REST API behind one adapter (`src/server/meetings/notetaker-bot.ts`), so it can be swapped. Vexa's bot joins Meet, Teams and Zoom (Zoom needs a Meeting SDK app), captures the call audio and sends it in windows to an OpenAI-style speech endpoint; that endpoint is PBS (`server/stt/bot-stt.ts`) and answers with the same loaded Whisper. PBS reads the confirmed lines back over Vexa's transcript API and saves them in the meeting. Reasons: the browser bot, platform joins and speaker names are the hard part and Vexa already has them; the speech stays local, with no key and no audio leaving the machines; the PBS side is small (one adapter, one speech door, one scheduler tick).
What it costs: speaker names come from the call, not from our voice profiles (the audio is not on the PBS side); Zoom needs a Zoom Meeting SDK app; Jitsi transcripts are not proven upstream; the Vexa stack needs Docker and several GB of RAM per concurrent call (ADMIN.md).
Consent: the bot's visible name in the participant list is the notice; PBS records when it was announced and writes that as the meeting's consent text. In-person and phone meetings never get a bot. Admins can switch the notetaker off for the organisation or one meeting.
- [ ] Confirm
- [ ] Change: ____________________
