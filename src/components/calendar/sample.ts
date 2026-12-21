import type { CalendarItemData } from "./CalendarItem";

/**
 * T0 only: in-memory items so the shell renders without Google (replaced by getCalendarRange in T2). Timed items are instants
 * written as Asia/Kolkata wall times (+05:30), all-day items are dates. `monday` is the Monday ("2026-12-21") of the shown week.
 */
export function sampleItems(monday: string): CalendarItemData[] {
  const day = (n: number) => new Date(Date.parse(`${monday}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  const at = (n: number, hm: string) => `${day(n)}T${hm}:00+05:30`;
  const ev = (id: string, title: string, n: number, a: string, b: string, o: Partial<CalendarItemData> = {}): CalendarItemData => ({ id, kind: "event", title, start: at(n, a), end: at(n, b), allDay: false, colour: "blue", editable: true, ...o });
  const table = (id: string, title: string, n: number, colour: CalendarItemData["colour"]): CalendarItemData => ({ id, kind: "table", title, start: day(n), allDay: true, colour, editable: true });
  return [
    table("t1", "Campaign brief", 0, "orange"),
    table("t2", "Fix footer links", 0, "orange"),
    table("t3", "Invoice 214", 1, "teal"),
    table("t4", "Aster launch", 3, "purple"),
    { id: "h1", kind: "event", title: "Christmas", start: day(4), allDay: true, colour: "gray" },
    ev("e1", "Standup", 0, "10:00", "10:30", { meet: true }),
    ev("e2", "Weekly sync", 0, "11:00", "12:00", { meet: true }),
    ev("e3", "Design review", 0, "14:00", "15:00", { colour: "purple", tentative: true }),
    { id: "m1", kind: "meeting", title: "Client call", start: at(1, "09:30"), end: at(1, "10:30"), allDay: false, colour: "teal" },
    ev("e4", "Lunch with Rhea", 1, "13:00", "14:00", { colour: "green" }),
    ev("e5", "1:1 Kasif", 1, "16:00", "17:00", { meet: true }),
    ev("e6", "Sprint planning", 2, "11:00", "12:00", { meet: true }),
    ev("e7", "Studio walkthrough", 2, "11:00", "12:30", { colour: "green" }),
    ev("e8", "Brand workshop", 3, "10:00", "11:00", { colour: "purple" }),
    ev("e9", "Offsite planning", 3, "14:00", "17:00", { colour: "amber" }),
    ev("e10", "Standup", 8, "10:00", "10:30", { meet: true }),
    ev("e11", "Dentist", 8, "16:30", "17:00", { colour: "pink" }),
    ev("e12", "Retro", 14, "15:00", "16:00", { colour: "purple" }),
    ev("e13", "Standup", 14, "10:00", "10:30", { meet: true }),
  ];
}
