# General platform: owner steps (7.8 and 7.9)

Only the owner runs these. Nothing here has been run on the live server. Aman must say yes before any migration reaches the live database, and after a backup.

## 1. Update the existing server (the Mac with `pbs-*` containers)

From 7.7 straight to 7.9. The live database is the one in the `pbs-db-1` container. **Don't run `pnpm migrate` on the Mac for this:** `DATABASE_URL` in `.env` points at the old Homebrew copy, so it would change the wrong database. The commands below run inside containers, which use the live one. Run them in the repository folder, in one terminal window, in this order. If a command fails, stop there.

The whole path was rehearsed on 22 Dec with made-up data (20,000 pages) on Postgres 16, without Docker. The live server has Postgres 14, so step 5 tries the update on a copy first.

### Before you start: what people will notice

- **Signing in again:** people who haven't used the app for 14 days (guests: 7) sign in again.
- **Mail:** an organisation's own mail server on a private address (such as `192.168.…`) stops sending. If sign-in links go through it, set `PBS_SMTP_HOST` in `.env` first, or people can't get a link.
- **Guests in an ordinary team** no longer see what was shared with that team. Move them to a clients group.
- **Meetings shared with guests** are closed to them until someone shares the meeting again.
- **Meeting attendees** can open the meeting's notes page from search and links, with the right they already had in the notes editor on the meeting screen (attendees edit, viewers read).
- **Public links to tables and rows** stop working. Links to pages stay.
- **Meetings stuck since 17 Dec:** those without audio become "failed" or "Not recorded". Those that still have audio are transcribed. Their notes are only written, with the organisation's Claude key, when someone presses **Write notes**.

### The steps

1. **Take the new code and start only the database.** Nobody can use the app from here until step 8. Stop if `git status --short` lists files you changed yourself.
   ```bash
   colima start
   export DOCKER_HOST=unix://$HOME/.colima/default/docker.sock
   git status --short
   git fetch origin main && git switch main && git merge --ff-only origin/main &&
     docker compose stop web collab &&
     docker compose up -d --wait db &&
     echo "The new code is here, and only the database is running."
   ```
2. **See who is affected.** This only reads:
   ```bash
   docker exec -i pbs-db-1 psql -U pbs -d pbs <<'SQL'
   \echo Mail servers (a private address stops working)
   select id, name, settings->'email'->'smtp'->>'host' as mail_server from workspaces where settings->'email'->>'mode' = 'smtp' order by created_at;
   \echo Guests in ordinary teams that have shares (move them to a clients group)
   select distinct u.email, t.name as team from team_members m join teams t on t.id = m.team_id join users u on u.id = m.user_id
   where u.role = 'guest' and u.removed_at is null and t.kind = 'members' and exists (select 1 from page_shares s where s.team_id = t.id);
   \echo Public links on tables and rows (they stop)
   select l.id as link, p.id as page from share_links l join pages p on p.id = l.page_id left join pages up on up.id = p.parent_id
   where l.revoked_at is null and (l.expires_at is null or l.expires_at > now()) and p.deleted_at is null and (p.kind = 'database' or up.kind = 'database');
   SQL
   ```
3. **Back up the database, the files and `.env`.** The database backup is read back before it counts:
   ```bash
   B=~/.local/share/pbs/backups/pbs-before-7.9-$(date +%Y%m%d-%H%M)
   (umask 077
     docker exec pbs-db-1 pg_dump -U pbs -Fc pbs > "$B.partial" &&
     docker exec -i pbs-db-1 pg_restore -f /dev/null < "$B.partial" &&
     mv "$B.partial" "$B.dump" &&
     tar -czf "$B.files.tar.gz" uploads data &&
     cp .env "$B.env" && ls -lh "$B".*)
   ```
   You must see three files: `.dump`, `.files.tar.gz` and `.env`. If one is missing or a `.partial` file is left, delete the `.partial` and find out why (often the disk is full) before you go on. Keep a copy away from this Mac; `.env` holds secrets, and without its `APP_SECRET` saved keys can't be read.
4. **Build both images:** the old version to fall back to (no old image is left on this Mac), then the new one. For the new one, use `docs/HANDOFF.md` §8, steps 2 and 3 only, with the tag `pbs-app:latest`. **Skip its step 4:** it would overwrite the old version. Then give the new one a second name, so that it's still there after way 1: `docker tag pbs-app:latest pbs-app:new`. Two images need about 6 GB of free disk space (an estimate).
   ```bash
   rm -rf /tmp/pbs-old && mkdir /tmp/pbs-old && git archive 4e13ca6 | tar -x -C /tmp/pbs-old
   docker build -t pbs-app:prev --build-arg NEXT_PUBLIC_COLLAB_URL=ws://127.0.0.1:1234 /tmp/pbs-old
   ```
5. **Try the update on a copy.** `7.7-page-origins-mcp.sql` is the last file the live database already has; `--mark-through` only notes that. The list must show exactly these five: `7.8-general.sql`, `7.8-checks.sql`, `7.8-rls.sql`, `7.9-automations.sql`, `7.9-tables.sql`.
   ```bash
   docker exec pbs-db-1 dropdb -U pbs --if-exists pbs_try &&
   docker exec pbs-db-1 createdb -U pbs pbs_try &&
   docker exec -i pbs-db-1 pg_restore -U pbs -d pbs_try --exit-on-error --single-transaction < "$B.dump" &&
   docker compose run --rm --no-deps -T web sh -ec '
     export DATABASE_URL="${DATABASE_URL%/pbs}/pbs_try"
     pnpm exec tsx scripts/migrate.ts --mark-through 7.7-page-origins-mcp.sql
     pnpm exec tsx scripts/migrate.ts --dry-run
     pnpm exec tsx scripts/migrate.ts' </dev/null &&
   docker exec pbs-db-1 dropdb -U pbs pbs_try &&
   echo "The copy was updated."
   ```
   Go on only if the last line says "The copy was updated."

   An error here has not touched the live database. Stop, and start the old version again ("Going back" below, way 1).
6. **Note what the live database already has, and look at the list again.** The same five files:
   ```bash
   docker compose run --rm --no-deps -T web pnpm exec tsx scripts/migrate.ts --mark-through 7.7-page-origins-mcp.sql </dev/null
   docker compose run --rm --no-deps -T web pnpm exec tsx scripts/migrate.ts --dry-run </dev/null
   ```
7. **Apply them to the live database:**
   ```bash
   docker compose run --rm --no-deps -T web pnpm exec tsx scripts/migrate.ts </dev/null
   ```
   If this stops halfway, the files before the failed one stay applied, and that does no harm. Run the same command once more. If it fails again, use way 1 below and keep the message.
8. **Only then start the app:**
   ```bash
   docker compose up -d --no-build web collab
   ```
   Open it, sign in, open a page, a table and a meeting. Then do "Pages left in the wrong home" below.

The Hinglish speech model is optional: `bash scripts/setup-transcription.sh` adds it (1.6 GB to download, 5 GB free while it is converted; not tried on a Mac yet). Without it, Hinglish meetings use the same model as before.

`7.8-rls.sql` changes nothing for the app until `PBS_RLS=1` is set. Turning that on is a separate step with its own check first: `docs/general/DATABASE-SEPARATION.md`, "Turning it on".

### Going back

**Way 1: the old app, today's data.** Nothing is lost, and nothing has to be restored: 7.7 works on the updated database (its own database tests pass on it).
```bash
docker tag pbs-app:prev pbs-app:latest && docker compose up -d --no-build web collab
```
To try the update again later, stop the app, take a new backup (steps 1 and 3) and put the new version back with `docker tag pbs-app:new pbs-app:latest`. Then go on from step 5; files that are already applied are skipped.

**Way 2: the old data as well.** Only if the data itself is damaged. **Everything written since the backup is lost.** The backup is first restored into a new database beside the live one. The live one is only set aside, under the name `pbs_broken`, once that has worked. Never use `pg_restore --clean` on the updated database: it fails halfway and leaves a mix of both versions.

1. List the backups, and put the file you want into `F`, without quotes:
   ```bash
   ls -lh ~/.local/share/pbs/backups/
   F=~/.local/share/pbs/backups/pbs-before-7.9-DATE-TIME.dump
   ```
2. Restore and swap. Each line runs only if the one before it worked:
   ```bash
   test -s "$F" &&
     docker exec -i pbs-db-1 pg_restore -f /dev/null < "$F" &&
     docker compose stop web collab &&
     docker exec pbs-db-1 dropdb -U pbs --if-exists pbs_restored &&
     docker exec pbs-db-1 createdb -U pbs pbs_restored &&
     docker exec -i pbs-db-1 pg_restore -U pbs -d pbs_restored --exit-on-error --single-transaction < "$F" &&
     docker exec pbs-db-1 psql -U pbs -d postgres -v ON_ERROR_STOP=1 --single-transaction -c 'alter database pbs rename to pbs_broken' -c 'alter database pbs_restored rename to pbs' &&
     echo "The old data is back."
   ```
   Without the last line, the live data is still in place, unchanged. "is being accessed by other users" means a program is still connected to the database: close it and run this again.
3. Start the old app with the command of way 1.

`pbs_broken` stays until you delete it yourself. Files uploaded since the backup stay on the disk and do no harm.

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

**Backups and health.** The installer sets two timers (`sudo deploy/polarein timers` sets them again; a server updating from an older version gets them on its second update or with that command). One dumps the database every day into `/var/lib/pbs-backups` (`pbs-daily-*.dump`, the last `BACKUP_KEEP`, default 7); files are only in `sudo deploy/polarein backup`. Settings > About and health shows the age of the newest dump and warns past 2 days. The dumps are on the same server as the data, so **the host's own backup must still be switched on**. The other timer restarts web or collab when its health check has failed for about 2 minutes.

**Memory.** One transcription needs about 3 GB in the collab container. The installer sets `PBS_COLLAB_MEMORY` from the server's memory (all but 2.5 GB, at most 6 GB). Under 3 GB, which includes a 4 GB server, recordings are kept and the meeting says the server doesn't have enough memory to transcribe. Use 8 GB for meeting transcription.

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
| `backup` | A database dump and an archive of uploads and data. The dump is read back before it gets its name; if either part is incomplete the command fails and leaves no file for that part. A file that changed while it was copied does not fail the backup; the command says so |
| `restore <file.dump>` | Puts a backup into an empty install. The backup is first restored into a new database beside the one in use, which is renamed, not dropped, only after that has worked; its name (`pbs_before_restore_…`) is printed. A backup that does not restore changes nothing. |
| `import <export.tar.gz>` | Loads a full export of one organisation (Settings, Data) into an empty install, keeping every id. Run it straight after `install.sh`. It refuses a server that already has an organisation. It needs free disk space of about the size of the export in `/var/tmp`. Afterwards setup is finished, so the printed setup link no longer works: sign in with Google, or use `emergency-admin`. |

## 4. Backups

Dedicated backups go to `/var/lib/pbs-backups` (set with `PBS_BACKUP_DIR`). The folder is owned by root, mode 700, and no container mounts it, so the app cannot change what is restored. Keep a private copy of `.env` with each backup, away from the server. Without `APP_SECRET`, saved passwords and Google tokens cannot be read.

`BACKUP_KEEP` in `.env` sets how many backups are kept (default 7).

## Files of copies and of deleted pages (once, after this update)

A copy (duplicate, Make a copy, a template) now gets its own entry for each file, and "Delete forever" removes a page's files (see below for when their bytes go). Copies and deletions made before this version need one look, once:

1. Take a backup (section 4).
2. See what it would do, changing nothing: `docker compose run --rm --no-deps -T web pnpm exec tsx scripts/repair-copied-files.ts --dry-run </dev/null`
3. Give the older copies their own file entries (adds entries only, safe to run again): the same command without `--dry-run`. This keeps the bytes with the copy. It does not change the link inside the copy, which still points at the original: someone who cannot open the original still cannot open the file from an older copy, and after the original is deleted for good only the person who uploaded it can. To fix such a file, upload it again on the copy.
4. The second line it prints is the number of leftover files (no page, more than 30 days old, linked from nowhere) and their size. Nothing deletes them on its own. To delete them: the same command with `--delete-leftovers`. Their entries go at once; their bytes go 7 days later, as below.

It also says how many links to another page's file it could not prove were copies (for example a duplicated page whose only file is in a table cell, or a link pasted by hand). Those are left alone too. A file that something still links to is kept when its page is deleted for good, and a line `[files] kept …` is written to the log. "Something" includes saved table versions, saved components, button and column settings, workflows, teamspace links and meeting notes.

**When a deleted file's bytes go.** "Delete forever" (and the Trash period) removes the file and every right to it at once, but the bytes stay on disk for 7 days. If a saved table version brings back the deleted row with the file in its cells, the file works again there (while its bytes are there; nothing else brings a file back). A link pasted on another page never gives the file. What still shows the file elsewhere (a saved component, a button, a workflow, a teamspace link) keeps opening it for the people who could open the deleted page, and nobody else.

**Getting a removed file back by hand** (for example: someone cut it, pasted it on another page and deleted the old page). The bytes are there for 7 days, longer while something still links to them.

1. Find it. On the Mac: `docker exec pbs-db-1 psql -U pbs -d pbs -c "select name, size, removed_at, storage_key from removed_files where name ilike '%part of the name%'"`. On a dedicated server: `sudo docker compose -f deploy/compose.dedicated.yaml --env-file .env exec db psql -U pbs -d pbs -c "…"` with the same query. It lists every organisation's files, so check the name and size.
2. A file stored in Drive has no `storage_key`: it is still in Drive, untouched. Otherwise copy `uploads/<storage_key>` (in the repository folder) to a file with the file's name.
3. Give it to the person who is allowed to have it, or upload it on the page where it belongs. The old link stays broken. After 7 days a daily sweep in the `collab` process removes the bytes if nothing uses them, and writes `[files] removed the bytes of …` to the log. Purging a whole organisation (section 5) does not wait.

The numbers for your server have not been taken: only the command on that server can count them.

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
