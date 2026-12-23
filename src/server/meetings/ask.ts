/*
 * 7.3 MT-19: "Ask across meetings". Retrieval is word scoring (src/lib/meetings/ask.ts: rare words, folding, synonyms,
 * closeness, the kinds asked for) over three kinds of passage from meetings the person may open: transcript lines with
 * the line before and after, the parts of the notes (each decision, key point, open question and discussion point by
 * itself, at its moment) and action items with owner, due date and state. pgvector isn't installed, so no embeddings.
 * Each part follows the person's scope on that meeting. Time words ("last week") narrow the range in the organisation's
 * time zone. The answer is written by Claude from at most 24 numbered passages and must cite them. No hit says "I couldn't
 * find that"; no AI key still shows the passages. Meetings of restricted pages never reach a prompt. Clients can't ask.
 */
import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { askQuery, askRequest, NOT_FOUND_ANSWER, parseAnswer, rank, stateFit, type AskKind, type AskQuery, type AskRange, type ItemState, type Passage } from "../../lib/meetings/ask";
import { dayIn } from "../../lib/meetings/routing";
import { clock } from "../../lib/meetings/transcript";
import { db } from "../db";
import type { NoteListItem, NoteSection, NoteTopic, SummaryPoint } from "../db/schema";
import { taskRows } from "./task-rows";
import { aiConfigured, callTool, ClaudeError } from "./ai";
import { MeetingError, meetingAccessMany, shareHolderSql, visibilityOf, visibleSql, workspaceMeta, type User } from "./core";

export const askSchema = z.object({ question: z.string().trim().min(3, "Ask a question of at least a few words.").max(300), from: z.iso.date().optional(), to: z.iso.date().optional(), meetingId: z.uuid().optional() });

export type AskResult =
  | { status: "answer"; answer: string; sources: Passage[] }
  | { status: "none"; message: string }
  | { status: "needs_key"; message: string; sources: Passage[] }
  | { status: "failed"; message: string; sources: Passage[] };

const MAX_PASSAGES = 24;
const MAX_PER_MEETING = 8;
const MAX_CHARS = 9000;
/** Transcript hits that get their neighbouring lines. */
const MAX_WINDOWS = 40;
/** Action items read for one question. */
const MAX_ITEMS = 400;
/** A question of only short words ("what about 42") can't use the trigram index, so it reads the lines of this many days. */
const SHORT_WORD_DAYS = 180;

const uuids = (ids: string[]) => sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `);
const like = (stem: string) => `%${stem.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/** Which of these pages are restricted, by themselves or through a page above (salary tables): their meetings stay out. */
export async function restrictedPages(user: User, pageIds: (string | null)[]): Promise<Set<string>> {
  const ids = [...new Set(pageIds.filter((x): x is string => Boolean(x)))];
  if (!ids.length) return new Set();
  const rows = await db.execute<{ root: string }>(sql`
    with recursive up as (
      select id as root, parent_id, access_restricted, 0 as depth from pages where id in (${uuids(ids)}) and workspace_id = ${user.workspaceId}
      union all
      select up.root, p.parent_id, p.access_restricted, up.depth + 1 from pages p join up on p.id = up.parent_id where up.depth < 100
    ) select root from up group by root having bool_or(access_restricted)`);
  return new Set([...rows].map((r) => r.root));
}

type Cand = { meetingId: string; title: string; at: number; text: string; kind: AskKind; atMs: number | null; segmentId: string | null; transcriptId?: string; state?: ItemState; overdue?: boolean; owner?: string | null; due?: string | null; score: number };
type Summ = { meeting_id: string; title: string; held_at: Date; tldr: string | null; overview: string | null; key_points: SummaryPoint[]; decisions: SummaryPoint[]; open_questions: NoteListItem[]; topics: NoteTopic[]; sections: NoteSection[] };

/** The notes as passages: one per decision, key point, open question and discussion point, each with the line it came from. */
function summaryParts(r: Summ): Omit<Cand, "score">[] {
  const base = { meetingId: r.meeting_id, title: r.title, at: new Date(r.held_at).getTime(), atMs: null };
  const point = (kind: AskKind, p: { text?: string; segment_ids?: string[]; sub?: string[] }, lead = "") => (typeof p?.text === "string" && p.text.trim() ? [{ ...base, kind, text: `${lead}${[p.text, ...(Array.isArray(p.sub) ? p.sub : [])].join("; ")}`.slice(0, 500), segmentId: p.segment_ids?.[0] ?? null }] : []);
  const list = <T,>(v: T[] | null) => (Array.isArray(v) ? v : []);
  const gist = [r.tldr, r.overview].filter(Boolean).join(" ").slice(0, 600);
  return [
    ...(gist ? [{ ...base, kind: "summary" as const, text: gist, segmentId: null }] : []),
    ...list(r.decisions).flatMap((p) => point("decision", p)),
    ...list(r.key_points).flatMap((p) => point("keypoint", p)),
    ...list(r.open_questions).flatMap((p) => point("question", p)),
    ...list(r.topics).flatMap((t) => list(t.points).flatMap((p) => point("discussion", p, t.title ? `${t.title}: ` : ""))),
    ...list(r.sections).flatMap((s) => list(s.items).flatMap((p) => point("discussion", p, s.title ? `${s.title}: ` : ""))),
  ];
}

export async function askMeetings(user: User, raw: unknown, fetchImpl?: typeof fetch, now = new Date()): Promise<AskResult> {
  const { question, from, to, meetingId } = askSchema.parse(raw);
  if (user.role === "guest") throw new MeetingError("FORBIDDEN", "Asking across meetings isn't available to guests.");
  const { settings, timeZone } = await workspaceMeta(user.workspaceId);
  if (settings.askEnabled === false) throw new MeetingError("FORBIDDEN", "An admin turned off asking across meetings.");
  const q = askQuery(question, now, timeZone);
  if (!q.concepts && !q.list) return { status: "none", message: NOT_FOUND_ANSWER };
  // Dates the person picked win over the question's time words; with nothing in the named days, look everywhere.
  const named = !from && !to ? q.range : null;
  let passages = await retrieve(user, q, { from: named?.from ?? from, to: named?.to ?? to }, meetingId, timeZone, now);
  if (!passages.length && named) passages = await retrieve(user, q, {}, meetingId, timeZone, now);
  if (!passages.length) return { status: "none", message: NOT_FOUND_ANSWER };
  if (!(await aiConfigured(user.workspaceId))) return { status: "needs_key", message: "Writing an answer needs an Anthropic key. These are the passages that match your question.", sources: passages };
  try {
    const { input } = await callTool(user.workspaceId, askRequest(settings.summaryModel, question, passages), fetchImpl);
    const r = parseAnswer(input, passages);
    return r ? { status: "answer", answer: r.answer, sources: r.cited } : { status: "none", message: NOT_FOUND_ANSWER };
  } catch (e) {
    return { status: "failed", message: e instanceof ClaudeError ? e.message : "The answer couldn't be written. Try again.", sources: passages };
  }
}

/** The passages for a question, best first, numbered. Every query stays inside visibleSql; scopes are judged per meeting. */
async function retrieve(user: User, q: AskQuery, days: Partial<AskRange>, meetingId: string | undefined, timeZone: string, now: Date): Promise<Passage[]> {
  const vis = await visibilityOf(user);
  const range = sql`${days.from ? sql`and m.held_at >= (${days.from}::date)::timestamp at time zone ${timeZone}` : sql``} ${days.to ? sql`and m.held_at < (${days.to}::date + 1)::timestamp at time zone ${timeZone}` : sql``} ${meetingId ? sql`and m.id = ${meetingId}` : sql``}`;
  const open = sql`m.workspace_id = ${user.workspaceId} and p.deleted_at is null and ${visibleSql(user, vis)} ${range}`;
  // One pattern list per concept: the folded word finds its other forms ("decid" finds decide, decided). ILIKE, not a
  // regular expression: the trigram index serves both, and ILIKE is about ten times cheaper for each line it looks at.
  const pats = (c?: number) => [...new Set(q.terms.filter((t) => c === undefined || t.concept === c).map((t) => like(t.stem.length >= 3 ? t.stem : t.word)))];
  const concepts = Array.from({ length: q.concepts }, (_, c) => pats(c));
  const has = (col: SQL, list: string[]) => sql`(${sql.join(list.map((x) => sql`${col} ilike ${x}`), sql` or `)})`;
  const any = (col: SQL) => has(col, pats());
  const today = dayIn(now, timeZone);

  /*
   * Transcript lines: only meetings whose transcript the person was given (owner, attendee, or a share that includes it;
   * a context grant never does), so a hidden transcript can't crowd out the others. Weighted by how rare each word is
   * among all matching lines, then the best 150 are scored closely.
   */
  const text = sql.raw("s.text");
  const transcriptOpen = sql`(m.owner_user_id = ${user.id} or exists (select 1 from meeting_attendees a where a.meeting_id = m.id and a.user_id = ${user.id})
    or exists (select 1 from page_shares s left join meeting_share_scopes sc on sc.share_id = s.id where s.page_id = m.id and (s.user_id = ${user.id} ${shareHolderSql(user, vis)}) and (sc.share_id is null or sc.include_transcript) and (sc.expires_at is null or sc.expires_at > now()) and (s.expires_at is null or s.expires_at > now())))`;
  const pat = (t: { stem: string; word: string }) => like(t.stem.length >= 3 ? t.stem : t.word);
  const lineHas = (list: string[]) => sql`(l.lt like any (array[${sql.join(list.map((x) => sql`${x}`), sql`, `)}]::text[]))::int`;
  type Seg = { id: string; transcript_id: string; meeting_id: string; title: string; held_at: Date; text: string; start_ms: number };
  // `found` picks the lines through the trigram index; the concepts (synonyms too) are then counted on the lowered line, once.
  // A pattern under three characters ("2" of "phase 2") has no trigram: beside a longer word it would make the search read
  // every line, so the longer words find the lines and the short one only counts in the scoring. Alone, it reads recent meetings.
  const long = (x: string) => x.replace(/\\(.)/g, "$1").length - 2 >= 3;
  const segsOf = (given: string[], found = given.some(long) ? given.filter(long) : given) =>
    db.execute<Seg>(sql`
      with c as materialized (
        select s.id, m.id as meeting_id, m.held_at, s.start_ms, ${sql.join(concepts.map((c, i) => sql`${lineHas(c)} as ${sql.raw(`b${i}`)}`), sql`, `)}
        from transcript_segments s join transcripts t on t.id = s.transcript_id join meetings m on m.id = t.meeting_id join pages p on p.id = m.id
          cross join lateral (select lower(s.text) as lt offset 0) l
        where ${open} and ${transcriptOpen} and not s.is_suppressed and ${has(text, found)} ${found.some(long) ? sql`` : sql`and m.held_at >= ${new Date(now.getTime() - SHORT_WORD_DAYS * 86_400_000).toISOString()}::timestamptz`}
      ), d as (select count(*)::float as n, ${sql.join(concepts.map((_, i) => sql.raw(`greatest(sum(b${i}), 1)::float as d${i}`)), sql`, `)} from c),
      best as (select c.id, c.meeting_id, c.held_at, (${sql.join(concepts.map((_, i) => sql.raw(`c.b${i} * ln(1 + d.n / d.d${i})`)), sql` + `)}) as sc from c, d order by sc desc, c.held_at desc, c.start_ms limit 150)
      select s.id, s.transcript_id, b.meeting_id, p.title, b.held_at, s.text, s.start_ms from best b join transcript_segments s on s.id = b.id join pages p on p.id = b.meeting_id`);
  // The words asked find the lines; their synonyms alone are looked for only when that finds little.
  const asked = [...new Set(q.terms.filter((t) => t.weight === 1).map(pat))];
  const other = [...new Set(q.terms.filter((t) => t.weight < 1).map(pat))].filter((x) => !asked.includes(x));
  const segsQ = q.concepts ? segsOf(asked).then(async (rows) => (rows.length < 20 && other.length ? [...rows, ...(await segsOf(other)).filter((r) => !rows.some((x) => x.id === r.id))] : [...rows])) : Promise.resolve<Seg[]>([]);
  const body = sql.raw("concat_ws(' ', x.tldr, x.overview, x.key_points::text, x.decisions::text, x.open_questions::text, x.topics::text, x.sections::text)");
  const sumsQ =
    q.concepts || q.list === "decision" || q.list === "question"
      ? db.execute<Summ>(sql`
          select m.id as meeting_id, p.title, m.held_at, x.tldr, x.overview, x.key_points, x.decisions, x.open_questions, x.topics, x.sections
          from meeting_summaries x join meetings m on m.id = x.meeting_id join pages p on p.id = m.id
          where x.is_current and ${open} ${q.concepts ? sql`and (${any(body)})` : sql``}
          order by ${q.concepts ? sql`(${sql.join(concepts.map((c) => sql`(${has(body, c)})::int`), sql` + `)}) desc,` : sql``} m.held_at desc limit 80`)
      : Promise.resolve([]);
  // Listing ("which tasks are overdue"): the state asked for and the order shown are applied before the limit, so an old
  // overdue item isn't cut off by newer finished ones. A sent item may be finished in its task row, which is judged below.
  const late = sql`(i.done_at is null and i.due_date < ${today}::date)`;
  const listState = q.state === "done" ? sql`and (i.done_at is not null or (i.status = 'sent' and i.task_row_id is not null))` : q.state === "overdue" ? sql`and ${late}` : q.state === "open" ? sql`and i.done_at is null` : sql``;
  const listOrder = sql`${late} desc nulls last, (i.done_at is null) desc,`;
  const itemText = sql.raw("concat_ws(' ', i.text, i.detail, i.owner_name, u.name)");
  const itemsQ =
    q.concepts || q.list === "action"
      ? db.execute<{ id: string; meeting_id: string; title: string; held_at: Date; text: string; detail: string | null; owner: string | null; due_date: string | null; due_text: string | null; status: string; done: boolean; task_row_id: string | null; seg: string | null; start_ms: number | null }>(sql`
          select i.id, m.id as meeting_id, p.title, m.held_at, i.text, i.detail, coalesce(u.name, i.owner_name) as owner, i.due_date, i.due_text, i.status, i.done_at is not null as done, i.task_row_id, i.source_segment_ids[1] as seg, i.source_start_ms as start_ms
          from meeting_action_items i join meetings m on m.id = i.meeting_id join pages p on p.id = m.id left join users u on u.id = i.owner_user_id
          where i.status <> 'dismissed' and ${open} ${q.concepts ? sql`and (${any(itemText)})` : listState}
          order by ${q.concepts ? sql`` : listOrder} m.held_at desc, i.position collate "C" limit ${MAX_ITEMS}`)
      : Promise.resolve([]);
  const [segs, sums, items] = await Promise.all([segsQ, sumsQ, itemsQ]);

  // Per meeting: the person's scope on each part, and no restricted linked page (salary tables never go to a prompt).
  const access = await meetingAccessMany(user, [...segs, ...sums, ...items].map((r) => r.meeting_id));
  const closed = await restrictedPages(user, [...access.values()].map((a) => a.meeting.linkedPageId));
  const scope = (id: string) => {
    const a = access.get(id);
    return a && !(a.meeting.linkedPageId && closed.has(a.meeting.linkedPageId)) ? a.scope : null;
  };
  // An item sent to a task is done when its row's status is "complete", for people who can open the row and see that column.
  const seen = [...items].filter((r) => scope(r.meeting_id)?.action_items);
  const tasks = await taskRows(user, seen.map((r) => (!r.done && r.status === "sent" ? r.task_row_id : null)));
  const cands: Omit<Cand, "score">[] = [
    ...[...segs].filter((r) => scope(r.meeting_id)?.transcript).map((r) => ({ meetingId: r.meeting_id, title: r.title, at: new Date(r.held_at).getTime(), text: r.text.slice(0, 500), kind: "transcript" as const, atMs: Number(r.start_ms), segmentId: r.id, transcriptId: r.transcript_id })),
    ...[...sums].filter((r) => scope(r.meeting_id)?.summary).flatMap(summaryParts),
    ...seen.map((r) => {
      const task = r.task_row_id ? tasks.get(r.task_row_id) : undefined;
      const state: ItemState = r.done || task?.done ? "done" : r.status === "sent" ? "sent" : "open";
      return { meetingId: r.meeting_id, title: r.title, at: new Date(r.held_at).getTime(), text: [r.text, r.detail].filter(Boolean).join(". ").slice(0, 500), kind: "action" as const, atMs: r.start_ms === null ? null : Number(r.start_ms), segmentId: r.seg, state, overdue: state !== "done" && Boolean(r.due_date && r.due_date < today), owner: r.owner, due: r.due_date ?? r.due_text };
    }),
  ];
  let ranked: Cand[];
  if (q.concepts) {
    // The owner is part of what an action item says ("what is Rohit doing"), so it is scored with the text.
    ranked = rank(q, cands.map((c) => ({ ...c, plain: c.text, text: c.kind === "action" && c.owner ? `${c.text} (${c.owner})` : c.text }))).map(({ plain, ...s }) => ({ ...s, text: plain }));
  } else {
    // Nothing to search for: the kind asked for, in the range, newest first (overdue, then open, before done).
    const order = (c: Omit<Cand, "score">) => (c.overdue ? 2 : c.state === "done" ? 0 : 1);
    ranked = cands.filter((c) => c.kind === q.list && (c.kind !== "action" || stateFit(q, c))).map((c) => ({ ...c, score: order(c) })).sort((a, b) => b.score - a.score || b.at - a.at);
  }
  ranked = await withContext(ranked);

  const picked: Cand[] = [];
  const per = new Map<string, number>();
  let chars = 0;
  for (const c of ranked) {
    if (picked.length >= MAX_PASSAGES) break;
    const n = per.get(c.meetingId) ?? 0;
    if ((!meetingId && n >= MAX_PER_MEETING) || chars + c.text.length > MAX_CHARS) continue;
    per.set(c.meetingId, n + 1);
    chars += c.text.length;
    picked.push(c);
  }
  // A part of the notes opens at the line it came from, for people who have the transcript.
  const refs = picked.filter((c) => c.kind !== "transcript" && c.segmentId && scope(c.meetingId)?.transcript);
  const starts = new Map<string, number>();
  if (refs.length) {
    const rows = await db.execute<{ id: string; meeting_id: string; start_ms: number }>(sql`select s.id, t.meeting_id, s.start_ms from transcript_segments s join transcripts t on t.id = s.transcript_id where s.id in (${uuids([...new Set(refs.map((c) => c.segmentId!))])}) and not s.is_suppressed`);
    for (const r of rows) starts.set(`${r.meeting_id}:${r.id}`, Number(r.start_ms));
  }
  return picked.map((c, i) => {
    const at = c.kind === "transcript" ? c.atMs : c.segmentId ? (starts.get(`${c.meetingId}:${c.segmentId}`) ?? null) : null;
    const base: Passage = { n: i + 1, meetingId: c.meetingId, title: c.title || "Untitled meeting", heldAt: new Date(c.at).toISOString(), day: dayIn(new Date(c.at), timeZone), text: c.text, atMs: at, segmentId: at === null ? null : c.segmentId, kind: c.kind };
    return c.kind === "action" ? { ...base, state: c.state, owner: c.owner ?? null, due: c.due ?? null } : base;
  });
}

/**
 * The best transcript hits get the line before and after (one query). Hits that share a line become one passage, which
 * opens at its best line. The rest of the order is kept.
 */
async function withContext(ranked: Cand[]): Promise<Cand[]> {
  const hits = ranked.filter((c) => c.kind === "transcript").slice(0, MAX_WINDOWS);
  if (!hits.length) return ranked;
  const near = await db.execute<{ hit: string; id: string; start_ms: number; text: string }>(sql`
    select h.id as hit, n.id, n.start_ms, n.text
    from (values ${sql.join(hits.map((h) => sql`(${h.segmentId}::uuid, ${h.transcriptId}::uuid, ${h.atMs}::bigint)`), sql`, `)}) h(id, transcript_id, start_ms)
    cross join lateral (
      (select s.id, s.start_ms, s.text from transcript_segments s where s.transcript_id = h.transcript_id and s.start_ms < h.start_ms and not s.is_suppressed order by s.start_ms desc limit 1)
      union all
      (select s.id, s.start_ms, s.text from transcript_segments s where s.transcript_id = h.transcript_id and s.start_ms > h.start_ms and not s.is_suppressed order by s.start_ms limit 1)
    ) n`);
  type Line = { id: string; ms: number; text: string };
  const windows = hits.map((h) => ({ hit: h, lines: new Map<string, Line>([[h.segmentId!, { id: h.segmentId!, ms: h.atMs!, text: h.text }]]), gone: false }));
  const byHit = new Map(windows.map((w) => [w.hit.segmentId!, w]));
  for (const r of near) byHit.get(r.hit)?.lines.set(r.id, { id: r.id, ms: Number(r.start_ms), text: r.text.slice(0, 240) });
  // Best first, so a weaker hit joins the stronger one's passage.
  for (let i = 0; i < windows.length; i++) {
    const w = windows[i];
    if (w.gone) continue;
    for (let merged = true; merged; ) {
      merged = false;
      for (const o of windows.slice(i + 1)) {
        if (o.gone || w.lines.size >= 6 || o.hit.transcriptId !== w.hit.transcriptId || ![...o.lines.keys()].some((id) => w.lines.has(id))) continue; // six lines at most
        for (const [id, l] of o.lines) if (!w.lines.has(id) || id === o.hit.segmentId) w.lines.set(id, l); // a hit keeps its full text
        w.hit = { ...w.hit, score: w.hit.score + 0.2 * o.hit.score };
        o.gone = merged = true;
      }
    }
  }
  const out = new Map(windows.map((w) => [w.hit.segmentId!, w]));
  return ranked
    .flatMap((c) => {
      if (c.kind !== "transcript") return [c];
      const w = out.get(c.segmentId!);
      if (!w) return [{ ...c, text: `${clock(c.atMs ?? 0)} ${c.text}` }];
      if (w.gone) return [];
      return [{ ...w.hit, text: [...w.lines.values()].sort((a, b) => a.ms - b.ms).map((l) => `${clock(l.ms)} ${l.text}`).join(" / ") }];
    })
    .sort((a, b) => Math.round((b.score - a.score) * 1000) || b.at - a.at);
}
