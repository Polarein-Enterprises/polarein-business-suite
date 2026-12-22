# General platform (module 7.8)

Source: `docs/spec/7.8.md` (PRD), `docs/spec/7.8-with-decisions.md` (Aman's decisions), `docs/spec/7.8-build-plan.md` (plan). Status and evidence: `docs/general/PRD-CHECK.md`. Owner steps: `docs/general/ADMIN.md`.

7.8 covers the GP ids (GP-1 to GP-16 in the v2 numbering). GP-15 (Hindi text) and GP-16 (firm wording) are Later and not built.

## What it does

- **Hosted and dedicated running (GP-1, GP-2).** Many workspaces on one server, and a one-command install for a dedicated server.
- **Setup (GP-3).** A first-run wizard, only while the database has no workspace.
- **Export and delete (GP-4).** A full workspace export for owners, and a purge of deleted workspaces that is off by default.
- **Move between servers (GP-5).** Import a workspace archive into an empty database.
- **Invitations (GP-6, GP-7).** Invitation records with states, resend, cancel, links, bulk paste and expiry.
- **Welcome (GP-8).** A short welcome flow for people invited after 7.8.
- **Teamspace administration (GP-9).** Counts, owners, filters, bulk add and archive, and an audited "Add me".
- **Settings (GP-10, GP-11, GP-12).** Shared settings shell, personal settings, and one set of workspace settings (default language and format, Trash retention, upload limit, invite lifetime, and more).
- **Time zone and formats (GP-13).** One formatter for dates, times and numbers.
- **Language files (GP-14).** All screen text is in `messages/`, and a check fails on new text written into a component.

## Where it lives

| Part | Files |
|---|---|
| Setup | `src/server/general/setup.ts`, `src/lib/setup/` (token, steps, domain), `src/app/setup/`, `scripts/setup-token.ts` |
| Invitations | `src/server/general/invitations.ts`, `invitation-actions.ts`, `src/app/invite/` |
| Welcome | `src/server/general/welcome.ts`, `welcome-actions.ts`, `src/app/welcome/` |
| Teamspace administration | `src/server/general/teamspace-admin-actions.ts` |
| Export and import | `src/server/general/export.ts`, `archive.ts`, `manifest.ts`, `purge.ts`, `server/export-jobs.ts`, `scripts/import-workspace.ts` |
| Data and About | `src/server/general/about.ts`, `checks.ts`, `src/app/api/health/` |
| Trash retention | `server/trash-retention.ts`, `src/server/general/general-settings-actions.ts` |
| Upload limit | `src/server/general/upload-limit.ts` (value stored as `platform_settings.max_upload_mb`) |
| Dedicated install | `deploy/install.sh`, `deploy/polarein`, `deploy/compose.dedicated.yaml`, `deploy/Caddyfile` |
| Migrations | `docs/migrations/7.8-general.sql`, `7.8-checks.sql`; runner `scripts/migrate.ts`, `scripts/migrate-lib.ts` |
| Isolation tests | `src/server/isolation.db.test.ts`, `isolation-coverage.test.ts`, `src/server/test-support/isolation-cases.ts` |
| Language files | `src/i18n/` (`config.ts`, `request.ts`, `translator.ts`, `AppProviders.tsx`, `user-locale.tsx`), `messages/en/*.json`, `messages/inventory.json` |
| Formats | `src/lib/format.ts` |

## Languages

Text lives in `messages/<language>/<area>.json`. Keys look like `settings.profile.save`. Rules for writing text (values, plurals, rich text, no literal text in components) are in the header comment of `src/i18n/config.ts`.

- **Add text:** put it in the matching area file under `messages/en/`, and use `useTranslations` (client) or `getTranslations` (server), then `t("key")`.
- **Add a language:** `pnpm i18n:add <code>` (for example `pnpm i18n:add hi`). It copies `messages/en/` into `messages/<code>/`, writes `_meta.json`, and never overwrites an existing folder. Translate the files, then run the check.
- **Check:** `pnpm i18n:check`. It fails on bad message syntax, HTML in a message, missing or unused keys, and keys or placeholders that differ from English.
- Outside production, the language list also has `en-XA`, a long accented copy of English, for finding text that does not fit.
- Dates, times and numbers come from `src/lib/format.ts`. Server error sentences, audit CSV text, check "fix" lines, `.ics` files, formula help, template descriptions and the crash page stay in English.

## Tests

Unit tests run with `pnpm test`:
- `src/server/general-gate.test.ts`, `general-manifest.test.ts`, `general-touchpoints.test.ts`
- `src/server/general/archive.test.ts`, `manifest.test.ts`
- `src/server/install-scripts.test.ts`
- `src/lib/format.test.ts`, `src/lib/format-golden.test.ts`
- `src/i18n/i18n.test.ts`, `labels.test.ts`

Database tests skip in `pnpm test`. Run each file alone:

```bash
pnpm exec tsx --env-file=.env --test src/server/general/setup.db.test.ts
```

The DB tests cover setup, invitations, invitation guards, welcome, teamspace administration, general settings, export, and the wiring. `src/server/general-regression.db.test.ts`, `general-schema.db.test.ts` and `install-cli.db.test.ts` cover the regression pins, the schema and the CLI. `src/server/isolation.db.test.ts` runs the isolation cases: a member of one workspace calls every route and action with another workspace's ids, and must get nothing back.

Tests use fakes and the dev database. No real Google, mail, push or AI service is called.
