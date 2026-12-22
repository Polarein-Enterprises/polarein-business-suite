/* A small .ics reader for the tests, written apart from the writer so it can check it: unfolds, nests BEGIN/END, and reads VTIMEZONE offsets. */
export type Comp = { name: string; props: { name: string; params: Record<string, string>; value: string }[]; children: Comp[] };

export function parseIcs(text: string): Comp {
  if (/(?<!\r)\n/.test(text)) throw new Error("bare LF");
  const root: Comp = { name: "", props: [], children: [] };
  const stack = [root];
  for (const line of text.replace(/\r\n[ \t]/g, "").split("\r\n").filter(Boolean)) {
    const m = /^([A-Z-]+)((?:;[A-Z-]+=(?:"[^"]*"|[^;:]*))*):(.*)$/.exec(line);
    if (!m) throw new Error(`bad line ${line}`);
    const [, name, rest, value] = m;
    if (name === "BEGIN") {
      const c: Comp = { name: value, props: [], children: [] };
      stack.at(-1)!.children.push(c);
      stack.push(c);
    } else if (name === "END") {
      if (stack.pop()!.name !== value) throw new Error(`unbalanced ${value}`);
    } else stack.at(-1)!.props.push({ name, params: Object.fromEntries([...rest.matchAll(/;([A-Z-]+)=("[^"]*"|[^;:]*)/g)].map((p) => [p[1], p[2]])), value });
  }
  if (stack.length !== 1 || root.children.length !== 1) throw new Error("not one calendar");
  return root.children[0];
}

export const prop = (c: Comp, name: string) => c.props.find((p) => p.name === name);
export const event = (c: Comp) => c.children.find((x) => x.name === "VEVENT")!;
const ms = (v: string) => Date.UTC(+v.slice(0, 4), +v.slice(4, 6) - 1, +v.slice(6, 8), +v.slice(9, 11), +v.slice(11, 13), +v.slice(13, 15));
const minutes = (v: string) => (v[0] === "-" ? -1 : 1) * (+v.slice(1, 3) * 60 + +v.slice(3, 5));

/** The offset (minutes) the file's own VTIMEZONE gives at the instant `at`, following DTSTART, RDATE and yearly BYDAY rules. */
export function offsetFrom(tz: Comp, at: number): number {
  const DAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
  let best: { at: number; to: number } | undefined;
  let first: { at: number; from: number } | undefined;
  for (const o of tz.children) {
    const from = minutes(prop(o, "TZOFFSETFROM")!.value);
    const to = minutes(prop(o, "TZOFFSETTO")!.value);
    const start = prop(o, "DTSTART")!.value;
    const walls = [ms(start), ...(prop(o, "RDATE")?.value.split(",").map(ms) ?? [])];
    const rule = prop(o, "RRULE")?.value;
    if (rule) {
      const m = /^FREQ=YEARLY;BYMONTH=(\d+);BYDAY=(-?\d)([A-Z]{2})$/.exec(rule);
      if (!m) throw new Error(`rule ${rule}`);
      const [month, n, wd] = [+m[1], +m[2], DAYS.indexOf(m[3])];
      for (let y = new Date(walls[0]).getUTCFullYear() + 1; y <= new Date(at).getUTCFullYear() + 1; y++) {
        const edge = new Date(Date.UTC(y, n < 0 ? month : month - 1, n < 0 ? 0 : 1));
        const day = n < 0 ? edge.getUTCDate() - ((edge.getUTCDay() - wd + 7) % 7) : 1 + ((wd - edge.getUTCDay() + 7) % 7) + (n - 1) * 7;
        walls.push(Date.UTC(y, month - 1, day) + (walls[0] % 86_400_000));
      }
    }
    for (const w of walls) {
      const t = w - from * 60_000;
      if (t <= at && (!best || t > best.at)) best = { at: t, to };
      if (!first || t < first.at) first = { at: t, from };
    }
  }
  return best ? best.to : first!.from;
}
