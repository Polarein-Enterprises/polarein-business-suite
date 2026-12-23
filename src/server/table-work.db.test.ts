/*
 * PBS-7.2 unfinished work on big tables (table-work.ts) against Postgres (skipped without DATABASE_URL;
 * pnpm exec tsx --env-file=.env --test src/server/table-work.db.test.ts, also with PBS_RLS=1). Own workspaces, deleted at the end.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createRequire } from "node:module";
import postgres from "postgres";
import { spawn } from "node:child_process";
import { eq, inArray, sql } from "drizzle-orm";
import { auditLog, databaseProps, notifications, pages, rowLinks, tableVersions, users, workspaces } from "./db/schema";

/** The owner's own connection, for what the app's role can't do with PBS_RLS=1: triggers, and ending a connection. */
const admin = process.env.DATABASE_URL ? postgres(process.env.DATABASE_URL, { max: 1, onnotice: () => {} }) : null;
after(() => admin?.end());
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
stub("next/cache", { revalidatePath: () => {}, refresh: () => {}, unstable_cache: (fn: unknown) => fn });
stub("./session", { getCurrentUser: async () => me, getSignedInUser: async () => me });

const ok = <T,>(r: { ok: true; data: T } | { ok: false; error: string } | undefined): T => {
  assert.ok(!r || r.ok, JSON.stringify(r));
  return (r as { data: T }).data;
};

async function setup() {
  const { db } = load<typeof import("./db/index")>("db/index");
  const A = load<typeof import("./database-actions")>("database-actions");
  const [ws] = await db.insert(workspaces).values({ name: "ZZ table writes" }).returning();
  [me] = await db.insert(users).values({ workspaceId: ws.id, email: `zz-writes-${Date.now()}-${Math.random()}@example.com`, name: "ZZ Writer", role: "owner" }).returning();
  const table = async (title: string) => {
    const [t] = await db.insert(pages).values({ workspaceId: ws.id, ownerId: me.id, createdBy: me.id, position: "a0", title, kind: "database" }).returning();
    return t.id;
  };
  const prop = async (tableId: string, name: string, type: string) => ok(await A.addProp(tableId, { name, type: type as never })) as string;
  const relation = async (from: string, to: string, name: string, limit: 1 | null = null) => {
    const id = await prop(from, name, "relation");
    ok(await A.updateProp(id, { config: { relation: { databaseId: to, pairedPropId: "auto", limit, pairedName: `${name} back`, pairedLimit: null } } as never }));
    return id;
  };
  const rowsOf = (tableId: string) => db.select().from(pages).where(sql`${pages.parentId} = ${tableId} and ${pages.deletedAt} is null`).orderBy(pages.rowNumber);
  const row = async (tableId: string) => ok(await A.addRow(tableId)) as string;
  const get = async (id: string) => (await db.select().from(pages).where(eq(pages.id, id)))[0];
  const links = (propId: string) => db.select().from(rowLinks).where(eq(rowLinks.propId, propId));
  return { db, A, ws, table, prop, relation, rowsOf, row, get, links, end: async () => {
    const ids = (await db.select({ id: pages.id }).from(pages).where(eq(pages.workspaceId, ws.id))).map((r) => r.id);
    await db.update(pages).set({ parentId: null }).where(eq(pages.workspaceId, ws.id));
    for (let i = 0; i < ids.length; i += 5000) await db.delete(databaseProps).where(inArray(databaseProps.databasePageId, ids.slice(i, i + 5000)));
    await db.delete(pages).where(eq(pages.workspaceId, ws.id));
    await db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('pbs.purge', 'on', true)`); // audit_log rows are kept otherwise
      await tx.delete(auditLog).where(eq(auditLog.workspaceId, ws.id));
      await tx.delete(notifications).where(eq(notifications.workspaceId, ws.id));
      await tx.delete(users).where(eq(users.workspaceId, ws.id));
      await tx.delete(workspaces).where(eq(workspaces.id, ws.id));
    });
  } };
}


async function big() {
  const s = await setup();
  const V = load<typeof import("./table-version-actions")>("table-version-actions");
  const W = load<typeof import("./table-work")>("table-work");
  const D = load<typeof import("./actions")>("actions");
  const Resume = req(`${process.cwd()}/server/table-work.ts`) as typeof import("../../server/table-work");
  const t = await s.table("ZZ Big");
  const n = await s.prop(t, "N", "number");
  await s.db.execute(sql`insert into pages (workspace_id, owner_id, created_by, parent_id, position, title, row_number, props)
      select ${s.ws.id}, ${me.id}, ${me.id}, ${t}, 'd' || lpad(g::text, 4, '0'), '', g, jsonb_build_object(${n}::text, g) from generate_series(1, 2500) g`);
  const count = async (where: ReturnType<typeof sql>) => Number([...(await s.db.execute<{ n: string }>(sql`select count(*) as n from pages where parent_id = ${t} and ${where}`))][0].n);
  const kinds = async (p: string) => [...(await s.db.execute(sql`select jsonb_typeof(props->${p}::text) k, count(*)::int n from pages where parent_id=${t} group by 1`))];
  const types = async () => (await s.db.select({ n: databaseProps.name, t: databaseProps.type }).from(databaseProps).where(eq(databaseProps.databasePageId, t)));
/** Runs the change in its own process and kills it while the second piece waits for a row held here. */
    const killMidway = async (action: "retype" | "delete", prop: string, firstPieceDone: ReturnType<typeof sql>) => {
      let child!: ReturnType<typeof spawn>;
      let exited!: Promise<unknown>;
      await s.db.$client.begin(async (tx) => {
        await tx`select 1 from pages where id = (select id from pages where parent_id = ${t} order by id offset 700 limit 1) for update`;
        child = spawn(process.execPath, ["--import", "tsx", "src/server/test-support/table-work-child.ts"], { env: { ...process.env, ZZ_TO: prop === n ? "text" : "number", ZZ_USER: me.id, ZZ_PROP: prop, ZZ_ACTION: action }, stdio: ["ignore", "inherit", "inherit"] });
        exited = new Promise((r) => child.once("exit", r));
        for (let i = 0; (await count(firstPieceDone)) < 500; i++) {
          assert.ok(i < 600 && child.exitCode === null, "the first piece never landed");
          await new Promise((r) => setTimeout(r, 200));
        }
        await new Promise((r) => setTimeout(r, 1000));
        child.kill("SIGKILL");
        await exited;
      });
    };

    
  return { s, V, W, D, Resume, t, n, count, kinds, types, killMidway };
}
const T = (name: string, fn: (b: Awaited<ReturnType<typeof big>>) => Promise<void>) =>
  test(name, { skip, timeout: 200_000 }, async () => {
    const b = await big();
    try {
      // As a request or the collab loop would be: limited to this organisation when PBS_RLS=1.
      await load<typeof import("./db/tenant")>("db/tenant").withWorkspace(b.s.ws.id, () => fn(b));
    } finally {
      await b.s.end();
    }
  });
/** A retype of N to text, its process killed after the first 500 rows. */
const half = (b: Awaited<ReturnType<typeof big>>) => b.killMidway("retype", b.n, sql`jsonb_typeof(props->${b.n}) = 'string'`);
const allStrings = [{ k: "string", n: 2500 }];
const options = async (b: Awaited<ReturnType<typeof big>>) => (await b.s.get(b.t)).pageOptions as { pending?: { id: string; kind: string; tries?: number; failed?: boolean }[] };
const values = async (b: Awaited<ReturnType<typeof big>>) => Number([...(await b.s.db.execute<{ n: string }>(sql`select count(*) as n from table_work_values where table_id = ${b.t}`))][0].n);

T("a column copied, saved or deleted while a retype is unfinished waits for it", async (b) => {
  await half(b);
  const copy = ok(await b.s.A.duplicateProp(b.n)) as string;
  assert.deepEqual([await b.kinds(b.n), await b.kinds(copy)], [allStrings, allStrings]);
  await half2(b, "number");
  const version = ok(await b.V.saveTableVersion(b.t, "ZZ")) as string;
  ok(await b.V.restoreTableVersion(version));
  assert.equal((await b.kinds(b.n)).length, 1);
  await half2(b, "text");
  ok(await b.s.A.deleteProp(b.n, true));
  await b.Resume.resumeTableWork();
  const before = (await b.s.db.select().from(tableVersions).where(eq(tableVersions.databasePageId, b.t))).find((v) => v.label === 'Before deleting "N"')!;
  ok(await b.V.restoreDeletedField(before.id));
  assert.deepEqual(await b.kinds(b.n), allStrings);
});
/** The same kill, for a later retype. */
const half2 = async (b: Awaited<ReturnType<typeof big>>, to: "number" | "text") => {
  const was = to === "number" ? "string" : "number";
  const ids = (await b.s.db.select({ id: pages.id }).from(pages).where(eq(pages.parentId, b.t)).orderBy(pages.id)).map((r) => r.id);
  await b.s.db.$client.begin(async (tx) => {
    await tx`select 1 from pages where id = ${ids[700]} for update`;
    const child = spawn(process.execPath, ["--import", "tsx", "src/server/test-support/table-work-child.ts"], { env: { ...process.env, ZZ_TO: to, ZZ_USER: me.id, ZZ_PROP: b.n, ZZ_ACTION: "retype" }, stdio: ["ignore", "ignore", "inherit"] });
    const exited = new Promise((r) => child.once("exit", r));
    for (let i = 0; (await b.count(sql`jsonb_typeof(props->${b.n}) = ${was}`)) > 2000; i++) {
      assert.ok(i < 600 && child.exitCode === null, "the first piece never landed");
      await new Promise((r) => setTimeout(r, 200));
    }
    await new Promise((r) => setTimeout(r, 1000));
    child.kill("SIGKILL");
    await exited;
  });
};

T("a row copied between two pieces is converted too", async (b) => {
  const ids = (await b.s.db.select({ id: pages.id }).from(pages).where(eq(pages.parentId, b.t)).orderBy(pages.id)).map((r) => r.id);
  let work!: Promise<unknown>, dup!: Promise<unknown>;
  await b.s.db.$client.begin(async (tx) => {
    await tx`select 1 from pages where id = ${ids[700]} for update`;
    work = b.s.A.changePropType(b.n, "text", true);
    for (let i = 0; i < 300 && (await b.count(sql`jsonb_typeof(props->${b.n}) = 'string'`)) < 500; i++) await new Promise((r) => setTimeout(r, 100));
    dup = b.D.duplicatePage(ids[2400]);
    await new Promise((r) => setTimeout(r, 1500));
  });
  await dup;
  ok((await work) as never);
  assert.deepEqual(await b.kinds(b.n), [{ k: "string", n: 2501 }]);
  assert.equal((await options(b)).pending, undefined);
});

T("work added while the previous item is being crossed off is still done", async (b) => {
  const { db } = b.s;
  const gone = "00000000-0000-0000-0000-000000000000";
  await db.execute(sql`update pages set props = props || jsonb_build_object(${gone}::text, 1) where parent_id = ${b.t}`);
  const first = JSON.stringify([{ id: crypto.randomUUID(), kind: "recompute", columns: [] }]);
  await db.execute(sql`update pages set page_options = jsonb_set(coalesce(page_options, '{}'::jsonb), '{pending}', ${first}::jsonb) where id = ${b.t}`);
  let done!: Promise<void>;
  await db.$client.begin(async (tx) => {
    const second = JSON.stringify([{ id: crypto.randomUUID(), kind: "strip", prop: gone }]);
    await tx`update pages set page_options = jsonb_set(page_options, '{pending}', page_options->'pending' || ${second}::text::jsonb) where id = ${b.t}`;
    done = b.W.finishTableWork({ id: b.t, workspaceId: b.s.ws.id });
    await new Promise((r) => setTimeout(r, 6000));
  });
  await done;
  assert.equal(await b.count(sql`props ? ${gone}::text`), 0);
  assert.equal((await options(b)).pending, undefined);
});

T("changing a page option leaves the others as they are now", async (b) => {
  const P = load<typeof import("./page-tools")>("page-tools");
  // The option is set by someone else after this request read the page.
  await b.s.db.$client.begin(async (tx) => {
    await tx`select 1 from pages where id = ${b.t} for update`;
    const mine = P.updatePageOptions(b.t, { smallText: true });
    await new Promise((r) => setTimeout(r, 2000));
    await tx`update pages set page_options = page_options || '{"dbLocked": true}'::jsonb where id = ${b.t}`;
    void mine.then((r) => ok(r as never));
  });
  await new Promise((r) => setTimeout(r, 1000));
  assert.deepEqual((await b.s.get(b.t)).pageOptions, { dbLocked: true, smallText: true });
});

T("work that keeps failing is set aside, said plainly, told to the editors, and can be retried", async (b) => {
  const { db } = b.s;
  await half(b);
  await admin!.unsafe(`create or replace function zz_fail() returns trigger language plpgsql as $$ begin if new.parent_id = '${b.t}' and jsonb_typeof(old.props->'${b.n}') = 'number' and jsonb_typeof(new.props->'${b.n}') = 'string' and new.row_number % 500 = 0 then raise exception 'zz'; end if; return new; end $$`);
  await admin!.unsafe("create trigger zz_fail before update on pages for each row execute function zz_fail()");
  try {
    // A later item waits behind the failing one.
    const gone = "00000000-0000-0000-0000-000000000000";
    await db.execute(sql`update pages set props = props || jsonb_build_object(${gone}::text, 1) where parent_id = ${b.t}`);
    const later = JSON.stringify([{ id: crypto.randomUUID(), kind: "strip", prop: gone }]);
    await db.execute(sql`update pages set page_options = jsonb_set(page_options, '{pending}', page_options->'pending' || ${later}::jsonb) where id = ${b.t}`);
    await assert.rejects(b.W.settleTable(b.t), /still being applied/);
    for (let i = 0; i < 6; i++) await b.Resume.resumeTableWork();
    const left = (await options(b)).pending!;
    assert.deepEqual(left.map((x) => [x.kind, x.tries, x.failed]), [["retype", 5, true]]);
    assert.equal(await b.count(sql`props ? ${gone}::text`), 0, "the next item was done");
    assert.deepEqual(await b.W.tableUpdating(b.t), { state: "stuck", version: 'Before changing "N"' });
    await assert.rejects(b.W.settleTable(b.t), (e: Error) => e.message === b.W.STUCK);
    for (const r of [await b.s.A.changePropType(b.n, "select", true), await b.s.A.duplicateProp(b.n), await b.V.saveTableVersion(b.t)] as { ok: boolean; error?: string }[]) assert.equal(r.error, b.W.STUCK);
    const told = await db.select().from(notifications).where(eq(notifications.pageId, b.t));
    assert.deepEqual(told.map((t) => [t.userId, t.kind]), [[me.id, "system"]]);
    assert.ok(await values(b), "the values wait for the retry");
  } finally {
    await admin!.unsafe("drop trigger zz_fail on pages");
    await admin!.unsafe("drop function zz_fail()");
  }
  ok(await b.s.A.retryTableWork(b.t));
  assert.equal((await options(b)).pending, undefined);
  assert.deepEqual([await b.kinds(b.n), await values(b)], [allStrings, 0]);
});

T("a killed database connection is not counted against the work", async (b) => {
  const { db } = b.s;
  await half(b);
  const ids = (await db.select({ id: pages.id }).from(pages).where(eq(pages.parentId, b.t)).orderBy(pages.id)).map((r) => r.id);
  let run!: Promise<unknown>;
  await db.$client.begin(async (tx) => {
    await tx`select 1 from pages where id = ${ids[1200]} for update`;
    run = b.W.finishTableWork({ id: b.t, workspaceId: b.s.ws.id }).then(() => "finished", (e) => e);
    let killed = 0;
    for (let i = 0; i < 300 && !killed; i++) {
      await new Promise((r) => setTimeout(r, 200));
      killed = (await admin!`select pg_terminate_backend(pid) from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and query like '%update pages%'`).length;
    }
    assert.ok(killed, "no backend to kill");
    assert.ok((await run) instanceof Error);
  });
  assert.deepEqual((await options(b)).pending!.map((x) => [x.tries, x.failed]), [[undefined, undefined]]);
  await b.Resume.resumeTableWork();
  assert.equal((await options(b)).pending, undefined);
  assert.deepEqual([await b.kinds(b.n), await values(b)], [allStrings, 0]);
});

T("the values of a retype are not kept on the table page", async (b) => {
  const { db } = b.s;
  const x = await b.s.prop(b.t, "X", "text");
  await db.execute(sql`update pages set props = props || jsonb_build_object(${x}::text, (select string_agg(md5(random()::text || pages.id::text || i::text), '') from generate_series(1, 300) i)) where parent_id = ${b.t}`);
  await b.killMidway("retype", x, sql`jsonb_typeof(props->${x}) is distinct from 'string'`);
  const [z] = await db.execute<{ n: number }>(sql`select length(page_options::text) as n from pages where id = ${b.t}`);
  assert.ok(z.n < 1000, `page_options is ${z.n} characters`);
  assert.ok((await values(b)) >= 2000);
  await b.Resume.resumeTableWork();
  assert.deepEqual([await values(b), await b.count(sql`jsonb_typeof(props->${x}::text) = 'string'`)], [0, 0]);
});

/** A retype of N to text that fails every time, set aside. */
async function stick(b: Awaited<ReturnType<typeof big>>) {
  await half(b);
  await admin!.unsafe(`create or replace function zz_fail() returns trigger language plpgsql as $$ begin if new.parent_id = '${b.t}' and jsonb_typeof(old.props->'${b.n}') = 'number' and jsonb_typeof(new.props->'${b.n}') = 'string' and new.row_number % 500 = 0 then raise exception 'zz'; end if; return new; end $$`);
  await admin!.unsafe("create trigger zz_fail before update on pages for each row execute function zz_fail()");
  try {
    for (let i = 0; i < 5; i++) await b.Resume.resumeTableWork();
  } finally {
    await admin!.unsafe("drop trigger zz_fail on pages");
    await admin!.unsafe("drop function zz_fail()");
  }
}

T("a set-aside change still counts as unfinished: clients, rules and events see nothing from its column", async (b) => {
  const E = load<typeof import("./automations/events")>("automations/events");
  const H = load<typeof import("./hidden-props")>("hidden-props");
  const J = load<typeof import("./automations/judge")>("automations/judge");
  const L = load<typeof import("./limit-problem")>("limit-problem");
  const E2 = load<typeof import("./table-engine")>("table-engine");
  const { db } = b.s;
  const note = await b.s.prop(b.t, "Note", "text");
  const rule = (propId: string) =>
    ({ id: crypto.randomUUID(), workspaceId: b.s.ws.id, tableId: b.t, scope: "table", createdBy: me.id, triggerKind: "field_changed_to", triggerConfig: { propId, value: "7" }, filter: null, recipients: { userIds: [me.id] }, messageTemplate: null }) as never;
  await db.execute(sql`insert into alert_rules (workspace_id, table_id, name, scope, trigger_kind, trigger_config, recipients, channels, created_by) values (${b.s.ws.id}, ${b.t}, 'ZZ', 'table', 'field_changed_to', '{}', '{}', ${"{inbox}"}, ${me.id})`);
  await db.execute(sql`delete from outbox_events where workspace_id = ${b.s.ws.id}`);
  await stick(b);
  const row = (await db.select({ id: pages.id }).from(pages).where(sql`parent_id = ${b.t} and jsonb_typeof(props->${b.n}) = 'number'`).limit(1))[0].id;
  await db.execute(sql`delete from outbox_events where workspace_id = ${b.s.ws.id}`);
  await db.execute(sql`update pages set props = props || jsonb_build_object(${note}::text, 'hello'::text), last_edited_by = ${me.id}, last_edited_at = clock_timestamp() where id = ${row}`);

  const guest = { workspaceId: b.s.ws.id, role: "guest" as const };
  assert.ok((await H.hiddenPropIds(guest, b.t)).has(b.n));
  assert.ok((await H.hiddenPropIds(guest)).has(b.n));
  assert.equal((await H.hiddenPropIds({ workspaceId: b.s.ws.id, role: "member" }, b.t)).has(b.n), false, "the editors see it, to mend it");
  assert.deepEqual(await J.judgeRule(rule(b.n)), { wait: true });
  assert.ok(await J.judgeRule(rule(note)).then((j) => j && "judge" in j && j.judge), "a rule on another column goes on");
  const props = await E2.loadProps(db, b.t);
  assert.deepEqual(await L.limitProblem({ id: b.t, workspaceId: b.s.ws.id }, {}, { op: "and", children: [{ propId: b.n, op: "not_empty" }] }, props), { reason: "working" });

  const got: import("./automations/events").RowEvent[] = [];
  const tick = (later: number) => E.outboxTick(new Date(Date.now() + later), [async (e) => void (e.workspaceId === b.s.ws.id && got.push(e))]);
  await tick(3600_000);
  assert.equal(got.length, 0, "events wait");
  await tick(25 * 3600_000);
  assert.equal(got.length, 1);
  const e = got[0];
  assert.deepEqual([e.after!.props[note], b.n in e.after!.props, b.n in e.before!.props, e.steps.some((s) => b.n in s.props), e.changed], ["hello", false, false, false, [note]]);
});

T("restoring the version from before clears a set-aside change, and the notice names it", async (b) => {
  const { db } = b.s;
  await stick(b);
  assert.deepEqual(await b.W.tableUpdating(b.t), { state: "stuck", version: 'Before changing "N"' });
  const [told] = await db.select().from(notifications).where(eq(notifications.pageId, b.t));
  assert.ok((told.detail as { subject: string }).subject.includes('Before changing "N"'), JSON.stringify(told.detail));
  const version = (await db.select().from(tableVersions).where(eq(tableVersions.databasePageId, b.t))).find((v) => v.label === 'Before changing "N"')!;
  ok(await b.V.restoreTableVersion(version.id));
  assert.equal((await options(b)).pending, undefined);
  assert.equal(await values(b), 0);
  assert.deepEqual([await b.kinds(b.n), (await b.types()).find((p) => p.n === "N")!.t], [[{ k: "number", n: 2500 }], "number"]);
  await b.W.settleTable(b.t);
  ok(await b.s.A.duplicateProp(b.n));
});
