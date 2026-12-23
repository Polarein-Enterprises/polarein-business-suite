/* 7.9: one line about a step, from its config. Pure; words are messages/en/workflows.json. */
import { conditionWords } from "@/lib/automations/condition-words";
import type { FilterGroup } from "@/lib/views/spec";
import type { Options } from "./options";
import type { Step } from "./graph";

export type Words = (key: string, values?: Record<string, string | number>) => string;

export function summaryOf(t: Words, step: Step, options: Options, rules: Words): string {
  const c = step.config as Record<string, unknown>;
  const table = (id: unknown) => (id ? (options.tables.find((x) => x.id === id)?.title ?? t("step.cantOpen")) : null);
  const join = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join(" · ");
  switch (step.type) {
    case "trigger":
      return c.kind ? join(t(`trigger.${String(c.kind)}`), table(c.tableId)) : t("editor.noTrigger");
    case "condition": {
      const filter = c.filter as FilterGroup | undefined;
      return (filter?.children && conditionWords(rules, filter, options.tables.flatMap((x) => x.props), options.people, (count) => t("step.more", { count }))) || t("editor.setUp");
    }
    case "wait":
      return c.kind === "duration" && c.amount ? `${String(c.amount)} ${t(`step.${c.unit === "days" ? "daysUnit" : String(c.unit)}`).toLowerCase()}` : c.kind === "until" ? t("step.until") : t("editor.setUp");
    case "approval":
      return String(c.title || t("editor.setUp"));
    case "update_row": {
      const trigger = options.tables.flatMap((x) => x.props);
      const names = Object.keys((c.values as object) ?? {}).map((id) => trigger.find((p) => p.id === id)?.name ?? t("step.deletedColumn"));
      return join(c.title ? t("step.rowTitle") : null, ...names) || t("editor.setUp");
    }
    case "create_row":
      return table(c.tableId) ?? t("editor.setUp");
    case "notify":
      return String(c.message || t("editor.setUp"));
    case "connector":
      return c.connector === "slack" ? t("step.slack") : (options.outgoing.find((h) => h.id === c.endpointId)?.name ?? t("editor.setUp"));
    default:
      return Object.keys(c).length ? "" : t("editor.setUp");
  }
}
