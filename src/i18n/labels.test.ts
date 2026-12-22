/* 7.8 GP-14: the drawn names of fixed lists read as their src/lib English. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { TYPE_LABEL } from "@/lib/db-props";
import { PREVIEW_LABEL } from "@/lib/drive";
import { KIND_LABEL } from "@/lib/object-links";
import { DATE_OFFSETS } from "@/lib/reminders";
import { REPEAT_LABEL } from "@/lib/calendar/repeat";
import { SUBTABLE_TEMPLATES } from "@/lib/subtable";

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
