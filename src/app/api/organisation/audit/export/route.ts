/*
 * GET /api/organisation/audit/export (7.6 AC-17): the filtered admin log as a CSV, owners and admins only. Streams 5,000 rows
 * at a time (at most 100,000), every cell formula-safe, and writes one `log.exported` line about itself when it finishes.
 * Query: actorId, action, target, from, to (ISO) - the same filters as the screen.
 */
import { canManageOrg } from "@/lib/org";
import { AuditFilter, auditCsvStream, auditFilterSchema, writeAudit } from "@/server/audit";
import { db } from "@/server/db";
import { getCurrentUser } from "@/server/session";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!canManageOrg(user.role)) return Response.json({ error: "Only organisation owners and admins can download the log." }, { status: 403 });
  const q = new URL(request.url).searchParams;
  const parsed = auditFilterSchema.omit({ cursor: true }).safeParse(Object.fromEntries(["actorId", "action", "target", "from", "to"].flatMap((k) => (q.get(k) ? [[k, q.get(k)]] : []))));
  if (!parsed.success) return Response.json({ error: "Check the filters and try again." }, { status: 400 });
  const filter: AuditFilter = parsed.data;
  const stream = auditCsvStream(user.workspaceId, filter, (rows) =>
    writeAudit(db, { workspaceId: user.workspaceId, actorId: user.id, actorLabel: user.name, action: "log.exported", targetType: "audit_log", detail: { rows, filter: { ...filter, cursor: undefined } } }),
  );
  return new Response(stream, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="admin-log-${new Date().toISOString().slice(0, 10)}.csv"`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    },
  });
}
