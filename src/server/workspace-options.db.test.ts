/*
 * Workspace option library against Postgres (skipped without DATABASE_URL; run with
 * pnpm exec tsx --env-file=.env --test src/server/workspace-options.db.test.ts). Runs in a rolled-back transaction.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { and, eq, sql } from "drizzle-orm";
import type { PropOption } from "../lib/props/types";
import { users, workspaceOptions, workspaces } from "./db/schema";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());

const skip = !process.env.DATABASE_URL;
const rollback = new Error("rollback");
const opt = (name: string, color: PropOption["color"] = "blue", extra: Partial<PropOption> = {}): PropOption => ({ id: crypto.randomUUID().slice(0, 8), name, color, ...extra });

test("library: creator recorded, reuse on create, offered across tables, isolated across workspaces, backfill keeps one per name", { skip }, async () => {
  const { db } = await import("./db");
  const { stampOptions, readLibrary } = await import("./workspace-options");
  await db
    .transaction(async (tx) => {
      const [me, you] = await tx.select().from(users).where(eq(users.active, true)).limit(2);
      assert.ok(me && you && me.workspaceId === you.workspaceId, "needs two people in one workspace");
      const [other] = await tx.insert(workspaces).values({ name: "ZZ other workspace", slug: `zz-${Date.now()}` } as never).returning();
      const entries = (ws: string, kind: "select" | "status", name: string) =>
        tx.select().from(workspaceOptions).where(and(eq(workspaceOptions.workspaceId, ws), eq(workspaceOptions.kind, kind), sql`lower(${workspaceOptions.name}) = lower(${name})`));

      // Table A: "ZZ Urgent" is stamped with its creator, on the option and on the library entry.
      const [a] = await stampOptions(tx, me.workspaceId, me.id, "select", [], [opt("ZZ Urgent", "red")]);
      assert.equal(a.createdBy, me.id);
      assert.ok(a.createdAt);
      assert.equal((await entries(me.workspaceId, "select", "ZZ Urgent")).length, 1);

      // Table B, someone else, multi-select (same pool): "zz urgent" reuses name, colour and creator; no duplicate entry.
      const [b] = await stampOptions(tx, me.workspaceId, you.id, "multi_select", [], [opt("zz urgent", "green")]);
      assert.deepEqual([b.name, b.color, b.createdBy], ["ZZ Urgent", "red", me.id]);
      assert.equal((await entries(me.workspaceId, "select", "ZZ Urgent")).length, 1);

      // Options already on the column keep their creator whatever the client sends; a rename stays local to the column.
      const [kept] = await stampOptions(tx, me.workspaceId, you.id, "select", [a], [{ ...a, name: "ZZ Renamed", createdBy: you.id }]);
      assert.deepEqual([kept.name, kept.createdBy], ["ZZ Renamed", me.id]);
      assert.equal((await entries(me.workspaceId, "select", "ZZ Urgent")).length, 1);
      assert.equal((await entries(me.workspaceId, "select", "ZZ Renamed")).length, 0);

      // Status is its own pool and keeps its group.
      const [s] = await stampOptions(tx, me.workspaceId, me.id, "status", [], [opt("ZZ Urgent", "amber", { group: "in_progress" })]);
      assert.equal(s.group, "in_progress");
      assert.equal((await entries(me.workspaceId, "status", "ZZ Urgent")).length, 1);

      // Any table in the workspace is offered it; another workspace never sees it (and creators are named).
      const mine = await readLibrary(me, tx);
      assert.ok(mine.options.some((o) => o.name === "ZZ Urgent" && o.kind === "select" && o.createdBy === me.id));
      assert.equal(mine.names[me.id], me.name);
      const theirs = await readLibrary({ ...me, workspaceId: other.id }, tx);
      assert.deepEqual(theirs.options, []);
      await stampOptions(tx, other.id, me.id, "select", [], [opt("ZZ Urgent", "purple")]);
      assert.equal((await entries(other.id, "select", "ZZ Urgent"))[0].color, "purple");
      assert.equal((await entries(me.workspaceId, "select", "ZZ Urgent"))[0].color, "red");

      // Guests get no library.
      assert.deepEqual((await readLibrary({ ...me, role: "guest" }, tx)).options, []);

      // The migration's backfill left at most one entry per (workspace, kind, lower(name)): the unique index enforces it.
      await assert.rejects(tx.transaction((t) => t.insert(workspaceOptions).values({ workspaceId: me.workspaceId, kind: "select", name: "ZZ URGENT", color: "gray" })));
      throw rollback;
    })
    .catch((e) => {
      if (e !== rollback) throw e;
    });
});
