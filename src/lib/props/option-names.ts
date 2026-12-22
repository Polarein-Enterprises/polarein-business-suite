/*
 * Select, Status and Multi-select values as an outside caller sends them: an option's id, or its exact name. The REST API
 * (api/row-input.ts) and writeRow (incoming webhooks, connectors, workflows) read them by this one rule.
 */
import type { Prop } from "./types";

export const hasOptionValues = (p: Pick<Prop, "type">) => p.type === "select" || p.type === "status" || p.type === "multi_select";

/** The id of the option `v` means; empty stays empty. Throws a plain sentence for an unknown name, or one two options share. */
export function optionId(p: Pick<Prop, "name" | "options">, v: unknown): unknown {
  if (v === null || v === undefined || v === "") return v;
  const byId = p.options.find((x) => x.id === v);
  if (byId) return byId.id;
  const named = p.options.filter((x) => x.name === v);
  if (!named.length) throw new Error(`"${p.name}" has no option "${String(v).slice(0, 100)}".`);
  if (named.length > 1) throw new Error(`More than one option of "${p.name}" is called "${String(v).slice(0, 100)}". Send the option's id.`);
  return named[0].id;
}

/** `optionId` over a cell's value: each of them for a Multi-select. */
export const optionIds = (p: Pick<Prop, "type" | "name" | "options">, v: unknown) => (p.type === "multi_select" && Array.isArray(v) ? v.map((x) => optionId(p, x)) : optionId(p, v));
