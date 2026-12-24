/*
 * What people put right by hand in earlier notes and transcripts, so the same word isn't misheard again. Pure.
 * "Venue: 47 comments" that became "Avenue: 47 comments" gives { heard: "Venue", right: "Avenue" }.
 */
import { FIRST_NAMES } from "./first-names";
import { distance } from "./sounds";

export type Correction = { heard: string; right: string };

const tokens = (s: string) => s.replace(/@\S+/g, " @ ").match(/[\p{L}\p{M}\p{N}]+|@/gu) ?? [];
const MONTHS = /^(jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)$/;

/**
 * Names and short forms (a capital in them) in `now` that stand where `was` had another word like them:
 * the same two words before or after it, or the same word on each side. A new sentence, a changed person, date or
 * number teaches nothing.
 */
export function corrections(was: string, now: string): Correction[] {
  const old = tokens(was);
  const low = old.map((w) => w.toLowerCase());
  const stood = new Map<string, Map<string, string>>();
  const around = (l: string[], i: number) => [i > 1 && `${l[i - 2]} ${l[i - 1]} _`, i < l.length - 2 && `_ ${l[i + 1]} ${l[i + 2]}`, i > 0 && i < l.length - 1 && `${l[i - 1]} _ ${l[i + 1]}`].filter((k): k is string => Boolean(k));
  old.forEach((w, i) => around(low, i).forEach((k) => stood.set(k, (stood.get(k) ?? new Map()).set(low[i], w))));
  const out = new Map<string, Correction>();
  const cur = tokens(now);
  const curLow = cur.map((w) => w.toLowerCase());
  cur.forEach((right, i) => {
    const r = curLow[i];
    if (right.length < 2 || !/\p{Lu}/u.test(right) || /\p{N}/u.test(right) || MONTHS.test(r)) return;
    const there = around(curLow, i).flatMap((k) => [...(stood.get(k) ?? [])]);
    if (there.some(([h]) => h === r)) return; // it was there already
    for (const [h, heard] of there) {
      if (h === "@" || /\p{N}/u.test(h) || FIRST_NAMES.has(h) || distance(h, r) > Math.max(1, Math.floor(r.length / 4))) continue;
      out.set(h, { heard, right });
      break;
    }
  });
  return [...out.values()];
}
