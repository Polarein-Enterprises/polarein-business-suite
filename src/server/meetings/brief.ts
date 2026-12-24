/*
 * 7.3 "Since last time" on a planned meeting: what the earlier meetings of the same kind left behind. No AI call, only
 * what is stored. The earlier meetings, best first: the same series (PBS's own repeat, or the same repeating calendar
 * event), the same teamspace, page or client with a similar title, then the same title with people in common; held, with
 * notes, at most three. Of each the person gets only the parts they may read there (summary, action items); a meeting of
 * a restricted page stays out, as in ask.ts. Guests get nothing.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { dayIn } from "../../lib/meetings/routing";
import { db, schema } from "../db";
import { restrictedPages } from "./ask";
import { taskRows } from "./task-rows";
import { meetingAccessMany, requireMeeting, visibilityOf, visibleSql, workspaceMeta, type User } from "./core";

const { meetingSummaries } = schema;

export type BriefPoint = { text: string; href: string };
export type BriefItem = BriefPoint & { id: string; owner: string | null; due: string | null; overdue: boolean; /** The task it was sent to, when the person can open that row. */ task: { title: string; status: string | null } | null };
export type MeetingBrief = { last: { id: string; title: string; heldAt: string; line: string | null }; open: BriefItem[]; decisions: BriefPoint[]; questions: BriefPoint[] };

const MEETINGS = 3;
const MAX_OPEN = 10;
const MAX_POINTS = 5;

/** A title without numbers, dates and punctuation, so "Sprint 12 planning" is "Sprint 13 planning". */
const norm = (col: ReturnType<typeof sql>) => sql`btrim(regexp_replace(lower(${col}), '[0-9[:punct:][:space:]]+', ' ', 'g'))`;
/** A repeating Google event's occurrences share the id before "_20261224T053000Z". */
const seriesOf = (eventId: string | null) => eventId?.match(/^(.+)_\d{8}(T\d{6}Z)?$/)?.[1] ?? null;
const oneLine = (s: string | null | undefined) => {
  const t = (s ?? "").replace(/\s+/g, " ").trim();
  const first = t.match(/^.{12,}?[.!?](?=\s|$)/)?.[0] ?? t;
  return first ? (first.length > 220 ? `${first.slice(0, 219)}…` : first) : null;
};

export async function meetingBrief(user: User, meetingId: string, now = new Date()): Promise<MeetingBrief | null> {
  if (user.role === "guest") return null;
  const cur = await requireMeeting(user, meetingId, "view");
  const m = cur.meeting;
  const [vis, { timeZone }] = await Promise.all([visibilityOf(user), workspaceMeta(user.workspaceId)]);
  const series = typeof m.options.seriesId === "string" ? m.options.seriesId : null;
  const event = seriesOf(m.externalEventId);
  const title = norm(sql`${cur.title}::text`);
  const sameSeries = sql`(${series ? sql`m.options->>'seriesId' = ${series}` : sql`false`} or ${event ? sql`(starts_with(m.external_event_id, ${`${event}_`}) and m.external_event_id ~ '_[0-9]{8}(T[0-9]{6}Z)?$')` : sql`false`})`;
  const sameContext = m.contextType === "personal" || !m.contextId ? sql`false` : sql`(m.context_type = ${m.contextType} and m.context_id = ${m.contextId} and similarity(${norm(sql.raw("p.title"))}, ${title}) >= 0.5)`;
  const samePeople = sql`(${norm(sql.raw("p.title"))} = ${title} and ${title} <> '' and (m.owner_user_id = ${m.ownerUserId} or exists (
    select 1 from meeting_attendees a join meeting_attendees b on b.meeting_id = ${m.id} and (b.user_id = a.user_id or lower(b.email) = lower(a.email)) where a.meeting_id = m.id)))`;
  const found = await db.execute<{ id: string; title: string; held_at: Date }>(sql`
    select m.id, p.title, m.held_at from meetings m join pages p on p.id = m.id
    where m.workspace_id = ${user.workspaceId} and p.deleted_at is null and m.id <> ${m.id} and m.held_at < ${m.heldAt.toISOString()}::timestamptz and m.status = 'ready'
      and exists (select 1 from meeting_summaries x where x.meeting_id = m.id and x.is_current and x.status = 'ready')
      and ${visibleSql(user, vis)} and (${sameSeries} or ${sameContext} or ${samePeople})
    order by (case when ${sameSeries} then 3 when ${sameContext} then 2 else 1 end) desc, m.held_at desc limit 12`);
  if (![...found].length) return null;

  // What the person may read of each, judged by the one rule; the best three they can read the summary of.
  const access = await meetingAccessMany(user, [...found].map((r) => r.id));
  const closed = await restrictedPages(user, [...access.values()].map((a) => a.meeting.linkedPageId));
  const keep = [...found].filter((r) => {
    const a = access.get(r.id);
    return a?.scope.summary && !(a.meeting.linkedPageId && closed.has(a.meeting.linkedPageId));
  }).slice(0, MEETINGS);
  if (!keep.length) return null;
  const ids = keep.map((r) => r.id);
  const scope = (id: string) => access.get(id)!.scope;
  const withItems = ids.filter((id) => scope(id).action_items);
  const at = (id: string, segs: string[] | undefined | null, tab?: string) => (scope(id).transcript && segs?.[0] ? `/meetings/${id}?seg=${segs[0]}` : `/meetings/${id}${tab ? `?tab=${tab}` : ""}`);

  const [notes, items] = await Promise.all([
    db.select({ meetingId: meetingSummaries.meetingId, tldr: meetingSummaries.tldr, overview: meetingSummaries.overview, decisions: meetingSummaries.decisions, openQuestions: meetingSummaries.openQuestions }).from(meetingSummaries).where(and(inArray(meetingSummaries.meetingId, [ids[0]]), eq(meetingSummaries.isCurrent, true))),
    withItems.length
      ? db.execute<{ id: string; meeting_id: string; text: string; owner: string | null; due_date: string | null; due_text: string | null; status: string; task_row_id: string | null; segs: string[] }>(sql`
          select i.id, i.meeting_id, i.text, coalesce(u.name, i.owner_name) as owner, i.due_date, i.due_text, i.status, i.task_row_id, i.source_segment_ids as segs
          from meeting_action_items i left join users u on u.id = i.owner_user_id
          where i.meeting_id in (${sql.join(withItems.map((id) => sql`${id}::uuid`), sql`, `)}) and i.status <> 'dismissed' and i.done_at is null
          order by i.position collate "C"`)
      : Promise.resolve([]),
  ]);

  // Items sent to a task: the row's title and status, only where the person can open the row. "Complete" there, or the
  // row in Trash, finishes the item. Every sent row is looked at (one check for all), so none is shown open by being left out.
  const tasks = await taskRows(user, [...items].map((i) => (i.status === "sent" ? i.task_row_id : null)));

  const today = dayIn(now, timeZone);
  const order = new Map(ids.map((id, i) => [id, i]));
  const open = [...items]
    .flatMap((i): (BriefItem & { rank: number })[] => {
      const task = i.status === "sent" && i.task_row_id ? tasks.get(i.task_row_id) : undefined;
      if (task?.done || task?.trashed) return [];
      return [{ id: i.id, text: i.text, owner: i.owner, due: i.due_date ?? i.due_text, overdue: Boolean(i.due_date && i.due_date < today), href: task ? `/p/${i.task_row_id}` : at(i.meeting_id, i.segs, "actions"), task: task ? { title: task.title || i.text, status: task.status } : null, rank: order.get(i.meeting_id)! }];
    })
    // Overdue first, then by due day (none last), then the newer meeting.
    .sort((a, b) => Number(b.overdue) - Number(a.overdue) || (/^\d{4}-/.test(a.due ?? "") ? a.due! : "9").localeCompare(/^\d{4}-/.test(b.due ?? "") ? b.due! : "9") || a.rank - b.rank)
    .slice(0, MAX_OPEN)
    .map(({ rank: _rank, ...i }) => i);

  const n = notes[0];
  const points = (list: { text?: string; segment_ids?: string[] }[] | null | undefined, tab: string) =>
    (Array.isArray(list) ? list : []).flatMap((p) => (typeof p?.text === "string" && p.text.trim() ? [{ text: p.text.trim().slice(0, 300), href: at(ids[0], p.segment_ids, tab) }] : [])).slice(0, MAX_POINTS);
  return {
    last: { id: ids[0], title: keep[0].title, heldAt: new Date(keep[0].held_at).toISOString(), line: oneLine(n?.tldr) ?? oneLine(n?.overview) },
    open,
    decisions: points(n?.decisions, "notes"),
    questions: points(n?.openQuestions, "notes"),
  };
}
