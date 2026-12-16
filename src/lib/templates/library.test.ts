import assert from "node:assert/strict";
import { test } from "node:test";
import { BUILTIN_TEMPLATES, CATEGORIES, instantiate } from "../db-templates";
import { PROP_TYPES } from "../db-props";
import { parseConfig } from "../props/registry";
import { defaultSpec, readViewSpec, validateViewSpec } from "../views/spec";

test("the template registry: every template is a valid schema with valid views", () => {
  assert.ok(BUILTIN_TEMPLATES.length >= 30);
  const keys = new Set<string>();
  for (const t of BUILTIN_TEMPLATES) {
    assert.ok(!keys.has(t.key), `duplicate key ${t.key}`);
    keys.add(t.key);
    if (t.category) assert.ok((CATEGORIES as readonly string[]).includes(t.category), `${t.key} category`);
    else assert.ok(t.key === "blank" || t.key === "salary", `${t.key} needs a category`);
    assert.ok(t.name && t.description, t.key);
    const { props } = t.definition;
    assert.equal(props[0].type, "title", t.key);
    assert.equal(props.filter((p) => p.type === "title").length, 1, t.key);
    assert.equal(new Set(props.map((p) => p.id)).size, props.length, `${t.key} ids`);
    assert.equal(new Set(props.map((p) => p.name)).size, props.length, `${t.key} names`);
    for (const p of props) {
      assert.ok(PROP_TYPES.includes(p.type), `${t.key}.${p.id} type ${p.type}`);
      const needs = p.type === "select" || p.type === "multi_select" || p.type === "status";
      assert.equal(Boolean(p.options?.length), needs, `${t.key}.${p.id} options`);
      assert.equal(new Set((p.options ?? []).map((o) => o.id)).size, (p.options ?? []).length, `${t.key}.${p.id} option ids`);
      assert.equal(new Set((p.options ?? []).map((o) => o.name)).size, (p.options ?? []).length, `${t.key}.${p.id} option names`);
      if (p.type !== "formula") assert.doesNotThrow(() => parseConfig(p.type, p.config), `${t.key}.${p.id} config`);
    }
    assert.ok(!props.some((p) => /salary|wage|payroll/i.test(p.name)) || t.key === "salary", `${t.key}: no pay columns`);
    // Views: shape and every property id they name must exist, after the ids are remapped like a real table's.
    const made = instantiate(t.definition);
    for (const v of made.views) {
      const spec = { ...defaultSpec(v.spec.type), ...v.spec };
      assert.doesNotThrow(() => validateViewSpec(spec, made.props), `${t.key} view ${v.name}`);
      const read = readViewSpec(spec, made.props);
      assert.equal(read.group?.propId, spec.group?.propId, `${t.key} ${v.name} group kept`);
      if (spec.type === "calendar") assert.ok(read.calendar, `${t.key} calendar kept`);
      if (spec.type === "timeline") assert.ok(read.timeline, `${t.key} timeline kept`);
      const prop = (id?: string | null) => made.props.find((p) => p.id === id);
      if (spec.calendar) assert.equal(prop(spec.calendar.datePropId)?.type, "date");
      if (spec.timeline) assert.equal(prop(spec.timeline.startPropId)?.type, "date");
      if (spec.group && !spec.group.bucket) assert.ok(["select", "status", "person"].includes(prop(spec.group.propId)?.type ?? ""), `${t.key} ${v.name} groups by a select`);
    }
  }
});

test("the picker's two featured options exist and every category has templates", () => {
  assert.ok(BUILTIN_TEMPLATES.some((t) => t.key === "blank") && BUILTIN_TEMPLATES.some((t) => t.key === "tasks"));
  for (const c of CATEGORIES) assert.ok(BUILTIN_TEMPLATES.filter((t) => t.category === c).length >= 2, c);
  for (const k of ["roadmap", "sprint", "okrs", "leads", "invoices", "expenses", "hiring", "employees", "leave", "assets", "vendors", "tickets", "features", "releases", "reading", "habits", "travel", "weekly", "standup", "retros", "decisions", "risks", "kb", "feedback", "campaigns"]) assert.ok(BUILTIN_TEMPLATES.some((t) => t.key === k), k);
});
