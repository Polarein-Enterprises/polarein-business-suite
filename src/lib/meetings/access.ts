/*
 * 7.3 MT-13/MT-14: what a person may see of a meeting, and audio retention dates. Pure.
 * Levels come from the meeting's page (src/server/meetings/access.ts): owner full, attendees edit, shares as given.
 */
import type { Level } from "../access";

export type Scope = { summary: boolean; action_items: boolean; notes: boolean; transcript: boolean; audio: boolean };
export const FULL_SCOPE: Scope = { summary: true, action_items: true, notes: true, transcript: true, audio: true };
/** A share with no scope row: what a member gets by default (spec Sharing logic 3). */
export const MEMBER_DEFAULT: Scope = { summary: true, action_items: true, notes: false, transcript: true, audio: false };
/** A guest (client) share's defaults: summary and action items only. */
export const CLIENT_DEFAULT: Scope = { summary: true, action_items: true, notes: false, transcript: false, audio: false };

export type ScopeRow = { includeActionItems: boolean; includeNotes: boolean; includeTranscript: boolean; includeAudio: boolean };
export const scopeOf = (r: ScopeRow): Scope => ({ summary: true, action_items: r.includeActionItems, notes: r.includeNotes, transcript: r.includeTranscript, audio: r.includeAudio });

/**
 * The parts a person sees. Owner and attendees see everything (their own notepad only — "notes" here means the
 * owner's enhanced notes); share recipients get the union of their shares' scopes.
 */
export function meetingScope(input: { isOwner: boolean; isAttendee: boolean; shares: (Scope | null)[]; guest: boolean }): Scope | null {
  if (input.isOwner || input.isAttendee) return FULL_SCOPE;
  if (!input.shares.length) return null;
  const out: Scope = { summary: true, action_items: false, notes: false, transcript: false, audio: false };
  for (const s of input.shares) {
    const v = s ?? (input.guest ? CLIENT_DEFAULT : MEMBER_DEFAULT);
    out.action_items ||= v.action_items;
    out.notes ||= v.notes;
    out.transcript ||= v.transcript;
    out.audio ||= v.audio;
  }
  return out;
}

/** Owner full; an attendee who is an active member edit; else the page share's level, capped at edit (full is the owner's). */
export function meetingLevel(input: { isOwner: boolean; isAttendee: boolean; shareLevel: Level | null }): Level | null {
  if (input.isOwner) return "full";
  if (input.isAttendee) return "edit";
  if (!input.shareLevel) return null;
  return input.shareLevel === "full" ? "edit" : input.shareLevel;
}

/** YYYY-MM-DD of `at` in a time zone. */
export const dayIn = (at: Date, timeZone: string) => new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone }).format(at);

/** The date audio becomes due for deletion: the end date (workspace time zone) plus the retention days. */
export function deleteAfterDate(endedAt: Date, days: number, timeZone: string): string {
  const d = new Date(`${dayIn(endedAt, timeZone)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * The daily reminder pass (spec Audio retention logic 2-3): a kept or due recording on or past its date becomes due;
 * it is reminded when never reminded or last reminded `reminderDays` or more ago. Audio is never deleted here.
 */
export function reminderAction(r: { deleteAfter: string | null; deleteStatus: string; lastRemindedAt: Date | null; ready: boolean }, today: string, reminderDays: number, now: Date) {
  if (!r.ready || !r.deleteAfter || r.deleteStatus === "deleted" || r.deleteAfter > today) return { due: false, remind: false, first: false };
  const remind = !r.lastRemindedAt || now.getTime() - r.lastRemindedAt.getTime() >= reminderDays * 86_400_000 - 60_000;
  return { due: true, remind, first: !r.lastRemindedAt };
}
