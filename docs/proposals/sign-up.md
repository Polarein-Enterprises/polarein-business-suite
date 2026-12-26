# Plan: sign-up and joining an organisation (set aside, not built)

Written 26 Dec 2026. Aman: "plan it for now and keep it aside in a file". **Nothing here is built.** PBS is invite-only by the PRD (7.6, 7.8); this plan goes beyond it, so it starts only on Aman's word.

## What exists

Google sign-in, one-time email links, bulk invitations with expiry, organisation switcher, custom roles, teams, guests, open/closed/private teamspaces with requests to join, transfer, leave, delete with 7 days to cancel. See `docs/sign-in.md`, `docs/organisation.md`.

## What Notion has and PBS lacks

| # | Gap | Size | Order |
|---|---|---|---|
| 1 | Join by the firm's email domain | Small | First |
| 2 | One invite link that anyone may use | Small | Second |
| 3 | Public sign-up: create an account and an organisation | Medium | Third |
| 4 | Two-step sign-in and passkeys | Medium | Fourth |
| 5 | Microsoft sign-in | Small | When a client asks |
| 6 | SAML and SCIM (company single sign-on and automatic user management) | Large | When a client pays for it |
| 7 | Passwords, Apple sign-in | – | Not planned: email links and Google cover it |

## 1. Join by domain

- **Setting:** Security ▸ "People with these email domains can join" (list, empty by default). Three choices: join at once as Member, ask an admin first, off.
- **Proof of ownership:** only a domain that an owner of the organisation is signed in with, by Google or an email link. Public mail domains (gmail.com, outlook.com and so on) are refused.
- **Flow:** sign in → no membership → list of organisations that accept this domain → Join or Ask to join → the same landing as an invitation.
- **Reuse:** `src/lib/setup/domain.ts` (exact match, lookalikes refused), `inviteInto` for the new row, the request rows and Inbox answers of teamspace joins.
- **Removed people stay out:** a `removed_at` row blocks joining by domain; only an invitation brings them back.

## 2. Invite link

- One link per organisation, off by default, for Members only (never admin or guest). Reset makes the old one useless; expiry of 7, 30 or no days; an optional domain limit.
- The token is stored hashed. The landing page names the organisation only, never its people. 20 tries an hour per address.

## 3. Public sign-up

- **Switch on the server:** `PBS_SIGNUP=1`, off by default, so a firm's own server never opens itself.
- **Flow:** email or Google → prove the address → name → organisation name → invite colleagues (can be skipped) → a starter page, table and calendar. At most four screens.
- **The sign-in page keeps its one answer** for known and unknown addresses. The mail differs: a sign-in link, or "Finish creating your account".
- **Abuse:** rate limits as on the public forms, throwaway mail domains refused, one new organisation per address a day, mails to others only after the first day or 5 at most.
- **Needs first:** the server's own mail account, a public https address, Terms and a Privacy page (Aman's text), and `PBS_RLS=1` (separation inside the database) switched on and measured.
- **Limits per organisation** (people, storage, transcription minutes) before it opens. Transcription is the expensive one: one meeting at a time keeps a small server busy.

## 4. Two-step sign-in and passkeys

- An authenticator code and ten recovery codes, then passkeys with the browser's own API. Security ▸ "Everyone must use two steps".
- Secrets encrypted with `secret-box.ts`. The emergency admin link stays the way back in.

## Tables

`org_domains` (workspace, domain, mode, proved_by, proved_at), `org_join_links` (workspace, token hash, expires, domain only, revoked), `join_requests` (workspace, email, status, answered by). Sign-up needs no new table: it writes `workspaces` and `users`.

## Tests that must exist

- A public mail domain or a lookalike never matches. A removed person can't rejoin by domain or link.
- A reset, expired or foreign link answers the same as an unknown one.
- The sign-in form answers the same for every address.
- The isolation suite covers the three tables.

## For Aman to decide

1. Join at once or ask an admin first, as the default for domains? Suggestion: ask first.
2. Is PBS sold to other firms on our server (then 3 is needed), or installed per firm (then 1 and 2 are enough)?
3. Free trial, plans and prices. Nothing about billing is planned here.
