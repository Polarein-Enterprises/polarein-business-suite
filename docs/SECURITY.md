# Security notes for operators

What to set, and what is known and accepted. Reporting a problem: tell the organisation owner or whoever runs the server.

## TRUST_PROXY (per-address rate limits)

`TRUST_PROXY` says how many reverse proxies sit in front of PBS (`1`, or `true`, for one; `2` for two). Leave it **empty** unless every request reaches PBS through a proxy you control that **overwrites** the `X-Forwarded-For` header. Without that, any visitor can send their own `X-Forwarded-For` and pick a new "address" for every request, which defeats the limits below.

- **Empty (default):** PBS ignores `X-Forwarded-For`. There is no per-address key: sign-in, public forms, visitor comments and the phone stub use only their per-address (email), per-form or shared limits.
- **Set:** PBS reads the client address that many entries from the right of `X-Forwarded-For` (`clientIp` in `src/lib/forms.ts`) and adds per-address limits to:
  - email sign-in links: 20 a minute per address (5 a minute per email address always applies);
  - public forms: the per-address allowance on answers and upload bytes (the per-form daily cap always applies);
  - visitor comments on shared pages: per address and link;
  - the phone-call stub (`/api/meetings/phone`);
  - the address shown, masked, in the sign-in session list.

If you set it to a number larger than the proxies you really have, the leftmost entries are client-controlled again; if smaller, you rate-limit your own proxy. Check with the header your proxy actually sends.

## Public forms: upload size

An anonymous form takes at most 25 MB per answer (less if the organisation's limit is lower), whatever the organisation allows signed-in people. All public form bodies held at once are limited to 250 MB per web server process; past that PBS answers "try again in a minute".

## Backups on a dedicated server

`deploy/polarein` writes backups to `/var/lib/pbs-backups` (owned by root, mode 0700), which no container mounts, so the app cannot change what is later restored. Copy them off the server.

## APP_URL

Links in emails (sign-in, share, send) and the OAuth redirect addresses use `APP_URL`, never the request's `Host` header. Without `APP_URL`, only a development server falls back to a local or private-network host. In production, PBS refuses to send those links until it is set (the Send dialog says so; the sign-in form tells the visitor to ask an admin).

## Who can create organisations

Settings ▸ Security ▸ "Who can create new organisations": owners, owners and admins (default), or members and above. Guests never. Someone in several organisations needs every one of them to allow their role there (the strictest rule wins). Owners change it; the change is in the Audit log.

## Known advisories

Both are moderate and reported by `pnpm audit`; each entry says why it is not patched.

- **uuid 8.3.2 (GHSA-w5hq-g745-h8pq, buffer bounds in v3/v5/v6 when a buffer is passed)**, reached through `exceljs`. Not reachable: exceljs calls only `v4()` with no arguments (`lib/xlsx/xform/sheet/cf-ext/cf-rule-ext-xform.js`), never the buffer form of v3/v5/v6. PBS itself does not import `uuid`. No override; revisit when exceljs updates.
- **glob 7.2.3 (GHSA-c6wh-w8c3-cv3g, absolute `ignore` pattern with braces)**, reached through `exceljs > archiver > archiver-utils`. Not reachable: glob is used only by archiver-utils' `file.expand`/`file.match` helpers, which archiver's `append` and exceljs's writer never call, and no pattern or `ignore` option comes from a user. PBS writes spreadsheets with `writeBuffer()` and reads them with `load()` (`src/server/spreadsheet.ts`). No override; revisit when exceljs updates archiver.

## 7.6 access and clients

- **Audit log is append-only.** `audit_log` has a trigger that refuses DELETE, and refuses UPDATE except where only `actor_id` or `page_id` is set to null by a foreign key. Workspace purge sets a transaction flag (`pbs.purge`) that allows DELETE; tests use the same flag. **Accepted risk (plan Q10):** the database role that owns the tables can still drop the trigger or TRUNCATE the table. Keep database access to the operator.
- **Origin check on mutating routes.** `src/server/assert-origin.ts` refuses a POST that carries a foreign `Origin` on route handlers that take a session. Exempt, by design: the Google calendar webhook (called by Google, not from a browser), public form submit (anonymous by design, rate limited), and the phone-call stub (`/api/meetings/phone`, rate limited). Server Functions keep Next's own Origin and Host check.
- **Public link tokens** are 256-bit random values, compared by unique-index lookup. Failures return one identical "no longer works" page. Responses carry `noindex` and `Cache-Control: private, no-store`. Reads are rate limited per address and per link when `TRUST_PROXY` is set (see above). Sentry masks secret links (`/s/`, `/f/`, `/forms/`, `/invite/`, `/unsubscribe/`, `?t=` and `?token=`) in addresses, messages, exceptions, logs and breadcrumbs.
- **Guests and clients never receive internal comments.** Clients connect to a derived read-only collab document that holds the page body and client-visible threads only. Their comments go through the server comment path and are written as client-visible. The member document is never sent to a client.
- **Removed people are rechecked every 60 seconds.** Open collab and realtime connections re-check the person and page level every 60 s and close on loss. Removal closes their sockets at once and disconnects their Google connection. Removal takes effect on the next request.

## 7.7 search, notifications and API

- **API tokens** are stored as SHA-256 hashes only, and compared in constant time. Every failure (unknown, revoked, expired, wrong scope) gets the same 401, so a caller cannot tell them apart.
- **OAuth (Claude connector)** uses PKCE S256 only, exact redirect matching, single-use codes and rotating refresh tokens. Reusing a code or a refresh token revokes the whole grant. The issuer comes from `APP_URL`, never from the Host header.
- **MCP output** is labelled as data and capped in size. There are no destructive tools: no delete, move, rename, share or restore.
- **Outbound requests** (`src/server/net/pinned-request.ts`) are pinned to a public address checked by `src/lib/net/public-host.ts`. They follow no redirects, have a timeout and a size cap.
- **Push payloads** carry no page content, only a short notice and a link.
- **Unsubscribe tokens** are HMAC-signed and carry an epoch, so changing the epoch invalidates old links.
