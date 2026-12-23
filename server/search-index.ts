/*
 * 7.7 SN-1/SN-4: the search index loop, run inside the collab process (registered by phase 11a: `(await import("./search-index")).startSearchIndex()`).
 * Every 5 s it takes pages touched in the last minute that have been quiet for 5 s (the per-entity debounce), plus new files,
 * and indexes them; every 5 minutes it removes documents of trashed or deleted entities; at 03:30 every day it sweeps each
 * organisation for anything missed (a restart, a bulk import). On start it catches up from the newest indexed time.
 * A failure is logged and the next pass tries again; search is a derived copy, never the source of truth.
 */
import * as Sentry from "@sentry/node";
import { db } from "../src/server/db";
import { sql } from "drizzle-orm";
import { indexFiles, indexPages, removeOrphans, stalePageIds, sweepWorkspace, unindexedFileIds, workspaceIdsWithPages } from "../src/server/search/index";
import { withWorkspace } from "../src/server/db/tenant";

const QUIET_SECONDS = 5;
const OVERLAP_MS = 60_000;

/** One pass: index what changed since `since` and has been quiet. Exported for the tests. */
export async function searchIndexPass(since: Date, quietSeconds = QUIET_SECONDS) {
  const pages = await stalePageIds({ since, quietSeconds });
  if (pages.length) await indexPages(pages);
  const files = await unindexedFileIds();
  if (files.length) await indexFiles(files);
  return { pages: pages.length, files: files.length };
}

/** True when it is the sweep minute (03:30 local) and none ran in the last 20 hours. */
export const sweepDue = (now: Date, lastSweep: Date | null) => now.getHours() === 3 && now.getMinutes() === 30 && (!lastSweep || now.getTime() - lastSweep.getTime() > 20 * 3_600_000);

export function startSearchIndex(every = 5_000) {
  let busy = false;
  let since: Date | null = null;
  let lastOrphans = 0;
  let lastSweep: Date | null = null;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      const now = new Date();
      if (!since) {
        const [r] = await db.execute<{ t: Date | null }>(sql`select max(indexed_at) as t from search_documents`);
        since = new Date((r?.t ? new Date(r.t).getTime() : 0) - OVERLAP_MS);
      }
      const passStart = new Date();
      await searchIndexPass(since);
      since = new Date(passStart.getTime() - OVERLAP_MS);
      if (Date.now() - lastOrphans > 300_000) {
        lastOrphans = Date.now();
        await removeOrphans();
      }
      if (sweepDue(now, lastSweep)) {
        lastSweep = now;
        for (const ws of await workspaceIdsWithPages()) await withWorkspace(ws, () => sweepWorkspace(ws));
      }
    } catch (e) {
      console.error("[search-index]", e);
      Sentry.captureException(e);
    } finally {
      busy = false;
    }
  };
  void tick();
  return setInterval(tick, every);
}
