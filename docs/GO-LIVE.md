# Before going live: what only Aman can do

As of 23 Dec 2026. Nothing from 7.8 or 7.9 is live. Do these in order. Never put a password or key in git or in a chat.

1. **The repository stays public** (your decision, 23 Dec). Decide what happens to the Switzer font files in it: their licence forbids passing them on (`src/app/fonts/switzer/FFL.txt`). Either take the font out or make the repository private.
2. **Merge the last fixes** into `main` (GitHub; PR 47 is already in), after reading `docs/DECISIONS-LOG.md`, including the lines marked for you to decide.
3. **Google Cloud** (console.cloud.google.com, PBS's project; `docs/google/ADMIN.md`):
   - Library: enable the Calendar, Gmail, Drive and Google Meet REST APIs.
   - OAuth consent screen (Internal), scopes: `openid`, `email`, `…/auth/calendar`, `…/auth/meetings.space.created`, `…/auth/gmail.send`, `…/auth/drive`.
   - Credentials: add the redirect addresses `{APP_URL}/api/auth/google/callback` and `{APP_URL}/api/connections/google/callback`.
   - Server `.env`: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`. Afterwards everyone presses Connect Google once.
4. **Accounts and keys** for the connectors you want (steps and test for each: `docs/automations/ADMIN.md`). All need `APP_URL` to be a public https address; `localhost` won't work. None is needed to go live.

   | Service | Where to get it | Where the keys go |
   |---|---|---|
   | Slack | api.slack.com/apps | server `.env` |
   | GitHub App | GitHub ▸ Settings ▸ Developer settings | server `.env` |
   | TallyPrime | your Tally computer (`connectors/tally-agent/README.md`) | PBS ▸ Settings ▸ Connectors |
   | Exotel or Knowlarity | their account, with KYC | PBS ▸ Settings ▸ Connectors |
   | WhatsApp Business | developers.facebook.com | PBS ▸ Settings ▸ Connectors |

5. **Back up and update from 7.7** on the Mac: `docs/general/ADMIN.md` §1, in its order. It takes the backup, tries the update on a copy, then updates. Keep a copy of the backup and `.env` off the Mac. Then run `bash scripts/setup-transcription.sh` once and restart `collab` (`docs/meetings/ADMIN.md`).
6. **Server** (only for a new dedicated server, `docs/general/ADMIN.md` §2): 8 GB of memory for meeting transcription, and switch on **the host's own backups** in the hosting panel. PBS's daily dumps sit on the same server and hold the database only.
7. **One real meeting on the Mac:** two or more people, speaking. Check the transcript, who spoke, the notes and the tasks, and that the audio is gone afterwards. 7.3 counts as done only after this.
8. **Phone check** on a real iPhone and a real Android phone: sign in, edit a page with the keyboard open, open a table, record a short meeting, receive a notification.
