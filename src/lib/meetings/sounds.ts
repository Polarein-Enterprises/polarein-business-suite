// How a heard word and a listed name compare. Pure.
export const listOf = (s: string) => new Set(s.normalize("NFD").replace(/\u093c/g, "").replace(/\u0901/g, "\u0902").normalize("NFC").split(" "));

const key = (w: string) =>
  w
    .toLowerCase()
    .replace(/sh/g, "s")
    .replace(/ph/g, "f")
    .replace(/ck|q|c(?!h)/g, "k")
    .replace(/w/g, "v")
    .replace(/z/g, "j")
    .replace(/ee|ii|ei/g, "i")
    .replace(/oo|uu|ou/g, "u")
    .replace(/(.)\1+/g, "$1");
const bones = (k: string) => k.slice(0, 1) + k.slice(1).replace(/[aeiouy]/g, "");

/** Letters to change, add or drop to make `a` into `b`. */
export function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) [prev, row[j]] = [row[j], Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1))];
  }
  return row[b.length];
}

/** A mishearing of a name: the same first sound and consonants, and at most a letter in four (at least one) different. */
export function soundsLike(heard: string, name: string): boolean {
  const a = key(heard);
  const b = key(name);
  return a.length >= 3 && bones(a) === bones(b) && distance(a, b) <= Math.max(1, Math.floor(b.length / 4));
}
