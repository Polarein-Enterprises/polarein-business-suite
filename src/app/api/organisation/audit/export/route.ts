/*
 * GET /api/organisation/audit/export (7.6 AC-17): the filtered admin log as a CSV, owners and admins only. Streams 5,000 rows
 * at a time (at most 100,000), every cell formula-safe, and writes one `log.exported` line about itself before it starts.
 * Query: actorId, action, target, from, to (ISO) - the same filters as the screen.
 */
import { AuditFilter, auditCsvStream, auditFilterSchema, writeAudit } from "@/server/audit";
import { hasCapability } from "@/server/capabilities";
import { db } from "@/server/db";
import { getCurrentUser } from "@/server/session";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!(await hasCapability(user, "view_audit"))) return Response.json({ error: "You don't have permission to download the log." }, { status: 403 });
  const q = new URL(request.url).searchParams;
  const parsed = auditFilterSchema.omit({ cursor: true }).safeParse(Object.fromEntries(["actorId", "action", "target", "from", "to"].flatMap((k) => (q.get(k) ? [[k, q.get(k)]] : []))));
  if (!parsed.success) return Response.json({ error: "Check the filters and try again." }, { status: 400 });
  const filter: AuditFilter = parsed.data;
  // Logged before the first byte: an aborted download still leaves its line (the table is append-only, so the row count is unknown here).
  await writeAudit(db, { workspaceId: user.workspaceId, actorId: user.id, actorLabel: user.name, action: "log.exported", targetType: "audit_log", detail: { rows: null, rowsNote: "count unknown: written before the download starts", filter: { ...filter, cursor: undefined } } });
  const stream = auditCsvStream(user.workspaceId, filter, async () => {});
  return new Response(stream, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="admin-log-${new Date().toISOString().slice(0, 10)}.csv"`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    },
  });
}
