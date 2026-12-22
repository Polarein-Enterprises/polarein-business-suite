/*
 * For automations/delivery.db.test.ts: the alert loop in a process of its own, so the test can kill it half way or run two at once.
 * ZZ_SLACK_PORT: the test's fake Slack. ZZ_ACTION: "dates" for dateRulesTick (at ZZ_NOW), else deliverFiringsTick.
 */
import { createRequire } from "node:module";
import type { PinnedDeps } from "../net/pinned-request";

const req = createRequire(`${process.cwd()}/src/server/x.ts`);

async function main() {
  const R = req(`${process.cwd()}/src/server/automations/rules.ts`) as typeof import("../automations/rules");
  const D = req(`${process.cwd()}/src/server/automations/deliver.ts`) as typeof import("../automations/deliver");
  const port = process.env.ZZ_SLACK_PORT!;
  D.slackDeps.pinned = {
    transport: "http",
    resolve: async () => ["127.0.0.1"],
    isPublic: () => true,
    checkUrl: (raw) => {
      const url = new URL(raw);
      url.port = port;
      return { ok: true, url, hostname: url.hostname } as ReturnType<NonNullable<PinnedDeps["checkUrl"]>>;
    },
  };
  if (process.env.ZZ_ACTION === "dates") await R.dateRulesTick(new Date(process.env.ZZ_NOW!));
  else await R.deliverFiringsTick();
}
void main().then(() => process.exit(0));
