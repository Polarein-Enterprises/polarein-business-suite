/* TB-1 "Move to table": which values follow a row into another table. Columns match by name and type. Pure. */
import { cleanValue, REGISTRY } from "./props/registry";
import type { Prop } from "./props/types";

const has = (v: unknown) => v !== undefined && v !== null && v !== "" && !(Array.isArray(v) && !v.length);
const CHOICE = new Set(["select", "multi_select", "status"]);

/** `dropped` lists what will be lost: a column (or some of its options) with no match, and how many rows have a value in it. */
export function matchRowFields(from: Prop[], to: Prop[], rows: Record<string, unknown>[]) {
  const matched: { from: Prop; to: Prop }[] = [];
  const dropped: { name: string; rows: number }[] = [];
  const values: Record<string, unknown>[] = rows.map(() => ({}));
  const used = new Set<string>();
  for (const f of from) {
    if (f.type === "title" || (!REGISTRY[f.type]?.editable && f.type !== "relation")) continue;
    const t = f.type === "relation" ? undefined : to.find((x) => !used.has(x.id) && x.type === f.type && x.name.trim().toLowerCase() === f.name.trim().toLowerCase());
    let lost = 0;
    if (t) {
      used.add(t.id);
      matched.push({ from: f, to: t });
    }
    rows.forEach((row, i) => {
      let v = row[f.id];
      if (!has(v)) return;
      if (!t) return void lost++;
      if (CHOICE.has(f.type)) {
        const same = (id: unknown) => {
          const name = f.options.find((o) => o.id === id)?.name.toLowerCase();
          return t.options.find((o) => o.name.toLowerCase() === name)?.id;
        };
        const list = (Array.isArray(v) ? v : [v]).map(same);
        if (list.some((x) => !x)) lost++;
        v = Array.isArray(v) ? list.filter(Boolean) : list[0];
      }
      try {
        const c = has(v) ? cleanValue(t, v) : null;
        if (c !== null) values[i][t.id] = c;
      } catch {
        lost++;
      }
    });
    if (lost) dropped.push({ name: f.name, rows: lost });
  }
  return { matched, dropped, values };
}
