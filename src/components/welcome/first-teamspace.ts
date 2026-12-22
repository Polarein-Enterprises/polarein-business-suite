import "server-only";
import { and, eq, isNull, sql } from "drizzle-orm";
import { db, schema } from "@/server/db";

const { teamspaceMembers: m, teamspaces: t } = schema;

/** Where "Finish" lands: the person's first teamspace in sidebar order, else Home. */
export async function firstTeamspaceHref(userId: string) {
  const [row] = await db
    .select({ id: t.id })
    .from(m)
    .innerJoin(t, eq(t.id, m.teamspaceId))
    .where(and(eq(m.userId, userId), isNull(t.archivedAt)))
    .orderBy(sql`${m.sidebarPosition} collate "C"`)
    .limit(1);
  return row ? `/t/${row.id}` : "/";
}
