/* What a Reckon block stores beside its table's id: the person's corrections, never a number from the report. */
import { z } from "zod";
import { FIELDS, type MappingOverrides } from "./contract";

const id = z.string().min(1).max(100);
export const overridesSchema = z.object({
  columns: z.partialRecord(z.enum(FIELDS), id.nullable()).default({}),
  statuses: z.record(id, z.enum(["todo", "in_progress", "blocked", "in_review", "done", "cancelled"])).refine((r) => Object.keys(r).length <= 500).default({}),
});

/** Anything unreadable (an older or a damaged block) counts as "nothing corrected". */
export function parseOverrides(raw: string): MappingOverrides {
  try {
    return overridesSchema.parse(JSON.parse(raw));
  } catch {
    return {};
  }
}
