/*
 * The PRD routing table (7.7 SN-8) as data, and the receiver rules of `notify` that need no database (own action, clients, muted pages).
 * Access (can the person open the page) and dedupe are checked by the server.
 */
import type { NotifyCategory } from "./categories";
import type { NotifyEvent } from "./sentences";

export type Route = {
  /** Who is told, in the PRD's words (documentation; the callers resolve people). */
  who: string;
  category: NotifyCategory;
  /** Aimed at the receiver, so a muted page does not hide it. */
  directed: boolean;
  /** System items may reach the person who caused them. */
  system?: boolean;
};

export const ROUTES: Record<NotifyEvent, Route> = {
  "mention.created": { who: "The mentioned person", category: "mention", directed: true },
  "comment.created": { who: "People in the thread, then un-muted followers; never the author or a person mentioned in that comment", category: "comment", directed: false },
  "comment.resolved": { who: "The thread's starter", category: "comment", directed: false },
  "comment.reopened": { who: "The thread's starter", category: "comment", directed: false },
  "row.person_added": { who: "The added person", category: "assignment", directed: true },
  "review.requested": { who: "Each reviewer", category: "review", directed: true },
  "review.completed": { who: "The requester", category: "review", directed: true },
  "form.submitted": { who: "People in the form's Tell these people", category: "update", directed: false },
  "teamspace.member_added": { who: "The added person", category: "update", directed: false },
  "meeting.added": { who: "Attendees", category: "meeting", directed: false },
  "meeting.started": { who: "Attendees and the owner", category: "meeting", directed: false },
  "summary.ready": { who: "The person whose notes are ready", category: "meeting", directed: false },
  "summary.failed": { who: "The person whose notes failed", category: "meeting", directed: false },
  "notes.enhanced": { who: "The person whose notes are ready", category: "meeting", directed: false },
  "table.recompute_failed": { who: "Every active Admin", category: "system", directed: false, system: true },
  "user.removed": { who: "Every active Admin, if the person owned API tokens", category: "system", directed: false, system: true },
  "alert.fired": { who: "The people a 7.9 rule names, checked per person by automations/recipients.ts", category: "reminder", directed: true },
  "alert.broken": { who: "The rule's creator, or the Admins when they are gone", category: "reminder", directed: true, system: true },
  "workflow.approval": { who: "The person a 7.9 workflow asks to approve", category: "review", directed: true, system: true },
  "workflow.broken": { who: "Who published the workflow, or the Admins when they are gone", category: "reminder", directed: true, system: true },
};

/** Events a client may receive, with the extra condition that each needs (rule 3c). Clients never follow or mute. */
export const CLIENT_EVENTS = ["mention.created", "comment.created", "comment.resolved", "comment.reopened"] as const;

export type ReceiveInput = {
  event: NotifyEvent;
  /** The receiver is the person who caused the event. */
  isActor: boolean;
  /** The receiver is a client (a guest). */
  isClient: boolean;
  /** For a client: a client-visible thread they started or replied to. Ignored for mentions. */
  inOwnClientThread?: boolean;
  /** The receiver muted the page. */
  muted?: boolean;
  /** The caller aims this at the receiver even when the route is not directed. */
  aimed?: boolean;
  /** The receiver is an active Admin or Member (or a client). False for removed or disabled people. */
  active: boolean;
};
export type ReceiveResult = { ok: true } | { ok: false; reason: "inactive" | "own_action" | "client_not_allowed" | "muted" };

/** Rule 3 (a), (b), (c) and (e). Rule (d) is the server's page-access check; (f) is the dedupe key; (g) is folding.ts. */
export function mayReceive(i: ReceiveInput): ReceiveResult {
  const route = ROUTES[i.event];
  if (!i.active) return { ok: false, reason: "inactive" };
  if (i.isActor && !route.system) return { ok: false, reason: "own_action" };
  if (i.isClient) {
    // A rule's alert reaches a client only for a row in a view shared with them (recipients.ts decides that).
    if (i.event === "mention.created" || i.event === "alert.fired") return { ok: true };
    const allowed = (CLIENT_EVENTS as readonly string[]).includes(i.event) && i.inOwnClientThread === true;
    if (!allowed) return { ok: false, reason: "client_not_allowed" };
  }
  if (i.muted && !route.directed && !i.aimed) return { ok: false, reason: "muted" };
  return { ok: true };
}

/** A comment that mentions a follower gives one alert, the mention: comment receivers skip people the comment mentions. */
export function commentReceivers(o: { inThread: string[]; followers: string[]; mentioned: string[]; author: string }): string[] {
  const skip = new Set([...o.mentioned, o.author]);
  return [...new Set([...o.inThread, ...o.followers])].filter((u) => !skip.has(u));
}

/** Automatic following (rule 1). An explicit choice is never overridden. */
export type FollowMode = "following" | "not_following" | "muted";
export const AUTO_FOLLOW_EVENTS = ["page.created", "comment.created", "row.person_added"] as const;
export const autoFollowWins = (existing: FollowMode | null) => existing === null;

export const MAX_REVIEWERS = 10;
