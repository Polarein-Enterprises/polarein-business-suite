import assert from "node:assert/strict";
import { test } from "node:test";
import { applyView, cleanValue, convertColumn, formatFilter, parseFilter, parseSort, PROP_TYPES, type Prop, type Row } from "./db-props";
import { BUILTIN_TEMPLATES, instantiate } from "./db-templates";

const prop = (id: string, type: Prop["type"], options: Prop["options"] = []): Prop => ({ id, name: id, type, options });
const opts: Prop["options"] = [
  { id: "a", name: "Low", color: "gray" },
  { id: "b", name: "High", color: "red" },
];

test("built-in templates are valid: one title column first, unique ids, options where needed", () => {
  const keys = new Set<string>();
  for (const t of BUILTIN_TEMPLATES) {
    assert.ok(!keys.has(t.key), `duplicate key ${t.key}`);
    keys.add(t.key);
    const { props } = t.definition;
    assert.equal(props[0].type, "title", t.key);
    assert.equal(props.filter((p) => p.type === "title").length, 1, t.key);
    assert.equal(new Set(props.map((p) => p.id)).size, props.length, t.key);
    for (const p of props) {
      assert.ok(PROP_TYPES.includes(p.type), `${t.key}.${p.id}`);
      const needs = p.type === "select" || p.type === "multi_select" || p.type === "status";
      assert.equal(Boolean(p.options?.length), needs, `${t.key}.${p.id} options`);
      if (p.options) assert.equal(new Set(p.options.map((o) => o.id)).size, p.options.length);
    }
    assert.ok((t.definition.rows ?? []).length <= 1);
  }
  assert.deepEqual(BUILTIN_TEMPLATES.find((t) => t.key === "tasks")!.definition.props.map((p) => p.type), ["title", "status", "person", "date", "select"]);
});

test("instantiate gives fresh column ids and remaps row values onto them", () => {
  let n = 0;
  const out = instantiate(
    {
      icon: "✅",
      props: [{ id: "t", name: "Name", type: "title" }, { id: "s", name: "Status", type: "select", options: opts }, { id: "d", name: "Due", type: "date" }],
      rows: [{ title: "One", props: { s: "b", d: "2026-12-20", gone: 1 } }],
    },
    () => `new${++n}`,
  );
  assert.deepEqual(out.props.map((p) => p.id), ["new1", "new2", "new3"]);
  assert.deepEqual(out.props[1].options, opts);
  assert.deepEqual(out.props[0].options, []);
  assert.deepEqual(out.rows, [{ title: "One", props: { new2: "b", new3: "2026-12-20" } }]);
});

test("convertColumn: text → number keeps numbers and drops the rest", () => {
  const r = convertColumn(prop("x", "text"), "number", ["12", " 3.5 ", "1,200", "abc", "", null]);
  assert.deepEqual(r.values, [12, 3.5, 1200, null, null, null]);
});

test("convertColumn: select ↔ multi-select keeps options", () => {
  const sel = prop("x", "select", opts);
  const r = convertColumn(sel, "multi_select", ["a", null]);
  assert.deepEqual(r.values, [["a"], null]);
  assert.deepEqual(r.options, opts);
  assert.deepEqual(convertColumn(prop("x", "multi_select", opts), "select", [["b", "a"], []]).values, ["b", null]);
  assert.deepEqual(convertColumn(sel, "status", ["b"]).values, ["b"]);
});

test("convertColumn: text → select makes one option per distinct name; select → text uses names", () => {
  const r = convertColumn(prop("x", "text"), "select", ["Red", "red", "Blue", ""]);
  assert.deepEqual(r.options.map((o) => o.name), ["Red", "Blue"]);
  assert.equal(r.values[0], r.values[1]);
  assert.equal(r.values[3], null);
  assert.deepEqual(convertColumn(prop("x", "multi_select", opts), "text", [["a", "b"]]).values, ["Low, High"]);
  assert.deepEqual(convertColumn(prop("x", "text"), "multi_select", ["a, b"]).values[0]!.constructor, Array);
});

test("convertColumn: dates, checkboxes and people", () => {
  assert.deepEqual(convertColumn(prop("x", "text"), "date", ["2026-12-01", "tomorrow"]).values, ["2026-12-01", null]);
  assert.deepEqual(convertColumn(prop("x", "text"), "checkbox", ["yes", "no"]).values, [true, null]);
  assert.deepEqual(convertColumn(prop("x", "number"), "checkbox", [2, 0]).values, [true, null]);
  assert.deepEqual(convertColumn(prop("x", "text"), "person", ["Aman"]).values, [null]);
});

test("cleanValue accepts each type's shape and rejects the rest", () => {
  assert.equal(cleanValue(prop("x", "number"), 4), 4);
  assert.throws(() => cleanValue(prop("x", "number"), "4"));
  assert.equal(cleanValue(prop("x", "select", opts), "a"), "a");
  assert.throws(() => cleanValue(prop("x", "select", opts), "zzz"));
  assert.deepEqual(cleanValue(prop("x", "multi_select", opts), ["a", "a"]), ["a"]);
  assert.equal(cleanValue(prop("x", "multi_select", opts), []), null);
  assert.equal(cleanValue(prop("x", "checkbox"), false), null);
  assert.throws(() => cleanValue(prop("x", "date"), "2026-13-45"));
  assert.equal(cleanValue(prop("x", "text"), ""), null);
});

const props = [prop("title", "title"), prop("n", "number"), prop("s", "select", opts), prop("c", "checkbox"), prop("m", "multi_select", opts)];
const rows: Row[] = [
  { id: "1", title: "Banana", props: { n: 3, s: "b", c: true, m: ["a"] } },
  { id: "2", title: "apple", props: { n: 10 } },
  { id: "3", title: "Cherry", props: { n: 1, s: "a", m: ["a", "b"] } },
  { id: "4", title: "", props: {} },
];
const ids = (r: Row[]) => r.map((x) => x.id);

test("applyView sorts by type with empties last", () => {
  assert.deepEqual(ids(applyView(rows, props, { sort: { propId: "n", dir: "asc" }, filters: [] })), ["3", "1", "2", "4"]);
  assert.deepEqual(ids(applyView(rows, props, { sort: { propId: "n", dir: "desc" }, filters: [] })), ["2", "1", "3", "4"]);
  assert.deepEqual(ids(applyView(rows, props, { sort: { propId: "title", dir: "asc" }, filters: [] })), ["2", "1", "3", "4"]);
  assert.deepEqual(ids(applyView(rows, props, { sort: { propId: "s", dir: "asc" }, filters: [] })), ["3", "1", "2", "4"]); // option order
});

test("applyView filters: equals, contains, empty, checked; unknown columns are ignored", () => {
  const f = (s: string) => ids(applyView(rows, props, { sort: null, filters: [parseFilter(s)!] }));
  assert.deepEqual(f("s:equals:a"), ["3"]);
  assert.deepEqual(f("m:equals:a"), ["1", "3"]);
  assert.deepEqual(f("title:contains:an"), ["1"]);
  assert.deepEqual(f("s:empty"), ["2", "4"]);
  assert.deepEqual(f("s:not_empty"), ["1", "3"]);
  assert.deepEqual(f("c:checked"), ["1"]);
  assert.deepEqual(f("c:unchecked"), ["2", "3", "4"]);
  assert.deepEqual(f("n:equals:10"), ["2"]);
  assert.deepEqual(f("gone:empty"), ["1", "2", "3", "4"]);
});

test("sort and filter round-trip through URL strings", () => {
  assert.deepEqual(parseSort("abc-1:desc"), { propId: "abc-1", dir: "desc" });
  assert.equal(parseSort("abc:sideways"), null);
  assert.deepEqual(parseFilter("p1:contains:a:b"), { propId: "p1", op: "contains", value: "a:b" });
  assert.equal(parseFilter("p1:explode"), null);
  assert.equal(formatFilter({ propId: "p", op: "empty", value: "x" }), "p:empty");
  assert.equal(formatFilter({ propId: "p", op: "equals", value: "x" }), "p:equals:x");
});
