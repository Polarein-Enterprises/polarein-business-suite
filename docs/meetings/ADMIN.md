# Meetings: admin guide

Status as of 16 Dec 2026.

**No keys are configured yet.** No Anthropic, Deepgram, Sarvam, Google, Zoom, Microsoft or voice-service values are set in this environment. Every provider path has been tested only with fakes. Nothing has been checked against a live provider. The steps below come from the code and from each provider's own console. Check them against the live console when you set up each provider.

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
- Lookup order: the saved key first, then the environment variable. An environment variable works without saving anything in the app.

## Keys and connections: every field

| Card | Field | Used for | Environment fallback |
|---|---|---|---|
| AI notes (Anthropic) | API key | AI notes, Ask across meetings, routing help | `ANTHROPIC_API_KEY` |
| Transcription: Deepgram | API key | Live and uploaded transcripts | `DEEPGRAM_API_KEY` |
| Transcription: Sarvam | API key | Indian-language transcripts | `SARVAM_API_KEY` |
| Google Meet and Calendar | OAuth client ID | Google Meet links | `GOOGLE_CLIENT_ID` |
| Google Meet and Calendar | OAuth client secret | Google Meet links | `GOOGLE_CLIENT_SECRET` |
| Zoom | Account ID | Zoom links | `ZOOM_ACCOUNT_ID` |
| Zoom | Client ID | Zoom links | `ZOOM_CLIENT_ID` |
| Zoom | Client secret | Zoom links | `ZOOM_CLIENT_SECRET` |
| Microsoft Teams | Tenant ID | Teams links | `MS_TENANT_ID` |
| Microsoft Teams | Client ID | Teams links | `MS_CLIENT_ID` |
| Microsoft Teams | Client secret | Teams links | `MS_CLIENT_SECRET` |
| Jitsi | Server address (optional) | Jitsi links. Empty means `https://meet.jit.si`. | `JITSI_BASE_URL` |
| Voice profiles | Service address | Speaker embeddings | `VOICE_EMBED_URL` |
| Email | Link to the Email card | Invitations by email (opt-in) | Workspace email setting (not an environment variable) |
| Recording storage | Shows the disk path | Audio files | `MEETINGS_DATA_DIR` sets the path |
| Default video platform | Dropdown | The platform the main New meeting button uses | Not an environment variable (starts as Jitsi) |

Recording storage is local disk only in v1. The card shows the path. You cannot change it on the screen; change `MEETINGS_DATA_DIR` on the server.

### Test connection

Each card with a test has a **Test connection** button. It appears only once a key is set. The result is stored and shown in plain words.

| Card | What the test does |
|---|---|
| Anthropic | Sends one short request |
| Deepgram | Checks the key with a small call |
| Google | Checks the client ID and secret with Google's token endpoint |
| Zoom | Gets a token with the app credentials |
| Microsoft Teams | Gets a token from Microsoft with the app credentials |
| Voice service | Calls the service's health address |

Jitsi and Sarvam have no Test button.

## Setting up each provider

### Anthropic (AI notes)

1. Sign in to the Anthropic console with the organisation's account.
2. Create an API key for PBS. Set a monthly spend limit in the console.
3. In Keys and connections, open AI notes (Anthropic), paste the key, and press Save.
4. Press Test connection.

The model is set in Settings, Organisation, Meetings, under AI summaries. It is pinned to the repo default. Do not switch it without a test.

Developers: do not put a key in this repo for development. Tests use stubs.

### Deepgram and Sarvam (speech)

1. Create a key in each provider's dashboard.
2. Paste it in the matching card and press Save.
3. Deepgram: press Test connection. Sarvam has no test button, so its first real transcript is the check.
4. Choose the provider under Settings, Organisation, Meetings, Speech service.

### Google (Meet links and Calendar)

Google sign-in works separately today. Google Meet needs an extra Calendar grant.

1. In Google Cloud Console, create a project or use the organisation's project.
2. Enable the **Google Calendar API** under APIs and Services, Library.
3. Set up the **OAuth consent screen**. Choose Internal if the organisation uses Google Workspace. Internal avoids Google's verification review. External apps must add each user as a test user while in testing.
4. Add the scope `https://www.googleapis.com/auth/calendar.events`.
5. Under Credentials, create an **OAuth client ID** of type **Web application**.
6. Add this exact **authorised redirect URI**:

   `{APP_URL}/api/connections/google/callback`

   `APP_URL` is the public address of PBS, for example `https://pbs.example.com`, with no trailing slash. The redirect URI must match exactly, including https.

7. Copy the client ID and client secret into Keys and connections, Google Meet and Calendar. Press Save, then Test connection.
8. Each person connects their own account. They press **Connect Google** in Keys and connections, or the Google Meet option in New meeting. The screen lists who is connected. People can disconnect at any time.

Notes:
- Calendar events are created with `sendUpdates=none`, so Google does not email attendees.
- Instant Meet links that do not use a calendar event are not built.
- If Google refuses a refresh, the person's connection is marked expired. They reconnect.

### Zoom (Server-to-Server OAuth)

1. In the Zoom App Marketplace, create a **Server-to-Server OAuth** app.
2. Add the scope **meeting:write**. Zoom may show a more specific name for this scope in new apps; choose the one that allows creating meetings.
3. Activate the app.
4. Copy the Account ID, Client ID and Client secret into Keys and connections, Zoom. Press Save, then Test connection.
5. Each person who should host Zoom links needs a Zoom user in the account with the same email address as in PBS.

Zoom uses one organisation app. Individual people do not connect separately.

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

Teams uses one organisation app. Per-person Microsoft connection is not built. Teams cannot delete online meetings created this way, so cancelling only stops PBS using the link.

### Email (invitations and "Email the link")

Email is set up under Settings, Organisation, Email. It is separate from Keys and connections, and Keys and connections shows a link to it.

| Mode | Effect |
|---|---|
| Off | No email is sent. "Email the link" is hidden. |
| SMTP | Email is sent through the SMTP server you set. |
| Log | Email is written to the outbox only. Nothing is sent. Use this for tests. |

Email is never automatic. People get "Email the link" only when email is in SMTP or Log mode, and only for people who already have access.

### Voice profiles (speaker embedding service)

PBS calls a speaker-embedding service that the organisation runs. PBS does not include it. Enter its address in Keys and connections, Voice profiles, as `VOICE_EMBED_URL`. Press Test connection to check the health address. Until it is set, voice profiles show their own unavailable message.

## Settings, Organisation, Meetings

| Section | What it controls |
|---|---|
| Speech service | Which transcription provider is used |
| AI summaries | The model and the notes behaviour |
| Consent notice | The text shown before recording starts |
| Audio retention | How long audio is kept before deletion is due |
| Audio waiting for deletion | Audio due for deletion, with delete-now and extend |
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
