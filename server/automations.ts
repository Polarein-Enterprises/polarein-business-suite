/*
 * 7.9: the loops of alerts, webhooks and workflows, inside the collab process (started from server/collab.ts). Each loop runs one
 * tick at a time; every tick is safe with a second process. Needs a collab restart to load.
 */
import * as Sentry from "@sentry/node";
import { outboxTick } from "../src/server/automations/events";
import { dateRulesTick, deliverFiringsTick } from "../src/server/automations/rules";
import { deliveriesTick } from "../src/server/connectors/webhooks-out";
import { scheduleTick, workflowsTick } from "../src/server/workflows/engine";

function loop(name: string, every: number, tick: () => Promise<unknown>) {
  let busy = false;
  const run = async () => {
    if (busy) return;
    busy = true;
    try {
      await tick();
    } catch (e) {
      console.error(`[${name}]`, (e as Error).message);
      Sentry.captureException(e);
    } finally {
      busy = false;
    }
  };
  void run();
  return setInterval(run, every);
}

export function startAutomations() {
  return [
    // Events first, then what the rules claimed from them.
    loop("outbox", 5_000, async () => {
      await outboxTick();
      await deliverFiringsTick();
    }),
    loop("date-rules", 60_000, () => dateRulesTick()),
    loop("webhooks", 5_000, () => deliveriesTick()),
    loop("workflows", 5_000, () => workflowsTick()),
    loop("schedules", 60_000, () => scheduleTick()),
  ];
}
