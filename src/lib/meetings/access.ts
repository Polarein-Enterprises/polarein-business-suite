/*
 * 7.3 MT-13/MT-14: what a person may see of a meeting, and audio retention dates. Pure.
 * Levels come from the meeting's page (src/server/meetings/access.ts): owner full, attendees edit, shares as given.
 */
import { atLeast, maxLevel, roleLevel, type Level } from "../access";
import type { TeamspaceRole } from "../teamspace-roles";

export type Scope = { summary: boolean; action_items: boolean; notes: boolean; transcript: boolean; audio: boolean };
export const FULL_SCOPE: Scope = { summary: true, action_items: true, notes: true, transcript: true, audio: true };
/** A share with no scope row: what a member gets by default (spec Sharing logic 3). */
export const MEMBER_DEFAULT: Scope = { summary: true, action_items: true, notes: false, transcript: true, audio: false };
/** A guest (client) share's defaults: summary and action items only. */
export const CLIENT_DEFAULT: Scope = { summary: true, action_items: true, notes: false, transcript: false, audio: false };

/** What page-context "follow" shows: the summary and action items only. */
export const CONTEXT_VIEW: Scope = { summary: true, action_items: true, notes: false, transcript: false, audio: false };

export type ScopeRow = { includeActionItems: boolean; includeNotes: boolean; includeTranscript: boolean; includeAudio: boolean };
export const scopeOf = (r: ScopeRow): Scope => ({ summary: true, action_items: r.includeActionItems, notes: r.includeNotes, transcript: r.includeTranscript, audio: r.includeAudio });

/** Parts a share row switches beyond Scope: the agenda, the join link and the attendee names. Everyone but a scoped share sees them. */
export type Reveal = { agenda: boolean; join_link: boolean; attendees: boolean };
export const REVEAL_ALL: Reveal = { agenda: true, join_link: true, attendees: true };
export const revealOf = (r: { includeAgenda: boolean; includeJoinLink: boolean; includeAttendees: boolean }): Reveal => ({ agenda: r.includeAgenda, join_link: r.includeJoinLink, attendees: r.includeAttendees });
/** Owner and attendees see all; a share shows what its row switches on (no row: all); context grants show all. */
export function meetingReveal(input: { isOwner: boolean; isAttendee: boolean; shares: (Reveal | null)[]; context?: boolean }): Reveal {
  if (input.isOwner || input.isAttendee || input.context) return REVEAL_ALL;
  const rows = input.shares.map((r) => r ?? REVEAL_ALL);
  return { agenda: rows.some((r) => r.agenda), join_link: rows.some((r) => r.join_link), attendees: rows.some((r) => r.attendees) };
}

/**
 * Whether the meeting's page body (the notes page) may be handed over. It holds the action items, the facts noted from the
 * talk and the names of people in it; never the transcript lines, the agenda, the join link or the audio. A member loses it
 * only when the action items were left out. A guest also needs the transcript and the names, since the facts come from them.
 */
export const bodyShown = (scope: Scope, reveal: Reveal, guest: boolean) => scope.action_items && (!guest || (scope.transcript && reveal.attendees));

/** The highest level an organisation lets a client (guest) have; a guest's level is clipped to it. */
export const capLevel = (l: Level | null, max: Level): Level | null => (l && !atLeast(max, l) ? max : l);

/** Parts of a meeting a client sees with this scope: for the "View as client" preview. */
export function clientParts(scope: Scope, reveal: Reveal) {
  return [
    { id: "summary", label: "Summary", on: scope.summary },
    { id: "action_items", label: "Action items", on: scope.action_items },
    { id: "agenda", label: "Agenda", on: reveal.agenda },
    { id: "join_link", label: "Join link", on: reveal.join_link },
    { id: "attendees", label: "Attendee names", on: reveal.attendees },
    { id: "notes", label: "Enhanced notes", on: scope.notes },
    { id: "transcript", label: "Transcript", on: scope.transcript },
    { id: "audio", label: "Audio", on: scope.audio },
  ] as const;
}

/**
 * The parts a person sees. Owner and attendees see everything (their own notepad only — "notes" here means the
 * owner's enhanced notes); share recipients get the union of their shares' scopes.
 */
export function meetingScope(input: { isOwner: boolean; isAttendee: boolean; shares: (Scope | null)[]; guest: boolean; context?: Scope | null }): Scope | null {
  if (input.isOwner || input.isAttendee) return FULL_SCOPE;
  if (!input.shares.length && !input.context) return null;
  const out: Scope = { summary: true, action_items: false, notes: false, transcript: false, audio: false };
  for (const s of input.context ? [...input.shares, input.context] : input.shares) {
    const v = s ?? (input.guest ? CLIENT_DEFAULT : MEMBER_DEFAULT);
    out.action_items ||= v.action_items;
    out.notes ||= v.notes;
    out.transcript ||= v.transcript;
    out.audio ||= v.audio;
  }
  return out;
}

/** Owner full; an attendee who is an active member edit; else the page share's level, capped at edit (full is the owner's). */
export function meetingLevel(input: { isOwner: boolean; isAttendee: boolean; shareLevel: Level | null; contextLevel?: Level | null }): Level | null {
  if (input.isOwner) return "full";
  if (input.isAttendee) return "edit";
  const l = maxLevel(input.shareLevel, input.contextLevel);
  if (!l) return null;
  return l === "full" ? "edit" : l;
}

export type ContextType = "teamspace" | "page" | "client" | "calendar_event" | "personal";

/**
 * What the meeting's context grants (build plan 4.3). Only when context_access is "follow", never to a guest
 * (users.role = guest) and never to a teamspace guest member. Teamspace: the member's role level capped at edit,
 * the member-default scope. Page or client: view, summary and action items. Calendar event and personal: nothing.
 */
export function contextGrant(input: { type: ContextType; access: "follow" | "invitees_only"; guest: boolean; teamspaceRole?: TeamspaceRole | null; memberLevel?: Level | null; pageLevel?: Level | null }): { level: Level; scope: Scope } | null {
  if (input.guest || input.access !== "follow") return null;
  if (input.type === "teamspace") {
    let l = roleLevel(input.teamspaceRole);
    // 7.6 AC-3: the teamspace's member level caps what its non-owners get from the role.
    if (l && input.memberLevel && input.teamspaceRole !== "owner" && !atLeast(input.memberLevel, l)) l = input.memberLevel;
    return l ? { level: l === "full" ? "edit" : l, scope: MEMBER_DEFAULT } : null;
  }
  if ((input.type === "page" || input.type === "client") && input.pageLevel) return { level: "view", scope: CONTEXT_VIEW };
  return null;
}

/**
 * The default for "Everyone with access to <page> can open this meeting" (decision 3): on for internal pages and
 * rows, off when the page is shared with a guest/client or restricted (salary tables) and for client contexts.
 */
export function defaultContextAccess(input: { type: ContextType; sharedWithGuest?: boolean; restricted?: boolean }): "follow" | "invitees_only" {
  if (input.type === "teamspace") return "follow";
  if (input.type === "page") return input.sharedWithGuest || input.restricted ? "invitees_only" : "follow";
  return "invitees_only";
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
 * `ready`: the recording is finished, or failed and waiting with its audio.
 */
export function reminderAction(r: { deleteAfter: string | null; deleteStatus: string; lastRemindedAt: Date | null; ready: boolean }, today: string, reminderDays: number, now: Date) {
  if (!r.ready || !r.deleteAfter || r.deleteStatus === "deleted" || r.deleteAfter > today) return { due: false, remind: false, first: false };
  const remind = !r.lastRemindedAt || now.getTime() - r.lastRemindedAt.getTime() >= reminderDays * 86_400_000 - 60_000;
  return { due: true, remind, first: !r.lastRemindedAt };
}
