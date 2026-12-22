/*
 * 7.5 GW-13: the loop that runs "Move to Drive" / "Copy to app" jobs, inside the collab process (started from server/collab.ts).
 * Each tick claims queued jobs one at a time with UPDATE ... RETURNING (so two processes never take the same one) and runs them.
 * A failed job goes back to queued and is taken again after 30 s, three attempts in all (src/server/google/drive-moves.ts).
 * It ticks every 5 s, not 60, so the progress toast (polling every 2 s) isn't left waiting a minute for a job to start.
 * Needs a collab restart to load.
 */
import * as Sentry from "@sentry/node";
import { claimNextMove, runFileMove } from "../src/server/google/drive-moves";

const MONITOR = { schedule: { type: "interval", value: 1, unit: "minute" }, checkinMargin: 2, maxRuntime: 30 } as const;

export function startDriveMoves(every = 5_000) {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      for (let id = await claimNextMove(); id; id = await claimNextMove()) await Sentry.withMonitor("pbs-drive-moves", () => runFileMove(id!), MONITOR);
    } catch (e) {
      console.error("[drive-moves]", e);
    } finally {
      busy = false;
    }
  };
  void tick();
  return setInterval(tick, every);
}
