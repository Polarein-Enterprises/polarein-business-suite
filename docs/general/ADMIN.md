# General platform: owner steps (7.8)

Only the owner runs these. Nothing here has been run on the live server. Aman must say yes before any migration reaches the live database, and after a backup.

## 1. Update the existing server (the Mac with `pbs-*` containers)

The live database is the one in the `pbs-db-1` container. **Don't run `pnpm migrate` on the Mac for this:** `DATABASE_URL` in `.env` points at the old Homebrew copy, so it would change the wrong database. The commands below run inside a `web` container, which uses the live one.

1. **Back up first**, and keep a copy of `uploads/`:
   ```bash
   docker exec pbs-db-1 pg_dump -U pbs -Fc pbs > ~/.local/share/pbs/backups/pbs-before-7.8-$(date +%Y%m%d-%H%M).dump
   ```
2. **Build the 7.8 image and tag it `latest`**, but don't restart `web` or `collab` yet (`docs/HANDOFF.md` §8, steps 1 to 4).
3. **Record the migrations the database already has.** 7.7 and everything before it were applied by hand; this only notes them and runs nothing:
   ```bash
   docker compose run --rm --no-deps -T web pnpm exec tsx scripts/migrate.ts --mark-through 7.7-page-origins-mcp.sql
   ```
4. **See what is left.** It must list exactly `7.8-general.sql`, `7.8-checks.sql` and `7.8-rls.sql`:
   ```bash
   docker compose run --rm --no-deps -T web pnpm exec tsx scripts/migrate.ts --dry-run
   ```
5. **Apply them:**
   ```bash
   docker compose run --rm --no-deps -T web pnpm exec tsx scripts/migrate.ts
   ```
6. **Only then** restart `web` and `collab` from the new image (`docs/HANDOFF.md` §8, step 5).

### Pages left in the wrong home

Older builds could move a table or page without its rows or subpages (and hand one over without them), so they stayed readable in the old place. After the update, run this once. It only reads: it changes nothing and prints ids, never titles.

```bash
docker exec -i pbs-db-1 psql -U pbs -d pbs <<'SQL'
select c.workspace_id, c.id as page_id, c.kind, c.parent_id, p.kind as parent_kind,
       c.teamspace_id, c.owner_id, p.teamspace_id as parent_teamspace, p.owner_id as parent_owner,
       (c.deleted_at is not null) as in_trash
from pages c join pages p on p.id = c.parent_id
where c.teamspace_id is distinct from p.teamspace_id
   or (c.teamspace_id is null and c.owner_id is distinct from p.owner_id)
order by c.workspace_id, c.parent_id;
SQL
```

No rows means nothing to do. For a hit, open the parent (`/p/<parent_id>`, for a table: the table itself) as someone who can, and use **Move** on it once: everything under it takes the home of the place it lands in, so move it to where it belongs. Then run the query again. A row with `kind` or `parent_kind` of `meeting` can be a meeting that was moved under a page and keeps its own home on purpose: leave it unless the wrong people can read it.

Apply with nobody using the app: `7.8-rls.sql` briefly locks every table. It changes nothing for the app until `PBS_RLS=1` is set. Turning that on is a separate step with its own check first: `docs/general/DATABASE-SEPARATION.md`, "Turning it on".

## 2. A new dedicated server

The server needs Ubuntu, a domain name whose A record points at the server, and ports 80 and 443 open. Only the proxy is published to the internet.

1. Copy the repository to the server.
2. Install and set up:
   ```bash
   sudo deploy/install.sh
   ```
   It installs Docker, curl and bzip2 if they are missing, writes `.env` (readable only by its owner), builds the image, applies the migrations, waits for `/api/health`, and prints a one-time setup link. Running it again keeps `.env` and refuses if the server is already set up.
3. Open the setup link and finish the wizard.

After the link, the installer downloads the speech models for meeting transcription (about 3.3 GB, from Hugging Face, GitHub and, for the converter it throws away, PyPI and pytorch.org; 5 GB of extra free disk while the Hinglish model is converted) into `/var/lib/pbs-models` (or `PBS_MODELS_DIR` in `.env`). PBS can be used meanwhile. If the download fails the install still succeeds; run `sudo deploy/polarein speech-models` to continue it.

On 22 Dec the whole path (install, speech models, backup, restore, update, falling back from a broken update, import, restart) passed in an Ubuntu 24.04 container (arm64) with a local certificate. A rented server with a public domain, a firewall and an x86_64 processor has not been tried.

## 3. Commands on a dedicated server

All commands run as `sudo deploy/polarein <command>`:

| Command | What it does |
|---|---|
| `install` | First install (same as `deploy/install.sh`) |
| `update [--no-pull]` | Backs up the database, fetches the new version (fast-forward only, when the folder is a git checkout), builds, migrates, restarts and checks health. If the new version fails, the old image is put back. |
| `restart` | Restarts the app after you edit `.env` |
| `logs [service]` | Follows the logs (web, collab, db, caddy) |
| `env-check` | Checks `.env` without printing any value |
| `speech-models` | Downloads the missing speech model files and checks each against a fixed checksum. Safe to run again; a broken download continues where it stopped. `update` runs it only when a file is missing. |
| `setup-token` | A new setup link, while setup is not finished |
| `emergency-admin <email>` | A one-time sign-in link for an existing owner or admin, valid 15 minutes. It creates no account and changes no role. Use it when email and Google sign-in are broken. |
| `backup` | A database dump and an archive of uploads and data |
| `restore <file.dump>` | Puts a backup into an empty install. |
| `import <export.tar.gz>` | Loads a full export of one organisation (Settings, Data) into an empty install, keeping every id. Run it straight after `install.sh`. It refuses a server that already has an organisation. It needs free disk space of about the size of the export in `/var/tmp`. Afterwards setup is finished, so the printed setup link no longer works: sign in with Google, or use `emergency-admin`. |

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
