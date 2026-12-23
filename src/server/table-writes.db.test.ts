/*
 * PBS-7.2 write paths against Postgres (skipped without DATABASE_URL;
 * pnpm exec tsx --env-file=.env --test src/server/table-writes.db.test.ts). Own workspaces "ZZ table writes", deleted at the end.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { eq, inArray, sql } from "drizzle-orm";
import { auditLog, databaseProps, pages, rowLinks, rowTemplates, tableVersions, users, workspaces } from "./db/schema";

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
      await tx.delete(users).where(eq(users.workspaceId, ws.id));
      await tx.delete(workspaces).where(eq(workspaces.id, ws.id));
    });
  } };
}

test("concurrent row and link writes: no hang, no duplicate number, totals right", { skip, timeout: 60_000 }, async () => {
  const s = await setup();
  try {
    const R = load<typeof import("./relation-actions")>("relation-actions");
    const [tasks, projects] = [await s.table("ZZ Tasks"), await s.table("ZZ Projects")];
    const rel = await s.relation(tasks, projects, "Project", 1);
    const [fwd] = await s.db.select().from(databaseProps).where(eq(databaseProps.id, rel));
    const back = (fwd.config as { relation: { pairedPropId: string } }).relation.pairedPropId;
    const count = await s.prop(projects, "Count", "rollup");
    const amount = await s.prop(tasks, "Amount", "number");
    ok(await s.A.updateProp(count, { config: { rollup: { relationPropId: back, targetPropId: amount, fn: "count_all" } } as never }));
    const project = await s.row(projects);
    const added = await Promise.all(Array.from({ length: 30 }, () => s.A.addRow(tasks)));
    const ids = added.map((r) => ok(r) as string);
    const numbers = (await s.rowsOf(tasks)).map((r) => r.rowNumber);
    assert.equal(new Set(numbers).size, 30, "row numbers are unique");
    for (const r of await Promise.all(ids.map((id) => R.setRelationLinks(id, rel, [project])))) ok(r);
    assert.equal((await s.get(project)).computed?.[count], 30, "the rollup counts every link");
  } finally {
    await s.end();
  }
});

test("a row number is never reused, and a table stops at 50,000 rows", { skip, timeout: 400_000 }, async () => {
  const s = await setup();
  try {
    const t = await s.table("ZZ Numbers");
    await s.row(t);
    const last = await s.row(t);
    await s.db.delete(pages).where(eq(pages.id, last));
    assert.equal((await s.get(await s.row(t))).rowNumber, 3);
    await s.db.execute(sql`insert into pages (workspace_id, owner_id, created_by, parent_id, position, title, row_number)
      select ${s.ws.id}, ${me.id}, ${me.id}, ${t}, 'a' || lpad(n::text, 6, '0'), '', n + 10 from generate_series(1, 49998) n`);
    const r = await s.A.addRow(t);
    assert.equal(r.ok, false);
    assert.match((r as { error: string }).error, /full/);

    // The limit also holds for rows coming back from Trash.
    const X = load<typeof import("./actions")>("actions");
    ok(await X.trashPage((await s.rowsOf(t))[0].id));
    const gone = (await s.db.select({ id: pages.id }).from(pages).where(sql`${pages.parentId} = ${t} and ${pages.deletedAt} is not null`))[0].id;
    await s.row(t);
    const back = await X.restorePage(gone);
    assert.equal(back.ok, false);
    assert.match((back as { error: string }).error, /full/);
  } finally {
    await s.end();
  }
});

test("duplicating a table or a row keeps links and row templates", { skip }, async () => {
  const s = await setup();
  try {
    const R = load<typeof import("./relation-actions")>("relation-actions");
    const X = load<typeof import("./actions")>("actions");
    const [tasks, projects] = [await s.table("ZZ Tasks"), await s.table("ZZ Projects")];
    const rel = await s.relation(tasks, projects, "Project");
    const [fwd] = await s.db.select().from(databaseProps).where(eq(databaseProps.id, rel));
    const back = (fwd.config as { relation: { pairedPropId: string } }).relation.pairedPropId;
    const [task, project] = [await s.row(tasks), await s.row(projects)];
    await s.db.update(pages).set({ title: "ZZ Alpha" }).where(eq(pages.id, project));
    ok(await R.setRelationLinks(task, rel, [project]));
    await s.db.insert(rowTemplates).values({ databasePageId: tasks, name: "ZZ tpl", position: "a0", createdBy: me.id });

    // One row: the copy links the same project, and the project links it back.
    const copyRow = ok(await X.duplicatePage(task)) as string;
    assert.deepEqual((await s.links(rel)).filter((l) => l.fromRowId === copyRow).map((l) => l.toRowId), [project]);
    assert.equal((await s.links(back)).filter((l) => l.fromRowId === project).length, 2);

    // The table alone: the relation becomes text holding the linked titles; templates come along.
    const copy = ok(await X.duplicatePage(tasks)) as string;
    const cols = await s.db.select().from(databaseProps).where(eq(databaseProps.databasePageId, copy));
    const col = cols.find((p) => p.name === fwd.name)!;
    assert.equal(col.type, "text");
    assert.deepEqual((await s.rowsOf(copy)).map((r) => r.props?.[col.id]), ["ZZ Alpha", "ZZ Alpha"]);
    assert.equal((await s.db.select().from(rowTemplates).where(eq(rowTemplates.databasePageId, copy))).length, 1);

    {
    // TB-1 (15): forms are copied, as drafts with their own link.
    const F = load<typeof import("./form-actions")>("form-actions");
    const { databaseForms } = load<typeof import("./db/schema")>("db/schema");
    await s.prop(tasks, "Question", "text");
    ok(await F.createDatabaseForm(tasks, "ZZ Intake"));
    const copyId = ok(await X.duplicatePage(tasks)) as string;
    const [from] = await s.db.select().from(databaseForms).where(eq(databaseForms.databasePageId, tasks));
    const [form] = await s.db.select().from(databaseForms).where(eq(databaseForms.databasePageId, copyId));
    assert.equal(form.status, "draft");
    assert.notEqual(form.token, from.token);
    const copied = new Set((await s.db.select().from(databaseProps).where(eq(databaseProps.databasePageId, copyId))).map((p) => p.id));
    assert.ok(form.fields.length && form.fields.every((x) => copied.has(String(x.propId))));
    }
  } finally {
    await s.end();
  }
});

test("deleting or retyping a field keeps its values for one click restore", { skip }, async () => {
  const s = await setup();
  try {
    const V = load<typeof import("./table-version-actions")>("table-version-actions");
    const t = await s.table("ZZ Restore");
    const notes = await s.prop(t, "Notes", "text");
    const row = await s.row(t);
    ok(await s.A.setCell(row, notes, "keep me"));
    ok(await s.A.deleteProp(notes));
    const version = async (label: string) => (await s.db.select().from(tableVersions).where(eq(tableVersions.databasePageId, t))).find((v) => v.label === label)!;
    ok(await V.restoreDeletedField((await version('Before deleting "Notes"')).id));
    assert.equal((await s.get(row)).props?.[notes], "keep me");

    ok(await s.A.changePropType(notes, "number"));
    assert.equal((await s.get(row)).props?.[notes] ?? null, null);
    ok(await V.restoreDeletedField((await version('Before changing "Notes"')).id));
    const old = (await s.db.select().from(databaseProps).where(eq(databaseProps.databasePageId, t))).find((p) => p.name === "Notes (before change)")!;
    assert.equal(old.type, "text");
    assert.equal((await s.get(row)).props?.[old.id], "keep me");
  } finally {
    await s.end();
  }
});

test("a new row takes the view's filter values and the first to-do status", { skip }, async () => {
  const s = await setup();
  try {
    const T = load<typeof import("./template-actions")>("template-actions");
    const { filterDefaults } = req(`${process.cwd()}/src/lib/row-templates.ts`) as typeof import("@/lib/row-templates");
    const t = await s.table("ZZ Defaults");
    const status = await s.prop(t, "Status", "status");
    const owner = await s.prop(t, "Owner", "person");
    const props = (await s.db.select().from(databaseProps).where(eq(databaseProps.databasePageId, t))) as never as import("@/lib/props/types").Prop[];
    const todo = props.find((p) => p.id === status)!.options.find((o) => o.group === "todo")!.id;
    const values = filterDefaults({ op: "and", children: [{ propId: owner, op: "contains", value: { token: "me" } }] } as never, props);
    const id = ok(await T.addRowFrom(t, { values })) as string;
    assert.deepEqual((await s.get(id)).props, { [status]: todo, [owner]: [me.id] });
    const empty = ok(await T.addRowFrom(t, { values: { [status]: null } })) as string;
    assert.equal((await s.get(empty)).props?.[status] ?? null, null);
  } finally {
    await s.end();
  }
});

test("sub-items: five levels at most, deleted with the parent when asked, moved with it", { skip }, async () => {
  const s = await setup();
  try {
    const R = load<typeof import("./relation-actions")>("relation-actions");
    const X = load<typeof import("./actions")>("actions");
    const M = load<typeof import("./row-actions")>("row-actions");
    const [a, b] = [await s.table("ZZ From"), await s.table("ZZ To")];
    const parentA = ok(await R.enableSubItems(a)) as string;
    const parentB = ok(await R.enableSubItems(b)) as string;
    const notesA = await s.prop(a, "Notes", "text");
    const notesB = await s.prop(b, "Notes", "text");
    const only = await s.prop(a, "Only here", "text");
    const ids: string[] = [];
    for (let i = 0; i < 6; i++) ids.push(await s.row(a));
    for (let i = 1; i < 5; i++) ok(await R.setRelationLinks(ids[i], parentA, [ids[i - 1]]));
    const deep = await R.setRelationLinks(ids[5], parentA, [ids[4]]);
    assert.equal(deep.ok, false);
    assert.equal(ok(await M.countSubItems([ids[0]])), 4);

    ok(await X.trashPage(ids[0], true));
    assert.equal((await s.rowsOf(a)).length, 1);
    ok(await X.restorePage(ids[0]));
    assert.equal((await s.rowsOf(a)).length, 6);

    ok(await s.A.setCell(ids[1], notesA, "travels"));
    ok(await s.A.setCell(ids[1], only, "stays"));
    const preview = ok(await M.previewMoveRows([ids[0]], b)) as { rows: number; subItems: number; dropped: { name: string }[] };
    assert.equal(preview.subItems, 4);
    assert.deepEqual(preview.dropped.map((d) => d.name), ["Only here"]);
    ok(await M.moveRowsToTable([ids[0]], b));
    const moved = await s.rowsOf(b);
    assert.equal(moved.length, 5);
    assert.deepEqual(moved.map((r) => r.rowNumber), [1, 2, 3, 4, 5]);
    assert.equal(moved.find((r) => r.id === ids[1])!.props?.[notesB], "travels");
    assert.equal((await s.links(parentB)).length, 4, "the nesting follows");
    assert.equal((await s.links(parentA)).length, 0);
  } finally {
    await s.end();
  }
});

test("imports: semicolons, Windows-1252, and no silent cut", { skip: false }, async () => {
  const { parseSpreadsheetBuffer } = load<typeof import("./spreadsheet")>("spreadsheet");
  const semi = await parseSpreadsheetBuffer("a.csv", new TextEncoder().encode('Name;City\n"A;B";Pune\n'));
  assert.deepEqual(semi[0].rows, [{ Name: "A;B", City: "Pune" }]);
  const latin = await parseSpreadsheetBuffer("a.csv", new Uint8Array([78, 97, 109, 101, 10, 74, 111, 115, 0xe9, 10]));
  assert.equal(latin[0].rows[0].Name, "José");
  await assert.rejects(parseSpreadsheetBuffer("a.csv", new TextEncoder().encode("Name\n" + "x\n".repeat(50_001))), /more than 50,000 rows/);
});

test("import: bad lines are skipped with their line number, in batches that can be cancelled", { skip }, async () => {
  const s = await setup();
  try {
    const I = load<typeof import("./import-actions")>("import-actions");
    const { parseSpreadsheetBuffer } = load<typeof import("./spreadsheet")>("spreadsheet");
    const file = (text: string, header = true) => parseSpreadsheetBuffer("a.csv", new TextEncoder().encode(text), { header });
    const home = { teamspaceId: null, ownerId: me.id };
    const config = (columns: [string, string][]) => ({ sheets: [{ index: 0, name: "ZZ import", columns: columns.map(([header, type]) => ({ header, type })) }] });

    const bad = await file('Name,N\nA,1\n\n"B\nb",2\nC,three\n,4\n');
    const r = await I.importIntoNewTables(me, home, null, bad, config([["Name", "title"], ["N", "number"]]));
    assert.equal(r.inserted, 2);
    assert.deepEqual(r.skippedRows.map((x) => [x.line, x.values.Name]), [[6, "C"], [7, ""]]);

    const noHeader = await file("A,1\nB,2\n", false);
    assert.deepEqual(noHeader[0].headers, ["Column 1", "Column 2"]);
    assert.equal(noHeader[0].rows.length, 2);

    const many = await file("Name\n" + Array.from({ length: 1200 }, (_, i) => `R${i}`).join("\n"));
    const steps: number[] = [];
    const cut = await I.importIntoNewTables(me, home, null, many, config([["Name", "title"]]), { onProgress: (done) => steps.push(done), cancelled: () => steps.length >= 1 });
    assert.deepEqual([cut.inserted, cut.skippedRows.length, steps], [500, 700, [500]]);
    assert.match(cut.stopped!, /cancelled/);
    const table = (await s.db.select().from(pages).where(eq(pages.id, cut.databaseId!)))[0];
    const title = (await s.db.select().from(databaseProps).where(eq(databaseProps.databasePageId, table.id)))[0];
    const all = await I.importIntoTable(me, table, many, { mappings: [{ header: "Name", targetPropId: title.id }], defaultResolution: "keep" });
    assert.equal(all.inserted, 1200);
    assert.equal((await s.rowsOf(table.id)).length, 1700);

    // A table at its limit takes what fits; the rest is listed.
    await s.db.execute(sql`insert into pages (workspace_id, owner_id, created_by, parent_id, position, title, row_number)
      select ${s.ws.id}, ${me.id}, ${me.id}, ${table.id}, 'b' || lpad(n::text, 6, '0'), '', n + 2000 from generate_series(1, 48298) n`);
    const full = await I.importIntoTable(me, table, many, { mappings: [{ header: "Name", targetPropId: title.id }], defaultResolution: "keep" });
    assert.deepEqual([full.inserted, full.skipped, full.skippedRows[0].reason], [2, 1198, "Table is full"]);
  } finally {
    await s.end();
  }
});

test("restoring a hidden field keeps it hidden, and someone it is hidden from can't restore it", { skip }, async () => {
  const s = await setup();
  try {
    const V = load<typeof import("./table-version-actions")>("table-version-actions");
    const t = await s.table("ZZ Hidden");
    const secret = await s.prop(t, "Secret", "text");
    const row = await s.row(t);
    ok(await s.A.setCell(row, secret, "only owners"));
    await s.db.update(databaseProps).set({ hiddenFrom: ["member"] }).where(eq(databaseProps.id, secret));
    ok(await s.A.deleteProp(secret));
    const version = (await s.db.select().from(tableVersions).where(eq(tableVersions.databasePageId, t))).find((v) => v.label === 'Before deleting "Secret"')!;
    const hiddenFrom = async () => (await s.db.select().from(databaseProps).where(eq(databaseProps.id, secret)))[0]?.hiddenFrom;

    const owner = me;
    const [member] = await s.db.insert(users).values({ workspaceId: s.ws.id, email: `zz-member-${Date.now()}@example.com`, name: "ZZ Member", role: "member" }).returning();
    await s.db.update(pages).set({ ownerId: member.id }).where(eq(pages.id, t));
    me = member;
    assert.equal((await V.restoreDeletedField(version.id)).ok, false);
    assert.equal((await V.restoreTableVersion(version.id)).ok, false);
    me = owner;
    await s.db.update(pages).set({ ownerId: owner.id }).where(eq(pages.id, t));

    ok(await V.restoreDeletedField(version.id));
    assert.deepEqual(await hiddenFrom(), ["member"]);
    ok(await s.A.deleteProp(secret));
    ok(await V.restoreTableVersion(version.id));
    assert.deepEqual(await hiddenFrom(), ["member"]);
  } finally {
    await s.end();
  }
});

test("moving rows: never into itself, keeps an edit made meanwhile, and takes its repeat along", { skip }, async () => {
  const s = await setup();
  try {
    const M = load<typeof import("./row-actions")>("row-actions");
    const { recurrences } = load<typeof import("./db/schema")>("db/schema");
    const [a, b] = [await s.table("ZZ From"), await s.table("ZZ To")];
    const notesA = await s.prop(a, "Notes", "text");
    const notesB = await s.prop(b, "Notes", "text");
    const row = await s.row(a);

    const inner = await s.table("ZZ Inner");
    await s.db.update(pages).set({ parentId: row }).where(eq(pages.id, inner));
    assert.equal((await M.moveRowsToTable([row], inner)).ok, false);
    assert.equal((await s.get(row)).parentId, a);

    await s.db.insert(recurrences).values({ workspaceId: s.ws.id, databasePageId: a, rowId: row, ownerId: me.id, schedule: {}, nextDate: "2099-01-01" });
    // The move reads the row, then waits for the lock; the edit lands in between.
    let moving!: ReturnType<typeof M.moveRowsToTable>;
    await s.db.$client.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtextextended('table-rows:' || ${s.ws.id}::text, 0))`;
      moving = M.moveRowsToTable([row], b);
      await new Promise((r) => setTimeout(r, 1500));
      await tx`update pages set props = coalesce(props, '{}'::jsonb) || jsonb_build_object(${notesA}::text, 'saved meanwhile'::text) where id = ${row}`;
    });
    ok(await moving);
    const moved = await s.get(row);
    assert.equal(moved.parentId, b);
    assert.equal(moved.props?.[notesB], "saved meanwhile");
    assert.equal((await s.db.select().from(recurrences).where(eq(recurrences.rowId, row)))[0].databasePageId, b);
    await s.db.delete(recurrences).where(eq(recurrences.rowId, row));
  } finally {
    await s.end();
  }
});

test("a big table: a formula fills in, and a deleted field leaves no values and restores, all in pieces", { skip, timeout: 200_000 }, async () => {
  const s = await setup();
  try {
    const V = load<typeof import("./table-version-actions")>("table-version-actions");
    const t = await s.table("ZZ Big");
    const n = await s.prop(t, "N", "number");
    await s.db.execute(sql`insert into pages (workspace_id, owner_id, created_by, parent_id, position, title, row_number, props)
      select ${s.ws.id}, ${me.id}, ${me.id}, ${t}, 'a' || lpad(g::text, 6, '0'), '', g, jsonb_build_object(${n}::text, g) from generate_series(1, 2500) g`);
    const twice = ok(await s.A.addProp(t, { name: "Twice", type: "formula", config: { formula: { text: 'prop("N") * 2' } } as never })) as string;
    const count = async (where: ReturnType<typeof sql>) => Number([...(await s.db.execute<{ n: string }>(sql`select count(*) as n from pages where parent_id = ${t} and ${where}`))][0].n);
    assert.equal(await count(sql`(computed->>${twice})::numeric = (props->>${n})::numeric * 2`), 2500);
    ok(await s.A.deleteProp(n, true));
    assert.equal(await count(sql`props ? ${n}`), 0);
    const version = (await s.db.select().from(tableVersions).where(eq(tableVersions.databasePageId, t))).find((v) => v.label === 'Before deleting "N"')!;
    ok(await V.restoreDeletedField(version.id));
    assert.equal(await count(sql`(props->>${n})::numeric = row_number`), 2500);
    ok(await s.A.changePropType(n, "text", true));
    assert.equal(await count(sql`jsonb_typeof(props->${n}) = 'string' and props->>${n} = row_number::text`), 2500);
  } finally {
    await s.end();
  }
});

test("pasting titles into a relation column links every row and totals them once", { skip }, async () => {
  const s = await setup();
  try {
    const R = load<typeof import("./relation-actions")>("relation-actions");
    const [tasks, projects] = [await s.table("ZZ Tasks"), await s.table("ZZ Projects")];
    const rel = await s.relation(tasks, projects, "Project", 1);
    const [fwd] = await s.db.select().from(databaseProps).where(eq(databaseProps.id, rel));
    const back = (fwd.config as { relation: { pairedPropId: string } }).relation.pairedPropId;
    const count = await s.prop(projects, "Count", "rollup");
    const amount = await s.prop(tasks, "Amount", "number");
    const unknown = await s.A.updateProp(count, { config: { rollup: { relationPropId: back, targetPropId: amount, fn: "median_of_all" } } as never });
    assert.equal((unknown as { error?: string }).error, "That isn't a calculation a rollup can do.");
    ok(await s.A.updateProp(count, { config: { rollup: { relationPropId: back, targetPropId: amount, fn: "count_all" } } as never }));
    const project = await s.row(projects);
    await s.db.update(pages).set({ title: "ZZ Alpha" }).where(eq(pages.id, project));
    const ids = [await s.row(tasks), await s.row(tasks), await s.row(tasks)];
    const out = ok(await R.pasteRelationLinks(tasks, ids.map((rowId) => ({ rowId, propId: rel, text: "ZZ Alpha" })))) as { rejected: unknown[] };
    assert.deepEqual(out.rejected, []);
    assert.equal((await s.links(rel)).length, 3);
    assert.equal((await s.get(project)).computed?.[count], 3);
  } finally {
    await s.end();
  }
});

test("a big table: work cut off between two pieces is kept, shown, and finished later", { skip, timeout: 200_000 }, async () => {
  const s = await setup();
  try {
    const V = load<typeof import("./table-version-actions")>("table-version-actions");
    const W = load<typeof import("./table-work")>("table-work");
    const Resume = req(`${process.cwd()}/server/table-work.ts`) as typeof import("../../server/table-work");
    const t = await s.table("ZZ Crash");
    const n = await s.prop(t, "N", "number");
    const m = await s.prop(t, "M", "number");
    await s.db.execute(sql`insert into pages (workspace_id, owner_id, created_by, parent_id, position, title, row_number, props)
      select ${s.ws.id}, ${me.id}, ${me.id}, ${t}, 'a' || lpad(g::text, 6, '0'), '', g, jsonb_build_object(${n}::text, g, ${m}::text, g) from generate_series(1, 2500) g`);
    const count = async (where: ReturnType<typeof sql>) => Number([...(await s.db.execute<{ n: string }>(sql`select count(*) as n from pages where parent_id = ${t} and ${where}`))][0].n);
    const pending = async () => ((await s.get(t)).pageOptions as { pending?: unknown[] }).pending?.length ?? 0;

    /** Runs the change in its own process and kills it while the second piece waits for a row held here. */
    const killMidway = async (action: "retype" | "delete", prop: string, firstPieceDone: ReturnType<typeof sql>) => {
      let child!: ReturnType<typeof spawn>;
      let exited!: Promise<unknown>;
      await s.db.$client.begin(async (tx) => {
        await tx`select 1 from pages where id = (select id from pages where parent_id = ${t} order by id offset 700 limit 1) for update`;
        child = spawn(process.execPath, ["--import", "tsx", "src/server/test-support/table-work-child.ts"], { env: { ...process.env, ZZ_USER: me.id, ZZ_PROP: prop, ZZ_ACTION: action }, stdio: ["ignore", "inherit", "inherit"] });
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

    await killMidway("retype", n, sql`jsonb_typeof(props->${n}) = 'string'`);
    assert.equal(await pending(), 1, "the unfinished work is written down");
    assert.ok((await count(sql`jsonb_typeof(props->${n}) = 'number'`)) > 0, "some cells are not converted yet");
    assert.equal((await s.db.select().from(tableVersions).where(eq(tableVersions.databasePageId, t))).filter((v) => v.label === 'Before changing "N"').length, 1);
    await Resume.resumeTableWork(); // what collab does after a restart
    assert.equal(await pending(), 0);
    assert.equal(await count(sql`jsonb_typeof(props->${n}) = 'string' and props->>${n} = row_number::text`), 2500);

    await killMidway("delete", m, sql`not (props ? ${m})`);
    assert.equal(await pending(), 1);
    assert.equal((await s.db.select().from(databaseProps).where(eq(databaseProps.id, m))).length, 0);
    const version = (await s.db.select().from(tableVersions).where(eq(tableVersions.databasePageId, t))).find((v) => v.label === 'Before deleting "M"');
    assert.ok(version, "the history entry was committed with, or before, the delete");
    assert.deepEqual(await W.tableUpdating(t), { state: "working" }); // the next open: says so, and gets on with it
    await W.settleTable(t);
    assert.equal(await count(sql`props ? ${m}`), 0);
    ok(await V.restoreDeletedField(version.id));
    assert.equal(await count(sql`(props->>${m})::numeric = row_number`), 2500);
  } finally {
    await s.end();
  }
});

test("a big table: a cell saved while the version was being read is in the history too", { skip, timeout: 120_000 }, async () => {
  const s = await setup();
  try {
    const V = load<typeof import("./table-version-actions")>("table-version-actions");
    const t = await s.table("ZZ Late");
    const n = await s.prop(t, "N", "number");
    await s.db.execute(sql`insert into pages (workspace_id, owner_id, created_by, parent_id, position, title, row_number, props)
      select ${s.ws.id}, ${me.id}, ${me.id}, ${t}, 'a' || lpad(g::text, 6, '0'), '', g, jsonb_build_object(${n}::text, g) from generate_series(1, 2100) g`);
    let deleting!: ReturnType<typeof s.A.deleteProp>;
    await s.db.$client.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtextextended('table-rows:' || ${s.ws.id}::text, 0))`;
      deleting = s.A.deleteProp(n, true);
      for (let i = 0; !(await s.db.select().from(tableVersions).where(eq(tableVersions.databasePageId, t))).some((v) => v.label === 'Before deleting "N"'); i++) {
        assert.ok(i < 100, "the version is committed before the delete takes the lock");
        await new Promise((r) => setTimeout(r, 100));
      }
      await tx`update pages set props = jsonb_build_object(${n}::text, 9999) where parent_id = ${t} and row_number = 7`;
    });
    ok(await deleting);
    const version = (await s.db.select().from(tableVersions).where(eq(tableVersions.databasePageId, t))).find((v) => v.label === 'Before deleting "N"')!;
    ok(await V.restoreDeletedField(version.id));
    assert.equal((await s.rowsOf(t))[6].props?.[n], 9999);
  } finally {
    await s.end();
  }
});

test("restoring a version can't take a table past 50,000 rows", { skip, timeout: 120_000 }, async () => {
  const s = await setup();
  try {
    const V = load<typeof import("./table-version-actions")>("table-version-actions");
    const t = await s.table("ZZ Old");
    const rows = Array.from({ length: 50_001 }, () => ({ id: crypto.randomUUID(), title: "", props: {}, computed: {}, position: "a0", rowNumber: 1, iconEmoji: null, createdBy: me.id, createdAt: new Date().toISOString(), deletedAt: null, deletedBy: null, trashRootId: null }));
    const [version] = await s.db.insert(tableVersions).values({ databasePageId: t, snapshot: { v: 1, props: [], views: [], rows, links: [] } as never, auto: false, createdBy: me.id }).returning();
    const out = await V.restoreTableVersion(version.id);
    assert.equal(out.ok, false);
    assert.match((out as { error: string }).error, /more rows than a table can hold/);
    assert.equal((await s.rowsOf(t)).length, 0);
  } finally {
    await s.end();
  }
});

test("an import asks again before every batch: person, access and columns", { skip, timeout: 200_000 }, async () => {
  const s = await setup();
  try {
    const I = load<typeof import("./import-actions")>("import-actions");
    const { parseSpreadsheetBuffer } = load<typeof import("./spreadsheet")>("spreadsheet");
    const many = await parseSpreadsheetBuffer("a.csv", new TextEncoder().encode("Name,N\n" + Array.from({ length: 1200 }, (_, i) => `R${i},${i}`).join("\n")));
    const owner = me;
    const [other] = await s.db.insert(users).values({ workspaceId: s.ws.id, email: `zz-other-${Date.now()}@example.com`, name: "ZZ Other", role: "member" }).returning();
    const cases: [string, (t: string, n: string) => Promise<unknown>, RegExp][] = [
      ["removed", () => s.db.update(users).set({ active: false }).where(eq(users.id, owner.id)), /no longer use this organisation/],
      ["deleted", (_t, n) => s.db.delete(databaseProps).where(eq(databaseProps.id, n)), /column N was deleted/],
      ["retyped", (_t, n) => s.db.update(databaseProps).set({ type: "text" }).where(eq(databaseProps.id, n)), /column N changed type/],
      ["hidden", async (_t, n) => (await s.db.update(users).set({ role: "member" }).where(eq(users.id, owner.id)), s.db.update(databaseProps).set({ hiddenFrom: ["member"] }).where(eq(databaseProps.id, n))), /hidden from you/],
      ["access", async (t) => (await s.db.update(users).set({ role: "member" }).where(eq(users.id, owner.id)), s.db.update(pages).set({ ownerId: other.id }).where(eq(pages.id, t))), /no longer edit this table/],
    ];
    for (const [name, change, reason] of cases) {
      const t = await s.table(`ZZ ${name}`);
      const title = await s.prop(t, "Name", "text");
      await s.db.update(databaseProps).set({ type: "title" }).where(eq(databaseProps.id, title));
      const n = await s.prop(t, "N", "number");
      const [table] = await s.db.select().from(pages).where(eq(pages.id, t));
      let changed = false;
      const out = await I.importIntoTable(owner, table, many, { mappings: [{ header: "Name", targetPropId: title }, { header: "N", targetPropId: n }], defaultResolution: "keep" }, { onProgress: async () => { if (!changed) await change(t, n); changed = true; } });
      assert.equal(out.inserted, 500, name);
      assert.match(out.stopped ?? "", reason, name);
      assert.equal(out.skippedRows.length, 700, name);
      await s.db.update(users).set({ active: true, role: "owner" }).where(eq(users.id, owner.id));
    }
    // The same for new tables: nothing more after the person is removed.
    let changed = false;
    const made = await I.importIntoNewTables(owner, { teamspaceId: null, ownerId: owner.id }, null, many, { sheets: [{ index: 0, name: "ZZ new", columns: [{ header: "Name", type: "title" }] }] }, {
      onProgress: async () => { if (!changed) await s.db.update(users).set({ active: false }).where(eq(users.id, owner.id)); changed = true; },
    });
    await s.db.update(users).set({ active: true }).where(eq(users.id, owner.id));
    assert.deepEqual([made.inserted, made.skippedRows.length], [500, 700]);
    assert.match(made.stopped ?? "", /no longer use this organisation/);
  } finally {
    await s.end();
  }
});

test("imports: one at a time per table, new options are added beside others', and no two headers share a name", { skip, timeout: 120_000 }, async () => {
  const s = await setup();
  try {
    const I = load<typeof import("./import-actions")>("import-actions");
    const { parseSpreadsheetBuffer } = load<typeof import("./spreadsheet")>("spreadsheet");
    const file = (text: string) => parseSpreadsheetBuffer("a.csv", new TextEncoder().encode(text));
    const long = "x".repeat(100);
    const [sheet] = await file(`A,A,A (2),${long}1,${long}2\n1,2,3,4,5\n`);
    assert.equal(new Set(sheet.headers).size, 5);
    assert.deepEqual(Object.values(sheet.rows[0]), ["1", "2", "3", "4", "5"]);
    assert.ok(sheet.headers.every((h) => h.length <= 100));

    const t = await s.table("ZZ Options");
    const title = await s.prop(t, "Name", "text");
    await s.db.update(databaseProps).set({ type: "title" }).where(eq(databaseProps.id, title));
    const pick = await s.prop(t, "Pick", "select");
    const [table] = await s.db.select().from(pages).where(eq(pages.id, t));
    const config = { mappings: [{ header: "Name", targetPropId: title }, { header: "Pick", targetPropId: pick }], defaultResolution: "skip" as const };
    const many = await file("Name,Pick\n" + Array.from({ length: 1200 }, (_, i) => `R${i},One`).join("\n"));
    const both = await Promise.allSettled([I.importIntoTable(me, table, many, config), I.importIntoTable(me, table, many, config)]);
    assert.deepEqual(both.map((r) => r.status).sort(), ["fulfilled", "rejected"]);
    assert.match(String((both.find((r) => r.status === "rejected") as PromiseRejectedResult).reason.message), /already importing/);
    assert.equal((await s.rowsOf(t)).length, 1200);

    // Someone adds an option after the import read the column and before it writes.
    const two = await file("Name,Pick\nZ1,Two\n");
    let importing!: ReturnType<typeof I.importIntoTable>;
    await s.db.$client.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtextextended('table-rows:' || ${s.ws.id}::text, 0))`;
      importing = I.importIntoTable(me, table, two, config);
      await new Promise((r) => setTimeout(r, 1500));
      await tx`update database_props set options = options || '[{"id":"opt-mine","name":"Mine","color":"gray"}]'::jsonb where id = ${pick}`;
    });
    await importing;
    const [column] = await s.db.select().from(databaseProps).where(eq(databaseProps.id, pick));
    assert.deepEqual(column.options.map((o) => o.name).sort(), ["Mine", "One", "Two"]);
  } finally {
    await s.end();
  }
});

test("a cell saved while its column changes type is refused, not written in the old type", { skip }, async () => {
  const s = await setup();
  try {
    const t = await s.table("ZZ Type");
    const n = await s.prop(t, "N", "text");
    const row = await s.row(t);
    let saving!: ReturnType<typeof s.A.setCell>;
    await s.db.$client.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtextextended('table-rows:' || ${s.ws.id}::text, 0))`;
      saving = s.A.setCell(row, n, "words");
      await new Promise((r) => setTimeout(r, 1500));
      await tx`update database_props set type = 'number' where id = ${n}`;
    });
    const out = await saving;
    assert.equal(out.ok, false);
    assert.match((out as { error: string }).error, /just changed/);
    assert.equal((await s.get(row)).props?.[n], undefined);
  } finally {
    await s.end();
  }
});

test("the automatic version is taken even when pruning old ones collides with another writer", { skip }, async () => {
  const s = await setup();
  try {
    const t = await s.table("ZZ Prune");
    const n = await s.prop(t, "N", "text");
    const row = await s.row(t);
    await s.db.execute(sql`update workspaces set settings = coalesce(settings, '{}'::jsonb) || '{"workspace.historyDays": 1}'::jsonb where id = ${s.ws.id}`);
    await s.db.execute(sql`delete from table_versions where database_page_id = ${t}`);
    await s.db.execute(sql`insert into table_versions (database_page_id, snapshot, auto, created_at) values (${t}, '{"rows":[],"props":[],"views":[]}'::jsonb, true, now() - interval '10 days')`);
    let saving!: ReturnType<typeof s.A.setCell>;
    await s.db.$client.begin(async (tx) => {
      await tx`delete from table_versions where database_page_id = ${t}`;
      saving = s.A.setCell(row, n, "words");
      await new Promise((r) => setTimeout(r, 1500));
    });
    assert.ok((await saving).ok);
    const versions = [...(await s.db.execute<{ n: number }>(sql`select count(*)::int as n from table_versions where database_page_id = ${t}`))];
    assert.equal(versions[0].n, 1);
  } finally {
    await s.end();
  }
});
