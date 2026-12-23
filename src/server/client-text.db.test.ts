/*
 * R35-8: a shared view reads as staff read it. On screen each cell is the column's own text (textOf); the client's CSV is the
 * staff table's CSV ("Export CSV", values=raw) for the same columns.
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { eq } from "drizzle-orm";
import { REGISTRY, textOf } from "../lib/props/registry";
import type { Prop } from "../lib/props/types";
import { defaultSpec } from "../lib/views/spec";
import { databaseViews, users } from "./db/schema";
import { as, load, makeWorld } from "./search/test-world";

after(() => (globalThis as unknown as { sql?: { end: () => Promise<void> } }).sql?.end());

test("a client reads every column type as staff do", async (t) => {
  const w = await makeWorld();
  t.after(() => w.cleanup());
  const { db, owner, guest } = w;
  const req = createRequire(`${process.cwd()}/src/server/x.ts`);
  const CV = load<typeof import("./client-views")>("client-views");
  const { getProps } = load<typeof import("./databases")>("databases");
  await db.update(users).set({ role: "guest" }).where(eq(users.id, guest.id));
  const [client] = await db.select().from(users).where(eq(users.id, guest.id));

  const table = await w.mk({ title: "ZZ text", kind: "database" });
  const opts = [{ id: "o_a", name: "Alpha", color: "gray" as const }, { id: "o_b", name: "Beta", color: "gray" as const }];
  let n = 0;
  const add = async (name: string, type: string, value: unknown, extra: object = {}) => ({ p: await w.prop(table.id, name, type, { position: `a${++n}`, ...extra }), value });
  const cols = [
    await add("Name", "title", undefined),
    await add("Text", "text", "Some words"),
    await add("Fee", "number", 1500000, { config: { number: { kind: "currency", currency: "INR" } } }),
    await add("Share", "number", 0.5, { config: { number: { kind: "percent" } } }),
    await add("Plain", "number", -5),
    await add("Kind", "select", "o_a", { options: opts }),
    await add("Tags", "multi_select", ["o_a", "o_b"], { options: opts }),
    await add("State", "status", "o_b", { options: opts }),
    await add("Span", "date", "2026-12-23T14:30/2026-12-24T09:00", { config: { date: { format: "full", time: "12h", range: true } } }),
    await add("Day", "date", "2026-01-05"),
    await add("Tick", "checkbox", true),
    await add("Link", "url", "https://example.com/a"),
    await add("Mail", "email", "zz@example.com"),
    await add("Phone", "phone", "+91 98765 43210"),
    await add("Long", "duration", 90),
    await add("Stars", "rating", 4),
    await add("Done", "progress", 40),
    await add("Cost", "currency", 12.5, { config: { currency: { code: "USD" } } }),
    await add("At", "time", "14:30"),
    await add("Where", "place", { address: "Pune", lat: 18.5, lng: 73.8 }),
    await add("Colour", "color", "#ff0000"),
    await add("Icon", "icon", "🙂"),
    await add("Code", "barcode", "12345"),
    await add("Sign", "approval", { state: "rejected", by: owner.id, at: "2026-01-01T00:00:00Z" }),
  ];
  const props = (await getProps(table.id)) as Prop[];
  const stored = Object.fromEntries(cols.filter((c) => c.value !== undefined).map((c) => [c.p.id, c.value]));
  const row = await w.mk({ parentId: table.id, title: "ZZ row", props: stored });
  const [view] = await db.insert(databaseViews).values({ databasePageId: table.id, name: "ZZ v", spec: defaultSpec(), position: "a0", createdBy: owner.id }).returning();
  const share = await CV.shareViewWithClient(owner, view!.id, { userId: client!.id }, { extraFilter: { op: "and", children: [] }, fieldIds: cols.map((c) => c.p.id), companyMode: false, allowRowPeek: true, allowExport: true, allowApproveProp: null });

  const read = await CV.readClientView(client!, share);
  assert.deepEqual(Object.keys(read.rows[0]!).sort(), ["cells", "id"], "nothing else travels with a row");
  assert.deepEqual(await CV.peekClientRow(client!, share, row.id), read.rows[0]);
  const cells = read.rows[0]!.cells;
  const name = (p: Prop, id: unknown) => p.options.find((o) => o.id === id)?.name;
  for (const c of cols) {
    const p = props.find((x) => x.id === c.p.id)!;
    const v = cells[p.id];
    if (p.type === "checkbox") {
      assert.equal(v, true); // the screen says yes or no in the reader's words
      continue;
    }
    const screen = p.type === "approval" ? "Rejected" : p.type === "select" || p.type === "status" ? name(p, v) : p.type === "multi_select" ? (v as string[]).map((x) => name(p, x)).join(", ") : String(v);
    assert.equal(screen, textOf(p, p.type === "title" ? "ZZ row" : c.value, { now: new Date() }), `${p.name} on screen`);
  }

  // The same columns in the staff table's CSV.
  as(owner);
  const route = req(`${process.cwd()}/src/app/api/databases/[id]/export/route.ts`) as typeof import("../app/api/databases/[id]/export/route");
  const res = await route.GET(new Request(`http://x/api/databases/${table.id}/export?view=${view!.id}&values=raw`), { params: Promise.resolve({ id: table.id }) });
  assert.equal(res.status, 200);
  const staff = await res.text();
  const theirs = await CV.exportClientView(client!, share);
  const place = REGISTRY.place.csvOut(props.find((p) => p.type === "place")!, cols.find((c) => c.p.type === "place")!.value);
  // One exception: a client gets a place's address only, never its coordinates.
  assert.equal(theirs.replace(/\r\n/g, "\n").trim(), staff.replace(String(place).includes(",") ? `"${place}"` : String(place), "Pune").replace(/\r\n/g, "\n").trim());
});
