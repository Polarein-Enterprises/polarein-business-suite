import "server-only";
/*
 * 7.7 SN-1: Rebuild search and its status panel. Owners and admins only; the rebuild writes one admin-log line.
 * The index is a derived copy, so a rebuild never changes any page, row or file.
 */
import { sql } from "drizzle-orm";
import { canManageOrg } from "../../lib/org";
import { writeAudit } from "../audit";
import { db } from "../db";
import { AppError } from "../pages";
import type { CurrentUser } from "../session";
import { sweepWorkspace } from "./index";

const STALE_RUN_MS = 30 * 60_000;
const NOT_ADMIN = "Only organisation owners and admins can manage search.";

export type SearchAdminStatus = { status: "idle" | "running" | "failed"; total: number; done: number; startedAt: string | null; finishedAt: string | null; error: string | null; documents: number; pages: number };

export async function getSearchAdminStatus(user: CurrentUser): Promise<SearchAdminStatus> {
  if (!canManageOrg(user.role)) throw new AppError("FORBIDDEN", NOT_ADMIN);
  const [s] = [...(await db.execute<{ status: SearchAdminStatus["status"] | null; total: number | null; done: number | null; started_at: Date | null; finished_at: Date | null; error: string | null; documents: number; pages: number }>(sql`
    select st.status, st.total, st.done, st.started_at, st.finished_at, st.error,
      (select count(*)::int from search_documents where workspace_id = ${user.workspaceId}) as documents,
      (select count(*)::int from pages where workspace_id = ${user.workspaceId} and deleted_at is null and kind in ('page', 'database', 'dashboard')) as pages
    from (select 1) x left join search_index_state st on st.workspace_id = ${user.workspaceId}`))];
  return {
    status: s.status ?? "idle", total: s.total ?? 0, done: s.done ?? 0, startedAt: s.started_at ? new Date(s.started_at).toISOString() : null,
    finishedAt: s.finished_at ? new Date(s.finished_at).toISOString() : null, error: s.error, documents: s.documents, pages: s.pages,
  };
}

/** Rebuilds every document of the person's organisation. Refuses while another rebuild is running (one that died more than 30 minutes ago doesn't count). */
export async function rebuildSearchIndex(user: CurrentUser): Promise<{ total: number }> {
  if (!canManageOrg(user.role)) throw new AppError("FORBIDDEN", NOT_ADMIN);
  const ws = user.workspaceId;
  const claimed = [...(await db.execute<{ id: string }>(sql`
    insert into search_index_state (workspace_id, status, total, done, started_at, finished_at, error)
    values (${ws}, 'running', 0, 0, now(), null, null)
    on conflict (workspace_id) do update set status = 'running', total = 0, done = 0, started_at = now(), finished_at = null, error = null
      where search_index_state.status <> 'running' or search_index_state.started_at < now() - make_interval(secs => ${STALE_RUN_MS / 1000})
    returning id`))];
  if (!claimed.length) throw new AppError("CONFLICT", "A rebuild is already running.");
  try {
    const { total } = await sweepWorkspace(ws, {
      force: true,
      onProgress: async (done, total) => {
        await db.execute(sql`update search_index_state set done = ${done}, total = ${total} where workspace_id = ${ws}`);
      },
    });
    await db.execute(sql`update search_index_state set status = 'idle', finished_at = now(), done = ${total}, total = ${total} where workspace_id = ${ws}`);
    await writeAudit(db, { workspaceId: ws, actorId: user.id, actorLabel: user.name, action: "search.rebuilt", targetType: "workspace", targetId: ws, detail: { documents: total } });
    return { total };
  } catch (e) {
    await db.execute(sql`update search_index_state set status = 'failed', finished_at = now(), error = ${e instanceof Error ? e.message.slice(0, 300) : "Rebuild failed."} where workspace_id = ${ws}`);
    throw e;
  }
}
