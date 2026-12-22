/* The VTIMEZONE block an .ics needs for every TZID it names (RFC 5545 3.6.5), built from the runtime's IANA data. Pure. */

const fmts = new Map<string, Intl.DateTimeFormat>();
/** Minutes east of UTC at `ms`. */
function offset(zone: string, ms: number): number {
  let f = fmts.get(zone);
  if (!f) fmts.set(zone, (f = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })));
  const p = Object.fromEntries(f.formatToParts(ms).map((x) => [x.type, Number(x.value)]));
  return Math.round((Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000) / 60_000);
}

const DAY = 86_400_000;
type Change = { wall: Date; from: number; to: number };

/** The clock changes in [from, to): `wall` is the local time just before the change, on the old offset (what DTSTART holds). */
function changes(zone: string, from: number, to: number): Change[] {
  const out: Change[] = [];
  for (let t = from, was = offset(zone, t); t < to; t += DAY) {
    const next = offset(zone, t + DAY);
    if (next === was) continue;
    let lo = t, hi = t + DAY;
    while (hi - lo > 60_000) {
      const mid = lo + Math.floor((hi - lo) / 120_000) * 60_000;
      if (offset(zone, mid) === was) lo = mid;
      else hi = mid;
    }
    out.push({ wall: new Date(hi + was * 60_000), from: was, to: next });
    was = next;
  }
  return out;
}

const two = (n: number) => String(n).padStart(2, "0");
const utcOffset = (m: number) => `${m < 0 ? "-" : "+"}${two(Math.floor(Math.abs(m) / 60))}${two(Math.abs(m) % 60)}`;
const local = (d: Date) => d.toISOString().replace(/[-:]/g, "").slice(0, 15);
const DAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

/** "BYMONTH=3;BYDAY=2SU" when every one of these changes follows it (the yearly rule), else null. */
function yearly(cs: Change[]): string | null {
  const [a] = cs;
  const same = (c: Change) => c.wall.getUTCMonth() === a.wall.getUTCMonth() && c.wall.getUTCDay() === a.wall.getUTCDay() && local(c.wall).slice(8) === local(a.wall).slice(8);
  if (!cs.every(same)) return null;
  const nth = (c: Change) => Math.ceil(c.wall.getUTCDate() / 7);
  const last = (c: Change) => new Date(c.wall.getTime() + 7 * DAY).getUTCMonth() !== c.wall.getUTCMonth();
  const n = cs.every(last) ? -1 : cs.every((c) => nth(c) === nth(a)) ? nth(a) : null;
  return n === null ? null : `BYMONTH=${a.wall.getUTCMonth() + 1};BYDAY=${n}${DAYS[a.wall.getUTCDay()]}`;
}

const observance = (kind: "STANDARD" | "DAYLIGHT", c: Change, extra: string[] = []) => [`BEGIN:${kind}`, `DTSTART:${local(c.wall)}`, `TZOFFSETFROM:${utcOffset(c.from)}`, `TZOFFSETTO:${utcOffset(c.to)}`, ...extra, `END:${kind}`];

const cache = new Map<string, string[]>();

/** `year`: the year of the series' first start. Zones with a regular rule get it as an RRULE, others a list of dates. */
export function vtimezone(zone: string, year: number): string[] {
  const key = `${zone} ${year}`;
  const held = cache.get(key);
  if (held) return held;
  // ponytail: 20 years of listed dates for zones with no yearly rule; a longer series would need more.
  const all = changes(zone, Date.UTC(year - 1, 0, 1), Date.UTC(year + 20, 0, 1));
  const body: string[] = [];
  if (!all.length) {
    const o = offset(zone, Date.UTC(year - 1, 0, 1));
    body.push(...observance("STANDARD", { wall: new Date(Date.UTC(1970, 0, 1)), from: o, to: o }));
  } else {
    for (const forward of [true, false]) {
      const cs = all.filter((c) => c.to > c.from === forward);
      if (!cs.length) continue;
      const kind = forward ? "DAYLIGHT" : "STANDARD";
      const rule = cs.length >= 10 ? yearly(cs) : null;
      if (rule) body.push(...observance(kind, cs[0], [`RRULE:FREQ=YEARLY;${rule}`]));
      // One block per offset pair, so TZOFFSETFROM/TO stay right for every listed date.
      else for (const pair of new Set(cs.map((c) => `${c.from} ${c.to}`))) {
        const some = cs.filter((c) => `${c.from} ${c.to}` === pair);
        body.push(...observance(kind, some[0], some.length > 1 ? [`RDATE:${some.slice(1).map((c) => local(c.wall)).join(",")}`] : []));
      }
    }
  }
  const out = ["BEGIN:VTIMEZONE", `TZID:${zone}`, ...body, "END:VTIMEZONE"];
  cache.set(key, out);
  return out;
}
