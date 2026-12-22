# General platform: owner steps (7.8)

Only the owner runs these. Nothing here has been run on the live server. Aman must say yes before any migration reaches the live database, and after a backup.

## 1. Update the existing server (the Mac with `pbs-*` containers)

1. **Back up first.** Take a database dump and keep a copy of the uploads. Check the free disk space.
2. **Record the migrations that are already applied.** On the existing database, the 7.7 migrations are already in place, so mark them as applied without running them:
   ```bash
   pnpm exec tsx --env-file-if-exists=.env scripts/migrate.ts --mark-through 7.7-page-origins-mcp.sql
   ```
   This is the `migrate` script in `package.json` with the flag added. Run it against the live database only with Aman's yes.
3. **Apply the 7.8 migrations:**
   ```bash
   pnpm migrate
   ```
   This runs `docs/migrations/7.8-general.sql` and then `7.8-checks.sql`. The runner records each file. It refuses to start if a file in its order list is missing.
4. **Only then** start an image with 7.8 in it (see `docs/HANDOFF.md` §8 for the rebuild steps).

The runner has a `--dry-run` flag that lists what would be applied and writes nothing. Use it first.

## 2. A new dedicated server

The server needs Ubuntu, a domain name whose A record points at the server, and ports 80 and 443 open. Only the proxy is published to the internet.

1. Copy the repository to the server.
2. Install and set up:
   ```bash
   sudo deploy/install.sh
   ```
   It installs Docker and curl if they are missing, writes `.env` (readable only by its owner), builds the image, applies the migrations, waits for `/api/health`, and prints a one-time setup link. Running it again keeps `.env` and refuses if the server is already set up.
3. Open the setup link and finish the wizard.

The install script has not been run on a real Ubuntu server. It was tried only in a throw-away project.

## 3. Commands on a dedicated server

All commands run as `sudo deploy/polarein <command>`:

| Command | What it does |
|---|---|
| `install` | First install (same as `deploy/install.sh`) |
| `update [--no-pull]` | Backs up the database, fetches the new version (fast-forward only, when the folder is a git checkout), builds, migrates, restarts and checks health. If the new version fails, the old image is put back. |
| `restart` | Restarts the app after you edit `.env` |
| `logs [service]` | Follows the logs (web, collab, db, caddy) |
| `env-check` | Checks `.env` without printing any value |
| `setup-token` | A new setup link, while setup is not finished |
| `emergency-admin <email>` | A one-time sign-in link for an existing owner or admin, valid 15 minutes. It creates no account and changes no role. Use it when email and Google sign-in are broken. |
| `backup` | A database dump and an archive of uploads and data |
| `restore <file.dump>` | Puts a backup into an empty install. There is no import command here; see the known limits in `PRD-CHECK.md`. |

## 4. Backups

Dedicated backups go to `/var/lib/pbs-backups` (set with `PBS_BACKUP_DIR`). The folder is owned by root, mode 700, and no container mounts it, so the app cannot change what is restored. Keep a private copy of `.env` with each backup, away from the server. Without `APP_SECRET`, saved passwords and Google tokens cannot be read.

`BACKUP_KEEP` in `.env` sets how many backups are kept (default 7).

## 5. `PBS_PURGE`

Off by default. When set to `1` in `.env`, the server purges deleted workspaces whose purge date has passed, once an hour. The purge removes the workspace's rows, uploads, meeting files and exports. It cannot be undone.

Do not turn it on until you have decided what is deleted and have a backup. The live database holds test-like workspaces, and nothing is purged unless this is set. After you change `.env`, run `sudo deploy/polarein restart`.

## 6. Google redirect addresses

In the Google Cloud OAuth client, add both of these under Authorised redirect URIs, using the server's `APP_URL`:

- `{APP_URL}/api/auth/google/callback` (sign-in)
- `{APP_URL}/api/connections/google/callback` (Connect Google)

The full Google steps are in `docs/google/ADMIN.md`. The client id and secret go in the server `.env`. People never enter them.

## 7. Upload limit

The workspace upload limit is set in the workspace settings. The default is 25 MB and the most you can set is 100 MB. Public form uploads stay at 25 MB whatever the limit is. The proxy accepts request bodies up to 110 MB, above the largest allowed upload.

## 8. Things that must be true before you go live

- `.env` has `APP_SECRET`, `COLLAB_SECRET` and `PBS_DB_PASSWORD`, each at least 32 characters. `sudo deploy/polarein env-check` checks this and prints no values.
- `PBS_DEV_AUTOLOGIN` and `PBS_PLAIN_HTTP` are not set on a server.
- The server clock is right. A wrong clock breaks Google sign-in and push. The health report shows the difference.
