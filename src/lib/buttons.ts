/*
 * 4B Button actions (block & property): shared zod schema and client/server helpers.
 */
import { z } from "zod";
import { filterRows } from "./components";
import { FILTER_OPS, type Prop, type Row } from "./db-props";

export const uuidSchema = z.uuid();
const tableId = z.uuid({ message: "Choose a table." });

/** "Edit rows" without row ids picks rows by these (all must match); they are required so one click can't edit a whole table. */
export const buttonFilterSchema = z.object({ propId: z.string().min(1).max(64), op: z.enum(FILTER_OPS), value: z.string().max(500).default("") });
/** Most rows one click may edit; more is refused, never cut short (src/server/button-actions.ts). */
export const EDIT_ROWS_CAP = 100;

export const buttonInsertBlockSchema = z.object({
  type: z.enum(["paragraph", "bulletListItem", "checkListItem", "heading"]),
  text: z.string().max(2000),
});

export const buttonActionSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("add_row"),
    databaseId: tableId,
    title: z.string().max(500).optional().default(""),
    values: z.record(z.string().max(64), z.unknown()).optional().default({}),
  }),
  z.object({
    type: z.literal("edit_rows"),
    databaseId: tableId.optional(),
    rowIds: z.array(uuidSchema).max(EDIT_ROWS_CAP).optional(),
    onlyCurrentRow: z.boolean().optional(),
    filters: z.array(buttonFilterSchema).max(10).optional(),
    title: z.string().max(500).optional(),
    values: z.record(z.string().max(64), z.unknown()).optional().default({}),
  }),
  z.object({
    type: z.literal("open_url"),
    url: z
      .string()
      .trim()
      .min(1, "Enter a URL or /path.")
      .max(1000)
      .refine(isButtonUrl, "Use https://, http://, or a workspace /path."),
  }),
  z.object({
    type: z.literal("insert_blocks"),
    blocks: z.array(buttonInsertBlockSchema).min(1).max(20),
  }),
  z.object({
    type: z.literal("confirm"),
    message: z.string().trim().min(1, "Confirmation message is required.").max(400),
    okLabel: z.string().trim().max(60).optional(),
  }),
]);

export type ButtonAction = z.infer<typeof buttonActionSchema>;
export const buttonActionsListSchema = z.array(buttonActionSchema).max(20);

export type ButtonBlockConfig = {
  label: string;
  actions: ButtonAction[];
};

/** http(s) with a host, or a workspace path: "/" then neither "/" nor a backslash (browsers read both as another host). */
export function isButtonUrl(u: string): boolean {
  return /^https?:\/\/[^\s/\\]/i.test(u) || /^\/[^/\\]/.test(u);
}

/** Each stored step that still validates; one bad step (a co-editor's, an old version's) never costs the others. */
export function parseButtonActions(raw: unknown): ButtonAction[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 20).flatMap((a) => {
    const r = buttonActionSchema.safeParse(a);
    return r.success ? [r.data] : [];
  });
}

export function parseButtonBlockConfig(raw: string | undefined | null): ButtonBlockConfig {
  if (!raw) return { label: "Click me", actions: [] };
  try {
    const parsed = JSON.parse(raw) as { label?: unknown; actions?: unknown };
    const label = typeof parsed.label === "string" && parsed.label.trim() ? parsed.label.slice(0, 100) : "Click me";
    return { label, actions: parseButtonActions(parsed.actions) };
  } catch {
    return { label: "Click me", actions: [] };
  }
}

/** Throws on an invalid list: callers validate first (buttonStepErrors), and nothing is ever saved as an empty list in its place. */
export function stringifyButtonBlockConfig(cfg: ButtonBlockConfig): string {
  return JSON.stringify({ label: (cfg.label || "Click me").slice(0, 100), actions: buttonActionsListSchema.parse(cfg.actions) });
}

/**
 * What's wrong with each step of a draft, by index, for inline messages. `rowContext`: the button sits on a table
 * row (a button column), so "Edits the clicked row" is possible; on a page there is no row.
 */
export function buttonStepErrors(actions: unknown[], rowContext = false): Record<number, string> {
  const out: Record<number, string> = {};
  actions.forEach((a, i) => {
    const r = buttonActionSchema.safeParse(a);
    if (!r.success) out[i] = r.error.issues[0]?.message ?? "Check this step.";
    else if (r.data.type === "edit_rows" && !r.data.rowIds?.length) {
      if (r.data.onlyCurrentRow) {
        if (!rowContext) out[i] = "There's no row here. Choose a table and filter instead.";
      } else if (!r.data.databaseId) out[i] = "Choose a table.";
      else if (!r.data.filters?.length) out[i] = "Add a filter, so only the matching rows change.";
    }
  });
  if (actions.length > 20) out[20] = "A button can have at most 20 steps.";
  return out;
}

/**
 * Which rows an "Edit rows" step may change (H5), or why it may not. The clicked row only when there is one;
 * explicit ids; otherwise only the rows matching an explicit filter on columns that still exist, and never more
 * than EDIT_ROWS_CAP (refused, not truncated). `loadRows` runs only for the filter case.
 */
export async function editRowsTargets(
  step: Extract<ButtonAction, { type: "edit_rows" }>,
  ctx: { rowId?: string; databaseId?: string; meId: string; today: string; loadRows: (databaseId: string) => Promise<{ props: Prop[]; rows: Row[] }> },
): Promise<{ ok: true; databaseId?: string; rowIds: string[] } | { ok: false; error: string }> {
  if (step.onlyCurrentRow) return ctx.rowId ? { ok: true, rowIds: [ctx.rowId] } : { ok: false, error: "This button edits the clicked row, but it isn't on a row." };
  if (step.rowIds?.length) return { ok: true, databaseId: step.databaseId, rowIds: step.rowIds };
  const databaseId = step.databaseId ?? ctx.databaseId;
  if (!databaseId) return { ok: false, error: "Choose a table for “Edit rows”." };
  if (!step.filters?.length) return { ok: false, error: "“Edit rows” needs a filter, so it can't change every row by accident." };
  const { props, rows } = await ctx.loadRows(databaseId);
  // applyView skips filters on unknown columns, which would match every row: refuse instead.
  if (step.filters.some((f) => !props.some((p) => p.id === f.propId))) return { ok: false, error: "A filter of “Edit rows” uses a column that no longer exists." };
  const hit = filterRows(rows, props, { filters: step.filters, sort: null }, ctx.meId, ctx.today);
  if (hit.length > EDIT_ROWS_CAP) return { ok: false, error: `This would edit ${hit.length} rows; a button edits at most ${EDIT_ROWS_CAP}. Narrow the filter.` };
  return { ok: true, databaseId, rowIds: hit.map((r) => r.id) };
}

/** Month string helpers for resolving "@month" presets in buttons. */
export function monthCandidates(todayISO: string): { firstOfMonth: string; shortLabel: string; longLabel: string; ym: string } {
  const ym = todayISO.slice(0, 7);
  const firstOfMonth = `${ym}-01`;
  const d = new Date(`${firstOfMonth}T00:00:00Z`);
  const shortLabel = d.toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
  const longLabel = d.toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
  return { firstOfMonth, shortLabel, longLabel, ym };
}
