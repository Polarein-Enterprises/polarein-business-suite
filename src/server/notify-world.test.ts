/*
 * Test world (a helper, no tests of its own) for the 7.7 phase 5 DB tests (notify, notify-access, notify-client, follow): one throw-away organisation "ZZ <name>" with
 * people of every kind, a private teamspace and a page in it, plus a second organisation. Everything is removed by cleanup().
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { notifications, pageShares, pages, teamspaceMembers, teamspaces, users, workspaces } from "./db/schema";

export async function makeWorld(name: string) {
  const { db } = await import("./db");
  const tag = Date.now();
  const [A] = await db.insert(workspaces).values({ name: `ZZ ${name} A` }).returning();
  const [B] = await db.insert(workspaces).values({ name: `ZZ ${name} B` }).returning();
  const person = (ws: string, n: string, role: "owner" | "admin" | "member" | "guest" = "member") =>
    db.insert(users).values({ workspaceId: ws, email: `${n}-${tag}@example.com`, name: n, role }).returning().then((r) => r[0]);
  const root = await person(A.id, "Root", "owner");
  const alice = await person(A.id, "Alice");
  const bob = await person(A.id, "Bob");
  const carol = await person(A.id, "Carol"); // a member who is NOT in the private teamspace
  const guest = await person(A.id, "Gina", "guest");
  const stranger = await person(B.id, "Stranger");
  const [ts] = await db.insert(teamspaces).values({ workspaceId: A.id, name: `ZZ ts ${tag}`, visibility: "private", createdBy: root.id }).returning();
  for (const [u, role] of [[root, "owner"], [alice, "member"], [bob, "member"]] as const) await db.insert(teamspaceMembers).values({ teamspaceId: ts.id, userId: u.id, role, sidebarPosition: "a0" });
  const page = (v: Partial<typeof pages.$inferInsert> = {}) =>
    db.insert(pages).values({ workspaceId: A.id, teamspaceId: ts.id, ownerId: null, createdBy: root.id, position: "a0", title: "ZZ Brief", ...v }).returning().then((r) => r[0]);
  const P = await page();
  const unread = (userId: string, extra?: ReturnType<typeof eq>) =>
    db.select().from(notifications).where(and(eq(notifications.userId, userId), extra)).orderBy(notifications.createdAt);
  async function cleanup() {
    const ids = (await db.select({ id: pages.id }).from(pages).where(inArray(pages.workspaceId, [A.id, B.id]))).map((r) => r.id);
    await db.delete(notifications).where(inArray(notifications.workspaceId, [A.id, B.id]));
    if (ids.length) {
      await db.update(pages).set({ parentId: null }).where(inArray(pages.workspaceId, [A.id, B.id]));
      await db.delete(pageShares).where(inArray(pageShares.pageId, ids));
      await db.delete(pages).where(inArray(pages.workspaceId, [A.id, B.id]));
    }
    await db.execute(sql`delete from teamspace_members where teamspace_id = ${ts.id}`);
    await db.delete(teamspaces).where(inArray(teamspaces.workspaceId, [A.id, B.id]));
    await db.delete(users).where(inArray(users.workspaceId, [A.id, B.id]));
    await db.delete(workspaces).where(inArray(workspaces.id, [A.id, B.id]));
  }
  return { db, sql: db.$client as never as import("./notify").Sql, A, B, root, alice, bob, carol, guest, stranger, ts, P, page, unread, cleanup, tag };
}
