/*
 * 7.9: a filter as one would say it: "Status is Done and Amount greater than 5", two rules and then how many more. Used by an
 * alert rule's sentence and a workflow step's line. Pure; `rules` reads messages/en/databaseViews.json.
 */
import type { Prop } from "@/lib/props/types";
import { isGroup, NO_VALUE, type Condition, type FilterGroup } from "@/lib/views/spec";

type Words = (key: string, values?: Record<string, string | number>) => string;

const short = (s: string) => (s.length > 40 ? `${s.slice(0, 39).trimEnd()}…` : s);

export function conditionWords(rules: Words, filter: FilterGroup, props: Prop[], people: { id: string; name: string }[], more: (count: number) => string): string {
  const value = (prop: Prop | undefined, v: unknown): string => {
    if (Array.isArray(v)) return v.map((x) => value(prop, x)).join(` ${rules("filter.between")} `);
    const o = v as { token?: string; relative?: string; n?: number } | null;
    if (o?.token === "me") return rules("filter.me");
    if (o?.relative) return rules(`filter.relative.${o.relative}`).replace(" N ", ` ${o.n ?? ""} `);
    const named = prop?.options.find((x) => x.id === v)?.name ?? people.find((p) => p.id === v)?.name;
    return short(named ?? (v === undefined || v === "" ? "…" : String(v)));
  };
  const rule = (c: Condition | FilterGroup): string => {
    if (isGroup(c)) return c.children.length ? `(${c.children.map(rule).join(joiner(c))})` : "";
    const prop = props.find((p) => p.id === c.propId);
    const op = rules(`op.${c.op}`);
    const said = NO_VALUE.includes(c.op) ? "" : c.op.startsWith("group_") ? rules(`filter.statusGroup.${String(c.value)}`) : value(prop, c.value);
    return [prop?.name ?? rules("filter.deletedProperty"), op.toLowerCase(), said].filter(Boolean).join(" ");
  };
  const joiner = (g: FilterGroup) => ` ${rules(`filter.${g.op}`).toLowerCase()} `;
  const said = filter.children.map(rule).filter(Boolean);
  const rest = said.length - 2;
  return said.slice(0, 2).join(joiner(filter)) + (rest > 0 ? ` ${more(rest)}` : "");
}
