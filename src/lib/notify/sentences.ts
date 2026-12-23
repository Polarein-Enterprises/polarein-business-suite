/*
 * The fixed sentences of 7.7 (names and titles only, never comment, block or cell text) and the push payload built from them.
 * Pure: no database, no server imports.
 */

export type NotifyEvent =
  | "mention.created" | "comment.created" | "comment.resolved" | "comment.reopened" | "row.person_added"
  | "review.requested" | "review.completed" | "form.submitted" | "teamspace.member_added"
  | "meeting.added" | "meeting.started" | "summary.ready" | "summary.failed" | "notes.enhanced"
  | "table.recompute_failed" | "user.removed"
  /** 7.9: a rule's alert (actor: the rule's name; title: the row's), and a rule that stopped working (actor: the rule's name). */
  | "alert.fired" | "alert.broken"
  | "workflow.approval" | "workflow.broken";

export type SentenceInput = {
  /** Person's name, or an actor label such as "Website enquiry form". */
  actor?: string | null;
  /** Page, row, table, meeting or form title (a token name for user.removed). */
  title?: string | null;
  /** How many alerts a folded item stands for. */
  count?: number;
  /** review.completed, and form.submitted when the form's table is full. */
  outcome?: "approved" | "changes_requested" | "full";
  /** Push text can hide titles ("in a page"). */
  hideTitle?: boolean;
};

export const NO_ACTOR = "Someone";
const NOUN: Record<NotifyEvent, string> = {
  "mention.created": "a page", "comment.created": "a page", "comment.resolved": "a page", "comment.reopened": "a page", "row.person_added": "a task",
  "review.requested": "a page", "review.completed": "a page", "form.submitted": "a form", "teamspace.member_added": "a teamspace",
  "meeting.added": "a meeting", "meeting.started": "a meeting", "summary.ready": "a meeting", "summary.failed": "a meeting", "notes.enhanced": "a meeting",
  "table.recompute_failed": "a table", "user.removed": "a token", "alert.fired": "a row", "alert.broken": "an alert", "workflow.approval": "a row", "workflow.broken": "a workflow",
};

/** 7.8: the recipient's words, from `translator(language, "events")` (messages/en/events.json). Without one the sentence is today's English. */
export type Words = (key: string, values?: Record<string, string | number>) => string;

/** One line of plain text: control characters and runs of space collapse, then cut at `max` characters. */
export function clean(s: string | null | undefined, max: number): string {
  const t = (s ?? "").replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim();
  const chars = Array.from(t);
  return chars.length > max ? `${chars.slice(0, Math.max(1, max - 1)).join("").trimEnd()}…` : t;
}

const ACTOR_MAX = 80;
const TITLE_MAX = 120;

export function sentence(event: NotifyEvent, i: SentenceInput = {}, max = { actor: ACTOR_MAX, title: TITLE_MAX }, t?: Words): string {
  if (!Object.hasOwn(NOUN, event)) return undefined as never; // an event this version does not know: the caller words it
  const actor = clean(i.actor, max.actor) || (t ? t("someone") : NO_ACTOR);
  const title = (!i.hideTitle && clean(i.title, max.title)) || (t ? t(`noun.${NOUN[event].split(" ")[1]}`) : NOUN[event]);
  const n = Math.max(1, Math.floor(i.count ?? 1));
  if (t) return t(event === "review.completed" && i.outcome === "changes_requested" ? "changes_requested" : event === "form.submitted" && i.outcome === "full" ? "form_full" : event.replace(".", "_"), { actor, title, count: n });
  switch (event) {
    case "mention.created": return `${actor} mentioned you in ${title}`;
    case "comment.created": return n > 1 ? `${actor} commented ${n} times on ${title}` : `${actor} commented on ${title}`;
    case "comment.resolved": return `${actor} resolved your thread on ${title}`;
    case "comment.reopened": return `${actor} reopened your thread on ${title}`;
    case "row.person_added": return n > 1 ? `${actor} assigned you ${n} tasks` : `${actor} assigned you to ${title}`;
    case "review.requested": return n > 1 ? `${actor} asked you to review ${n} pages` : `${actor} asked you to review ${title}`;
    case "review.completed": return i.outcome === "changes_requested" ? `${actor} asked for changes on ${title}` : `${actor} approved ${title}`;
    case "form.submitted": return i.outcome === "full" ? `${title} can't take answers: its table is full` : n > 1 ? `${n} new answers on ${title}` : `New answer on ${title}`;
    case "teamspace.member_added": return `You were added to ${title}`;
    case "meeting.added": return `${actor} added you to the meeting ${title}`;
    case "meeting.started": return `${title} has started`;
    case "summary.ready": return `Notes are ready for ${title}`;
    case "summary.failed": return `Notes for ${title} could not be made`;
    case "notes.enhanced": return `Enhanced notes are ready for ${title}`;
    case "table.recompute_failed": return `A calculation in ${title} stopped. Open the table to recalculate.`;
    case "user.removed": return `API token ${title} is paused because ${actor} left`;
    case "alert.fired": return `${actor}: ${title}`;
    case "alert.broken": return `The alert ${actor} stopped working`;
    case "workflow.approval": return `${actor} needs your approval for ${title}`;
    case "workflow.broken": return `The workflow ${actor} stopped working`;
  }
}

export type PushPayload = { n: string; url: string; title: string; body: string };
export const PUSH_MAX_BYTES = 400;
const bytes = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).length;

/**
 * The push message: a fixed sentence and `/inbox?n=<id>`, nothing else. `n` is a uuid (anything else is refused, so no
 * caller can smuggle text into the url). The names are shortened until the JSON is under 400 bytes.
 */
export function buildPushPayload(
  n: { id: string; event: NotifyEvent; actor?: string | null; title?: string | null; count?: number; outcome?: SentenceInput["outcome"] },
  prefs: { hideTitles?: boolean } = {},
  t?: Words,
): PushPayload {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(n.id)) throw new Error("buildPushPayload: id must be a uuid");
  const make = (actor: number, title: number): PushPayload => ({
    n: n.id,
    url: `/inbox?n=${n.id}`,
    title: "Polarein",
    body: sentence(n.event, { actor: n.actor, title: n.title, count: n.count, outcome: n.outcome, hideTitle: prefs.hideTitles }, { actor, title }, t),
  });
  for (let a = ACTOR_MAX, t = TITLE_MAX; ; a = Math.max(1, a - 10), t = Math.max(1, t - 10)) {
    const p = make(a, t);
    if (bytes(p) <= PUSH_MAX_BYTES || (a === 1 && t === 1)) return p; // at 1 character each the JSON is about 200 bytes
  }
}
