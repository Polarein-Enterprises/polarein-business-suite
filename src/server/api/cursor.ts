/*
 * The row cursor of GET /api/v1/tables/{id}/rows. It holds where the last row read stood (its sort values, position and id), not
 * only which row it was, so the next page starts after that place even if the row has since changed, stopped matching or been
 * deleted. A row whose sort value changes between two pages moves with it: moved past the cursor it is read again, moved before
 * it, it isn't read in this walk.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import type { SortKey } from "@/lib/views/apply";

/** Long text is kept as its hash and start, so the cursor stays short enough for a URL. */
const LONG = 200;
const hash = (s: string) => createHash("sha256").update(s).digest("base64url").slice(0, 22);
const shape = z.object({ s: z.string(), p: z.string(), i: z.string(), k: z.array(z.union([z.string(), z.number(), z.null(), z.object({ h: z.string(), t: z.string() })])) });

export function pageAfter<T extends { id: string }>(o: {
  rows: T[];
  /** Every live row, matching or not: where a long value is looked up again. */
  all: T[];
  keys: (r: T) => SortKey[];
  compare: (a: SortKey[], b: SortKey[]) => number;
  position: (id: string) => string;
  /** The sorts the cursor belongs to. */
  sorts: unknown;
  cursor: string | null;
  limit: number;
}): { rows: T[]; nextCursor: string | null } | null {
  const sig = hash(JSON.stringify(o.sorts));
  type At = { k: SortKey[]; p: string; i: string };
  const by = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  const cmp = (a: At, b: At) => o.compare(a.k, b.k) || by(a.p, b.p) || by(a.i, b.i);
  const sorted = o.rows.map((r) => ({ r, k: o.keys(r), p: o.position(r.id), i: r.id })).sort(cmp);
  let from = 0;
  if (o.cursor) {
    let c: z.infer<typeof shape>;
    try {
      c = shape.parse(JSON.parse(Buffer.from(o.cursor, "base64url").toString("utf8")));
    } catch {
      return null;
    }
    if (c.s !== sig) return null;
    let every: SortKey[][] | undefined;
    const k = c.k.map((v, j) => {
      if (v === null || typeof v !== "object") return v;
      every ??= o.all.map(o.keys);
      // ponytail: a long value that no row holds any more (its row was deleted or edited) is placed by its first 200 characters.
      return every.map((x) => x[j]).find((x) => typeof x === "string" && hash(x) === v.h) ?? v.t;
    });
    const at = { k, p: c.p, i: c.i };
    const next = sorted.findIndex((x) => cmp(x, at) > 0);
    from = next < 0 ? sorted.length : next;
  }
  const slice = sorted.slice(from, from + o.limit);
  const last = slice.at(-1);
  const short = (v: SortKey) => (typeof v === "string" && v.length > LONG ? { h: hash(v), t: v.slice(0, LONG) } : v);
  return {
    rows: slice.map((x) => x.r),
    nextCursor: last && from + o.limit < sorted.length ? Buffer.from(JSON.stringify({ s: sig, p: last.p, i: last.i, k: last.k.map(short) })).toString("base64url") : null,
  };
}
