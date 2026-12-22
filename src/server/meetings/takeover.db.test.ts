/*
 * 7.3: an admin takes over a meeting: its page and subpages get the new owner, a meeting nested under it keeps its own,
 * and anyone else is refused. Throwaway ZZ workspace, no network.
 * Run: pnpm exec tsx --env-file=.env --test src/server/meetings/takeover.db.test.ts
 */
import { purgeAuditLog } from "../test-support/purge-audit";
import assert from "node:assert/strict";
import { test } from "node:test";
import { eq, sql } from "drizzle-orm";

const skip = !process.env.DATABASE_URL;

test("take over: subpages follow, nested meetings keep their owner, a member is refused", { skip, timeout: 60_000 }, async () => {
  const { db, schema } = await import("../db");
  const svc = await import("./service");
  const { workspaces, users, pages } = schema;
  const [ws] = await db.insert(workspaces).values({ name: `ZZ zz-takeover-${Date.now()}` }).returning();
  try {
    const person = async (name: string, role: "admin" | "member") => (await db.insert(users).values({ workspaceId: ws.id, email: `${name}-${ws.id.slice(0, 6)}@example.com`, name, role }).returning())[0];
    const [me, boss, other] = [await person("zz-me", "member"), await person("zz-boss", "admin"), await person("zz-other", "member")];
    const start = async (title: string) => (await svc.startMeeting(me, { title, mode: "notes_only", language: "en", attendees: [], consent: true })).meetingId;
    const parent = await start("ZZ takeover");
    const nested = await start("ZZ takeover nested");
    const child = async (parentId: string, title: string) => (await db.insert(pages).values({ workspaceId: ws.id, parentId, ownerId: me.id, title, position: "a0", createdBy: me.id }).returning())[0].id;
    const sub = await child(parent, "ZZ sub");
    const deeper = await child(sub, "ZZ deeper");
    await db.update(pages).set({ parentId: parent }).where(eq(pages.id, nested));
    const owner = async (id: string) => (await db.select({ o: pages.ownerId }).from(pages).where(eq(pages.id, id)))[0].o;

    await assert.rejects(svc.takeOverMeeting(other, parent), /Only organisation owners and admins/);
    assert.equal(await owner(sub), me.id);
    await svc.takeOverMeeting(boss, parent);
    for (const id of [parent, sub, deeper]) assert.equal(await owner(id), boss.id);
    assert.equal(await owner(nested), me.id);
  } finally {
    await db.execute(sql`delete from notifications where workspace_id = ${ws.id}`);
    await purgeAuditLog(db, [ws.id]);
    await db.execute(sql`delete from pages where workspace_id = ${ws.id} and parent_id is not null`);
    await db.execute(sql`delete from pages where workspace_id = ${ws.id}`);
    await db.delete(users).where(eq(users.workspaceId, ws.id)).catch(() => undefined);
    await db.delete(workspaces).where(eq(workspaces.id, ws.id)).catch(() => undefined);
    await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
  }
});
