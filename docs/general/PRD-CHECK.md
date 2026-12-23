# 7.8 General platform: PRD check (GP-1 to GP-16)

Source: `docs/spec/7.8.md` (PRD, v2 box), `docs/spec/7.8-build-plan.md` (plan), `docs/spec/7.8-with-decisions.md` (decisions). Marks: **Done**, **Partly**, **Excluded**. Tests use fakes and the dev database; nothing is run on the live database, and no live Google, mail, push or AI service is called.

Re-read 23 Dec 2026: GP-14 changed from Done to Partly (see its row). Status 22 Dec 2026: phases 0 to 19 are in `main` (PR #45, `a1efdfb`). The items finished after that are on branch `7.8-completion`, not pushed. Neither is live. Phase 1 regression pins are done. The commits below are the evidence for each mark. Marks come from the commit messages and the code paths named in them. Every suite was run on `0c268d3` on 22 Dec: `pnpm test` 1031 pass, 0 fail, 206 skipped; 121 DB files, 0 failed (`diarize.db.test.ts` skips, it needs the speech tools); isolation suite 1854 attacking calls and 588 controls, 0 failed, with `PBS_RLS` off and on; production build passes.

- Phase 1 (regression pins): done. `general-regression.db.test.ts`, `format-golden.test.ts`, `general-touchpoints.test.ts`, `general-gate.test.ts`, `messages/inventory.json` (`scripts/i18n-inventory.ts`).

## Requirements

| ID | PRD item | Mark | Commit / evidence |
|---|---|---|---|
| GP-1 | Hosted version, many workspaces | Partly | `896e8f3` (isolation suite), `619ebbc`, `754c869` (other organisations' ids are not stored), `94ff10c`, `cde0afc`. Row level security: built, off until `PBS_RLS=1` (`3c2bafc` to `03f23c4`, `0c268d3`; `docs/general/DATABASE-SEPARATION.md`). Not built, Aman's decision 22 Dec: `/w/{slug}` addresses and support access. |
| GP-2 | Dedicated install, one-command install and update | Partly | `804c5ce` (install, update, polarein commands, setup link, emergency admin), `9880375` (migration runner, health route), `5b41927` (root-only backups), `b425dbf` (CHECK constraints for new installs), `abac516`, `f7e06a0`, `c256ef1`. `581b93e` (speech models), `efab14b` (bzip2), `41a3eef` (restore on a new server). Run end to end in an Ubuntu 24.04 container on 22 Dec; not on a server with a public domain and certificate (owner step). |
| GP-3 | Setup: new workspace; setup check on dedicated | Partly | `e8f2ce8` (setup service, one-time code, first admin claim), `00546f7` (wizard screens), `e49ff94`, `84e2e6a`, `3faf099` (setup token lock). Google sign-in inside the wizard is not proven live. |
| GP-4 | Export and delete a whole workspace | Done | `6089534` (streaming archive, manifest for every table), `26e59ef` (full export for owners, purge off by default), `2adcdde` (export panel), `939eb26` (an imported organisation is never due for purging). |
| GP-5 | Move between hosted and dedicated (Wanted) | Done | `e637109` (import of a workspace archive), `a4d66f8` (`polarein import`). |
| GP-6 | Invitations | Done | `3f18cb7` (records, expiry, resend), `3445cff` (invitations page and `/invite/[token]` landing), `07bd5a9`, `76815fd`. |
| GP-7 | Bulk invites and expiry | Done | `3f18cb7` (paste, expiry, bulk), `d9d24ad` (invitation rules), `3faf099`. |
| GP-8 | First sign-in and welcome | Done | `c1577ba` (welcome service), `22e1d35` (`/welcome`, tips), `0cbda51` (layout mounts the tour). |
| GP-9 | Teamspace administration | Done | `145e9c5` (service, audited "Add me"), `5b183d0` (screen), `6da2a92` (answer on admin joins logged). |
| GP-10 | Settings shell | Done | `84e2e6a` (settings menu, redirects), `1589344` (unique keys for Preferences), `58634ad` (About shows a failed check as failed). |
| GP-11 | Personal settings | Done | `2adcdde` (data export panel, About), `7005212` (personal region settings), `172bdd0` (personal settings, one upload limit). |
| GP-12 | Workspace settings, one catalogue | Done | `172bdd0` (settings, one upload limit, sign-in branding, Trash retention), `7005212` (workspace defaults), `d58543e` (public upload allowance), `f7e06a0` (proxy body limit). |
| GP-13 | Time zone and formats | Done | `4867a2e` (one formatter `src/lib/format.ts`, new settings keys), `17646f7` (calendar clock follows the time format), `516fb9d`. |
| GP-14 | Language files | Partly | `0fe72de` and `eaee8bc` (language files, `i18n:check`, translator), `2bf0092` and `2c2a753` (provider, screens may import the formatter), `d1ea8a6` (`en-XA` outside production), `341de39` (Devanagari font stacks), `d0ac076` and `53d159b` (text check), phases 19a to 19h (`5c60690`, `f4a073c`, `b2236cf` and others). Not built, found 23 Dec: the Workspace settings list that turns languages on or off (the setting `workspace.languagesOff` in `src/lib/general-settings.ts` is read by the pickers, but no screen sets it), and the language choice on the sign-in page footer (no such component in `src/app/login` or `src/components/auth`). Recorded in `docs/DECISIONS-LOG.md` under "Differences from the PRDs that stay" (23 Dec): no switch and no sign-in choice while English is the only language. So the mark stays Partly, with that decision as the reason. The person's own language and the firm default pickers exist (`src/components/settings/RegionSettings.tsx`, `GeneralDefaults.tsx`). |
| GP-15 | Hindi interface text (Later) | Excluded | Not built. The mechanism exists (GP-14); no `messages/hi/` folder is committed. |
| GP-16 | Firm-specific wording (Later) | Excluded | Not built (PRD: design only). |

## Deviations and choices

Defaults from `docs/spec/7.8-build-plan.md` §9, one line each. Aman's answers are marked.

- **Q1 RLS:** built after Aman's answer of 22 Dec ("Database separation"), switched off by default.
- **Q2 `/w/{slug}`, data region, support access:** not built.
- **Q3 organisation creation:** unchanged, anyone allowed today may still create one.
- **Q4 export:** everything, owners only, all owners notified. It never goes to AI or an outside service.
- **Q5 expired or cancelled invitations:** the account is deactivated, not deleted.
- **Q6 people invited before 7.8:** never expire. Only new invitations expire.
- **Q7 private teamspaces:** owners and admins keep today's access. "Add me" and the audit line are added.
- **Q8 upload limit:** a setting, default 25 MB, at most 100 MB.
- **Q9 settings:** today's lists are kept and new items are added, not regrouped.
- **Q10 Trash retention:** choices 7, 30, 90 and 365 days, default Never.
- **Q11 Google domain:** optional and empty. When set, it limits new member and admin invitations only, never existing sign-ins.
- **Q12 purge of deleted workspaces:** off (`PBS_PURGE`) until Aman says yes.
- **Q13 `next-intl`:** added (`ca8d097`). It is MIT, and what it brings in is MIT or BSD.
- **Q14 language sweep:** done last, as separate commits. **Answered by Aman, 22 Dec: "Yes, do it last".**
- **Q15 first-admin claim:** sign in with Google in the wizard, one branch in the callback. Not proven live.
- **Q16 Ubuntu test server:** none was available. Install scripts were tried only in a throw-away project. The real run is an owner step.
- **Q17 PBS Tasks rows:** no rows were touched. GP-1, GP-3 and GP-4 still have no row.
- **Q18 live migration:** not run. Waits for Aman's yes after review.
- **Server error sentences, audit CSV text, check "fix" lines, `.ics` files, formula help, template descriptions and the crash page** stay in English.
- **Group headings, footer dates, timeline and workload headings** do not follow a chosen date format.
- **English wording** was kept exactly, including older oddities such as "1 files" and "You are a editor.".
- **Backups** moved from `data/backups` to `/var/lib/pbs-backups`, so that a compromised app cannot change what is restored.
- **Public forms** stay at 25 MB whatever the organisation's upload limit is.
- **Setup token:** it works even while wrong tries are locked out. Junk tries cannot lock out the installer.
- **Invitation sign-in:** when settling an invitation fails twice, the sign-in is refused with "try again". The plan's risk 2 said a failure never blocks sign-in. Corrected in `docs/spec/7.8-build-plan.md` §7.
- **Invitation mail:** 100 an hour per sender and 5 a day per address.

## Known limits

- An overdue invitation for someone who already has an account in another organisation on the same server is marked accepted. This can hint that the account exists.
- About ten large stalled uploads can hold the public upload allowance for a while.
- The owner's export notice reuses the notification kind `client_invited`.
- Email-link sign-in from an invitation ends on Home (which opens the welcome when it is due), not on the invitation page.
- `PBS_PURGE` reaches the containers through `env_file: ../.env` in `deploy/compose.dedicated.yaml`. The Mac's `compose.yaml` also passes `.env` on.

## Not proven

- The install and update scripts on a rented server: public domain and certificate, firewall, x86_64, a real reboot. They passed in an Ubuntu 24.04 arm64 container.
- A real Google sign-in in the setup wizard.
- Keyboard-only use of the new screens.
- Live page editing with the language sweep in place.
- Live audio and background jobs in the isolation suite.
- Database separation (`PBS_RLS=1`) under load, with real Google, and with live co-editing: collab was only started with it. Checked on a real `next start`: pages of two organisations and 200 mixed parallel requests, none saw the other's.
- 93 of the 587 isolation cases have no successful control, so a pass for them proves less. Each has its reason in `isolation-cases.ts`.
