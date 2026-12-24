# Meetings: admin guide

Status as of 16 Dec 2026. Meeting providers: see also `PROVIDERS.md`.

**No keys are configured yet.** No Anthropic, Google, Zoom, Microsoft or Webex values are set in this environment. Speech to text needs no key: it is local Whisper + sherpa, tested end to end on this Mac (16 Dec 2026). Every provider path has been tested only with fakes. Nothing has been checked against a live provider. The steps below come from the code and from each provider's own console. Check them against the live console when you set up each provider.

**Never commit keys.** Do not put keys in the repo, `.env` files committed to git, commit messages, docs, tickets or chat. Enter them only in the app.

## Where the settings are

| Screen | Route | Who |
|---|---|---|
| Keys and connections | Settings, Organisation, Keys & connections (`settings/organisation/keys`) | Admins |
| Meetings settings | Settings, Organisation, Meetings (`settings/organisation/meetings`) | Admins |
| Email | Settings, Organisation, Email | Admins |
| Security | Settings, Organisation, Security | Admins |
| Teamspace task table | Settings, Organisation, Teamspaces, (teamspace), Edit details | Admins and teamspace owners |
| Ask me to record | Settings, Notifications | Each person |

## How keys are stored

- Values are sealed with AES-256-GCM using `APP_SECRET` before they are saved.
- After save, the screen shows only the last four characters (for example `••••abcd`). The value is never shown again.
- Keys are never sent to the browser, written to logs, or put in an AI prompt.
- **Keep `APP_SECRET` stable and backed up.** If it changes, saved keys cannot be read. Users see an "enter again" state. Re-enter the keys to fix it.
- Lookup order: the saved key first, then the environment variable. An environment variable works without saving anything in the app. Google and Zoom are the exception, see below.

## Google Meet and Zoom keys live in `.env` (21 Dec 2026)

The settings panel no longer has key fields for Google Meet and Zoom. It shows only "Set up on the server" or "Not set up on the server", the on/off switch, Test connection and each person's own Connect my Google account button.

Set these in the server's `.env` and restart `web` and `collab` (`compose.yaml` passes the whole `.env` to both):

| Variable | What |
|---|---|
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | The Google Cloud OAuth client. The same pair serves "Continue with Google". Register both redirect addresses on it: `APP_URL/api/auth/google/callback` and `APP_URL/api/connections/google/callback`. |
| `ZOOM_ACCOUNT_ID`, `ZOOM_CLIENT_ID`, `ZOOM_CLIENT_SECRET` | The Zoom Server-to-Server OAuth app. |

- Lookup order for these two: the environment first, when every variable of the provider is set; otherwise the value saved in the panel earlier. So an installation that saved its keys before this change keeps working until the values are moved.
- **Use the same Google client that was saved before.** People's Google connections are tied to the client that issued them. A different client in `.env` means everyone has to connect Google again.
- Each person still connects their own Google account, and Meet links are created as that person.

## Keys and connections: every field

| Card | Field | Used for | Environment variable |
|---|---|---|---|
| AI notes (Anthropic) | API key | AI notes, Ask across meetings, routing help | `ANTHROPIC_API_KEY` |
| Google Meet and Calendar | OAuth client ID | Google Meet links | `GOOGLE_CLIENT_ID` |
| Google Meet and Calendar | OAuth client secret | Google Meet links | `GOOGLE_CLIENT_SECRET` |
| Zoom | Account ID | Zoom links | `ZOOM_ACCOUNT_ID` |
| Zoom | Client ID | Zoom links | `ZOOM_CLIENT_ID` |
| Zoom | Client secret | Zoom links | `ZOOM_CLIENT_SECRET` |
| Microsoft Teams | Tenant ID | Teams links | `MS_TENANT_ID` |
| Microsoft Teams | Client ID | Teams links | `MS_CLIENT_ID` |
| Microsoft Teams | Client secret | Teams links | `MS_CLIENT_SECRET` |
| Webex | Client ID | Webex links | `WEBEX_CLIENT_ID` |
| Webex | Client secret | Webex links | `WEBEX_CLIENT_SECRET` |
| Jitsi | Server address (optional) | Jitsi links. Empty means `https://meet.jit.si`. | `JITSI_BASE_URL` |
| Jitsi | JWT app ID and app secret (optional) | Self-hosted Jitsi with token login | `JITSI_APP_ID`, `JITSI_APP_SECRET` |
| Other link | Nothing | Pasted links. Only an on/off switch. | - |
| Email | Link to the Email card | Invitations by email (opt-in) | Workspace email setting (not an environment variable) |
| Recording storage | Shows the disk path | Audio files | `MEETINGS_DATA_DIR` sets the path |
| Default video platform | Dropdown | The platform the main New meeting button uses | Not an environment variable (starts as Jitsi) |

Recording storage is local disk only in v1. The card shows the path. You cannot change it on the screen; change `MEETINGS_DATA_DIR` on the server.

### Test connection

Each card with a test has a **Test connection** button. It appears only once a key is set. The result is stored and shown in plain words.

| Card | What the test does |
|---|---|
| Anthropic | Sends one short request |
| Google | Checks the client ID and secret with Google's token endpoint |
| Zoom | Gets a token with the app credentials |
| Microsoft Teams | Gets a token from Microsoft with the app credentials |

| Webex | Calls Webex `people/me` with the signed-in admin's own connection (connect first) |
| Jitsi | Checks that the server address answers |

Every meeting provider card has an **On / Off** switch. Off hides it from Start, Schedule and the link menu and refuses new links on it; the saved keys stay. Nothing needs editing in `.env` for any provider; an environment variable is only a fallback.

Each person can set their own default platform (it is saved on their account); until they do, the organisation's **Default video platform** is used.

## Setting up each provider

### Speech to text (faster-whisper + sherpa-onnx)

Free and on this server: nothing leaves the machine unless you switch Groq on. faster-whisper runs Whisper large-v3-turbo (int8, CPU); sherpa-onnx tells voices apart and makes voice profiles.

**Install.** Docker installs: `sudo deploy/polarein speech-models` downloads every model into `PBS_MODELS_DIR`, each pinned by size and SHA-256 (it continues a broken download). The image already holds the engine. Outside Docker, `scripts/setup-transcription.sh` still installs the older whisper.cpp engine.

**After this update (Aman's Mac).** Run `bash scripts/setup-transcription.sh` once, then restart `collab`. It checks every file against a fixed checksum and adds what is missing in `~/.local/share/pbs` (`PBS_MODELS_DIR`):

| File | Size | What happens without it |
|---|---|---|
| `diarization/wespeaker_en_voxceleb_resnet34_LM.onnx` (who spoke) | 26.5 MB | Speakers are told apart less well (the old model) |
| `faster-whisper/…` Hinglish model (Apex) | 1.6 GB to download, 5 GB free while converting | Hinglish uses large-v3-turbo |

`faster-whisper/large-v3-turbo` and the other speaker files are already there on that Mac. The script has not been tried on a Mac since these were added; it also installs the older whisper.cpp through Homebrew, which Docker doesn't use.

**How long it takes.** What was said is transcribed in the background while the meeting runs, so only the last minutes are left after Stop: about a minute or two on the Mac, however long the meeting was (worked out from `SPEECH-BENCHMARK.md` section 13; no real call yet). Then the clean-up and the notes. An uploaded file is transcribed as a whole: about 0.7 of its length on the Mac, voices included. Many meetings at once: `SCALING.md`.

**When it runs.** The transcript appears after Stop; there is no live text unless `MEETINGS_LIVE_TRANSCRIPT=1`. The collab process starts the engine for the job and stops it two minutes after the last request (`WHISPER_IDLE_MS`), so it stays in memory during a meeting. It runs at low priority, so the call's bot and the app come first. `PBS_AHEAD=0` transcribes everything after Stop instead. One model is in memory at a time. The collab container is limited to `PBS_COLLAB_MEMORY` (default 6 GB).

**What happens to a recording**

1. A long one is cut in pauses, with a few seconds of overlap; the two readings are joined on the words they share.
2. Whisper writes it, with hints from this meeting only: attendees, title, template sections, the invited clients' companies, and a linked page's title when every attendee can open that page.
3. Invented lines (a "Thank you" over silence, a phrase stuck on repeat, the name list read back) are removed. A removal needs the engine itself to doubt there was speech; a smaller doubt keeps the line and marks it unclear.
4. The voices are separated and matched to voice profiles.
5. The audio is deleted.
6. Just before the notes, if the organisation has an AI key, each line is tidied. Only these changes are accepted, checked word by word: punctuation, capitals and spacing; "um", "uh" and the like; the second copy of a doubled small word ("the the"); and a name from the meeting's list in place of a word the engine itself was unsure of that sounds like it, is no ordinary English word or common first name, and is not the name of anyone in the organisation. A line in Devanagari keeps the engine's words and gets punctuation only. Anything else keeps the engine's line. The engine's words are kept and shown under "edited", with Undo. Without a key this step is skipped. It costs roughly the transcript's length again in output tokens; the counts are stored with the transcript.

**Settings (server `.env`, all optional)**

| Variable | What |
|---|---|
| `WHISPER_MODEL` | Model folder. Compose sets `/models/faster-whisper/large-v3-turbo` |
| `WHISPER_MODEL_EN`, `_HI`, `_HINGLISH` | Another model folder (a name beside `WHISPER_MODEL`) for that language |
| `WHISPER_DECODE_EN`, `_HI`, `_HINGLISH` | JSON that overrides the decode settings in `server/stt/settings.ts` |
| `WHISPER_PARALLEL` | How many pieces of one recording are transcribed at once. Default 1, with all threads on it; with `PBS_AHEAD=0` the machine's cores, 4 at most. `1` is one piece at a time, as before. The pieces share one copy of the model |
| `WHISPER_THREADS` | Processor threads for the engine, 4 by default. It is the total: pieces transcribed at once share it |
| `STT_AUDIO_FILTER` | ffmpeg audio filter applied before recognition |
| `GROQ_API_KEY` | Off by default. With a key, audio goes to Groq (`whisper-large-v3`) and our own engine takes over at its limits or errors. The audio leaves this server: tell people before switching it on |
| `SHERPA_SEGMENTATION_MODEL`, `SHERPA_EMBEDDING_MODEL`, `SHERPA_VAD_MODEL` | Voice separation, voice profiles, pause detection |
| `SPEAKER_LIVE_THRESHOLD`, `VOICE_MATCH_THRESHOLD` | 0.5 and 0.55 |
| `SHERPA_DIARIZE_MODEL` | The model that decides who spoke (WeSpeaker ResNet34). Missing file: `SHERPA_EMBEDDING_MODEL` is used. Voice profiles always use `SHERPA_EMBEDDING_MODEL`, so existing profiles stay valid. On an installed server run `polarein speech-models` (or `scripts/setup-transcription.sh`) once after updating |
| `SHERPA_CLUSTER_THRESHOLD` | Higher means fewer speakers. Default 0.8 with the model above, 0.85 without |
| `PBS_COLLAB_MEMORY` | Memory limit of the collab container |

**If it fails** the meeting shows as failed with the reason, the audio is kept, and Try again transcribes it. Kept audio is in the owner's and admins' reminder with its age and size. PBS never deletes it by itself.

**Languages.** English, Hindi and Hinglish. Hinglish is recognised as Hindi (detecting the language stretch by stretch lost speech in our test). When the Hinglish model is installed (Oriserve Whisper-Hindi2Hinglish-Apex, Apache-2.0; writes Roman Hinglish), Hinglish meetings use it; without it they use large-v3-turbo. Settings ▸ Meetings says which one is in use. `deploy/polarein speech-models` and `scripts/setup-transcription.sh` install it from a pinned revision and convert it to CTranslate2: about 1.6 GB to download (plus the converter, removed afterwards), 5 GB of free disk while converting, 1.6 GB kept. To install another model, change `docker/stt-faster-whisper/hinglish-model.json` and run the step again.

**Voice profiles (MT-21).** A person records about 20-30 s in Settings, Account, Voice profile. It is stored as an encrypted vector; the recording is deleted.

Limits: a line two people share goes to the louder one, and similar voices can merge.

### Polarein Notetaker (our own, Google Meet)

The notetaker joins planned Google Meet calls, records the sound, and notes who speaks and what is written in the chat. It is PBS's own small service: `server/notetaker` in the container `notetaker` (Node and Debian's small Chromium). PBS transcribes with its own engine and deletes the recording. Zoom and Teams: not yet.

**Switch it on, once:**

1. In `.env`: `COMPOSE_PROFILES=notetaker` and `NOTETAKER_TOKEN=<a long random text>` (`openssl rand -hex 24`).
2. Sign it in to Google. Google Meet refuses it as a guest. This opens a page on this computer that shows Google's own sign-in:

   ```bash
   docker compose run --rm -p 127.0.0.1:8190:8190 notetaker node signin.ts /profile
   ```

   Open the address it prints, sign in, and wait for "Signed in". Not while the notetaker is in a call. The page closes after 15 minutes.
3. `docker compose up -d --no-build web collab notetaker` (on a new server without `--no-build`).

**The Google account.** The notetaker appears in the call under this account's name. Best is a Workspace user of its own called "Polarein Notetaker" that is used for nothing else. With a person's own account it appears as that person a second time, and only its chat message tells the others that it records. Whoever has the Docker volume `notetaker-profile` has that account: don't copy it, and end the session in the Google account (Security, Your devices) when a server is given up.

**In the call.** It writes "Polarein Notetaker is recording this call to write the notes." into the chat, has no microphone and no camera, and receives nothing it keeps but sound, names and chat. Chat lines are in the transcript as "In the chat: …" and count for the notes and tasks. It never presses "Switch here", which would move a person's own call.

**It leaves** when PBS says so (Stop, Remove), the host ends the call, everyone else has been gone for a minute, nobody came for 15 minutes, nobody spoke for 15 minutes, or after 4 hours. Settings in minutes: `NOTETAKER_ALONE_MINUTES`, `NOTETAKER_NOBODY_MINUTES`, `NOTETAKER_SILENT_MINUTES`, `NOTETAKER_LONGEST_MINUTES`, `NOTETAKER_LOBBY_MINUTES`.

**What it needs.** Measured on 24 Dec 2026 on the Mac, with two people in the call: about 350 MB and a tenth of a processor core, up to 560 MB while joining. No browser runs when there is no call. Calls at once: `NOTETAKER_CALLS` (default 3), ceiling `NOTETAKER_MEMORY` (default 1500m).

**When it does not join,** the meeting page says why and has Retry. "Signed out": do step 2 again. "Google Meet refused": the link is wrong, or the host has to let it in. "Couldn't find its way into the call": Google changed the page; the buttons are in `server/notetaker/meet.ts` and `page.js`, the messages for names and chat in `wire.ts`. Until it is repaired, use "Add call audio". Log: `docker compose logs notetaker` (states only, never what was said).

### Vexa (the notetaker before, to be removed)

Used only while `NOTETAKER_TOKEN` is empty.

The notetaker is a bot that joins scheduled video meetings as "Polarein Notetaker". PBS decides when and where; the bot itself is the self-hosted open-source Vexa (Apache-2.0), which runs in Docker. PBS drives it through its REST API. Without a live transcript (the default) the bot only records the call; when it has left, PBS takes the sound over, transcribes it like any recording and has Vexa delete its copy. With `MEETINGS_LIVE_TRANSCRIPT=1` it sends its speech requests to PBS's Whisper during the call instead. Design: decision D-NT in `DECISIONS.md`, behaviour: spec MT-23.

**What you need:**

1. **Docker** (Docker Engine 26 or newer; Docker Desktop on a Mac, Docker Engine on Linux). Linux (Ubuntu 24.04) is Vexa's production target. Install it yourself; PBS does not.
2. **The Vexa stack.** `git clone https://github.com/Vexa-ai/vexa.git && cd vexa && make all` pulls the released images (bot included) and prints the API gateway URL (default `http://localhost:18056`) and an API key. Building from source (`make dev`) wants 8 vCPUs and 16 GB of RAM; pulling the images does not.
3. **Point Vexa's speech at PBS.** In Vexa's `deploy/compose/.env` set:
   - `TRANSCRIPTION_SERVICE_URL=http://host.docker.internal:8179` (the machine that runs PBS; on Linux use its address on the Docker network, and keep port 8179 closed to everything else)
   - `TRANSCRIPTION_SERVICE_TOKEN=<a long random value>`
   Restart the Vexa stack.
4. **Tell PBS.** In PBS's environment (the process that runs `server/collab.ts`, where the meetings worker runs): `VEXA_API_URL=http://localhost:18056`, `VEXA_API_KEY=<the key make all printed>`, and the same random value as `NOTETAKER_STT_TOKEN` (this starts the speech door on `NOTETAKER_STT_PORT`, default 8179; without the token it stays off). Optional: `VEXA_ZOOM=1` once Vexa has a Zoom Meeting SDK app (see Vexa's `deployment-zoom-sdk` doc), `VEXA_JITSI=1` to let the bot into Jitsi rooms (joins work, live transcripts are not yet proven upstream). Restart the collab process. The Whisper model must be set up as in the section above; the notetaker has no speech engine of its own.
5. **Check:** Settings, Meetings, "Notetaker" shows the switch; schedule a Google Meet or Teams meeting a few minutes ahead with only yourself in it, open its Details tab: the Notetaker row says "Joins a minute before the start", then "Joining the call", "Waiting to be let in" (let it in from the call) and "In the call".

**Switching the Vexa stack on and off by itself (optional).** Vexa's Docker stack uses about 2 GB of RAM while idle. With `VEXA_AUTO=1` (in `.env`, then restart the stack; needs `VEXA_API_URL`) the meetings worker starts it when a meeting that wants the notetaker is due and stops it when it has been idle. Starting runs `colima start` if Docker is off and colima is installed, else `open -a Docker` (waits up to 3 minutes), then `docker compose -p vexa-v012 -f docker-compose.yml up -d --no-build` in `VEXA_DIR/deploy/compose` (nothing is pulled or rebuilt), then waits for the gateway. Stopping runs `docker compose -p vexa-v012 -f docker-compose.yml stop` there: containers and data stay, nothing else on the machine is touched. It never stops while Vexa reports a running bot, a PBS meeting has a bot, a meeting is due inside the idle window, or Vexa can't be asked. A failed start is not retried for 5 minutes, and joins wait until the gateway answers. Each start and stop is in the collab log (`[vexa]`) and in `audit_log` (`vexa.start`, `vexa.started`, `vexa.stop`, `vexa.*_failed`). Settings, Meetings, "Notetaker" shows the state next to the switch. Env: `VEXA_DIR` (the path of your Vexa checkout; required for auto start/stop, no default), `VEXA_PROJECT` (default `vexa-v012`, Vexa's compose project), `VEXA_START_BEFORE_MIN` (default 10; keep it well above Docker plus Vexa start time), `VEXA_STOP_IDLE_MIN` (default 15). Unset `VEXA_AUTO` and nothing changes.

**The bot's Google account (Meet).** A bot that joins Meet without signing in has to knock and be admitted by the host, and meetings restricted to the organisation's accounts refuse it. For those, create a Google Workspace user named "Polarein Notetaker" (for example `notetaker@yourdomain`), sign the bot in once with Vexa's authenticated-bot flow (Vexa docs: "Authenticated bots", the saved bot account), and keep that account out of any other use. Calendar invitations are not needed: PBS sends the link. Teams meetings that only allow signed-in people need the same with a Microsoft account; Zoom needs the Meeting SDK app.

**Resources per concurrent meeting.** Each bot is its own container with a headless Chromium: plan on about 1 vCPU and 1.5 to 2 GB of RAM per meeting at the same time, plus Vexa's own services (about 2 GB). Speech uses the Whisper process PBS already runs; a busy day with several bots at once makes live lines arrive a few seconds later, not wrong. The bot's recording is in Vexa's storage until PBS has taken it over (seconds after the call; it is asked for up to 25 minutes), then PBS deletes it there. PBS keeps only the transcript.

**Consent.** The bot's name in the participant list is the notice. Settings, Meetings, "Notetaker" sets the name (keep "Notetaker" or "Recorder" in it), and turns the notetaker off for the whole organisation; the switch on a meeting turns it off for that meeting. Tell clients and guests before the first call that a recording bot may join.

**On an Apple chip Mac (colima).** The bot image is Intel-only and runs through Rosetta. When the bot container exits at once with "exec format error", Rosetta was not registered when the virtual machine started: run `colima ssh -- sudo systemctl restart systemd-binfmt`, then press Retry in PBS. The Mac must stay awake for the whole call and until the notes are ready.

**When the call ends.** The bot leaves at once when the host ends the call for everyone or someone presses Stop in PBS, else after 10 minutes without sound. Only then does PBS transcribe the recording.

**Vexa's second copy of the sound.** Besides the recording, which PBS deletes, Vexa stores the raw sound of every call for its own tests (`signal/…/captured-signal.jsonl` in its storage). PBS does not delete it, and it is on by default. Switch it off once per Vexa install, in Vexa's database: `insert into platform_settings (key, value) values ('diagnostics', '{"capture_signal":"false"}') on conflict (key) do update set value = platform_settings.value || excluded.value;` Done on Aman's Mac on 24 Dec 2026; not yet seen working in a call. The bot's own container has a copy too, until it is removed.

**When it does not join:** the meeting page says why in plain words and has Retry. "The notetaker service isn't set up on this server" means `VEXA_API_URL` is missing; "doesn't answer" means the Vexa stack is down; "admission rejected" means the host did not let it in; a meeting that ended before it was let in fails 15 minutes after its planned end. The status of every bot is also in Vexa's own dashboard (`http://localhost:13000`).

### Anthropic (AI notes)

1. Sign in to the Anthropic console with the organisation's account.
2. Create an API key for PBS. Set a monthly spend limit in the console.
3. In Keys and connections, open AI notes (Anthropic), paste the key, and press Save.
4. Press Test connection.

The model is set in Settings, Organisation, Meetings, under AI summaries. It is pinned to the repo default. Do not switch it without a test.

Developers: do not put a key in this repo for development. Tests use stubs.

### Google (Meet links and Calendar)

Google sign-in works separately today. Google Meet needs an extra Calendar grant.

1. In Google Cloud Console, create a project or use the organisation's project.
2. Enable the **Google Calendar API** under APIs and Services, Library.
3. Set up the **OAuth consent screen**. Choose Internal if the organisation uses Google Workspace. Internal avoids Google's verification review. External apps must add each user as a test user while in testing.
4. Add the scopes `https://www.googleapis.com/auth/calendar.events` and `https://www.googleapis.com/auth/meetings.space.created`, and enable the **Google Meet REST API**. Without the second scope or the API, meetings started now still get a Meet link, through a calendar event. People who connected before this scope existed reconnect once to get the cleaner link.
5. Under Credentials, create an **OAuth client ID** of type **Web application**.
6. Add this exact **authorised redirect URI**:

   `{APP_URL}/api/connections/google/callback`

   `APP_URL` is the public address of PBS, for example `https://pbs.example.com`, with no trailing slash. The redirect URI must match exactly, including https.

7. Copy the client ID and client secret into Keys and connections, Google Meet and Calendar. Press Save, then Test connection.
8. Each person connects their own account. They press **Connect Google** in Keys and connections, or the Google Meet option in New meeting. The screen lists who is connected. People can disconnect at any time.

Notes:
- Calendar events are created with `sendUpdates=none`, so Google does not email attendees.
- A meeting started now (not planned) gets a bare Meet space, with no entry in anyone's calendar. Planned meetings are calendar events.
- If Google refuses a refresh, the person's connection is marked expired. They reconnect.

### Zoom (Server-to-Server OAuth)

1. In the Zoom App Marketplace, create a **Server-to-Server OAuth** app.
2. Add the scope **meeting:write**. Zoom may show a more specific name for this scope in new apps; choose the one that allows creating meetings.
3. Activate the app.
4. Copy the Account ID, Client ID and Client secret into Keys and connections, Zoom. Press Save, then Test connection.
5. Each person who should host Zoom links needs a Zoom user in the account with the same email address as in PBS.

Zoom uses one organisation app. Individual people do not connect separately.

### Webex (integration)

1. At developer.webex.com, My Webex Apps, create an **Integration**.
2. Scopes: `meeting:schedules_read`, `meeting:schedules_write`, `spark:kms`.
3. Redirect URI, exactly: `{APP_URL}/api/connections/webex/callback`
4. Copy the Client ID and Client secret into Keys and connections, Webex. Press Save.
5. Each person presses **Connect my Webex account**; Webex meetings are created as them. Then press Test connection. Webex has no organisation-level token, so people who have not connected see "Connect" in the platform menu.

PBS never sends Webex invitees (`sendEmail=false`). Cancelling a planned meeting in PBS deletes the Webex meeting.

### Jitsi (self-hosted, optional)

Leave everything empty to use meet.jit.si. For your own server, enter its address (for example `https://jitsi.example.com`). If the server uses token login (Prosody `token` authentication), also enter the **JWT app ID** and **app secret** that match `APP_ID` and `APP_SECRET` in the server's config. PBS signs an HS256 token into each link, valid until 2 hours after the meeting. Everyone holding the link joins as a moderator; use plain links (no app ID) if that is not what you want.

### Other link

Always available. In Schedule or Start choose **Other link** and paste any `https://` meeting address. PBS stores it as the join link; it cannot update or cancel anything there.

### Microsoft Teams (Entra app)

1. In the Microsoft Entra admin center, go to App registrations, then New registration. Use a single-tenant app.
2. Under API permissions, add **Microsoft Graph**, **Application permissions**, and **OnlineMeetings.ReadWrite.All**.
3. Press **Grant admin consent** for the tenant. This needs a tenant admin.
4. Under Certificates and secrets, create a client secret. Copy its value immediately. Microsoft shows it only once.
5. Create an **application access policy** for the app, using Teams PowerShell. Without it, Teams refuses to create meetings for users:

   ```
   New-CsApplicationAccessPolicy -Identity "PBS-Meetings" -AppIds "<client id>"
   Grant-CsApplicationAccessPolicy -PolicyName "PBS-Meetings" -Global
   ```

   Use `-Global` for everyone, or `-Identity <user>` for chosen users. Microsoft can take some time to apply the policy.

6. Copy the Tenant ID, Client ID and Client secret into Keys and connections, Microsoft Teams. Press Save, then Test connection.
7. People need work or school accounts with the same email address as in PBS.

8. Optional, per person: in the app's Authentication page add the Web redirect URI `{APP_URL}/api/connections/microsoft/callback` and add the delegated permission **OnlineMeetings.ReadWrite** (Graph). Each person then presses **Connect my Microsoft account** in Keys and connections, and Teams meetings are created as them, with no application access policy needed. Without a connection, Teams uses the organisation app (steps 2 to 5). If a person's grant is revoked, PBS marks it expired and falls back to the organisation app.

Teams uses the organisation app unless the person connected their own account. Teams cannot delete online meetings created this way, so cancelling only stops PBS using the link.

### Email (invitations and "Email the link")

Email is set up under Settings, Organisation, Email. It is separate from Keys and connections, and Keys and connections shows a link to it.

| Mode | Effect |
|---|---|
| Off | No email is sent. "Email the link" is hidden. |
| SMTP | Email is sent through the SMTP server you set. |
| Log | Email is written to the outbox only. Nothing is sent. Use this for tests. |

Email is never automatic. People get "Email the link" only when email is in SMTP or Log mode, and only for people who already have access.

### Voice profiles

They run on this server with the sherpa speaker model (see Local speech to text above). Nothing to set up in Keys and connections. Without `SHERPA_EMBEDDING_MODEL`, recording a profile is off and the page says why.

## Scheduling from PBS

Meetings, Schedule a meeting: kind (video, in person, phone with dial-in), platform (only providers that are on), repeat (2 to 26 meetings, each its own planned meeting), reminder (an Inbox reminder), waiting room (Zoom, Teams, Webex), "Ask me to start transcribing", time zone, agenda and attendees (people in the firm and outside names with emails; outside people are never emailed). Changing the title or time, or cancelling, updates the provider's meeting. If a provider call fails the meeting still saves and the page says what was not synced.

## Settings, Organisation, Meetings

| Section | What it controls |
|---|---|
| Speech service | Status of local Whisper + sherpa, with a Test button (no choice: there is one engine) |
| AI summaries | The model and the notes behaviour |
| Consent notice | The text shown before recording starts |
| Audio waiting for deletion | Audio PBS still holds (transcription failed, no speech found, or removal failed), with delete-now. There is no retention setting: audio is deleted once the transcript is final |
| Ask across meetings | Turns the Ask box on or off for everyone |
| Limits | Meeting limits set by the organisation |

**Ask across meetings** is on unless an admin turns it off.

**Ask me to record planned meetings** is each person's choice under Settings, Notifications. It is off by default. It is not an admin setting.

## Security settings for guests

Settings, Organisation, Security.

| Setting | Default | What it does |
|---|---|---|
| Allow guests | On | Off stops new guest invitations on pages and meetings. Existing guests keep their access. |
| Members can share with guests | On | Off means only owners and admins can share pages and meetings with guests. |
| Highest access for guests | Comment | Caps what any guest can get on a page or meeting: View, Comment or Edit. The cap is checked on share, on update and when a guest opens the item. |

Guests never get access through a teamspace. Teamspace shares never reach a guest account.

## Task table per teamspace

Each teamspace that should receive action items needs a task table.

1. Open Settings, Organisation, Teamspaces, then the teamspace, then **Edit details**.
2. Under **Task table**, choose the database that holds tasks. PBS looks for a database named Tasks, or one with the same columns as the seeded PBS Tasks table.
3. Column mapping is automatic. The title, assignee, due date, priority, detail and meeting link are matched by name and type.
4. If a teamspace has no task table, an owner or admin can press **Create a Tasks table** in the review step.

Items for a teamspace with no table stay in review with a plain message. They are not lost, and nothing fails silently.

## Checklist before you turn on a provider

- [ ] `APP_SECRET` is set, stable, and backed up.
- [ ] The key is saved in the app (or set in the server environment), and the card shows the last four characters.
- [ ] Test connection shows a success message.
- [ ] Each person who needs a Google or Zoom link has connected or has a Zoom account.
- [ ] Guest security settings match what you want.
- [ ] Each teamspace that gets action items has a task table.
- [ ] Email is Off or Log while testing.

## Limits

Per-person limits on Ask, AI notes, link regeneration, creating meetings, client invites, link notices and email (5 a minute) are counted in the database, so they hold across restarts and several server processes. Windows are fixed one-minute blocks. "Email the link" and "Email invitation" also share the 30 emails per person per hour limit of the Send dialog, and take up to 25 people per click.
