/* 7.8 GP-13, GP-14: the dates and group headings the views compose themselves, in the language files' words. */
import type { useTranslations } from "next-intl";
import type { Prop } from "@/lib/props/types";
import { EMPTY } from "@/lib/views/apply";
import { kindOf, type Bucket } from "@/lib/views/spec";

/** The `databaseViews` translator. */
export type T = ReturnType<typeof useTranslations>;

export const monthName = (t: T, month: number) => t(`month.${month}`);

/** "5 Sep 2026" from "2026-09-05"; `day` overrides how the day of the month is written. */
export const dayText = (t: T, iso: string, day: string | number = Number(iso.slice(8, 10))) =>
  t("date.day", { day, month: monthName(t, Number(iso.slice(5, 7))), year: iso.slice(0, 4) });

/** src/lib/views/apply.ts's relative date group keys. */
const RELATIVE: Record<string, string> = {
  "r0:today": "today", "r1:tomorrow": "tomorrow", "r2:yesterday": "yesterday", "r3:next7": "next7", "r4:last7": "last7", "r5:next30": "next30", "r6:last30": "last30",
};

/** A group heading as drawn. The group's own `label` and `key` (src/lib/views/apply.ts) stay English; only this is shown. */
export function groupLabel(t: T, g: { key: string; label: string }, prop: Prop | undefined, bucket?: Bucket): string {
  if (!prop) return g.label;
  const kind = kindOf(prop);
  if (kind === "checkbox") return t(g.key === "true" ? "group.checked" : "group.unchecked");
  if (g.key === EMPTY) return t("group.none", { name: prop.name });
  if (kind === "select" || kind === "status" || prop.type === "multi_select") return prop.options.some((o) => o.id === g.key) ? g.label : t("group.deletedOption");
  if (kind === "date") {
    if (g.key in RELATIVE) return t(`group.${RELATIVE[g.key]}`);
    if (/^\d{4}-\d{2}-\d{2}$/.test(g.key)) return bucket === "week" ? t("date.weekOf", { day: dayText(t, g.key) }) : dayText(t, g.key);
    if (/^\d{4}-\d{2}$/.test(g.key)) return t("date.monthYear", { month: monthName(t, Number(g.key.slice(5, 7))), year: g.key.slice(0, 4) });
    if (/^\d{4}-Q\d$/.test(g.key)) return t("date.quarterYear", { quarter: g.key.slice(6), year: g.key.slice(0, 4) });
  }
  if (kind === "number" && typeof bucket === "object") {
    const [from, to] = g.label.split(" to ");
    return t("group.range", { from, to });
  }
  return g.label;
}
