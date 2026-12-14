/*
 * 4B Button actions (block & property): shared zod schema and client/server helpers.
 */
import { z } from "zod";

export const uuidSchema = z.uuid();

export const buttonInsertBlockSchema = z.object({
  type: z.enum(["paragraph", "bulletListItem", "checkListItem", "heading"]),
  text: z.string().max(2000),
});

export const buttonActionSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("add_row"),
    databaseId: uuidSchema,
    title: z.string().max(500).optional().default(""),
    values: z.record(z.string().max(64), z.unknown()).optional().default({}),
  }),
  z.object({
    type: z.literal("edit_rows"),
    databaseId: uuidSchema.optional(),
    rowIds: z.array(uuidSchema).max(100).optional(),
    onlyCurrentRow: z.boolean().optional(),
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
      .refine((u) => /^https?:\/\//i.test(u) || u.startsWith("/"), "Use https://, http://, or a workspace /path."),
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

export function parseButtonBlockConfig(raw: string | undefined | null): ButtonBlockConfig {
  if (!raw) return { label: "Click me", actions: [] };
  try {
    const parsed = JSON.parse(raw) as { label?: unknown; actions?: unknown };
    const label = typeof parsed.label === "string" && parsed.label.trim() ? parsed.label.slice(0, 100) : "Click me";
    const res = buttonActionsListSchema.safeParse(parsed.actions ?? []);
    return { label, actions: res.success ? res.data : [] };
  } catch {
    return { label: "Click me", actions: [] };
  }
}

export function stringifyButtonBlockConfig(cfg: ButtonBlockConfig): string {
  const safe = {
    label: (cfg.label || "Click me").slice(0, 100),
    actions: buttonActionsListSchema.safeParse(cfg.actions).success ? cfg.actions : [],
  };
  return JSON.stringify(safe);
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
