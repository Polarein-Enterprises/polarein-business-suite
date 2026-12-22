/* 7.4 CA-4 logic 4 and D5: the five fixed repeat choices as one RRULE line, and back. Pure. */

export const REPEATS = ["none", "day", "weekday", "week", "month"] as const;
export type Repeat = (typeof REPEATS)[number];

export const REPEAT_LABEL: Record<Repeat, string> = { none: "Does not repeat", day: "Every day", weekday: "Every weekday", week: "Every week on this day", month: "Every month on this date" };

const DAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

/** Google's `recurrence` array for a choice, counted from the event's start date ("2026-12-21"); undefined for "none". */
export function repeatRule(repeat: Repeat, startDate: string): string[] | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(startDate);
  if (!m) throw new Error("repeatRule needs a YYYY-MM-DD date");
  const day = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  switch (repeat) {
    case "none": return undefined;
    case "day": return ["RRULE:FREQ=DAILY"];
    case "weekday": return ["RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR"];
    case "week": return [`RRULE:FREQ=WEEKLY;BYDAY=${DAYS[day.getUTCDay()]}`];
    case "month": return [`RRULE:FREQ=MONTHLY;BYMONTHDAY=${day.getUTCDate()}`];
  }
}

/** The choice a stored rule stands for, "other" when it was made in Google with a rule PBS cannot edit (D5), "none" when there is none. */
export function repeatFromRule(recurrence: readonly string[] | null | undefined, startDate: string): Repeat | "other" {
  const rules = (recurrence ?? []).filter((r) => r.startsWith("RRULE:"));
  if (!rules.length) return (recurrence ?? []).length ? "other" : "none";
  if (rules.length > 1) return "other";
  for (const r of REPEATS) {
    if (r !== "none" && repeatRule(r, startDate)?.[0] === rules[0]) return r;
  }
  return "other";
}
