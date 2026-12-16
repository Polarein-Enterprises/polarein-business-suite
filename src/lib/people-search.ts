/** Member search shared by every "add people" picker: substring first, then letters in order ("jsm" finds "John Smith"). */
export function score(hay: string, needle: string) {
  const i = hay.indexOf(needle);
  if (i >= 0) return i === 0 ? 0 : 1;
  let at = 0;
  for (const c of needle) if ((at = hay.indexOf(c, at) + 1) === 0) return -1;
  return 2;
}

/** `items` best match first for `q` (name, email…); an empty query keeps them all, in order. */
export function rankPeople<T>(items: T[], q: string, texts: (t: T) => string[]): T[] {
  const n = q.trim().toLowerCase();
  if (!n) return items;
  return items
    .map((o) => ({ o, s: Math.min(...texts(o).map((h) => score(h.toLowerCase(), n)).filter((x) => x >= 0), 9) }))
    .filter((x) => x.s < 9)
    .sort((a, b) => a.s - b.s)
    .map((x) => x.o);
}
