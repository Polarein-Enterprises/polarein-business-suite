# 7.9 against the PRD

Written 23 Dec 2026 from the code, while some parts were still being worked on. "Built" means the code and its tests exist; it does not mean it has met a real service. **No 7.9 connector has been tried with a real account.**

Browser: the alert and workflow screens were opened in a browser by the agents building them; those results were not reviewed for this document. The connector screens have **not been opened in a browser at all**.

Test paths are under `src/server/` unless they start with `src/`.

| Id | What | Status | Tests | What differs from the PRD | Only a real account or device can show |
|---|---|---|---|---|---|
| AU-1 | Alert rules | Built. **Alert screens still being finished.** | `automations/rules.db.test.ts`, `automations/delivery.db.test.ts`, `src/components/automations/alerts/draft.test.ts` | Runs from a database trigger and a loop, not pg-boss. Date rules are checked every minute and look back at most 24 hours. More than 5 firings at once become one "N rows" message. A time set on a date rule is for dates without a time. | Push on a real phone; email in a real inbox |
| AU-2 | Rules only notify | Built | `automations-notify-only.test.ts` | – | – |
| AU-3 | Alerts respect access | Built | `automations/delivery.db.test.ts`, `automations/rules.db.test.ts` | A Slack channel sees only what members, guests and the rule's maker may all see. | – |
| AU-4 | Firing history, mute | Built. **Screens still being finished.** | `automations/delivery.db.test.ts` | Firings are kept 90 days, never fewer than the last 50 of a rule. | – |
| AU-5 | Connectors page | Built. **Not checked in a browser.** | `connectors-*.db.test.ts` | The Slack and GitHub apps belong to the server (keys in `.env`); each organisation installs them. | – |
| AU-6 | Slack | Built | `connectors-slack.db.test.ts` | One more permission than the PRD lists, `channels:read`, to list the channels. Private channels are not listed. | Sign-in, direct message, channel post, delivery within a minute |
| AU-7 | Tally | Built. Setup screen not checked in a browser. | `connectors-github-tally.db.test.ts`, `connectors-tally-agent.test.ts` | Ledger groups are ticked on the Tally computer and listed in PBS. Salary and staff names are refused. A paid bill, a cancelled or a deleted receipt goes to 0; a removed ledger keeps its row. Large drops to 0 are held for an admin. | The export requests themselves: group filter, field names, amount text, how cancelled vouchers appear, finding a voucher by its id across years |
| AU-8 | GitHub | Built. Setup screen not checked in a browser. | `connectors-github-tally.db.test.ts` | Pull requests only; issues are not used. Only an administrator of the GitHub account can connect it. A row named by ID moves only if the author can write to the repository. At most 5 rows a merge. | Install, the Members permission, the permission lookup, a real merge |
| AU-9 | Webhooks | Built. Screens not checked in a browser. | `connectors-webhooks.db.test.ts`, `src/lib/automations/signature.test.ts` | At most 20 per organisation, 50 sends and 120 calls a minute each. A paused outgoing webhook keeps no new events. | A receiver written by someone else verifying the signature |
| AU-10 | Phone | Built. **Last points still being built.** | `connectors-phone.db.test.ts`, `meetings/phone.test.ts`, `src/lib/phone.test.ts` | The meeting belongs to the admin who connected the service. At most 300 calls a day. The announcement is confirmed by the admin with a switch; PBS can't check it. | Everything: both providers' webhooks, recording addresses, which channel is which side. Knowlarity is built from a 2013 guide. |
| AU-11 | WhatsApp | Built. **Last points still being built.** | `connectors-phone.db.test.ts` | Receive only. Media is not downloaded; a line says what kind it was. Only Meta's webhook format. | Meta's address check, signed messages, a provider that forwards Meta's format |
| AU-12 | Cloud costs | **Not built** (PRD: Later, design only) | – | – | – |
| AU-13 | Workflow builder | Built | `workflows/engine.db.test.ts`, `src/components/automations/workflows/graph.test.ts` | Steps run from a loop, not pg-boss. A run acts as the person who published it. Nothing a workflow writes starts a workflow; at most 60 starts a minute. A Slack message that may have gone out is not sent again. No AI steps. | Slack and webhook steps against real receivers |

Across the whole of 7.9: `automations-schema.db.test.ts`, `automations-gate.test.ts`, `automations-touchpoints.test.ts`, the isolation suite (`scripts/isolation-parallel.ts`), `automations/events-rows.db.test.ts`.
