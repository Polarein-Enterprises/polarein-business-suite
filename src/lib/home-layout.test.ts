import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_LAYOUT, newWidget, readLayout, resolveLayout } from "./home-layout";

test("default layout: the work hub visible, the rest hidden, ids unique", () => {
  const ids = DEFAULT_LAYOUT.widgets.map((w) => w.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(DEFAULT_LAYOUT.widgets.filter((w) => !w.hidden).map((w) => w.type), ["greeting", "tasks", "meetings", "teamspaces", "inbox", "visited", "favorites", "capture", "recent", "activity"]);
  assert.deepEqual(readLayout(DEFAULT_LAYOUT), DEFAULT_LAYOUT, "the default survives its own read");
});

test("lenient read drops unknown widgets, bad ids, repeats and page-only components", () => {
  const l = readLayout({
    widgets: [
      { id: "a", type: "teamspaces", size: 8 },
      { id: "b", type: "weather", size: 4 },
      { id: "bad id!", type: "recent" },
      { id: "a", type: "recent" },
      { id: "c", type: "component", settings: { kind: "toc" } },
      { id: "d", type: "component", settings: { kind: "nope" } },
      { id: "e", type: "component", size: 4, settings: { kind: "chart", config: '{"chart":"donut"}' } },
      "junk",
    ],
  });
  assert.deepEqual(l?.widgets.map((w) => w.id), ["a", "e"]);
  assert.equal(l?.widgets[1].type === "component" && l.widgets[1].settings.config, '{"chart":"donut"}');
});

test("bad settings and sizes fall back to defaults, good ones are kept", () => {
  const l = readLayout({
    widgets: [
      { id: "t", type: "teamspaces", size: 7, hidden: "yes", settings: { view: "cards", sort: "random", meta: ["status", "pages"], status: ["done"], extra: 1 } },
      { id: "r", type: "recent", size: 4, hidden: true, settings: { count: 99, kind: "tables", groupByDay: true } },
    ],
  })!;
  const [t, r] = l.widgets;
  assert.equal(t.size, 12);
  assert.equal(t.hidden, false);
  assert.deepEqual(t.settings, { view: "cards", meta: ["status", "pages"], sort: "manual", status: ["done"], mine: true, archived: false });
  assert.equal(r.hidden, true);
  assert.deepEqual(r.settings, { count: 8, kind: "tables", teamspace: null, groupByDay: true });
});

test("nothing usable reads as null; resolve falls back person → workspace → default", () => {
  for (const raw of [null, undefined, "x", 3, {}, { widgets: "no" }]) assert.equal(readLayout(raw), null);
  const mine = { widgets: [newWidget("recent", "r1")] };
  const ws = { widgets: [newWidget("members", "m1")] };
  assert.equal(resolveLayout(mine, ws).from, "person");
  assert.equal(resolveLayout(undefined, ws).from, "workspace");
  assert.equal(resolveLayout(undefined, ws).layout.widgets[0].type, "members");
  assert.deepEqual(resolveLayout({ junk: 1 }, null), { layout: DEFAULT_LAYOUT, from: "default" });
  // An empty list is a real choice (everything removed), not "no layout".
  assert.deepEqual(resolveLayout({ widgets: [] }, ws), { layout: { widgets: [] }, from: "person" });
});

test("new widgets get sensible widths", () => {
  assert.equal(newWidget("component", "x", "kpi").size, 4);
  assert.equal(newWidget("component", "y", "chart").size, 8);
  assert.equal(newWidget("greeting", "z").size, 12);
});

test("old layouts migrate: widths kept, S/M/L names read, My tasks component becomes the widget, unknown types dropped", () => {
  const l = readLayout({
    widgets: [
      { id: "a", type: "teamspaces", size: 8 },
      { id: "b", type: "recent", size: "M" },
      { id: "c", type: "members", size: "L" },
      { id: "d", type: "component", size: 4, settings: { kind: "mytasks", config: "{}" } },
      { id: "e", type: "calendar2" },
    ],
  })!;
  assert.deepEqual(l.widgets.map((w) => [w.id, w.type, w.size]), [["a", "teamspaces", 8], ["b", "recent", 6], ["c", "members", 8], ["d", "tasks", 4]]);
  assert.deepEqual(l.widgets[3].settings, { count: 8, undated: true });
});
