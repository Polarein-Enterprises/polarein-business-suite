/* 7.3 meeting page: shared types and small helpers (client and server safe). */
import type { MeetingView } from "@/server/meetings/service";
import { companyOf, speakerName } from "@/lib/meetings/transcript";

export type View = MeetingView;
export type Segment = { id: string; channel: string; speakerLabel: string; startMs: number; endMs: number; text: string; edited: boolean; isSuppressed: boolean; source: string };
export type Gap = { id: string; channel: string; startMs: number; endMs: number; reason: string; status: string };
export type Pause = { at_ms: number; wall_start: string; wall_end?: string };
export type Person = { id: string; name: string };
export type Me = { id: string; name: string; isAdmin: boolean };

/** Speaker label -> name, from the attendees who own a label. */
export function speakerNamer(view: View) {
  // People outside the firm show their company (from the email domain) after the name.
  const owners = new Map(view.attendees.filter((a) => a.speakerLabel).map((a) => [a.speakerLabel!, a.isExternal && companyOf(a.email) ? `${a.name} (${companyOf(a.email)})` : a.name]));
  return (label: string) => speakerName(label, owners, view.meeting.mode, view.owner?.name);
}

export const GAP_REASON: Record<string, string> = { network: "connection lost", mic_lost: "microphone lost", tab_ended: "tab sharing stopped", browser_closed: "browser closed", server_restart: "server restart", unknown: "no audio" };
export const LANGUAGES: { id: "en" | "hi" | "hinglish"; label: string }[] = [
  { id: "en", label: "English" },
  { id: "hi", label: "Hindi" },
  { id: "hinglish", label: "Automatic (English, Hindi or both)" },
];

export const fmtDate = (iso: string | Date, timeZone: string, opts: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", year: "numeric" }) => new Intl.DateTimeFormat("en-GB", { ...opts, timeZone }).format(new Date(iso));
export const fmtTime = (iso: string | Date, timeZone: string) => new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone }).format(new Date(iso));

/** Runs a server action result: returns data or shows the error through `fail`. */
export async function act<T>(p: Promise<{ ok: true; data: T } | { ok: false; error: string }>, fail: (msg: string) => void): Promise<T | undefined> {
  try {
    const r = await p;
    if (r.ok) return r.data;
    fail(r.error);
  } catch {
    fail("Couldn't reach the server. Check your connection and try again.");
  }
  return undefined;
}
