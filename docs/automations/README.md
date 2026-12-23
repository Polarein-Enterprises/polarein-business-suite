# 7.9 Alerts, automations and connectors

What exists and where it lives. Status per requirement: `PRD-CHECK.md`. Owner's steps: `ADMIN.md`. PRD: `docs/spec/7.9.md`. Plan: `docs/spec/7.9-build-plan.md` (section 7 wins over sections 2 to 6).

## The parts

- **Alerts.** A table's menu ▸ Alerts. Four triggers: a row enters a view, a date is reached, a field changes to a value, a number crosses a limit. Alerts reach the Inbox, push, email and Slack, built separately for each person from what they may see. Rules only notify; they never change a row.
- **Connectors.** Settings ▸ Connectors, for owners and admins: Slack, TallyPrime, GitHub, Exotel, Knowlarity, WhatsApp Business, and webhooks in and out.
- **Workflows.** Settings ▸ Workflows: a trigger, then steps (condition, wait, approval, update row, create row, notify, Slack message, webhook). Publishing makes a version; a run stays on the version it started with and acts as the person who published it.

## How it runs

No new services. A database trigger writes row changes to `outbox_events`. Loops inside the `collab` process (`server/automations.ts`, `server/connector-inbox.ts`) work them: alerts, outgoing webhooks, workflow steps, date rules, schedules, and incoming calls and messages. After a change in these files the collab process must be restarted.

| What | Code |
|---|---|
| Row events, the one row writer, "changed by" history | `src/server/automations/{events,rows,history}.ts` |
| Alerts | `src/server/automations/{rules,judge,recipients,deliver,alert-access}.ts`, `src/server/alert-actions.ts` |
| Workflows | `src/server/workflows/{engine,steps,approvals}.ts`, `src/server/workflow-actions.ts` |
| Connector core | `src/server/connectors/{registry,connections,setup,inbound}.ts`, `src/server/connector-actions.ts` |
| Slack | `src/server/connectors/slack.ts`, `src/app/api/connectors/slack/**` |
| Webhooks | `src/server/connectors/{webhooks-out,webhooks-in}.ts`, `src/lib/automations/signature.ts`, `src/server/webhook-actions.ts` |
| GitHub | `src/server/connectors/{github,github-app}.ts`, `src/app/api/connectors/github/**` |
| Tally | `src/server/connectors/tally.ts`, `connectors/tally-agent/` (runs on the Tally computer) |
| Phone, WhatsApp | `src/server/connectors/{phone,whatsapp,inbox,inbox-run}.ts`, `src/server/meetings/phone-sides.ts` |
| Screens | `src/components/automations/`, `src/components/settings/connectors/`, `src/app/(app)/settings/organisation/{connectors,workflows}/`, `src/app/(app)/approvals/[stepId]/` |
| Database | `docs/migrations/7.9-automations.sql`, mirrored in `src/server/db/schema.ts` |

## Security rules that hold everywhere

- Every outside call goes through `pinnedRequest`: public addresses only, no redirects followed blindly, limits on time and size.
- Keys and tokens a firm enters are sealed (`secret-box`) and never shown again, logged or exported. The app keys for Slack and GitHub are in the server's `.env`.
- Whoever a connector, webhook or workflow acts as is checked again at the moment of sending or writing.
- Addresses that providers call are long random ones, stored only as hashes. Slack, GitHub and Meta messages are checked by signature.
- Logs never hold message text, phone numbers, ledger names or amounts.

## Tests

One database test file at a time: `pnpm exec tsx --env-file=.env --test <file>`. Fakes stand in for every outside service; nothing has been run against a real account. The files are listed per requirement in `PRD-CHECK.md`.
