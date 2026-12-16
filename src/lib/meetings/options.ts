/*
 * 7.3 providers: what a person can set when planning a meeting beyond time, title and link. Pure (the dialog, the server
 * and the tests share it). Stored in meetings.options. Recurrence is PBS-managed: each occurrence is its own planned meeting
 * (and its own provider meeting), joined by options.seriesId; the provider's own recurrence is not used.
 */
import { z } from "zod";
import { occurrences, type Rule } from "../recurrence";
import { dateIn } from "../views/apply";

export const REMINDER_MINUTES = [5, 10, 15, 30, 60, 1440] as const;
export const MAX_OCCURRENCES = 26;
export const MEETING_KINDS = ["video", "in_person", "phone"] as const;
export type MeetingKind = (typeof MEETING_KINDS)[number];

export const optionsSchema = z.object({
  waitingRoom: z.boolean().optional(),
  /** Google Meet: Google emails the attendees the invitation, changes and cancellation (Calendar sendUpdates=all). */
  emailInvites: z.boolean().optional(),
  /** Ask the owner "Start transcribing?" when the meeting begins (PBS's own recorder; consent is still asked). */
  autoTranscribe: z.boolean().optional(),
  reminderMinutes: z.number().refine((n) => (REMINDER_MINUTES as readonly number[]).includes(n), "Pick a reminder time from the list.").optional(),
  dialIn: z.string().trim().max(80).optional(),
  seriesId: z.uuid().optional(),
  /** MT-23: false keeps Polarein Notetaker out of this meeting; missing follows the organisation's setting. */
  notetaker: z.boolean().optional(),
});
export type MeetingOptions = z.infer<typeof optionsSchema>;

export const recurrenceSchema = z.object({
  freq: z.enum(["day", "week", "month"]),
  interval: z.number().int().min(1).max(30).default(1),
  weekdays: z.array(z.number().int().min(0).max(6)).max(7).optional(),
  count: z.number().int().min(2, "A repeat needs at least 2 meetings.").max(MAX_OCCURRENCES, `At most ${MAX_OCCURRENCES} repeats at once.`),
});
export type Recurrence = z.infer<typeof recurrenceSchema>;

/** The start times of every occurrence (first = `startsAt`), same wall-clock time in `timeZone`. `toUtc` turns a day and "HH:MM" into an instant. */
export function occurrenceStarts(startsAt: Date, timeZone: string, r: Recurrence, toUtc: (day: string, time: string, tz: string) => Date | null): Date[] {
  const start = dateIn(startsAt, timeZone);
  const time = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone }).format(startsAt);
  const rule: Rule = { freq: r.freq, interval: r.interval, ...(r.weekdays?.length ? { weekdays: r.weekdays } : {}) };
  return [...occurrences({ rule, start, count: r.count })].flatMap((d) => {
    const at = d === start ? startsAt : toUtc(d, time, timeZone);
    return at ? [at] : [];
  });
}

export const kindLabel: Record<MeetingKind, string> = { video: "Video call", in_person: "In person", phone: "Phone (dial-in)" };
