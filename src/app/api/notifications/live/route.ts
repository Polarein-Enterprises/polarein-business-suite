/*
 * GET /api/notifications/live?after=<iso>: my unread "sent to you", "show" and reminder (4C) notifications newer than `after`,
 * for the in-app pop-ups (src/components/shell/LiveToasts.tsx). Without `after` it only returns the server's
 * time, so the client's clock never matters.
 * Why a 20 s short-poll and not Hocuspocus awareness: it needs no new connection or server code, works on every
 * page (collab only connects inside a page), and survives restarts; one indexed query per open tab per 20 s.
 * ponytail: polling; move to a push channel (SSE or a per-user collab doc) if tabs × people make it costly.
 */
import { and, desc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { SUBJECT_NOTICE_KINDS } from "@/lib/inbox";
import { db, schema } from "@/server/db";
import { visibleNotices } from "@/server/notify/visible";
import { getCurrentUser } from "@/server/session";

export async function GET(request: Request) {
  const user = await getCurrentUser();
  const now = new Date();
  const after = new Date(new URL(request.url).searchParams.get("after") ?? "");
  if (Number.isNaN(after.getTime())) return Response.json({ now: now.toISOString(), items: [] }, { headers: { "cache-control": "no-store" } });
  const n = schema.notifications;
  const rows = await db
    .select({ id: n.id, kind: n.kind, createdAt: n.createdAt, pageId: sql<string>`coalesce(${n.pageId}::text, '')`, detail: n.detail, params: n.params, pageTitle: sql<string>`coalesce(${schema.pages.title}, '')`, actorName: schema.users.name })
    .from(n)
    .leftJoin(schema.pages, eq(schema.pages.id, n.pageId))
    .leftJoin(schema.users, eq(schema.users.id, n.actorId))
    .where(and(eq(n.userId, user.id), inArray(n.kind, ["show", "sent_to_you", "form", "reminder", ...SUBJECT_NOTICE_KINDS]), isNull(n.readAt), gt(n.createdAt, after), isNull(schema.pages.deletedAt)))
    .orderBy(desc(n.createdAt))
    .limit(5);
  return Response.json({ now: now.toISOString(), items: (await visibleNotices(user, rows)).map(({ params, ...r }) => (r.kind === "form" ? { ...r, params } : r)) }, { headers: { "cache-control": "no-store" } });
}
