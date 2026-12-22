/*
 * 7.8 GP-1: what is stored keeps working for its own organisation; only another organisation's ids are blanked.
 * Skipped without DATABASE_URL; run alone: pnpm exec tsx --env-file=.env --test src/server/outsiders.db.test.ts
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { eq } from "drizzle-orm";
import { databaseViews, pages, users } from "./db/schema";
import { purgeWorlds, seedWorld } from "./test-support/isolation-world";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());

const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const stub = (id: string, exports: object) => {
  const f = id.startsWith(".") ? `${process.cwd()}/src/server/${id.slice(2)}.ts` : req.resolve(id);
  req.cache[f] = { id: f, filename: f, loaded: true, exports } as never;
};
const load = <T,>(m: string) => req(`${process.cwd()}/src/server/${m}.ts`) as T;
let me: typeof users.$inferSelect;
stub("server-only", {});
stub("next/cache", { revalidatePath: () => {}, revalidateTag: () => {}, updateTag: () => {}, unstable_cache: <T,>(fn: T) => fn });
stub("./session", { getCurrentUser: async () => me, getSignedInUser: async () => me });

test("stored filters and home layouts keep removed people, deleted options and trashed tables; other organisations' ids are blanked", { skip: !process.env.DATABASE_URL, timeout: 120_000 }, async () => {
  const { db } = load<typeof import("./db")>("db/index");
  const V = load<typeof import("./view-actions")>("view-actions");
  const H = load<typeof import("./home-actions")>("home-actions");
  const uploads = mkdtempSync(path.join(tmpdir(), "zz-outsiders-"));
  const made: string[] = [];
  try {
    const a = (await seedWorld(db, "A", `zz-out-a-${Date.now()}@example.com`, uploads, made)).o;
    const b = (await seedWorld(db, "B", `zz-out-b-${Date.now()}@example.com`, uploads, made)).o;
    [me] = await db.select().from(users).where(eq(users.id, a.owner));
    await db.update(users).set({ removedAt: new Date() }).where(eq(users.id, a.member));
    const nobody = crypto.randomUUID();
    const nil = "00000000-0000-0000-0000-000000000000";

    const spec = { filter: { op: "and", children: [{ propId: a.pPerson, op: "contains", value: [a.member, nobody, b.member] }] } };
    const { defaultSpec } = req(`${process.cwd()}/src/lib/views/spec.ts`) as typeof import("../lib/views/spec");
    const saved = await V.updateView(a.db, a.view, { spec: { ...defaultSpec("table"), ...spec } });
    assert.ok(saved.ok, JSON.stringify(saved));
    const [view] = await db.select().from(databaseViews).where(eq(databaseViews.id, a.view));
    assert.deepEqual((view.spec as { filter: { children: { value: unknown }[] } }).filter.children[0].value, [a.member, nobody, nil]);

    await db.update(pages).set({ deletedAt: new Date() }).where(eq(pages.id, a.db));
    const kpi = (id: string, tableId: string) => ({ id, type: "component", settings: { kind: "kpi", config: JSON.stringify({ tableId }) } });
    assert.deepEqual(await H.saveHomeLayout({ widgets: [kpi("own", a.db), kpi("gone", nobody), kpi("theirs", b.db)] }), { ok: true });
    const [u] = await db.select().from(users).where(eq(users.id, a.owner));
    const layout = (u.settings as Record<string, { widgets: { settings: { config: string } }[] }>)["home.layout"];
    assert.deepEqual(layout.widgets.map((w) => JSON.parse(w.settings.config).tableId), [a.db, nobody, nil]);
  } finally {
    await purgeWorlds(db, made);
    rmSync(uploads, { recursive: true, force: true });
  }
});
