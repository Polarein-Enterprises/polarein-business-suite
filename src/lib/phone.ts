/*
 * The one way PBS compares two phone numbers (phone and WhatsApp connectors, rows matched by a key, Tally). However a number
 * is typed: spaces, dashes, brackets, a leading 0, with or without the organisation's country code, an extension after it,
 * several numbers in one cell ("/" or ","). Numbers are personal data: never log them.
 */

/** PBS has no country setting yet; its organisations are in India. */
const COUNTRY = "91";

// "+91 (0) 98…": the (0) is dialled only inside the country. A leading + is kept: the country code is there already.
const digits = (s: string) => (s.trim().startsWith("+") ? "+" : "") + s.replace(/^(\s*\+[^(]*)\(0\)/, "$1").replace(/\D/g, "").replace(/^0+/, "");

/** The numbers a cell holds, as digits, without extensions; anything too short to mean anyone is left out. */
const numbers = (s: string) =>
  s
    .split(/[/,;]/)
    .map((part) => digits(part.replace(/\s*(?:extension|extn?\.?|x|#)\s*\d{1,6}\s*$/i, "")))
    .filter((n) => n.replace("+", "").length >= 7);

/** The same number on both sides. A 10-digit number without + takes the country code; two full international numbers must be equal. */
export function samePhone(a: string, b: string, country = COUNTRY): boolean {
  const full = (n: string) => (n.startsWith("+") ? n.slice(1) : n.length === 10 ? country + n : n);
  const theirs = numbers(b).map(full);
  return numbers(a).some((n) => theirs.includes(full(n)));
}

/**
 * The last 7 digits of the (first) number, to narrow a search before samePhone decides. In SQL, anywhere in the cell:
 * regexp_replace(cell, '[^0-9]', '', 'g') like '%' || tail || '%'. Null when there are too few digits to mean anyone.
 */
export function phoneTail(number: string): string | null {
  return numbers(number)[0]?.slice(-7) ?? null;
}
