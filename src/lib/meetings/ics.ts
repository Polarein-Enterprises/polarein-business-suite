/* 7.3 phase F: a planned meeting as an iCalendar event the person can add to any calendar. Pure. No attendees are listed, so no calendar app invites anyone. */
export const esc = (t: string) => t.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r\n?|\n/g, "\\n");
export const utc = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
/** Lines over 75 bytes fold onto continuation lines (RFC 5545), cutting on characters, not bytes. */
export function fold(line: string): string {
  const out: string[] = [];
  let cur = "";
  for (const ch of line) {
    if (Buffer.byteLength(cur + ch) > (out.length ? 74 : 75)) (out.push(cur), (cur = ""));
    cur += ch;
  }
  out.push(cur);
  return out.join("\r\n ");
}

export function buildIcs(m: { id: string; title: string; startsAt: Date; endsAt: Date | null; joinUrl: string | null; location: string | null; agenda: string | null; cancelled: boolean; appUrl: string }, now = new Date()): string {
  const end = m.endsAt ?? new Date(m.startsAt.getTime() + 30 * 60_000);
  const desc = [m.agenda, m.joinUrl ? `Join: ${m.joinUrl}` : null, `Meeting page: ${m.appUrl}/meetings/${m.id}`].filter(Boolean).join("\n");
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//PBS//Meetings//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH", "BEGIN:VEVENT", `UID:${m.id}@pbs`, `DTSTAMP:${utc(now)}`, `DTSTART:${utc(m.startsAt)}`, `DTEND:${utc(end)}`, `SUMMARY:${esc(m.title || "Meeting")}`, `DESCRIPTION:${esc(desc)}`, ...(m.joinUrl || m.location ? [`LOCATION:${esc(m.joinUrl ?? m.location ?? "")}`] : []), `STATUS:${m.cancelled ? "CANCELLED" : "CONFIRMED"}`, "END:VEVENT", "END:VCALENDAR"];
  return lines.map(fold).join("\r\n") + "\r\n";
}
