/* 7.3 meeting page: shared types and small helpers (client and server safe). */
import type { MeetingView } from "@/server/meetings/service";
import { companyOf, speakerName } from "@/lib/meetings/transcript";
import { formatDate, formatTime, type UserLocale } from "@/lib/format";

export type View = MeetingView;
export type Segment = { id: string; channel: string; speakerLabel: string; startMs: number; endMs: number; text: string; edited: boolean; isSuppressed: boolean; source: string; original?: string | null };
export type Gap = { id: string; channel: string; startMs: number; endMs: number; reason: string; status: string };
export type Pause = { at_ms: number; wall_start: string; wall_end?: string };
export type Person = { id: string; name: string };
export type Me = { id: string; name: string; isAdmin: boolean; guest: boolean; notesFont: string; /** Add the transcript to exported notes; "ask" until the first export. */ exportTranscript: string; /** Their Google connection, for "Export Google Doc": none ("off": the row is hidden), no saving to Drive yet ("allow"), or usable ("on"). */ google: "off" | "allow" | "on" };

/** Speaker label -> name, from the attendees who own a label. */
export function speakerNamer(view: View) {
  // People outside the firm show their company (from the email domain) after the name.
  const owners = new Map(view.attendees.filter((a) => a.speakerLabel).map((a) => [a.speakerLabel!, a.isExternal && companyOf(a.email) ? `${a.name} (${companyOf(a.email)})` : a.name]));
  return (label: string) => speakerName(label, owners, view.meeting.mode, view.owner?.name);
}

export const LANGUAGES = ["en", "hi", "hinglish"] as const; // drawn as meetings.language.<id>

const EN: UserLocale = { language: "en" };
export const fmtDate = (iso: string | Date, timeZone: string, opts: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", year: "numeric" }, loc: UserLocale = EN) => formatDate(iso, loc, { locale: "en-GB", timeZone }, opts);
export const fmtTime = (iso: string | Date, timeZone: string, loc: UserLocale = EN) => formatTime(iso, loc, { locale: "en-GB", timeZone }, { hour: "2-digit", minute: "2-digit" });

/** What `act` says when the server can't be reached; the meeting page draws it in the person's language. */
export const OFFLINE = "Couldn't reach the server. Check your connection and try again.";

/** Runs a server action result: returns data or shows the error through `fail`. */
export async function act<T>(p: Promise<{ ok: true; data: T } | { ok: false; error: string }>, fail: (msg: string) => void): Promise<T | undefined> {
  try {
    const r = await p;
    if (r.ok) return r.data ?? (null as T); // many actions have no data: undefined is kept for failure
    fail(r.error);
  } catch {
    fail(OFFLINE);
  }
  return undefined;
}
