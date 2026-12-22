/*
 * 7.2.5 sweep (Aman, 18 Dec 2026: "test with all variable types, make a column and fill the complete column with all
 * possible types it can store"): one table with a column of every type PBS offers, each cell filled with a valid value, read back.
 * pnpm exec tsx --env-file=.env --test src/server/field-types.db.test.ts (skipped without DATABASE_URL). Own workspace, deleted at the end.
 */
import { purgeAuditLog } from "./test-support/purge-audit";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createRequire } from "node:module";
import { eq, inArray } from "drizzle-orm";
import { auditLog, databaseProps, pages, users, workspaces } from "./db/schema";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());

const skip = !process.env.DATABASE_URL;
const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const stub = (id: string, exports: object) => {
  const f = id.startsWith(".") ? `${process.cwd()}/src/server/${id.slice(2)}.ts` : req.resolve(id);
  req.cache[f] = { id: f, filename: f, loaded: true, exports } as never;
};
const load = <T,>(m: string) => req(`${process.cwd()}/src/server/${m}.ts`) as T;
let me: typeof users.$inferSelect;
stub("server-only", {});
stub("next/cache", { revalidatePath: () => {}, refresh: () => {} });
stub("./session", { getCurrentUser: async () => me, getSignedInUser: async () => me });

test("a column of every field type can be added, filled with a valid value, and read back", { skip }, async () => {
  const { db } = load<typeof import("./db/index")>("db/index");
  const A = load<typeof import("./database-actions")>("database-actions");
  const { PROP_TYPES } = await import("../lib/props/registry");
  const [ws] = await db.insert(workspaces).values({ name: "ZZ field types" }).returning();
  const problems: string[] = [];
  try {
    const tag = Date.now();
    [me] = await db.insert(users).values({ workspaceId: ws.id, email: `owner-${tag}@example.com`, name: "owner", role: "owner" }).returning();
    const mk = (title: string) => db.insert(pages).values({ workspaceId: ws.id, ownerId: me.id, createdBy: me.id, position: "a0", title, kind: "database" }).returning().then((r) => r[0]);
    const table = await mk("ZZ Every type");
    const other = await mk("ZZ Other");
    const [row] = await db.insert(pages).values({ workspaceId: ws.id, ownerId: me.id, createdBy: me.id, parentId: table.id, position: "a0", title: "Row 1", props: {}, rowNumber: 1 }).returning();
    await db.insert(pages).values({ workspaceId: ws.id, ownerId: me.id, createdBy: me.id, parentId: other.id, position: "a0", title: "O1", props: {}, rowNumber: 1 });

    const opts = [{ id: "o1", name: "One", color: "blue" }, { id: "o2", name: "Two", color: "green" }];
    const values: Record<string, unknown> = {
      text: "hello", number: 42, select: "o1", multi_select: ["o1", "o2"], status: "", date: "2026-12-20", person: [me.id],
      files: [{ name: "a.pdf", url: "https://example.com/a.pdf" }], checkbox: true, url: "https://example.com", email: "a@example.com", phone: "+911234567890",
      duration: 3600, rating: 4, progress: 50, currency: { a: 100, c: "INR" }, time: "14:30", place: { address: "Delhi" }, color: "#ff0000", icon: "🔥", barcode: "123456789",
      vote: [], verification: true, approval: { state: "approved" }, signature: { url: `/api/files/${crypto.randomUUID()}`, name: "sig.png" },
    };
    const ids = new Map<string, string>();
    const skippedAuto = new Set(["title", "created_time", "created_by", "edited_time", "edited_by", "unique_id", "button", "subtable", "sla", "status_history"]);
    for (const t of PROP_TYPES) {
      if (t === "title") continue;
      const label = `${t}`;
      const config: Record<string, unknown> | undefined = t === "formula" ? { formula: { text: "1 + 1" } } : t === "relation" ? { links: { kinds: ["page", "table", "row", "teamspace", "person"] } } : t === "button" ? undefined : undefined;
      const added = await A.addProp(table.id, { name: label, type: t, ...(config ? { config: config as never } : {}) });
      if (!added.ok) {
        problems.push(`${t}: can't add (${added.error})`);
        continue;
      }
      ids.set(t, added.data);
      if (t === "select" || t === "multi_select") {
        const u = await A.updateProp(added.data, { options: opts as never });
        if (!u.ok) problems.push(`${t}: options (${u.error})`);
      }
    }
    // status takes its first option id from the defaults.
    const statusProp = ids.get("status");
    if (statusProp) {
      const [sp] = await db.select().from(databaseProps).where(eq(databaseProps.id, statusProp));
      values.status = (sp.options as { id: string }[])[0]?.id ?? "";
    }
    // a rollup needs a relation to a table's rows
    const relTable = await A.addProp(table.id, { name: "To other", type: "relation" });
    if (relTable.ok) {
      const u = await A.updateProp(relTable.data, { config: { relation: { databaseId: other.id, pairedPropId: "auto", limit: null } } as never });
      if (!u.ok) problems.push(`relation (table rows): ${u.error}`);
      const target = await db.select().from(databaseProps).where(eq(databaseProps.databasePageId, other.id));
      const rollupOk = ids.has("rollup") ? await A.updateProp(ids.get("rollup")!, { config: { rollup: { relationPropId: relTable.data, targetPropId: target[0]?.id ?? "", fn: "count_all" } } as never }) : null;
      if (rollupOk && !rollupOk.ok) problems.push(`rollup: ${rollupOk.error}`);
    }
    values.vote = [me.id]; // a vote is your own id
    if (ids.has("approval")) await A.updateProp(ids.get("approval")!, { config: { approval: { approvers: [me.id] } } as never });
    for (const [t, id] of ids) {
      if (skippedAuto.has(t) || t === "formula" || t === "rollup" || t === "relation") continue;
      if (!(t in values)) {
        problems.push(`${t}: no sample value in the sweep`);
        continue;
      }
      const r = await A.setCell(row.id, id, values[t]);
      if (!r.ok) problems.push(`${t}: can't fill (${r.error})`);
    }
    const [saved] = await db.select().from(pages).where(eq(pages.id, row.id));
    for (const [t, id] of ids) {
      if (skippedAuto.has(t) || t === "formula" || t === "rollup" || t === "relation" || !(t in values)) continue;
      const got = (saved.props as Record<string, unknown>)[id];
      if (got === undefined || got === null) problems.push(`${t}: saved but reads back empty`);
    }
    // computed and automatic types show a value
    const computed = (saved.computed ?? {}) as Record<string, unknown>;
    if (ids.has("formula") && computed[ids.get("formula")!] !== 2) problems.push(`formula: computed ${JSON.stringify(computed[ids.get("formula")!])}`);
    const { getDatabase } = load<typeof import("./databases")>("databases");
    const read = await getDatabase(me, (await db.select().from(pages).where(eq(pages.id, table.id)))[0] as never);
    const r0 = read.rows.find((r: { id: string }) => r.id === row.id) as { meta?: { number?: number | null } } | undefined;
    if (ids.has("unique_id") && r0?.meta?.number !== 1) problems.push(`unique_id: row number ${r0?.meta?.number}`);
    console.log("FIELD TYPES:", ids.size, "added;", problems.length ? problems.join(" | ") : "no problems");
    assert.deepEqual(problems, []);
  } finally {
    const pageIds = (await db.select({ id: pages.id }).from(pages).where(eq(pages.workspaceId, ws.id))).map((r) => r.id);
    if (pageIds.length) {
      await db.update(pages).set({ parentId: null }).where(eq(pages.workspaceId, ws.id));
      await db.delete(databaseProps).where(inArray(databaseProps.databasePageId, pageIds));
      await db.delete(pages).where(eq(pages.workspaceId, ws.id));
    }
    await purgeAuditLog(db, [ws.id]);
    await db.delete(users).where(eq(users.workspaceId, ws.id));
    await db.delete(workspaces).where(eq(workspaces.id, ws.id));
  }
});
