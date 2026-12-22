/* 7.8 GP-14: the drawn names of fixed lists read as their src/lib English. */
import { AUDIT_LABELS } from "../lib/audit-labels";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { TYPE_LABEL } from "@/lib/db-props";
import { PREVIEW_LABEL } from "@/lib/drive";
import { KIND_LABEL } from "@/lib/object-links";
import { DATE_OFFSETS } from "@/lib/reminders";
import { REPEAT_LABEL } from "@/lib/calendar/repeat";
import { SUBTABLE_TEMPLATES } from "@/lib/subtable";
import { CATALOGUE, CATEGORIES } from "@/lib/components";
import { OPS } from "@/lib/calc/graph";
import { COVER_GALLERY } from "@/lib/page-options";
import { BUILTIN_PAGE_TEMPLATES } from "@/lib/page-templates";
import { BUILTIN_TEMPLATES } from "@/lib/db-templates";

const load = (area: string) => JSON.parse(readFileSync(`messages/en/${area}.json`, "utf8"));

test("labels match the lists they draw", () => {
  const labels = load("labels");
  assert.deepEqual(load("database").propType, TYPE_LABEL);
  assert.deepEqual(labels.objectKind, KIND_LABEL);
  assert.deepEqual(labels.repeat, REPEAT_LABEL);
  assert.deepEqual(labels.drivePreview, PREVIEW_LABEL);
  assert.deepEqual(labels.reminder, Object.fromEntries(DATE_OFFSETS.map((o) => [`${o.timed ? "at" : "day"}${o.min}`, o.label])));
  for (const [id, x] of Object.entries(SUBTABLE_TEMPLATES)) assert.deepEqual(labels.subtable[id], { label: x.label, hint: x.hint });
});

test("component, cover, graph and template names match theirs", () => {
  const labels = load("labels");
  for (const c of CATALOGUE) assert.deepEqual(labels.component[c.key], { name: c.name, description: c.description, ...(c.needs ? { needs: c.needs } : {}) });
  assert.deepEqual(Object.keys(labels.componentCategory), [...CATEGORIES]);
  assert.deepEqual(labels.graphOp, Object.fromEntries(OPS));
  assert.deepEqual(labels.cover, Object.fromEntries(COVER_GALLERY.map((c) => [c.id, c.label])));
  assert.deepEqual(labels.pageTemplate, Object.fromEntries(BUILTIN_PAGE_TEMPLATES.map((x) => [x.key, x.name])));
  assert.deepEqual(labels.tableTemplate, Object.fromEntries(BUILTIN_TEMPLATES.map((x) => [x.key, x.name])));
});

test("admin-log action names match theirs", () => {
  assert.deepEqual(load("labels").auditAction, Object.fromEntries(Object.entries(AUDIT_LABELS).map(([k, v]) => [k.replace(/\./g, "_"), v])));
});
