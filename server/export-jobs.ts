/*
 * 7.8 GP-4: the export job and the (opt-in) purge of deleted organisations, loops in the collab process. Phase 18a calls
 * startExportJobs(sql) and startWorkspacePurge(sql) from server/collab.ts (needs a collab restart).
 */
import { reapExports, runExportJob, type Sql } from "../src/server/general/export";
import { purgeDue, purgeEnabled } from "../src/server/general/purge";

function loop(name: string, every: number, work: () => Promise<unknown>) {
  let busy = false;
  const tick = () => {
    if (busy) return;
    busy = true;
    work()
      .catch((e) => console.error(`[${name}]`, (e as Error).message))
      .finally(() => void (busy = false));
  };
  tick();
  return setInterval(tick, every).unref();
}

export const startExportJobs = (sql: Sql, every = 15_000) =>
  loop("export", every, async () => {
    await reapExports(sql);
    while (await runExportJob(sql));
  });

/** Hourly; does nothing (and starts nothing) unless PBS_PURGE=1. */
export const startWorkspacePurge = (sql: Sql, every = 60 * 60_000) => (purgeEnabled() ? loop("purge", every, () => purgeDue(sql)) : null);
