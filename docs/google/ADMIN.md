# Google Workspace: admin guide

Steps for the owner in Google Cloud. Calendar, Meet and Gmail steps are in `docs/calendar/ADMIN.md`; do those first, then add Drive below. Never put Google's client ID or secret in a file that goes to git: enter them in PBS (Settings ▸ Organisation ▸ Keys & connections).

## 1. Google Cloud

Use the same project and OAuth client as Meetings and Calendar.

1. **APIs & Services ▸ Library**: enable the **Google Drive API**. The Calendar and Gmail APIs stay enabled.
2. **OAuth consent screen**: the user type is **Internal** (decision of 22 Dec). Under **Data access (Scopes)** add:
   - `https://www.googleapis.com/auth/drive.readonly` (viewing Drive files)
   - `https://www.googleapis.com/auth/drive` (saving to Drive)
3. Keep the Calendar and `gmail.send` scopes and the Meet scope from `docs/calendar/ADMIN.md`.
4. Save. The redirect address does not change: `{APP_URL}/api/connections/google/callback`.

## 2. Everyone reconnects

New scopes reach a person only when they connect again.

1. Open **Settings ▸ Connected apps**.
2. Press **Reconnect** on the Google row and accept on Google's screen.
3. Press **Allow viewing Drive** to use Drive links and the picker. Press **Allow saving to Drive** to save files and exports to Drive. Each is a separate permission; people who do not need one can skip it.

Until a person does, the matching feature shows Off with the reason on their Connected apps page.

## 3. Daily checks

The collab process runs a purge at 03:00 and a connection sweep at 03:30 (workspace time zone). A person whose Google access was revoked gets a "needs to be renewed" notice in the Inbox, and Connected apps shows Reconnect. Details: `docs/google/README.md`. Restart the stack after an update so the loop starts (`docs/HANDOFF.md` §8).

## 4. Check it works

The Admin **Test connection** line in Keys & connections shows how many people are connected, how many need to reconnect, and how many can only view Drive.
