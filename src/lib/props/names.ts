import type { PropType } from "./types";

/** "Checkbox", then "Checkbox 2", "Checkbox 3"… the first name not already used (case-insensitive). */
export function uniquePropName(base: string, taken: Iterable<string>): string {
  const used = new Set([...taken].map((n) => n.trim().toLowerCase()));
  if (!used.has(base.trim().toLowerCase())) return base;
  for (let i = 2; ; i++) if (!used.has(`${base} ${i}`.toLowerCase())) return `${base} ${i}`;
}

/** Quick name chips in the rename popover. */
export const NAME_SUGGESTIONS: Partial<Record<PropType, string[]>> = {
  checkbox: ["Done", "Reviewed", "Client seen", "Approved"],
  date: ["Due", "Start", "End"],
  person: ["Owner", "Assignee", "Reviewer"],
  select: ["Category", "Priority"],
  status: ["Status", "Stage"],
  number: ["Amount", "Quantity"],
  url: ["Link", "Website"],
};
