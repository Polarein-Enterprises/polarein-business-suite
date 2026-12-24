/*
 * 7.9: a filter as one would say it: "Status is Done and Amount greater than 5", two rules and then how many more. Used by an
 * alert rule's sentence and a workflow step's line. Pure; `rules` reads messages/en/databaseViews.json.
 */
import type { Prop } from "@/lib/props/types";
import { hasOptionValues } from "@/lib/props/option-names";
import { isGroup, MANY_OPS, NO_VALUE, type Condition, type FilterGroup } from "@/lib/views/spec";

type Words = (key: string, values?: Record<string, string | number>) => string;

const PEOPLE = ["person", "created_by", "edited_by"];
const short = (s: string) => (s.length > 40 ? `${s.slice(0, 39).trimEnd()}…` : s);

export function conditionWords(rules: Words, filter: FilterGroup, props: Prop[], people: { id: string; name: string }[], more: (count: number) => string): string {
  const one = (prop: Prop | undefined, v: unknown): string => {
    const o = v as { token?: string; relative?: string; n?: number } | null;
    if (o?.token === "me") return rules("filter.me");
    if (o?.token === "my_company") return rules("filter.myCompany");
    if (o?.relative) return rules(`filter.relative.${o.relative}`).replace(" N ", ` ${o.n ?? ""} `);
    if (v === undefined || v === null || v === "") return "…";
    if (prop?.type === "relation") return rules("filter.aRow"); // the row's title isn't known here, and its id is never shown
    const named = prop?.options.find((x) => x.id === v)?.name ?? people.find((p) => p.id === v)?.name;
    // An option or person that is gone has no name left: never its id.
    return short(named ?? (prop && (hasOptionValues(prop) || PEOPLE.includes(prop.type)) ? "…" : String(v)));
  };
  const value = (prop: Prop | undefined, c: Condition): string =>
    Array.isArray(c.value) ? c.value.map((x) => one(prop, x)).join(` ${rules(c.op === "all_of" ? "filter.and" : MANY_OPS.includes(c.op) ? "filter.or" : "filter.between").toLowerCase()} `) : one(prop, c.value);
  const rule = (c: Condition | FilterGroup): string => {
    if (isGroup(c)) return c.children.length ? `(${c.children.map(rule).join(joiner(c))})` : "";
    const prop = props.find((p) => p.id === c.propId);
    const day = ["days_ago", "days_from_now"].includes((c.value as { relative?: string } | null)?.relative ?? ""); // one day: "is exactly 3 days ago"
    const op = rules(day && (c.op === "is" || c.op === "relative") ? "op.is" : c.op === "any_of" && prop?.type === "multi_select" ? "op.contains_any" : `op.${c.op}`);
    const said = NO_VALUE.includes(c.op) ? "" : c.op.startsWith("group_") ? rules(`filter.statusGroup.${String(c.value)}`) : day ? value(prop, c).toLowerCase() : value(prop, c);
    return [prop?.name ?? rules("filter.deletedProperty"), op.toLowerCase(), said].filter(Boolean).join(" ");
  };
  const joiner = (g: FilterGroup) => ` ${rules(`filter.${g.op}`).toLowerCase()} `;
  const said = filter.children.map(rule).filter(Boolean);
  const rest = said.length - 2;
  return said.slice(0, 2).join(joiner(filter)) + (rest > 0 ? ` ${more(rest)}` : "");
}
