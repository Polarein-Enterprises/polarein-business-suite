/*
 * 7.2.11 Forms (TB-11): pure validation, rate-limit, honeypot and payload cleaning for public & internal forms.
 */
import { z } from "zod";
import { cleanValue } from "./db-props";
import type { Prop } from "./props/types";

export type FormFieldConfig = {
  propId: string;
  label?: string;
  help?: string;
  required?: boolean;
  hidden?: boolean;
  defaultValue?: unknown;
};

export const formFieldSchema = z.object({
  propId: z.string().min(1).max(64),
  label: z.string().trim().max(120).optional(),
  help: z.string().trim().max(300).optional(),
  required: z.boolean().optional(),
  hidden: z.boolean().optional(),
  defaultValue: z.unknown().optional(),
});

export const formUpdateSchema = z.object({
  title: z.string().trim().min(1, "Give the form a title.").max(120),
  description: z.string().trim().max(500).nullable().optional(),
  thankYou: z.string().trim().min(1, "Give a thank-you message.").max(400),
  fields: z.array(formFieldSchema).max(50),
  enabled: z.boolean().optional(),
  notifyOwners: z.boolean().optional(),
});

const buckets = new Map<string, number[]>();

/** Fixed-window sliding limiter: max `limit` submissions per `windowMs` per key. */
export function checkFormRateLimit(key: string, now = Date.now(), limit = 10, windowMs = 60_000): boolean {
  const cutoff = now - windowMs;
  const list = (buckets.get(key) ?? []).filter((t) => t > cutoff);
  if (list.length >= limit) {
    buckets.set(key, list);
    return false;
  }
  list.push(now);
  buckets.set(key, list);
  return true;
}

export function clearFormRateLimitsForTest() {
  buckets.clear();
}

export function isHoneypotTripped(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

const UNSUPPORTED_FORM_TYPES = new Set(["formula", "rollup", "relation", "button", "created_time", "created_by", "edited_time", "edited_by", "unique_id"]);

export function isFormEligibleProp(prop: Pick<Prop, "type">): boolean {
  return !UNSUPPORTED_FORM_TYPES.has(prop.type);
}

/** Validates and cleans a public form submission into `{ title, cells }` ready for DB insert. */
export function buildFormRowPayload(input: {
  fields: FormFieldConfig[];
  props: Prop[];
  submitted: Record<string, unknown>;
  uploadedFiles: Record<string, { name: string; url: string }[]>;
  todayISO: string;
}): { ok: true; title: string; cells: Record<string, unknown> } | { ok: false; error: string } {
  const propMap = new Map(input.props.map((p) => [p.id, p]));
  const titleProp = input.props.find((p) => p.type === "title");
  let rowTitle = "";
  const cells: Record<string, unknown> = {};

  for (const f of input.fields) {
    const p = propMap.get(f.propId);
    if (!p || !isFormEligibleProp(p)) continue;

    let rawVal: unknown = f.hidden ? f.defaultValue : input.submitted[f.propId];
    if (p.type === "files" && !f.hidden) {
      rawVal = input.uploadedFiles[f.propId] ?? [];
    }
    if (rawVal === "@today" && p.type === "date") {
      rawVal = input.todayISO;
    }

    const empty =
      rawVal === undefined ||
      rawVal === null ||
      rawVal === "" ||
      (Array.isArray(rawVal) && rawVal.length === 0) ||
      (p.type === "checkbox" && rawVal !== true && f.required);

    if (f.required && !f.hidden && empty) {
      return { ok: false, error: `${f.label || p.name} is required.` };
    }

    if (p.type === "title") {
      rowTitle = typeof rawVal === "string" ? rawVal.trim().slice(0, 2000) : "";
      continue;
    }

    if (rawVal === undefined || rawVal === null || rawVal === "") continue;
    try {
      const cleaned = cleanValue(p as never, rawVal);
      if (cleaned !== null) cells[p.id] = cleaned;
    } catch (e) {
      return { ok: false, error: `${f.label || p.name}: ${(e as Error).message}` };
    }
  }

  if (!rowTitle && titleProp) {
    const titleField = input.fields.find((f) => f.propId === titleProp.id);
    if (titleField?.required) return { ok: false, error: `${titleField.label || titleProp.name} is required.` };
  }

  return { ok: true, title: rowTitle, cells };
}
