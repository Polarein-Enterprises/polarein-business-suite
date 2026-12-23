/*
 * A client read is one moment in time, and an approval is judged under its lock (skipped without DATABASE_URL; run alone:
 * pnpm exec tsx --env-file=.env --test src/server/client-race.db.test.ts). Own workspace "ZZ race", deleted at the end.
 * A hook runs a change on another connection at a chosen point inside the request.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createRequire } from "node:module";
import { eq, sql } from "drizzle-orm";
import postgres from "postgres";
import { databaseProps, databaseViews, pages, teamspaceMembers, teamspaces, users, workspaces } from "./db/schema";

const skip = !process.env.DATABASE_URL;
const other = skip ? null : postgres(process.env.DATABASE_URL!, { max: 1 });
after(async () => {
  await other?.end();
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});
const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const stub = (id: string, exports: object) => {
  const f = id.startsWith(".") ? `${process.cwd()}/src/server/${id.slice(2)}.ts` : req.resolve(id);
  req.cache[f] = { id: f, filename: f, loaded: true, exports } as never;
};
const load = <T,>(m: string) => req(`${process.cwd()}/src/server/${m}.ts`) as T;
stub("server-only", {});
stub("next/cache", { revalidatePath: () => {}, revalidateTag: () => {}, updateTag: () => {}, unstable_cache: <T,>(fn: T) => fn });
stub("./session", { getCurrentUser: async () => null, getSignedInUser: async () => null });

/** Runs once, the next time the named point is reached. */
const hooks: { check?: () => Promise<unknown>; lock?: () => Promise<unknown> } = {};
const fire = async (at: keyof typeof hooks) => {
  const h = hooks[at];
  delete hooks[at];
  await h?.();
};

test("a change made while a client reads or approves", { skip, timeout: 120_000 }, async () => {
  const limit = load<typeof import("./limit-problem")>("limit-problem");
  stub("./limit-problem", { ...limit, limitProblem: async (...a: Parameters<typeof limit.limitProblem>) => { const out = await limit.limitProblem(...a); await fire("check"); return out; } });
  const engine = load<typeof import("./table-engine")>("table-engine");
  stub("./table-engine", { ...engine, lockRows: async (...a: Parameters<typeof engine.lockRows>) => { await fire("lock"); return engine.lockRows(...a); } });
  const { db } = load<typeof import("./db/index")>("db/index");
  const V = load<typeof import("./client-views")>("client-views");
  const [ws] = await db.insert(workspaces).values({ name: "ZZ race" }).returning();
  try {
    const tag = Date.now();
    const person = (name: string, role: "owner" | "guest") => db.insert(users).values({ workspaceId: ws.id, email: `${name}-${tag}@example.com`, name, role }).returning().then((r) => r[0]);
    const owner = await person("owner", "owner");
    const client = await person("client", "guest");
    const [ts] = await db.insert(teamspaces).values({ workspaceId: ws.id, name: `ZZ race ${tag}`, visibility: "open", createdBy: owner.id }).returning();
    await db.insert(teamspaceMembers).values({ teamspaceId: ts.id, userId: owner.id, role: "owner", sidebarPosition: "a0" });
    const mk = (v: Partial<typeof pages.$inferInsert>) => db.insert(pages).values({ workspaceId: ws.id, createdBy: owner.id, position: "a0", title: "ZZ", teamspaceId: ts.id, ...v }).returning().then((r) => r[0]);
    const table = await mk({ kind: "database", title: "ZZ Work" });
    let n = 0;
    const prop = (name: string, type: string, extra: Record<string, unknown> = {}) => db.insert(databaseProps).values({ databasePageId: table.id, name, type: type as never, position: `a${++n}`, ...extra }).returning().then((r) => r[0]);
    const opt = (id: string) => ({ id, name: id.toUpperCase(), color: "blue", createdBy: owner.id, createdAt: "2026-01-01" });
    const title = await prop("Name", "title");
    const who = await prop("Client", "select", { options: [opt("acme"), opt("bolt")] });
    const sign = await prop("Sign-off", "approval", { config: { approval: { approvers: [] } } });
    const mine = await mk({ parentId: table.id, title: "Mine", props: { [who.id]: "acme" } });
    const bolts = await mk({ parentId: table.id, title: "Bolts", props: { [who.id]: "bolt" } });
    const [view] = await db.insert(databaseViews).values({ databasePageId: table.id, name: "Shared", spec: { type: "table", filter: { op: "and", children: [{ propId: who.id, op: "is_not", value: "bolt" }] } }, position: "a0", createdBy: owner.id }).returning();
    const share = await V.shareViewWithClient(owner, view.id, { userId: client.id }, { extraFilter: { op: "and", children: [] }, fieldIds: [title.id, sign.id], companyMode: false, allowRowPeek: true, allowExport: true, allowApproveProp: sign.id });
    const ids = async () => (await V.readClientView(client, share)).rows.map((r) => r.id);
    assert.deepEqual(await ids(), [mine.id]);

    // The column is retyped and its values go, after the check and before the rows are read.
    const retype = () => other!.begin(async (tx) => {
      await tx`update database_props set type = 'text' where id = ${who.id}`;
      await tx`update pages set props = props - ${who.id} where id = ${bolts.id}`;
    });
    const undo = async () => {
      await db.update(databaseProps).set({ type: "select" }).where(eq(databaseProps.id, who.id));
      await db.update(pages).set({ props: { [who.id]: "bolt" } }).where(eq(pages.id, bolts.id));
    };
    for (const read of [ids, async () => [(await V.peekClientRow(client, share, mine.id)).id], async () => (await V.exportClientView(client, share)).split("\r\n").slice(1, -1).map((l) => (l.includes("Mine") ? mine.id : bolts.id))]) {
      hooks.check = retype;
      assert.deepEqual(await read(), [mine.id]);
      assert.equal(hooks.check, undefined, "the change ran");
      await undo();
    }

    // The row leaves the view just before the approval takes its lock: nothing is written.
    hooks.lock = () => db.execute(sql`select 1`).then(() => other!`update pages set props = props || ${JSON.stringify({ [who.id]: "bolt" })}::text::jsonb where id = ${mine.id}`);
    await assert.rejects(V.approveClientRow(client, share, mine.id, "approve"), /isn't in this view/);
    const [row] = await db.select({ props: pages.props }).from(pages).where(eq(pages.id, mine.id));
    assert.equal((row.props as Record<string, unknown>)[sign.id], undefined);
    await db.update(pages).set({ props: { [who.id]: "acme" } }).where(eq(pages.id, mine.id));
    assert.deepEqual(await V.approveClientRow(client, share, mine.id, "approve"), { state: "approved" });
  } finally {
    for (const t of ["audit_log", "outbox_events", "notifications", "view_shares", "pages", "teamspaces", "users"]) {
      await db.transaction(async (tx) => {
        if (t === "audit_log") await tx.execute(sql`set local session_replication_role = replica`);
        await tx.execute(sql`delete from ${sql.identifier(t)} where workspace_id = ${ws.id}`);
      }).catch((e) => console.log("cleanup", t, e.cause?.message ?? e.message));
    }
    await db.delete(workspaces).where(eq(workspaces.id, ws.id)).catch((e) => console.log("cleanup", e.cause?.message ?? e.message));
  }
});
