import assert from "node:assert/strict";
import { test } from "node:test";
import { ALL_TYPES, convert, formatDate, groupOf, isDurationValued, parseConfig, parseDate, REGISTRY, rollupFnsFor, remapIds, statusDefaults, textOf, valueOf, type AnyProp, type AnyRow } from "./registry";
import type { PropConfig, PropType } from "./types";

const prop = (type: PropType, extra: Partial<AnyProp> = {}): AnyProp => ({ id: "p", name: "Col", type, options: [], ...extra });
const opts = [
  { id: "a", name: "Low", color: "gray" as const },
  { id: "b", name: "High", color: "red" as const },
];
const clean = (p: AnyProp, v: unknown) => REGISTRY[p.type].clean(p, v);

/** [type, accepted value → stored value, rejected value]. */
const cases: [AnyProp, unknown, unknown, unknown][] = [
  [prop("text"), "hi", "hi", 5],
  [prop("url"), "example.com", "example.com", ["x"]],
  [prop("email"), "a@b.co", "a@b.co", "not-an-email"],
  [prop("phone"), "+91 98450 12345", "+91 98450 12345", "call me"],
  [prop("number"), 4.5, 4.5, "4"],
  [prop("duration"), 450, 450, "07:30"],
  [prop("select", { options: opts }), "a", "a", "zzz"],
  [prop("status", { options: statusDefaults() }), "done", "done", "a"],
  [prop("multi_select", { options: opts }), ["a", "a", "b"], ["a", "b"], ["zzz"]],
  [prop("person"), ["u1", "u2"], ["u1", "u2"], "u1"],
  [prop("date"), "2026-12-01", "2026-12-01", "2026-13-45"],
  [prop("date"), "2026-12-01T09:30/2026-12-02T18:00", "2026-12-01T09:30/2026-12-02T18:00", "2026-12-05/2026-12-01"],
  [prop("files"), [{ name: "a.pdf", url: "/api/files/0b7d2f5e-6c1a-4a8e-9a43-2f1e9c0d6b11", extra: 1 }], [{ name: "a.pdf", url: "/api/files/0b7d2f5e-6c1a-4a8e-9a43-2f1e9c0d6b11" }], [{ name: "x", url: "javascript:alert(1)" }]],
  [prop("checkbox"), true, true, "yes"],
];

test("clean accepts and rejects for every editable type, and clears empties", () => {
  for (const [p, ok, stored, bad] of cases) {
    assert.deepEqual(clean(p, ok), stored, `${p.type} accepts`);
    assert.throws(() => clean(p, bad), `${p.type} rejects ${JSON.stringify(bad)}`);
    assert.equal(clean(p, null), null, `${p.type} clears`);
  }
  assert.equal(clean(prop("checkbox"), false), null);
  assert.equal(clean(prop("multi_select", { options: opts }), []), null);
});

test("clean refuses computed, automatic and title values", () => {
  for (const t of ["title", "formula", "rollup", "relation", "button", "created_time", "created_by", "edited_time", "edited_by", "unique_id"] as const) {
    assert.throws(() => clean(prop(t), "x"), t);
    assert.equal(clean(prop(t), null), null, t);
  }
});

test("config limits: one person, file count, unique id prefix", () => {
  assert.throws(() => clean(prop("person", { config: { person: { limit: 1 } } }), ["u1", "u2"]));
  assert.deepEqual(clean(prop("person", { config: { person: { limit: 1 } } }), ["u1"]), ["u1"]);
  const f = { name: "a", url: "https://x.test/a" };
  assert.throws(() => clean(prop("files", { config: { files: { max: 1 } } }), [f, f]));
  assert.deepEqual(parseConfig("unique_id", { uniqueId: { prefix: "PAY" }, junk: 1 }), { uniqueId: { prefix: "PAY" } });
  assert.throws(() => parseConfig("unique_id", { uniqueId: { prefix: "pay-" } }));
  assert.throws(() => parseConfig("number", { number: { kind: "currency", currency: "rupees" } }));
});

test("every type has a registry entry with a label and width", () => {
  for (const t of ALL_TYPES) assert.ok(REGISTRY[t].label && REGISTRY[t].defaultWidth > 0, t);
});

test("status groups: defaults, and options saved before groups existed", () => {
  const d = statusDefaults();
  assert.deepEqual(d.map((o) => o.group), ["todo", "in_progress", "complete"]);
  assert.deepEqual(d.map((o) => o.name), ["Not started", "In progress", "Done"]);
  const legacy = { options: [{ id: "1", name: "Todo", color: "gray" as const }, { id: "2", name: "Doing", color: "blue" as const }, { id: "3", name: "Blocked", color: "red" as const }, { id: "4", name: "Done", color: "green" as const }] };
  assert.deepEqual(legacy.options.map((o) => groupOf(legacy, o)), ["todo", "in_progress", "in_progress", "complete"]);
});

test("unique IDs read the row number and format with the prefix", () => {
  const p = prop("unique_id", { config: { uniqueId: { prefix: "PAY" } } });
  const row: AnyRow = { id: "r", title: "", props: {}, meta: { number: 7 } };
  assert.equal(textOf(p, valueOf(row, p)), "PAY-7");
  assert.equal(textOf(prop("unique_id"), 7), "7");
});

test("duration shows hh:mm and reads it back from CSV", () => {
  const p = prop("duration");
  assert.equal(textOf(p, 450), "07:30");
  assert.equal(REGISTRY.duration.csvIn(p, "07:30"), 450);
});

test("numbers show in the column's format; CSV keeps the raw number", () => {
  const p = prop("number", { config: { number: { kind: "currency", currency: "INR", grouping: "indian" } } });
  assert.equal(textOf(p, 123456), "₹1,23,456");
  assert.equal(REGISTRY.number.csvOut(p, 123456), "123456");
  assert.equal(REGISTRY.number.csvIn(p, "₹1,23,456"), 123456);
});

test("dates: formats, time and ranges", () => {
  assert.deepEqual(parseDate("2026-12-01/2026-12-05"), { start: "2026-12-01", end: "2026-12-05", time: false });
  assert.equal(parseDate("2026-02-30"), null);
  assert.equal(formatDate("2026-12-14", { format: "full" }), "14 Dec 2026");
  assert.equal(formatDate("2026-12-14", { format: "dmy" }), "14/12/2026");
  assert.equal(formatDate("2026-12-14", { format: "ymd" }), "2026/12/14");
  assert.equal(formatDate("2026-12-14", { format: "month" }), "Dec 2026");
  assert.equal(formatDate("2026-12-14T21:05", { format: "dmy", time: "24h" }), "14/12/2026 21:05");
  assert.equal(formatDate("2026-12-14T21:05", { format: "dmy", time: "12h" }), "14/12/2026 9:05 PM");
  assert.equal(formatDate("2026-12-01/2026-12-05", { format: "dmy" }), "01/12/2026 → 05/12/2026");
});

test("R35-9: relative words follow the organisation's day on screen; what is sent or stored keeps a real date", () => {
  const now = new Date("2026-12-23T20:00:00Z"); // 01:30 on 24 Dec in India, still 23 Dec on a UTC server
  const rel = { format: "relative" as const };
  assert.equal(formatDate("2026-12-24", rel, now, "Asia/Kolkata"), "Today");
  assert.equal(formatDate("2026-12-25", rel, now, "Asia/Kolkata"), "Tomorrow");
  assert.equal(formatDate("2026-12-24", rel, now, "UTC"), "Tomorrow");
  assert.equal(formatDate("2026-12-24", rel, now), "24 Dec 2026");
  const p = prop("date", { config: { date: { format: "relative", time: "none", range: false } } });
  assert.equal(textOf(p, "2026-12-24", { now }), "24 Dec 2026");
  assert.equal(textOf(p, "2026-12-24", { now, relativeIn: "Asia/Kolkata" }), "Today");
});

test("auto types read row meta; formula reads computed", () => {
  const row: AnyRow = { id: "r", title: "T", props: {}, computed: { f: 12 }, meta: { createdAt: "2026-12-14T04:30:00.000Z", createdBy: "u1" } };
  assert.equal(valueOf(row, prop("created_time")), "2026-12-14T04:30:00.000Z");
  assert.equal(textOf(prop("created_time"), "2026-12-14T04:30:00.000Z"), "14 Dec 2026 10:00 AM"); // Asia/Kolkata
  assert.equal(textOf(prop("created_by"), "u1", { people: new Map([["u1", { name: "Asha" }]]) }), "Asha");
  const f = prop("formula", { id: "f", config: { formula: { text: "", ast: null, deps: [], type: "number", volatile: false, error: null, format: { kind: "percent" } } } });
  assert.equal(textOf(f, valueOf(row, f)), "1,200%");
});

test("remapIds replaces property ids anywhere in a config, but not formula text", () => {
  const cfg: PropConfig = { formula: { text: 'prop("old1")', ast: { kind: "prop", id: "old1", args: [{ id: "old2" }] }, deps: ["old1", "old2"], type: "number", volatile: false, error: null } };
  const out = remapIds(cfg, new Map([["old1", "new1"], ["old2", "new2"]]));
  assert.deepEqual(out.formula!.deps, ["new1", "new2"]);
  assert.deepEqual(out.formula!.ast, { kind: "prop", id: "new1", args: [{ id: "new2" }] });
  assert.equal(out.formula!.text, 'prop("old1")');
});

test("convert to new types", () => {
  assert.deepEqual(convert(prop("text"), "email", ["a@b.co", "nope"]).values, ["a@b.co", null]);
  assert.deepEqual(convert(prop("text"), "duration", ["07:30", "x"]).values, [450, null]);
  assert.deepEqual(convert(prop("duration"), "text", [450]).values, ["07:30"]);
  assert.deepEqual(convert(prop("number"), "created_time", [1]).values, [null]);
});

test("a rollup of a duration shows hh:mm for sums, not for counts", () => {
  const rollup = (fn: string, targetType?: string) => ({ ...prop("rollup"), config: { rollup: { relationPropId: "r", targetPropId: "t", fn, targetType } } }) as AnyProp;
  assert.equal(isDurationValued(rollup("sum", "duration")), true);
  assert.equal(isDurationValued(rollup("count_all", "duration")), false);
  assert.equal(isDurationValued(rollup("sum", "number")), false);
  assert.equal(isDurationValued(rollup("sum")), false);
  assert.equal(textOf(rollup("sum", "duration"), 450), "07:30");
  assert.equal(textOf(rollup("count_all", "duration"), 3), "3");
  assert.equal(textOf(rollup("show_original", "duration"), [90, 30]), "01:30, 00:30");
});

test("relation config keeps the name for a new two-way partner (trimmed) so the server can use it", () => {
  const c = parseConfig("relation", { relation: { databaseId: "11111111-1111-4111-8111-111111111111", pairedPropId: "auto", limit: null, pairedName: "  Tasks " } });
  assert.equal(c.relation?.pairedName, "Tasks");
});

test("Created by shows the form's name for rows a form made, the person otherwise", () => {
  const p = prop("created_by");
  const people = new Map([["u1", { name: "Aman" }]]);
  const row = (meta: AnyRow["meta"]): AnyRow => ({ id: "r", title: "", props: {}, meta });
  assert.equal(textOf(p, valueOf(row({ createdBy: "u1" }), p), { people }), "Aman");
  assert.equal(textOf(p, valueOf(row({ createdBy: "u1", createdVia: "Form: Bug report" }), p), { people }), "Form: Bug report");
});

test("rollup calculations suit the property (TB-6 item 2)", () => {
  const p = (type: PropType, config: PropConfig = {}): AnyProp => ({ id: "x", name: "X", type, options: [], config, description: null });
  const fns = (a: AnyProp) => rollupFnsFor(a).filter((f) => f !== "show_original" && f !== "show_unique");
  assert.ok(fns(p("number")).includes("sum") && fns(p("number")).includes("average") && !fns(p("number")).includes("date_range"));
  assert.ok(fns(p("date")).includes("min") && fns(p("date")).includes("max") && !fns(p("date")).includes("earliest") && !fns(p("date")).includes("sum"));
  assert.ok(fns(p("created_time")).includes("max") && fns(p("edited_time")).includes("min"));
  for (const t of ["text", "status", "select"] as const) assert.ok(fns(p(t)).every((f) => f.startsWith("count_") || f.startsWith("percent_") ), t);
  for (const t of ["text", "status", "person", "url"] as const) assert.ok(fns(p(t)).includes("count_all") && fns(p(t)).includes("count_values") && !fns(p(t)).includes("sum"), t);
  assert.ok(fns(p("rollup", { rollup: { relationPropId: "r", targetPropId: "t", fn: "sum" } })).includes("max"));
  assert.ok(fns(p("rollup", { rollup: { relationPropId: "r", targetPropId: "t", fn: "max" } })).includes("min"));
  assert.ok(!fns(p("status")).includes("percent_checked"));
});

test("parseConfig keeps the formula's display-only latex flag", () => {
  const f = { text: "1", ast: null, deps: [], type: "number", volatile: false, error: null, latex: true };
  assert.equal(parseConfig("formula", { formula: f }).formula?.latex, true);
});
