# Search, notifications and API (7.7): where it lives

7.7 adds to the access rules from 7.0 to 7.6. Search, notifications, push, email, the API and the connector all read page access through the same SQL rule in `src/server/access-sql.ts`.

## Search
`src/server/search/*` holds the index, the query, the workspace search and quick search, and the admin rebuild. `server/search-index.ts` keeps the index current. Pages: `/search` (`src/app/(app)/search`), the palette in ⌘K, and the API route `src/app/api/v1/search`.

## Notifications and Inbox
- `src/server/notify.ts`: the core. Folding, routing, sentences, access rules.
- `src/server/follow-actions.ts`: follow, mute and request review on pages.
- `server/notify-events.ts` and `server/notify-comments.ts`: the writers that feed it.
- `src/server/inbox-actions.ts`: Inbox categories and review buttons.
- Live stream: `src/app/api/notifications/stream`. Unread count and tab title follow it.

## Push
`src/server/push/*` (Web Push on Node crypto), `src/server/push-actions.ts` (device registration), `server/push-send.ts` (send loop with retries). The service worker is `src/app/sw.js`, served at `/sw.js`. Keys are made with `scripts/make-vapid.ts`. Payloads carry no page content.

## Email and digest
`src/lib/platform-mail.ts` and `src/server/mail-transport-shared.ts` (the shared transport), `server/email-send.ts` (the delay and the daily digest loop), `src/server/notification-prefs-actions.ts` (per-person preferences). The unsubscribe page is `src/app/unsubscribe/[token]`.

## API
- `src/server/api/*`: auth, actor override, scopes, idempotency, rate limits, call log, services, OpenAPI.
- Routes: `src/app/api/v1/**`. Each call runs as the token owner, within its scopes.
- `src/server/api-token-actions.ts`: create, edit, revoke, reassign.
- Settings page: Settings ▸ API and connections.

## Claude connector (MCP)
- `src/server/mcp/*`: `tools.ts` (7 read, 7 write), `cap.ts` (output labelled as data and capped), `oauth.ts`, `register.ts`, `grants.ts`, `auth.ts`.
- `src/lib/mcp/*`: PKCE (S256 only), redirect matching, OAuth parameters.
- Routes: `/mcp` (`src/app/mcp/route.ts`), `/oauth/*` (authorize, token, register, revoke), `/.well-known/oauth-protected-resource` and `/.well-known/oauth-authorization-server`.
- Admin switches and grants: `src/server/mcp-grant-actions.ts`. Screen: Settings ▸ Connected apps.

## Outbound safety
`src/lib/net/public-host.ts` (checks that a host resolves to a public address) and `src/server/net/pinned-request.ts` (the request goes to that validated address, with no redirects, a timeout and a size cap).

## Platform settings
`src/server/platform-settings.ts`: admin-only updates, each change written to the audit log.

## Tests
- `src/server/platform-regression.db.test.ts`: pins search, notifications and sessions from 7.1 to 7.6.
- `src/server/platform-gate.test.ts`: checks that every admin action passes the admin gate.
- `src/server/platform-touchpoints.test.ts`: checks that the 7.7 file lists (push, API settings, unsubscribe, scripts) are in place.
- Others: `src/server/search/*.db.test.ts`, `src/server/api/*.db.test.ts`, `src/server/mcp/*.test.ts`, `src/server/push/webpush.test.ts`, `src/server/net/pinned-request.test.ts`.
