# Search, notifications and API (7.7): owner steps

## 1. Database
1. Back up the live database first:
   ```bash
   docker exec pbs-db-1 pg_dump -U pbs -d pbs -Fc > ~/.local/share/pbs/backups/pre-7.7-$(date +%F).dump
   ```
2. Apply the 7.6 migrations first (if not yet live), then the 7.7 ones, in this order:
   ```bash
   docker exec -i pbs-db-1 psql -U pbs -d pbs < docs/migrations/7.7-platform.sql
   docker exec -i pbs-db-1 psql -U pbs -d pbs < docs/migrations/7.7-page-origins-api.sql
   docker exec -i pbs-db-1 psql -U pbs -d pbs < docs/migrations/7.7-page-origins-mcp.sql
   ```
3. Rebuild and restart `web` and `collab`. The new loops (search index, notify, push, email, digest and API purge) run in collab, so collab must restart. Follow `docs/HANDOFF.md` §8.

Do not apply these to the live database until Aman says yes.

## 2. Push keys
Without keys, push stays off and nothing is sent.
1. Run `pnpm exec tsx scripts/make-vapid.ts`.
2. Put `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT` in `.env`. `VAPID_SUBJECT` is a `mailto:` address.
3. Restart collab.

Never commit `.env`.

## 3. API
The API is on by default but does nothing until an admin makes a token. Go to Settings ▸ API and connections, create a token, and copy the secret: it is shown once.

## 4. Claude connector
It is off by default.
1. Go to Settings ▸ Connected apps and turn on the switches you want.
2. In claude.ai, Claude Desktop or Claude Code, add the connector address `<APP_URL>/mcp`. Use the real `APP_URL`, for example `http://localhost:3100/mcp` on this Mac.
3. Each person signs in with their own account. The connector acts only with that person's access.

## 5. Email alerts
Email alerts and the digest use each organisation's own Email settings. If those are not set, no email is sent.
