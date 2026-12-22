# Google Workspace: admin guide

Steps for the owner in Google Cloud and the server `.env`. People never enter a Google client id or secret and never make a Cloud project: PBS's own Google client is shared by every organisation, and each person only clicks **Connect Google** (sidebar, or Settings ▸ Connected apps) and signs in with their own account (decision 22 Dec).

## 1. The server `.env`

| Key | Meaning |
|---|---|
| `GOOGLE_CLIENT_ID` | The OAuth client's id from Google Cloud. |
| `GOOGLE_CLIENT_SECRET` | The same client's secret. |
| `APP_URL` | The public address of PBS (for example `http://localhost:3100`); the redirect addresses are built from it. |
| `APP_SECRET` | Encrypts stored tokens (already set). |

Both `web` and `collab` read `.env` (`env_file` in `compose.yaml`); restart the stack after editing it. The Keys & connections screen then shows Google as "Set on the server". The admin override there stays optional and is never needed. Sign-in ("Continue with Google") reads the same two keys; it stays a separate identity-only flow, and one Google client can serve both.

## 2. Google Cloud

1. **APIs & Services ▸ Library**: enable **Google Calendar API**, **Gmail API**, **Google Drive API** and **Google Meet REST API**.
2. **OAuth consent screen**: user type **Internal**. Under **Data access (Scopes)** add `openid`, `email`, `https://www.googleapis.com/auth/calendar`, `https://www.googleapis.com/auth/meetings.space.created`, `https://www.googleapis.com/auth/gmail.send` and `https://www.googleapis.com/auth/drive`.
3. **Credentials ▸ the OAuth client ▸ Authorised redirect URIs**: add both `{APP_URL}/api/connections/google/callback` (Connect Google) and `{APP_URL}/api/auth/google/callback` (sign-in).

## 3. People connect once

One click on **Connect Google** gives one Google screen for Meet, Calendar, Gmail and Drive. People who connected before Drive was added keep Calendar, Meet and Gmail as they were; Connected apps shows Drive as Off with **Allow viewing Drive** / **Allow saving to Drive** to add it (or Reconnect Google for everything).

## 4. Daily checks

The collab process runs a purge at 03:00 and a connection sweep at 03:30 (workspace time zone). A person whose Google access was revoked gets a "needs to be renewed" notice in the Inbox, and Connected apps shows Reconnect. Details: `docs/google/README.md`. Restart the stack after an update so the loop starts (`docs/HANDOFF.md` §8).

## 5. Check it works

The Admin **Test connection** line in Keys & connections shows how many people are connected, how many need to reconnect, and how many can only view Drive.
