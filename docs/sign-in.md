# Sign-in and workspaces (PBS-7.0 / 7.6)

## How it works

- A person in a workspace is a `users` row. The same email can have one row per workspace (`users_workspace_email` unique on `(workspace_id, email)`).
- Signing in proves an email. Its workspaces are all its active `users` rows; the `pbs_ws` cookie picks one (checked against that list on every request, else the oldest). `src/server/session.ts` `getCurrentUser()` returns that row, so every existing access check works unchanged.
- Sessions: a random 256-bit token in the httpOnly `pbs_session` cookie (SameSite=Lax, Secure in production, 30 days). The `sessions` table keeps only its SHA-256. Log out deletes the row.
- No open sign-up: only an email that already has an active `users` row somewhere can sign in. Add people (or create a workspace from the switcher) first.
- `/login` offers **Continue with Google** (when configured) and **Continue with email** (a one-time link, 15 minutes, hashed at rest, sent through the first of the person's workspaces whose Settings ▸ Workspace ▸ Email is set up; the Sent mail log stores it redacted). Requests are rate-limited in `form_rate_limits` (5 a minute per address, 20 per IP behind `TRUST_PROXY`).
- Development: `PBS_DEV_AUTOLOGIN=1` signs in `PBS_DEV_USER_EMAIL` when there's no session (never in production). When email isn't set up, the link is printed in the dev server's log.
- Collab (`server/collab.ts`) accepts only the short-lived token `collabToken()` signs after `getCurrentUser()` and the page access check, so signed-out browsers can't connect.
- Workspace switcher: click the workspace name at the top of the sidebar. ⌘⇧1…9 / Ctrl+Shift+1…9 switch directly.

## Turn on Google sign-in

1. Google Cloud Console → pick or create a project → **APIs & Services → OAuth consent screen**: user type *Internal* (only your Google Workspace domain) or *External*; app name "PBS"; scopes `openid`, `email`, `profile`.
2. **APIs & Services → Credentials → Create credentials → OAuth client ID** → type *Web application*.
   - Authorised JavaScript origins: your `APP_URL`, e.g. `https://pbs.example.com` (and `http://localhost:3100` for development).
   - Authorised redirect URIs: `APP_URL/api/auth/google/callback`, e.g. `https://pbs.example.com/api/auth/google/callback` (and `http://localhost:3100/api/auth/google/callback`).
3. Put the client ID and secret in the server's `.env` (never in git): `GOOGLE_CLIENT_ID=…`, `GOOGLE_CLIENT_SECRET=…`, and `APP_URL=https://pbs.example.com` (no trailing slash). Restart the app.
4. `/login` now shows **Continue with Google**. Only Google accounts with a verified email that matches a PBS person sign in.

## Database change (applied by hand, `pnpm db:push` stops on an older unrelated prompt)

```sql
create unique index users_workspace_email on users (workspace_id, email);
create index users_email on users (email);
alter table users drop constraint users_email_unique;
create table sessions (id text primary key, email text not null, created_at timestamptz not null default now(), expires_at timestamptz not null, last_seen timestamptz not null default now());
create index sessions_email on sessions (email);
create table login_tokens (id text primary key, email text not null, created_at timestamptz not null default now(), expires_at timestamptz not null);
```
