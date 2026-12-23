/*
 * A view read in two steps (the values it looks at for every row, then the rows on screen in full) against the same view
 * read the one-step way (`ordered` asks for that): the same groups, counts, totals and rows, for every kind of column,
 * over odd values, for staff and for a guest with a hidden column. Run alone: pnpm exec tsx --env-file=.env --test src/server/views-stored.db.test.ts
 */
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { after, test } from "node:test";
import * as schema from "./db/schema";
import { as, load, makeWorld } from "./search/test-world";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());

test("a view read in two steps gives what reading every row gives", { skip: !process.env.DATABASE_URL, timeout: 900_000 }, async () => {
  const w = await makeWorld();
  const { db, owner, member, guest } = w;
  try {
    const V = load<typeof import("./views")>("views");
    const spec = load<typeof import("../lib/views/spec")>("../lib/views/spec");

    const other = await w.mk({ title: "ZZ other", kind: "database" });
    const otherName = await w.prop(other.id, "Name", "title");
    const targets = [];
    for (const [i, title] of ["zeta", "Alpha 10", "alpha 9", ""].entries()) targets.push(await w.mk({ title, parentId: other.id, rowNumber: i + 1 }));
    void otherName;

    const table = await w.mk({ title: "ZZ stored", kind: "database" });
    const options = [{ id: "o1", name: "Zebra", color: "gray", group: "complete" }, { id: "o2", name: "éclair", color: "gray", group: "todo" }, { id: "o3", name: "apple", color: "gray", group: "in_progress" }];
    const column = (name: string, type: string, extra: object = {}) => w.prop(table.id, name, type, { position: `a${name}`, ...extra });
    const P = {
      title: await column("Name", "title"),
      text: await column("Text", "text"),
      number: await column("Amount", "number"),
      money: await column("Money", "currency", { config: { currency: { code: "INR", perCell: true } } }),
      select: await column("Kind", "select", { options }),
      status: await column("Status", "status", { options }),
      tags: await column("Tags", "multi_select", { options }),
      person: await column("Owner", "person"),
      date: await column("Due", "date"),
      done: await column("Done", "checkbox"),
      url: await column("Link", "url"),
      created: await column("Made", "created_time"),
      edited: await column("Edited", "edited_time"),
      editor: await column("Editor", "edited_by"),
      no: await column("No", "unique_id"),
      rel: await column("Related", "relation", { config: { relation: { databaseId: other.id, pairedPropId: null, limit: null } } }),
      formula: await column("Sum", "formula", { config: { formula: { text: "1", ast: { kind: "lit", value: 1 }, deps: [], type: "number" } } }),
      by: await column("Maker", "created_by"),
      // Worked out on reading (it asks for the time, though the answer doesn't depend on it), and one that reads it.
      live: await column("Live", "formula"),
      chain: await column("Chain", "formula"),
      // Hidden from guests (AC-25).
      secret: await column("Secret", "number", { hiddenFrom: ["guest"] }),
    };
    const id = Object.fromEntries(Object.entries(P).map(([k, p]) => [k, p.id])) as Record<keyof typeof P, string>;
    const { compile } = load<typeof import("../lib/formula")>("../lib/formula/index");
    for (const [p, text] of [[P.live, 'if(year(now()) > 2000, prop("Amount"), 0)'], [P.chain, 'format(prop("Live")) + "/" + format(prop("Made")) + format(prop("Maker")) + format(prop("Text"))']] as const) {
      const made = compile(text, Object.values(P) as never, { selfId: p.id });
      assert.equal(made.errors.length, 0, JSON.stringify(made.errors));
      await db.update(schema.databaseProps).set({ config: { formula: made } as never }).where(eq(schema.databaseProps.id, p.id));
    }
    await w.share(table.id, member.id, "full");
    await w.share(table.id, guest.id, "view");
    await w.share(other.id, member.id, "full");

    let seed = 11;
    const rand = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648), Math.floor((seed / 2147483648) * n));
    const pick = <T,>(l: readonly T[]) => l[rand(l.length)];
    const many = [undefined, null, "", "o1", "o2", "o3", "gone"];
    const cell: Record<string, readonly unknown[]> = {
      text: [undefined, null, "", "Abc", "abc", "éclair", "item 9", "item 10", 5],
      number: [undefined, null, "", "10", 0, -3, 10, 10.5, 0.1, 0.2, 0.3, 1e21, "abc", { error: "x" }],
      money: [undefined, null, 5, 7.5, { amount: 3, currency: "USD" }, { amount: 4, currency: "INR" }, "8"],
      select: many,
      status: many,
      tags: [undefined, null, [], ["o1"], ["o2", "o1"], ["o3", "gone"], "o1"],
      person: [undefined, [], [member.id], [owner.id, member.id], [guest.id], member.id],
      date: [undefined, null, "", "2026-03-01", "2026-03-01T23:30:00Z", "2026-03-02T00:10:00+05:30", "2026-03-01 23:30", "junk", { start: "2026-04-02", end: "2026-04-05" }],
      done: [undefined, true, false, null],
      url: [undefined, "", "https://example.com/a", "https://example.com/B"],
      secret: [undefined, 1, 2, 3],
    };
    const computed = [undefined, null, 1, 2, 10, "x", { error: "bad" }];
    const rows = [];
    for (let i = 0; i < 90; i++) {
      const props = Object.fromEntries(Object.entries(cell).flatMap(([k, values]) => { const v = pick(values); return v === undefined ? [] : [[id[k as keyof typeof P], v]]; }));
      const c = pick(computed);
      rows.push(await w.mk({ title: pick(["", "Row", "row 2", "row 10", "éclair", "zebra"]), parentId: table.id, rowNumber: i + 1, position: `a${String(rand(100000)).padStart(6, "0")}${i}`, props, computed: c === undefined ? {} : { [id.formula]: c },
        createdBy: pick([owner.id, member.id]), createdAt: new Date(Date.UTC(2026, 1, 28) + rand(7 * 1440) * 60_000), lastEditedAt: rand(3) ? new Date(Date.UTC(2026, 2, 1) + rand(3000) * 60_000 + rand(1000)) : null, lastEditedBy: rand(2) ? member.id : null }));
    }
    for (const r of rows)
      if (rand(3) === 0) for (const [k, t] of targets.entries()) if (rand(3) === 0) await db.insert(schema.rowLinks).values({ propId: id.rel, fromRowId: r.id, toRowId: t.id, position: `a${k}`, createdBy: member.id });

    // Rows a connector made show its name in Created by.
    for (const [i, r] of rows.entries()) if (i % 9 === 0) await db.insert(schema.rowChangeLog).values({ workspaceId: owner.workspaceId, pageId: r.id, kind: "webhook", sourceId: r.id, label: i % 2 ? "Zed" : "abe", created: true });

    const props = (await load<typeof import("./databases")>("databases").getProps(table.id)) as never[];
    const read = (raw: object) => spec.readViewSpec({ ...spec.defaultSpec(), ...raw }, props);
    const keys = Object.keys(P) as (keyof typeof P)[];
    const group = (k: keyof typeof P, more: object = {}) => ({ propId: id[k], hideEmpty: false, order: "asc", collapsed: [], ...more });
    const all = Object.fromEntries(keys.map((k) => [id[k], "count_values"]));
    const specs: object[] = [];
    for (const k of keys) {
      specs.push({ group: group(k), loadLimit: 3, calcs: { [id[k]]: "count_unique", [id.number]: "sum", [id.money]: "sum" } });
      specs.push({ group: group(k, { order: "desc", hideEmpty: true }), subGroup: group("status"), calcs: { [id.date]: "date_range" } });
      specs.push({ sorts: [{ propId: id[k], dir: "desc" }, { propId: id.title, dir: "asc" }], filter: { op: "or", children: [{ propId: id[k], op: "not_empty" }, { propId: id.done, op: "checked" }] }, loadLimit: 5 });
    }
    specs.push({ calcs: all, loadLimit: 4 }, { group: group("date", { bucket: "month" }), calcs: { [id.number]: "median" } }, { group: group("number", { bucket: { size: 5 } }) });
    specs.push({ filter: { op: "and", children: [{ propId: id.secret, op: "gt", value: 1 }] }, group: group("select"), calcs: { [id.secret]: "sum", [id.number]: "average" } });
    specs.push({ filter: { op: "and", children: [{ propId: id.rel, op: "contains", value: targets[1].id }] }, sorts: [{ propId: id.rel, dir: "asc" }] });
    specs.push({ type: "board", group: group("status"), columnTotal: { propId: id.number, fn: "sum" }, card: { preview: "none" } });
    specs.push({ type: "chart", chart: { kind: "bar", x: id.select } }, { type: "number", chart: { kind: "number", value: id.number, fn: "sum" } });
    const searches = ["", "zebra", "éc", "10", "alpha", "example.com/b"];

    specs.push({ sorts: [{ propId: id.chain, dir: "asc" }], loadLimit: 7 }, { filter: { op: "and", children: [{ propId: id.live, op: "gt", value: 1 }] }, sorts: [{ propId: id.by, dir: "asc" }] });

    let compared = 0;
    for (const who of [owner, member, guest]) {
      as(who);
      for (const [i, raw] of specs.entries()) {
        const s = read(raw);
        const opts = { search: searches[i % searches.length], ...(i % 7 === 3 && s.group ? { shown: { o1: 6 } } : {}), ...(i % 11 === 5 ? { groupKey: s.group ? "o2" : "all", offset: 2 } : {}) };
        const want = await V.runView(who as never, table.id, s, { ...opts, ordered: () => {} });
        const got = await V.runView(who as never, table.id, s, opts);
        assert.deepEqual(JSON.parse(JSON.stringify(got)), JSON.parse(JSON.stringify(want)), `${who.role} spec ${i}: ${JSON.stringify(raw).slice(0, 200)} search=${opts.search}`);
        if (who === guest) assert.ok(!JSON.stringify(got.groups).includes(id.secret), "a hidden column came through");
        compared++;
      }
    }
    assert.ok(compared > 150, String(compared));
  } finally {
    await w.cleanup();
  }
});

/*
 * Every column type the registry has, with and without a column it is worked out from: a type added later fails here
 * until it has values below.
 */
test("every column type: the two-step read gives what reading every row gives", { skip: !process.env.DATABASE_URL, timeout: 900_000 }, async (t) => {
  const w = await makeWorld();
  const { db, owner, member } = w;
  try {
    const V = load<typeof import("./views")>("views");
    const spec = load<typeof import("../lib/views/spec")>("../lib/views/spec");
    const { ALL_TYPES, REGISTRY } = load<typeof import("../lib/props/registry")>("../lib/props/registry");
    const { compile } = load<typeof import("../lib/formula/index")>("../lib/formula/index");
    const engine = load<typeof import("./table-engine")>("table-engine");
    const P = (id: string) => load<typeof import("./databases")>("databases").getProps(id);
    const options = [{ id: "o1", name: "Zebra", color: "gray", group: "complete" }, { id: "o2", name: "apple", color: "gray", group: "todo" }];
    const by = { by: owner.id, at: "2026-03-01T00:00:00.000Z" };
    /** The values a cell of each type may hold; nothing for a type whose value isn't typed into the row. */
    const values: Record<(typeof ALL_TYPES)[number], readonly unknown[]> = {
      title: [], text: ["", "abc", "Zed 10", "zed 9"], number: [0, 2, 10, 35, 120], select: ["o1", "o2"], multi_select: [["o1"], ["o2", "o1"]], status: ["o1", "o2"],
      date: ["2026-03-01", "2026-03-04T10:00", "2099-01-01"], person: [[member.id], [owner.id, member.id]], files: [[{ name: "a.png", url: "https://example.com/a.png" }]], checkbox: [true, false],
      url: ["https://example.com/a"], email: ["zz@example.com"], phone: ["+91 100 200"], duration: [30, 90], formula: [], relation: [], rollup: [], created_time: [], created_by: [], edited_time: [], edited_by: [], unique_id: [], button: [], subtable: [],
      rating: [1, 4], progress: [5, 50, 100], currency: [5, { a: 7, c: "USD" }], time: ["09:30", "21:00"], place: [{ address: "Pune" }], verification: [by], approval: [{ state: "approved", ...by }, { state: "rejected", ...by }], sla: [], status_history: [],
      color: ["#3b82f6"], icon: ["★"], barcode: ["ZZ-1"], signature: [{ url: "/x", name: "n", ...by }], vote: [[member.id], [member.id, owner.id]],
    };

    const linked = await w.mk({ title: "ZZ linked", kind: "database" });
    const table = await w.mk({ title: "ZZ types", kind: "database" });
    await w.share(table.id, member.id, "full");
    await w.share(linked.id, member.id, "full");
    let pos = 0;
    const column = (db_: { id: string }, name: string, type: string, config: Record<string, unknown> = {}) => w.prop(db_.id, name, type, { position: `a${String(++pos).padStart(4, "0")}`, config, ...(["select", "multi_select", "status"].includes(type) ? { options: options as never } : {}) });
    const formula = async (on: { id: string }, name: string, text: string) => {
      const p = await column(on, name, "formula");
      const made = compile(text, (await P(on.id)) as never, { selfId: p.id });
      assert.deepEqual(made.errors, [], text);
      await db.update(schema.databaseProps).set({ config: { formula: made } as never }).where(eq(schema.databaseProps.id, p.id));
      return p;
    };
    /** One column of every type, and the ones that read another. */
    const build = async (on: { id: string }) => {
      const c = {} as Record<string, { id: string; type: string }>;
      for (const type of ALL_TYPES) if (!["title", "formula", "relation", "rollup", "sla", "status_history"].includes(type)) c[type] = await column(on, type, type);
      c.title = await column(on, "Name", "title");
      c.formula = await formula(on, "formula", 'prop("number") * 2');
      c.live = await formula(on, "live", 'if(year(now()) > 2000, prop("number"), 0)');
      c.sla = await column(on, "sla", "sla", { sla: { from: c.date.id, targetMinutes: 60, riskPct: 80 } });
      c.slaMade = await column(on, "slaMade", "sla", { sla: { from: "created", targetMinutes: 60, riskPct: 80 } });
      c.status_history = await column(on, "status_history", "status_history", { statusHistory: { statusPropId: c.status.id } });
      for (const [name, source] of [["ofNumber", c.number], ["ofCheckbox", c.checkbox], ["ofFormula", c.formula], ["ofLive", c.live]] as const) c[name] = await column(on, name, "progress", { progress: { display: "bar", source: source.id } });
      return c;
    };
    const L = await build(linked);
    const T = await build(table);
    const rel = await column(table, "relation", "relation", { relation: { databaseId: linked.id, pairedPropId: null, limit: null } });
    T.relation = rel;
    T.rollup = await column(table, "rollup", "rollup", { rollup: { relationPropId: rel.id, targetPropId: L.number.id, fn: "sum", targetType: "number" } });
    T.ofRollup = await column(table, "ofRollup", "progress", { progress: { display: "bar", source: T.rollup.id } });
    for (const type of ALL_TYPES) assert.ok(T[type], `no ${type} column`);

    let seed = 23;
    const rand = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648), Math.floor((seed / 2147483648) * n));
    const cells = (c: typeof T) =>
      Object.fromEntries(Object.values(c).flatMap((p) => { const pool = values[p.type as keyof typeof values] ?? []; const derived = Object.keys(c).some((k) => k.startsWith("of") && c[k] === p); return !pool.length || derived || rand(4) === 0 ? [] : [[p.id, pool[rand(pool.length)]]]; }));
    const make = async (parent: { id: string }, c: typeof T, n: number) => {
      const out = [];
      for (let i = 0; i < n; i++) out.push(await w.mk({ title: ["", "a", "b 2", "b 10"][rand(4)], parentId: parent.id, rowNumber: i + 1, position: `a${String(i).padStart(4, "0")}`, props: cells(c), createdBy: rand(2) ? owner.id : member.id, createdAt: new Date(Date.UTC(2026, 1, 1) + rand(9000) * 60_000), lastEditedAt: new Date(Date.UTC(2026, 2, 1) + rand(9000) * 60_000), lastEditedBy: member.id }));
      return out;
    };
    const others = await make(linked, L, 30);
    const rows = await make(table, T, 40);
    for (const r of rows) for (const [k, x] of others.entries()) if (rand(10) === 0) await db.insert(schema.rowLinks).values({ propId: rel.id, fromRowId: r.id, toRowId: x.id, position: `a${k}`, createdBy: owner.id });
    await engine.recompute(db, { id: linked.id, workspaceId: w.A.id }, null);
    await engine.recompute(db, { id: table.id, workspaceId: w.A.id }, null);
    // Ages and times in a status are counted to the minute: both reads are given the same minute.
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() });

    const props = (await P(table.id)) as never[];
    const read = (raw: object) => spec.readViewSpec({ ...spec.defaultSpec(), ...raw }, props);
    const group = (p: { id: string }) => ({ propId: p.id, hideEmpty: false, order: "asc", collapsed: [] });
    as(member);
    let compared = 0;
    const compare = async (label: string, raw: object, search = "") => {
      const s = read(raw);
      const want = await V.runView(member as never, table.id, s, { search, ordered: () => {} });
      const got = await V.runView(member as never, table.id, s, { search });
      assert.deepEqual(JSON.parse(JSON.stringify(got)), JSON.parse(JSON.stringify(want)), label);
      compared++;
    };
    for (const [name, p] of Object.entries(T)) {
      const ops = (REGISTRY[p.type as keyof typeof REGISTRY].ops ?? []) as string[];
      const value = ops.includes("gt") ? { op: "gt", value: 1 } : ["select", "status"].includes(p.type) ? { op: "is", value: "o1" } : ops.includes("contains") ? { op: "contains", value: "a" } : { op: "empty" };
      const filter = { op: "and", children: [{ propId: p.id, ...value }] };
      await compare(`${name} filter`, { filter });
      await compare(`${name} filled`, { filter: { op: "and", children: [{ propId: p.id, op: "not_empty" }] } });
      await compare(`${name} sort`, { sorts: [{ propId: p.id, dir: "desc" }], loadLimit: 5 });
      await compare(`${name} group`, { group: group(p), loadLimit: 3 });
      await compare(`${name} sub-group`, { group: group(T.select), subGroup: group(p) });
      await compare(`${name} total`, { calcs: { [p.id]: "sum" } });
      await compare(`${name} count`, { calcs: { [p.id]: "count_unique" } });
      await compare(`${name} board total`, { type: "board", group: group(T.select), columnTotal: { propId: p.id, fn: "sum" } });
      await compare(`${name} colour rule`, { colorRules: [{ filter, color: "red", target: "row" }], sorts: [{ propId: T.title.id, dir: "asc" }] });
      await compare(`${name} top items`, { subItems: "top", sorts: [{ propId: p.id, dir: "asc" }] });
    }
    for (const q of ["a", "50", "apple", "pune", "zz"]) await compare(`search ${q}`, {}, q);
    assert.ok(compared > 400, String(compared));
  } finally {
    t.mock.timers.reset();
    await w.cleanup();
  }
});

/*
 * A rollup worked out on reading loads only some of the linked rows' values. Its answer must be the one stored while
 * the same rows were open to everyone (worked out from the rows in full).
 */
test("a rollup read on the fly gives what the stored one gave, whatever it reads or filters on", { skip: !process.env.DATABASE_URL, timeout: 900_000 }, async (t) => {
  const w = await makeWorld();
  const { db, owner } = w;
  try {
    const V = load<typeof import("./views")>("views");
    const spec = load<typeof import("../lib/views/spec")>("../lib/views/spec");
    const engine = load<typeof import("./table-engine")>("table-engine");
    const linked = await w.mk({ title: "ZZ linked", kind: "database" });
    const table = await w.mk({ title: "ZZ rolls", kind: "database" });
    let pos = 0;
    const column = (db_: { id: string }, name: string, type: string, config: Record<string, unknown> = {}) => w.prop(db_.id, name, type, { position: `a${String(++pos).padStart(4, "0")}`, config });
    await column(linked, "Name", "title");
    const num = await column(linked, "Num", "number"), done = await column(linked, "Done", "checkbox"), date = await column(linked, "Date", "date"), status = await column(linked, "State", "status");
    await db.update(schema.databaseProps).set({ options: [{ id: "o1", name: "Open", color: "gray", group: "todo" }] }).where(eq(schema.databaseProps.id, status.id));
    const targets = {
      progress: await column(linked, "ofNum", "progress", { progress: { display: "bar", source: num.id } }),
      progressCheck: await column(linked, "ofDone", "progress", { progress: { display: "bar", source: done.id } }),
      sla: await column(linked, "Age", "sla", { sla: { from: date.id, targetMinutes: 60, riskPct: 80 } }),
      status_history: await column(linked, "History", "status_history", { statusHistory: { statusPropId: status.id } }),
      number: num,
      date,
    };
    await column(table, "Name", "title");
    const title = (await load<typeof import("./databases")>("databases").getProps(linked.id)).find((p: { type: string }) => p.type === "title")!;
    const rel = await column(table, "Rel", "relation", { relation: { databaseId: linked.id, pairedPropId: null, limit: null } });
    const rollups: { id: string; name: string }[] = [];
    for (const [name, p] of Object.entries(targets)) {
      const base = { relationPropId: rel.id, targetType: p.type };
      rollups.push(await column(table, `${name} counted`, "rollup", { rollup: { ...base, targetPropId: p.id, fn: "count_values" } }));
      if (name !== "sla") rollups.push(await column(table, `${name} shown`, "rollup", { rollup: { ...base, targetPropId: p.id, fn: "show_original" } }));
      rollups.push(await column(table, `${name} filtered`, "rollup", { rollup: { ...base, targetPropId: title.id, targetType: "title", fn: "show_original", filter: { op: "and", children: [{ propId: p.id, op: "not_empty" }] } } }));
    }
    const row = await w.mk({ title: "ZZ row", parentId: table.id, rowNumber: 1 });
    const others = [];
    for (let i = 0; i < 4; i++) {
      const x = await w.mk({ title: `o${i}`, parentId: linked.id, rowNumber: i + 1, props: i === 3 ? {} : { [num.id]: 10 * (i + 1), [done.id]: i !== 1, [date.id]: "2026-03-01", [status.id]: "o1" } });
      others.push(x);
      await db.insert(schema.rowLinks).values({ propId: rel.id, fromRowId: row.id, toRowId: x.id, position: `a${i}`, createdBy: owner.id });
    }
    await engine.recompute(db, { id: table.id, workspaceId: w.A.id }, null);
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
    as(owner);
    const read = async () => {
      const props = (await load<typeof import("./databases")>("databases").getProps(table.id)) as never[];
      const d = await V.runView(owner as never, table.id, spec.readViewSpec(spec.defaultSpec(), props), {});
      const computed = d.groups[0].rows[0].computed as Record<string, unknown>;
      return Object.fromEntries(rollups.map((r) => [r.name, computed[r.id] ?? null]));
    };
    const stored = await read();
    assert.equal(stored["progress counted"], 3);
    assert.ok((await engine.onReadIds(db, table.id, (await load<typeof import("./databases")>("databases").getProps(table.id)) as never)).size === 0);
    // One linked row closed to some people: the rollups are now worked out on reading (C1).
    await db.update(schema.pages).set({ accessRestricted: true }).where(eq(schema.pages.id, others[0].id));
    assert.ok((await engine.onReadIds(db, table.id, (await load<typeof import("./databases")>("databases").getProps(table.id)) as never)).size > 0);
    assert.deepEqual(await read(), stored);
  } finally {
    t.mock.timers.reset();
    await w.cleanup();
  }
});

test("a timeline and a calendar on screen get the first of what the whole read gives, with the counts", { skip: !process.env.DATABASE_URL, timeout: 900_000 }, async () => {
  const w = await makeWorld();
  const { db, owner, member } = w;
  try {
    const V = load<typeof import("./views")>("views");
    const spec = load<typeof import("../lib/views/spec")>("../lib/views/spec");
    const table = await w.mk({ title: "ZZ dated", kind: "database" });
    const column = (name: string, type: string, extra: object = {}) => w.prop(table.id, name, type, { position: `a${name}`, ...extra });
    const options = [{ id: "o1", name: "One", color: "gray" }, { id: "o2", name: "Two", color: "gray" }];
    const P = {
      title: await column("Name", "title"),
      start: await column("Start", "date"),
      end: await column("End", "date"),
      kind: await column("Kind", "select", { options }),
      note: await column("Note", "text"),
      blocked: await column("Blocked by", "relation", { config: { relation: { databaseId: table.id, pairedPropId: null, limit: null, blockedBy: true } } }),
    };
    await w.share(table.id, member.id, "full");
    let seed = 5;
    const rand = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648), Math.floor((seed / 2147483648) * n));
    const day = (n: number) => new Date(Date.UTC(2026, 0, 1) + n * 864e5).toISOString().slice(0, 10);
    const rows = [];
    for (let i = 0; i < 420; i++) {
      const undated = rand(3) === 0;
      const from = rand(700);
      rows.push(await w.mk({ title: `ZZ row ${rand(500)}`, parentId: table.id, rowNumber: i + 1, position: `a${String(i).padStart(4, "0")}`, props: { ...(undated ? {} : { [P.start.id]: day(from), [P.end.id]: day(from + rand(10)) }), [P.kind.id]: rand(2) ? "o1" : "o2", [P.note.id]: `n${i}` } }));
    }
    const links: [string, string][] = [];
    for (const [i, r] of rows.entries()) if (rand(4) === 0) links.push([r.id, rows[(i + 1 + rand(419)) % 420].id]);
    for (const [from, to] of links) await db.insert(schema.rowLinks).values({ propId: P.blocked.id, fromRowId: from, toRowId: to, position: "a", createdBy: member.id });

    const props = (await load<typeof import("./databases")>("databases").getProps(table.id)) as never[];
    const read = (raw: object) => spec.readViewSpec({ ...spec.defaultSpec(), ...raw }, props);
    type Data = Awaited<ReturnType<typeof V.runView>>;
    const drawn = (d: Data) => d.groups.flatMap((g) => [...g.rows, ...(g.sub ?? []).flatMap((s) => s.rows)]);
    const json = (x: unknown) => JSON.parse(JSON.stringify(x));
    const head = (d: Data) => ({ total: d.total, all: d.all, window: d.window, calcs: d.calcs, groups: d.groups.map((g) => ({ key: g.key, count: g.count, calcs: g.calcs, sub: g.sub?.map((s) => [s.key, s.count]) })) });
    const window = { start: "2026-02-01", end: "2027-06-30" };
    const group = (p: { id: string }) => ({ propId: p.id, hideEmpty: false, order: "asc", collapsed: [] });
    const shapes = [{}, { group: group(P.kind) }, { group: group(P.kind), subGroup: group(P.note), sorts: [{ propId: P.title.id, dir: "desc" }] }, { sorts: [{ propId: P.end.id, dir: "asc" }], filter: { op: "and", children: [{ propId: P.kind.id, op: "is", value: "o1" }] } }];
    as(member);
    for (const shape of shapes) {
      const tl = read({ ...shape, type: "timeline", timeline: { startPropId: P.start.id, endPropId: P.end.id, zoom: "month", showTable: true } });
      const want = await V.runView(member as never, table.id, tl, { window });
      const all = drawn(want);
      assert.ok(all.length > 100, String(all.length));
      for (const asked of [undefined, 150, 1000]) {
        const got = await V.runView(member as never, table.id, tl, { window, screen: true, ...(asked ? { shown: { "*": asked } } : {}) });
        const limit = asked ?? 100;
        assert.deepEqual(json(head(got)), json(head(want)));
        assert.deepEqual(json(drawn(got)), json(all.slice(0, limit)), `timeline rows, ${asked} of ${JSON.stringify(shape)}`);
        assert.equal(got.timeline!.total, all.length);
        // Every line that reaches a sent row can be drawn, to the same place and day.
        const place = new Map(all.map((r, i) => [r.id, i]));
        const edges: string[] = [];
        for (const [i, r] of all.entries())
          for (const l of (r.props[P.blocked.id] ?? []) as { id: string }[]) {
            const j = place.get(l.id);
            const from = j === undefined ? undefined : (all[j].props as Record<string, string>);
            const to = r.props as Record<string, string>;
            if (j !== undefined && (i < limit || j < limit) && from![P.start.id] && to[P.start.id]) edges.push(`${j}:${from![P.end.id]}>${i}:${to[P.start.id]}`);
          }
        const ghosts = got.timeline!.ghosts;
        const at = new Map<string, { index: number; start: string; end: string }>([...ghosts.map((g) => [g.id, g] as const), ...drawn(got).map((r, i) => { const p = r.props as Record<string, string>; return [r.id, { index: i, start: p[P.start.id], end: p[P.end.id] }] as const; })]);
        const drew: string[] = [];
        for (const { id: to, deps } of [...drawn(got).map((r) => ({ id: r.id, deps: ((r.props[P.blocked.id] ?? []) as { id: string }[]).map((l) => l.id) })), ...ghosts]) {
          for (const from of deps) {
            const a = at.get(from), b = at.get(to);
            if (a?.start && b?.start) drew.push(`${a.index}:${a.end}>${b.index}:${b.start}`);
          }
        }
        assert.deepEqual(drew.sort(), edges.sort(), `lines, ${asked} of ${JSON.stringify(shape)}`);
        if (asked === 1000) assert.equal(ghosts.length, 0);
      }

      const cal = read({ ...shape, type: "calendar", calendar: { datePropId: P.start.id, weekends: true, start: "monday" } });
      const whole = await V.runView(member as never, table.id, cal, { window });
      const dated = (r: { props: Record<string, unknown> }) => Boolean(r.props[P.start.id]);
      const undated = drawn(whole).filter((r) => !dated(r));
      assert.ok(undated.length > 20, String(undated.length));
      for (const asked of [undefined, 200]) {
        let n = 0;
        const got = await V.runView(member as never, table.id, cal, { window, screen: true, ...(asked ? { shown: { undated: asked } } : {}) });
        assert.deepEqual(json(head(got)), json(head(whole)));
        assert.deepEqual(json(drawn(got)), json(drawn(whole).filter((r) => dated(r) || n++ < (asked ?? 50))), `calendar rows, ${asked} of ${JSON.stringify(shape)}`);
        assert.deepEqual(got.undated, { total: undated.length, sent: Math.min(undated.length, asked ?? 50) });
      }
    }
  } finally {
    await w.cleanup();
  }
});
