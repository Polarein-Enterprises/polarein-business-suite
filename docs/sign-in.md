# Sign-in and workspaces (PBS-7.0 / 7.6)

## How it works

- A person in a workspace is a `users` row. The same email can have one row per workspace (`users_workspace_email` unique on `(workspace_id, email)`).
- Signing in proves an email. Its workspaces are all its active `users` rows; the `pbs_ws` cookie picks one (checked against that list on every request, else the oldest). `src/server/session.ts` `getCurrentUser()` returns that row, so every existing access check works unchanged.
- Sessions: a random 256-bit token in the httpOnly `pbs_session` cookie (SameSite=Lax, Secure in production, 30 days). The `sessions` table keeps only its SHA-256. Log out deletes the row.
- No open sign-up: only an email that already has an active `users` row somewhere can sign in. Add people (or create a workspace from the switcher) first.
- `/login` offers **Continue with Google** (when configured) and **Continue with email** (a one-time link, 15 minutes, hashed at rest). Requests are rate-limited in `form_rate_limits` (5 a minute per address, 20 per IP behind `TRUST_PROXY`).
- The email form answers the same ("If that address can sign in, we sent a sign-in link") whether or not the address has an account, so it can't be used to find out who does. An address can have at most 3 live links; a new request drops the oldest, so a stranger can't cancel your link by asking for others. After Google sign-in the person is the account holder, so "no workspace for this email" is shown there.
- The real outcome (sent, failed, no mailer) comes from `issueSignInLink` (`src/server/sign-in-link.ts`) and is shown only to a signed-in inviter, per invited email, in the invite dialog. The public form never sees it.
- Create organisation: allowed only as Security ▸ "Who can create new organisations" says (docs/organisation.md); guests never.
- Links point to `APP_URL`. Without it, only a development server may use the request's host, and only for localhost or a private network address.
- Development: `PBS_DEV_AUTOLOGIN=1` signs in `PBS_DEV_USER_EMAIL` (required, no default; the dev scripts in `scripts/` also need it, or `--email=`) when there's no session. It is ignored when `NODE_ENV=production`, and a production server refuses to start with it set. When email isn't set up, the link is printed in the dev server's log.
- Collab (`server/collab.ts`) accepts only the short-lived token `collabToken()` signs after `getCurrentUser()` and the page access check, so signed-out browsers can't connect.
- Workspace switcher: click the workspace name at the top of the sidebar. ⌘⇧1…9 / Ctrl+Shift+1…9 switch directly.

## Email for sign-in links (platform mailer)

Sign-in links are never sent through a workspace's own SMTP setup: an admin of any organisation could point that at their own server and read another person's link. They go through the platform mailer, set in the server's `.env`:

```
PBS_SMTP_HOST=smtp.example.com
PBS_SMTP_PORT=587          # default 587
PBS_SMTP_USER=...
PBS_SMTP_PASSWORD=...
PBS_SMTP_FROM=pbs@example.com
PBS_SMTP_SECURE=0          # 1 = TLS from the start; default 1 only on port 465
```

Without `PBS_SMTP_HOST` and `PBS_SMTP_FROM`, PBS uses the Email setup (Settings ▸ Workspace ▸ Email) of the oldest organisation on the server, the operator's own. No other organisation is ever used, and a failed send doesn't try another. If neither is set up, a production server logs it and sends nothing. The Sent mail log keeps the link redacted.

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
