import assert from "node:assert/strict";
import { test } from "node:test";
import type { AnyProp, AnyRow } from "./props/registry";
import type { PropType } from "./props/types";
import { convertPreview, deriveTitle, formatTemplate, idsToNames, namesToIds, parseTemplate, planSwap, primaryOf, renderTemplate, swapColumns, swapRow, titleEditable } from "./title";

const prop = (id: string, type: PropType, extra: Partial<AnyProp> = {}): AnyProp & { config: NonNullable<AnyProp["config"]> } => ({ id, name: id, type, options: [], config: {}, ...extra });
const row = (title: string, props: Record<string, unknown> = {}, meta: AnyRow["meta"] = {}, computed: Record<string, unknown> = {}): AnyRow => ({ id: "r", title, props, meta, computed });
const people = new Map([["u1", { name: "Asha Rao" }], ["u2", { name: "Dev" }]]);

test("parseTemplate: refs, text, escaped braces", () => {
  assert.deepEqual(parseTemplate("{a} – {b}"), [{ ref: "a" }, { text: " – " }, { ref: "b" }]);
  assert.deepEqual(parseTemplate("\\{a\\} \\\\ {b}"), [{ text: "{a} \\ " }, { ref: "b" }]);
  assert.deepEqual(parseTemplate("open { brace"), [{ text: "open { brace" }]);
  assert.deepEqual(parseTemplate("{}"), [{ ref: "" }]);
});
test("formatTemplate round-trips escapes", () => {
  for (const t of ["{a} – {b}", "\\{a\\} x {b}", "a\\\\b"]) assert.equal(formatTemplate(parseTemplate(t)), t);
});
test("renderTemplate: missing values are empty, all empty is null", () => {
  const vals: Record<string, string> = { a: "Acme", b: "" };
  assert.equal(renderTemplate("{a} – {b}", (id) => vals[id] ?? ""), "Acme –");
  assert.equal(renderTemplate("{b}{zzz}", (id) => vals[id] ?? ""), null);
  assert.equal(renderTemplate("literal only", () => ""), null);
  assert.equal(renderTemplate("\\{a\\} = {a}", (id) => vals[id] ?? ""), "{a} = Acme");
});
test("names and ids convert, unknown names stay text, deleted columns show ?", () => {
  const props = [prop("id1", "text", { name: "Client" }), prop("id2", "number", { name: "Invoice no." })];
  assert.equal(namesToIds("{client} - {Invoice no.} {nope}", props), "{id1} - {id2} \\{nope\\}");
  assert.equal(idsToNames("{id1}/{id2}/{gone}", props), "{Client}/{Invoice no.}/{?}");
});

test("deriveTitle: plain title column is not derived", () => {
  assert.equal(deriveTitle(row("Hello"), [prop("t", "title"), prop("n", "number")]), null);
  assert.equal(titleEditable([prop("t", "title")]), true);
});
test("deriveTitle per source type", () => {
  const cfg = { title: {} };
  const t = (type: PropType, extra: Partial<AnyProp>, r: AnyRow, c = cfg) => deriveTitle(r, [prop("old", "text"), prop("x", type, { ...extra, config: { ...c, ...(extra.config ?? {}) } })], { people });
  assert.equal(t("number", {}, row("", { x: 42 })), "42");
  assert.equal(t("number", { config: { number: { kind: "currency", currency: "INR", decimals: 0 } } }, row("", { x: 1500 })), "₹1,500");
  assert.equal(t("date", {}, row("", { x: "2026-12-05" })), "5 Dec 2026");
  assert.equal(t("select", { options: [{ id: "o", name: "High", color: "red" }] }, row("", { x: "o" })), "High");
  assert.equal(t("email", {}, row("", { x: "a@b.co" })), "a@b.co");
  assert.equal(t("url", {}, row("", { x: "example.com" })), "example.com");
  assert.equal(t("phone", {}, row("", { x: "+91 98450 12345" })), "+91 98450 12345");
  assert.equal(t("unique_id", { config: { title: {}, uniqueId: { prefix: "INV" } } }, row("", {}, { number: 7 })), "INV-7");
  assert.equal(t("created_time", {}, row("", {}, { createdAt: "2026-12-05T10:00:00.000Z" }))!.includes("2026"), true);
  assert.equal(t("formula", {}, row("", {}, {}, { x: "computed text" })), "computed text");
  assert.equal(t("person", {}, row("", { x: ["u1", "u2"] })), "Asha Rao, Dev");
  assert.equal(t("person", { config: { title: { person: "initials" } } }, row("", { x: ["u1", "u2"] })), "AR, D");
});
test("deriveTitle: empty falls back, prefix/suffix, date format, raw", () => {
  const props = [prop("old", "text"), prop("d", "date", { config: { title: { date: "ymd", prefix: "Due ", suffix: "!", fallback: "No date" } } })];
  assert.equal(deriveTitle(row("", { d: "2026-12-05" }), props), "Due 2026/12/05!");
  assert.equal(deriveTitle(row(""), props), "No date");
  assert.equal(deriveTitle(row("", { d: "2026-12-05" }), props, undefined, { raw: true }), "2026-12-05");
  assert.equal(deriveTitle(row(""), [prop("t", "title", { config: { title: { template: "{a}" } } }), prop("a", "text")]), "Untitled");
});
test("deriveTitle: template with several columns", () => {
  const props = [prop("t", "title", { config: { title: { template: "INV-{n} {d}", suffix: " ✓" } } }), prop("n", "number"), prop("d", "date")];
  assert.equal(deriveTitle(row("", { n: 3, d: "2026-12-05" }), props), "INV-3 5 Dec 2026 ✓");
  assert.equal(deriveTitle(row("", { n: 3 }), props), "INV-3 ✓");
  assert.equal(titleEditable(props), false);
});

test("planSwap validates the target", () => {
  const props = [prop("t", "title"), prop("a", "text"), prop("f", "files"), prop("n", "number")];
  assert.ok("error" in planSwap(props, "t"));
  assert.ok("error" in planSwap(props, "f"));
  assert.ok("error" in planSwap(props, "nope"));
  assert.deepEqual(planSwap(props, "a"), { oldId: "t", oldIsTitleType: true, newId: "a", newIsText: true });
  assert.deepEqual(planSwap(props, "n"), { oldId: "t", oldIsTitleType: true, newId: "n", newIsText: false });
});
test("swapRow with a Text target exchanges name and value", () => {
  const plan = planSwap([prop("t", "title"), prop("a", "text")], "a") as Exclude<ReturnType<typeof planSwap>, { error: string }>;
  assert.deepEqual(swapRow(plan, { title: "Old", props: { a: "New", z: 1 } }), { title: "New", props: { t: "Old", z: 1 } });
  assert.deepEqual(swapRow(plan, { title: "", props: {} }), { title: "", props: {} });
});
test("swapRow with a Number target keeps the old name as a Text value", () => {
  const plan = planSwap([prop("t", "title"), prop("n", "number")], "n") as Exclude<ReturnType<typeof planSwap>, { error: string }>;
  assert.deepEqual(swapRow(plan, { title: "Old", props: { n: 5 } }), { title: "", props: { t: "Old", n: 5 } });
});
test("swapRow when the old primary is already a non-title column leaves its value alone", () => {
  const props = [prop("t", "text"), prop("n", "number", { config: { title: {} } }), prop("a", "text")];
  assert.equal(primaryOf(props)?.id, "n");
  const plan = planSwap(props, "a") as Exclude<ReturnType<typeof planSwap>, { error: string }>;
  assert.equal(plan.oldIsTitleType, false);
  assert.deepEqual(swapRow(plan, { title: "5", props: { n: 5, a: "Hi" } }), { title: "Hi", props: { n: 5 } });
});
test("swapColumns: old title becomes text, Text target becomes title, settings move", () => {
  const settings = { template: "{x}" };
  const p1 = planSwap([prop("t", "title", { config: { title: settings } }), prop("a", "text")], "a") as never;
  assert.deepEqual(swapColumns(p1, { type: "title", config: { title: settings } }, { type: "text", config: {} }), { old: { type: "text", config: {} }, target: { type: "title", config: { title: settings } } });
  const p2 = planSwap([prop("t", "title"), prop("n", "number")], "n") as never;
  assert.deepEqual(swapColumns(p2, { type: "title", config: {} }, { type: "number", config: { number: { kind: "commas" } } }), { old: { type: "text", config: {} }, target: { type: "number", config: { number: { kind: "commas" }, title: {} } } });
  const p3 = planSwap([prop("n", "number", { config: { title: {} } }), prop("t", "text")], "t") as never;
  assert.deepEqual(swapColumns(p3, { type: "number", config: { title: {} } }, { type: "text", config: {} }).old, { type: "number", config: {} });
});

test("convertPreview counts lost values", () => {
  const r = convertPreview(prop("t", "title"), "number", [{ title: "12", value: null }, { title: "abc", value: null }, { title: "", value: null }]);
  assert.equal(r.total, 2);
  assert.equal(r.lost, 1);
  assert.deepEqual(r.samples[0], { before: "12", after: "12" });
  assert.equal(convertPreview(prop("t", "title"), "created_time", [{ title: "x", value: null }]).auto, true);
  assert.equal(convertPreview(prop("n", "number"), "text", [{ title: "", value: 5 }]).lost, 0);
});
