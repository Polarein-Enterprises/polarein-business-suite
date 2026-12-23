/*
 * A view read in two steps (the values it looks at for every row, then the rows on screen in full) against the same view
 * read the one-step way (`ordered` asks for that): the same groups, counts, totals and rows, for every kind of column,
 * over odd values, for staff and for a guest with a hidden column. Run alone: pnpm exec tsx --env-file=.env --test src/server/views-stored.db.test.ts
 */
import assert from "node:assert/strict";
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
      // Hidden from guests (AC-25).
      secret: await column("Secret", "number", { hiddenFrom: ["guest"] }),
    };
    const id = Object.fromEntries(Object.entries(P).map(([k, p]) => [k, p.id])) as Record<keyof typeof P, string>;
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
