import "server-only";
/*
 * Live progress from Reckon, the team's task tracker. Read only.
 *
 * Why the database and not HTTP: Reckon's read-only REST API (/api/v1, personal access token) has no
 * milestones and no people emails, and minting a token would be a write to Reckon. So PBS reads Reckon's
 * Postgres over RECKON_DATABASE_URL, on a connection that Postgres itself keeps read-only
 * (default_transaction_read_only), with three SELECTs. Results are cached for 60 s; any failure is
 * reported as "unavailable" and never thrown into the page.
 * ponytail: superuser-style local connection; give it a dedicated read-only role when Reckon is deployed.
 */
import { unstable_cache } from "next/cache";
import postgres from "postgres";
import { reckonProgress, type ReckonMilestone, type ReckonProgress, type ReckonTask } from "@/lib/reckon-progress";

const url = process.env.RECKON_DATABASE_URL;
const g = globalThis as unknown as { reckonSql?: ReturnType<typeof postgres> };
const sql = url
  ? (g.reckonSql ??= postgres(url, { max: 2, idle_timeout: 30, connect_timeout: 3, connection: { application_name: "pbs-reckon-read", default_transaction_read_only: true } }))
  : null;

/** Base URL of the Reckon app, for links. */
export const reckonAppUrl = (process.env.RECKON_URL ?? "http://localhost:3000").replace(/\/$/, "");
export const reckonProjectUrl = (projectId: string) => `${reckonAppUrl}/projects/${projectId}`;

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
/** A Reckon project id, from a bare id or a pasted Reckon link; null if there is none. */
export const parseReckonProject = (s: string) => s.match(UUID)?.[0].toLowerCase() ?? null;

export type ReckonSync =
  | { ok: true; project: { id: string; name: string; startDate: string | null; targetDate: string | null }; progress: ReckonProgress; fetchedAt: string; url: string }
  | { ok: false; reason: "unavailable" | "not_found"; url: string };

const load = unstable_cache(
  async (projectId: string) => {
    if (!sql) throw new Error("RECKON_DATABASE_URL is not set");
    const [[project], milestones, tasks] = await Promise.all([
      sql<{ id: string; name: string; startDate: string | null; targetDate: string | null }[]>`
        select id, name, start_date::text as "startDate", target_date::text as "targetDate" from projects where id = ${projectId}`,
      sql<ReckonMilestone[]>`
        select id, name, due_date::text as "dueDate" from milestones where project_id = ${projectId} order by position, created_at`,
      sql<ReckonTask[]>`
        select id, parent_id as "parentId", milestone_id as "milestoneId", status from tasks where project_id = ${projectId} and deleted_at is null`,
    ]);
    if (!project) return null;
    return { project: { ...project }, progress: reckonProgress([...tasks], [...milestones]), fetchedAt: new Date().toISOString() };
  },
  ["reckon-project-v1"],
  { revalidate: 60 },
);

/** The linked project's live progress, or why it isn't there. Never throws. */
export async function getReckonSync(projectId: string): Promise<ReckonSync> {
  const url = reckonProjectUrl(projectId);
  try {
    const r = await load(projectId);
    return r ? { ok: true, ...r, url } : { ok: false, reason: "not_found", url };
  } catch (e) {
    console.warn("Reckon unavailable:", e instanceof Error ? e.message : e);
    return { ok: false, reason: "unavailable", url };
  }
}

/**
 * The one progress number for a teamspace, for anywhere that shows it (overview, workspace lists):
 * Reckon's % when linked (null while Reckon is unavailable), else the hand-entered progress.
 */
export async function teamspaceProgress(ts: { progress: number | null; reckonProject: string | null }): Promise<number | null> {
  if (!ts.reckonProject) return ts.progress;
  const r = await getReckonSync(ts.reckonProject);
  return r.ok ? r.progress.percent : null;
}
