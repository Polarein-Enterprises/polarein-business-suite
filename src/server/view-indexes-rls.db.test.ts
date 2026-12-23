/*
 * With PBS_RLS=1 the web process runs as pbs_app: it must be able to note which columns a large table's view used, or the
 * table never gets its index. Run (after 7.8-rls.sql and 7.9-tables.sql): pnpm exec tsx --env-file=.env --test src/server/view-indexes-rls.db.test.ts
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, test } from "node:test";

process.env.PBS_RLS = "1"; // before db/index.ts is loaded
const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const stub = req.resolve("server-only");
req.cache[stub] = { id: stub, filename: stub, loaded: true, exports: {} } as never;
const load = <T,>(p: string) => req(`${process.cwd()}/${p}`) as T;

after(async () => {
  for (const p of (globalThis as unknown as { __pbsPools?: Map<string, { client: { end: () => Promise<void> } }> }).__pbsPools?.values() ?? []) await p.client.end();
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});

test("pbs_app notes the columns of its own organisation's tables", { skip: !process.env.DATABASE_URL }, async (t) => {
  const { db, schema } = load<typeof import("./db")>("src/server/db/index.ts");
  const { asSystem, withWorkspace } = load<typeof import("./db/tenant")>("src/server/db/tenant.ts");
  const S = load<typeof import("./views-sql")>("src/server/views-sql.ts");
  const { eq, sql } = req("drizzle-orm") as typeof import("drizzle-orm");
  const [there] = await db.execute<{ yes: boolean }>(sql`select to_regprocedure('pbs_ws()') is not null and to_regclass('view_indexes') is not null as yes`);
  if (!there?.yes) return t.skip("needs 7.8-rls.sql and 7.9-tables.sql");
  const { workspaces, users, pages, viewIndexes } = schema;
  const orgs = [0, 1].map(() => ({ id: randomUUID(), user: randomUUID(), table: randomUUID() }));
  const [a, b] = orgs;
  for (const o of orgs) {
    await db.insert(workspaces).values({ id: o.id, name: "ZZ vx rls" });
    await db.insert(users).values({ id: o.user, workspaceId: o.id, email: `zz-vx-${o.user}@example.com`, name: "ZZ", role: "owner" });
    await db.insert(pages).values({ id: o.table, workspaceId: o.id, kind: "database", title: "ZZ", ownerId: o.user, createdBy: o.user, position: "a0" });
  }
  const fields = [{ propId: randomUUID(), kind: "number" as const }];
  try {
    await withWorkspace(a.id, async () => {
      assert.equal((await db.execute<{ u: string }>(sql`select current_user as u`))[0].u, "pbs_app");
      await S.noteViewFields(db, a.id, a.table, "UTC", fields);
      await S.noteViewFields(db, a.id, a.table, "Asia/Kolkata", fields);
      assert.deepEqual((await db.select({ d: viewIndexes.databaseId, z: viewIndexes.timeZone }).from(viewIndexes)), [{ d: a.table, z: "Asia/Kolkata" }]);
      // Not for another organisation's table.
      await assert.rejects(S.noteViewFields(db, a.id, b.table, "UTC", fields));
    });
  } finally {
    await asSystem(async () => {
      for (const o of orgs) {
        await db.delete(viewIndexes).where(eq(viewIndexes.workspaceId, o.id));
        await db.delete(pages).where(eq(pages.workspaceId, o.id));
        await db.delete(users).where(eq(users.workspaceId, o.id));
        await db.delete(workspaces).where(eq(workspaces.id, o.id));
      }
    });
  }
});
