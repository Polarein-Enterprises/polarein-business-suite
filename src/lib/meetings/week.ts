/* 7.3 phase F: the week the Meetings calendar shows (Monday to Sunday, as calendar days "YYYY-MM-DD"). Pure. */
const add = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** The Monday-to-Sunday week holding `day`, with the days before and after it for the arrows. */
export function weekOf(day: string) {
  const dow = (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7; // Monday = 0
  const start = add(day, -dow);
  return { start, days: Array.from({ length: 7 }, (_, i) => add(start, i)), prev: add(start, -7), next: add(start, 7) };
}
