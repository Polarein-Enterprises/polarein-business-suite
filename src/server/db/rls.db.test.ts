/*
 * 7.8 GP-1 with PBS_RLS=1: code that forgets the organisation filter still gets nothing of another organisation.
 * Run (after docs/migrations/7.8-rls.sql): pnpm exec tsx --env-file=.env --test src/server/db/rls.db.test.ts
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import http from "node:http";
import { after, before, test } from "node:test";
import { eq, sql } from "drizzle-orm";

process.env.PBS_RLS = "1"; // before db/index.ts is loaded
const { db, schema, crossOrg } = await import("./index");
const { asSystem, holdRequests, inRequest, setWorkspace, withWorkspace } = await import("./tenant");
const { assertRowSecurity } = await import("./rls-check");
const { pages, pageDocs, users, workspaces } = schema;

const [there] = await db.execute<{ yes: boolean }>(sql`select to_regprocedure('pbs_ws()') is not null as yes`);
const skip = there?.yes ? false : "needs a database with docs/migrations/7.8-rls.sql applied";

const org = () => ({ id: randomUUID(), user: randomUUID(), page: randomUUID() });
const a = org();
const b = org();
const both = [a, b];

before(async () => {
  if (skip) return;
  for (const [n, o] of both.entries()) {
    await db.insert(workspaces).values({ id: o.id, name: `ZZ rls ${n}` });
    await db.insert(users).values({ id: o.user, workspaceId: o.id, email: `zz-rls-${o.user}@example.com`, name: "ZZ", role: "owner" });
    await db.insert(pages).values({ id: o.page, workspaceId: o.id, title: `ZZ rls ${n}`, ownerId: o.user, createdBy: o.user, position: "a0" });
    await db.insert(pageDocs).values({ pageId: o.page, state: Buffer.from([0, 0]) });
  }
});
after(async () => {
  if (!skip) await asSystem(async () => {
    for (const o of both) {
    await db.delete(pages).where(eq(pages.workspaceId, o.id));
    await db.delete(users).where(eq(users.workspaceId, o.id));
      await db.delete(workspaces).where(eq(workspaces.id, o.id));
    }
  });
  for (const p of (globalThis as unknown as { __pbsPools?: Map<string, { client: { end: () => Promise<void> } }> }).__pbsPools?.values() ?? []) await p.client.end();
  await (globalThis as unknown as { sql: { end: () => Promise<void> } }).sql.end();
});

const titles = async () => (await db.select({ t: pages.title }).from(pages)).map((r) => r.t).sort();
const rawTitles = async () => (await db.$client<{ title: string }[]>`select title from pages`).map((r) => r.title).sort();
const violates = (q: PromiseLike<unknown>) => assert.rejects(Promise.resolve(q), (e: Error) => /row-level security/.test(`${e.message} ${(e.cause as Error | undefined)?.message}`));

test("the server check accepts this database", { skip }, async () => {
  await assertRowSecurity(db.$client);
});

test("unfiltered reads return the current organisation only", { skip }, () =>
  withWorkspace(a.id, async () => {
    assert.deepEqual(await titles(), ["ZZ rls 0"]);
    assert.deepEqual(await rawTitles(), ["ZZ rls 0"]);
    assert.deepEqual((await db.query.pages.findMany()).map((p) => p.id), [a.page]);
    assert.deepEqual((await db.select({ id: pageDocs.pageId }).from(pageDocs)).map((r) => r.id), [a.page]);
    assert.deepEqual((await db.select({ id: workspaces.id }).from(workspaces)).map((r) => r.id), [a.id]);
    const joined = await db.execute<{ id: string }>(sql`select d.page_id as id from page_docs d join pages p on p.id = d.page_id join users u on u.workspace_id = p.workspace_id`);
    assert.deepEqual([...joined].map((r) => r.id), [a.page]);
    await db.transaction(async (tx) => assert.equal((await tx.select().from(users)).length, 1));
    await db.$client.begin(async (tx) => assert.equal((await tx`select id from users`).length, 1));
  }),
);

test("writes can't touch or point at another organisation", { skip }, async () => {
  await withWorkspace(a.id, async () => {
    assert.equal((await db.update(pages).set({ title: "taken" }).where(eq(pages.id, b.page)).returning()).length, 0);
    assert.equal((await db.delete(pageDocs).where(eq(pageDocs.pageId, b.page)).returning()).length, 0);
    assert.equal((await db.$client`update pages set title = title returning id`).length, 1);
    await violates(db.insert(pages).values({ workspaceId: b.id, title: "planted", ownerId: a.user, createdBy: a.user, position: "a1" }));
    await violates(db.insert(pageDocs).values({ pageId: b.page, state: Buffer.from([0]) }).onConflictDoNothing());
    await violates(db.insert(pages).values({ workspaceId: a.id, parentId: b.page, title: "under theirs", ownerId: a.user, createdBy: a.user, position: "a1" }));
    await violates(db.update(pages).set({ createdBy: b.user }).where(eq(pages.id, a.page)));
    await violates(db.update(pages).set({ workspaceId: b.id }).where(eq(pages.id, a.page)));
    // a row added by the same statement counts
    const parent = randomUUID();
    await db.insert(pages).values([
      { id: parent, workspaceId: a.id, title: "ZZ parent", ownerId: a.user, createdBy: a.user, position: "a2" },
      { workspaceId: a.id, parentId: parent, title: "ZZ child", ownerId: a.user, createdBy: a.user, position: "a3" },
    ]);
    await db.delete(pages).where(eq(pages.parentId, parent));
    await db.delete(pages).where(eq(pages.id, parent));
  });
  assert.equal((await db.select().from(pages).where(eq(pages.id, b.page)))[0].title, "ZZ rls 1");
});

test("a request has nothing until it is for an organisation; asSystem and crossOrg see all", { skip }, () =>
  inRequest(async () => {
    assert.deepEqual(await titles(), []);
    assert.deepEqual(await rawTitles(), []);
    await violates(db.insert(pages).values({ workspaceId: a.id, title: "x", ownerId: a.user, createdBy: a.user, position: "a1" }));
    const ours = (t: string[]) => t.filter((x) => x.startsWith("ZZ rls "));
    assert.deepEqual(ours(await asSystem(titles)), ["ZZ rls 0", "ZZ rls 1"]);
    assert.equal((await crossOrg(db, (q) => q.select().from(pages).where(eq(pages.id, b.page)))).length, 1);
    setWorkspace(a.id);
    assert.deepEqual(await titles(), ["ZZ rls 0"]);
    await withWorkspace(b.id, async () => assert.deepEqual(await titles(), ["ZZ rls 1"]));
    assert.deepEqual(await titles(), ["ZZ rls 0"]);
    await asSystem(async () => setWorkspace(b.id)); // set inside a system block still lands on the request
    assert.deepEqual(await titles(), ["ZZ rls 1"]);
    assert.throws(() => setWorkspace("x' or 1=1"), /organisation id/);
  }),
);

test("interleaved requests of two organisations never mix", { skip }, async () => {
  await Promise.all(
    Array.from({ length: 80 }, (_, i) =>
      inRequest(async () => {
        const mine = both[i % 2];
        await new Promise((r) => setTimeout(r, i % 7));
        setWorkspace(mine.id);
        for (let n = 0; n < 4; n++) {
          assert.deepEqual(await titles(), [`ZZ rls ${i % 2}`]);
          await new Promise((r) => setImmediate(r));
          assert.deepEqual(await rawTitles(), [`ZZ rls ${i % 2}`]);
        }
        await db.transaction(async (tx) => assert.deepEqual((await tx.select({ id: pages.id }).from(pages)).map((r) => r.id), [mine.page]));
      }),
    ),
  );
});

test("transactions that also use db don't wait for each other for ever", { skip }, async () => {
  const many = Promise.all(
    Array.from({ length: 12 }, () =>
      withWorkspace(a.id, () =>
        db.transaction(async (tx) => {
          await tx.execute(sql`select pg_sleep(0.05)`);
          return (await titles()).length;
        }),
      ),
    ),
  );
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, no) => (timer = setTimeout(() => no(new Error("still waiting after 10 s")), 10_000)));
  assert.deepEqual(new Set(await Promise.race([many, late])), new Set([1]));
  clearTimeout(timer);
  // A transaction that fails gives its place back.
  for (let i = 0; i < 5; i++) await assert.rejects(withWorkspace(a.id, () => db.transaction(async () => { throw new Error("no"); })), /no/);
  assert.equal(await withWorkspace(a.id, () => db.transaction(async () => (await titles()).length)), 1);
});

test("pools are capped", { skip }, async () => {
  for (let i = 0; i < 12; i++) await withWorkspace(randomUUID(), async () => assert.deepEqual(await titles(), []));
  await new Promise((r) => setTimeout(r, 2100));
  await withWorkspace(a.id, titles);
  assert.ok((globalThis as unknown as { __pbsPools: Map<string, unknown> }).__pbsPools.size <= 8);
});

// Last: from here this process counts as the web server.
test("each HTTP request gets its own holder, and work without one gets nothing", { skip }, async () => {
  await holdRequests();
  const server = http.createServer((req, res) => {
    void (async () => {
      const before = await titles();
      setWorkspace(both[Number(req.url!.slice(1))].id);
      await new Promise((r) => setTimeout(r, 5));
      res.end(JSON.stringify([before, await titles()]));
    })();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as { port: number };
  const got = await Promise.all([0, 1, 0, 1].map(async (i) => (await fetch(`http://127.0.0.1:${port}/${i}`)).json()));
  assert.deepEqual(got, [0, 1, 0, 1].map((i) => [[], [`ZZ rls ${i}`]]));
  server.close();
  assert.deepEqual(await titles(), []);
  assert.equal((await asSystem(() => db.select().from(pages).where(eq(pages.id, a.page)))).length, 1);
});
