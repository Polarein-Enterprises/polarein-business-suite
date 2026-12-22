# Access and clients (7.6): where it lives

7.6 adds to the access rules built in 7.0 to 7.5. The regression test pins the 7.1 to 7.5 answers, and every 7.6 change keeps them.

## Resolver
Page levels come from `src/server/pages.ts` (`pageAccess`, `pageLevels`, `requirePage`) and the pure rules in `src/lib/access.ts` (`isClient`, `clientLevel`). Clients take a separate early return; the member path is unchanged.

## Sharing and groups
`src/server/share-actions.ts` (teams as groups, include subpages, the 200-share cap, client actions) and `src/server/share-policy.ts` (who may grant what).

## Guests and companies
A guest is `users.role = guest`. A client is a guest with a `client_company_id`. Companies: `src/server/client-company-actions.ts`. Client invitations: `src/server/client-invite-actions.ts`, beside the 7.0 invite path.

## Client shell and derived document
- `src/lib/client-doc.ts` and `server/client-docs.ts`: the read-only document clients connect to, holding the body and client-visible threads only.
- `src/server/client-shell.ts`: the client sidebar, home and links.

## Client table views
`src/server/client-views.ts` (shares, scopes, scoped reads and totals, approve) and the `/cv` route at `src/app/(app)/cv/[viewShareId]`.

## Hidden fields
`src/server/hidden-props.ts`: `hiddenPropIds(user, tableId)`, applied at every row reader.

## View as client
`src/server/preview-as-client.ts` and the `/preview-client` page. A static server render, no session.

## Teamspace join
`src/server/teamspace-join-actions.ts` and the `/teamspaces` page (browse, join, ask, Inbox grant or dismiss).

## Admin log
`src/server/audit.ts` (`writeAudit(tx, entry)`), the append-only trigger from `docs/migrations/7.6-access.sql`, and the audit page under Settings ▸ Organisation ▸ Audit.

## Roles
`src/server/capabilities.ts` (the six custom-role capabilities) and the read-only matrix on the roles page, generated from `ROLE_RULES`.

## Removal and recheck
- `src/server/user-removed.ts`: `handleUserRemoved` (revokes Google, closes sockets).
- `server/access-recheck.ts`: the 60-second check of open connections, in the collab process.
- `server/access-sweep.ts`: the nightly sweep of expired shares, redemptions and old rate-limit rows.

## Origin check
`src/server/assert-origin.ts`, used by mutating route handlers that take a session. See `docs/SECURITY.md` for the exempt list.

## Public links
`src/server/public-share.ts` and `src/app/s/[token]`. 256-bit tokens, identical failure page, no-store and noindex headers.

## Tests
- `src/server/access-regression.db.test.ts`: pins the 7.1 to 7.5 access answers. Run it alone: `pnpm exec tsx --env-file=.env --test src/server/access-regression.db.test.ts`.
- Other 7.6 DB tests sit beside the files above (for example `teamspace-join.db.test.ts`).

Status and per-requirement evidence: `docs/access/PRD-CHECK.md`. Owner steps: `docs/access/ADMIN.md`.
