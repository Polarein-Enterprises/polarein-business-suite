/*
 * 7.3 MT-19: "Ask across meetings". Retrieval is plain keyword scoring over the summaries and transcript lines of
 * meetings the person may open (pgvector isn't installed, so no embeddings); the answer is written by Claude from at
 * most 20 numbered passages and must cite them. No hit says "I couldn't find that"; no AI key still shows the matching
 * passages with an add-key note. Salary or other restricted pages' meetings never reach a prompt. Clients can't ask.
 */
import { sql } from "drizzle-orm";
import { z } from "zod";
import { askRequest, askTerms, NOT_FOUND_ANSWER, parseAnswer, termScore, type Passage } from "../../lib/meetings/ask";
import { clock } from "../../lib/meetings/transcript";
import { db } from "../db";
import { aiConfigured, callTool, ClaudeError } from "./ai";
import { MeetingError, meetingAccessMany, pageLevel, visibilityOf, visibleSql, workspaceMeta, type User } from "./core";

export const askSchema = z.object({ question: z.string().trim().min(3, "Ask a question of at least a few words.").max(300), from: z.iso.date().optional(), to: z.iso.date().optional(), meetingId: z.uuid().optional() });

export type AskResult =
  | { status: "answer"; answer: string; sources: Passage[] }
  | { status: "none"; message: string }
  | { status: "needs_key"; message: string; sources: Passage[] }
  | { status: "failed"; message: string; sources: Passage[] };

const MAX_PASSAGES = 20;

export async function askMeetings(user: User, raw: unknown, fetchImpl?: typeof fetch): Promise<AskResult> {
  const { question, from, to, meetingId } = askSchema.parse(raw);
  if (user.role === "guest") throw new MeetingError("FORBIDDEN", "Asking across meetings isn't available to guests.");
  const { settings, timeZone } = await workspaceMeta(user.workspaceId);
  if (settings.askEnabled === false) throw new MeetingError("FORBIDDEN", "An admin turned off asking across meetings.");
  const terms = askTerms(question);
  if (!terms.length) return { status: "none", message: NOT_FOUND_ANSWER };
  const vis = await visibilityOf(user);
  const range = sql`${from ? sql`and m.held_at >= (${from}::date)::timestamp at time zone ${timeZone}` : sql``} ${to ? sql`and m.held_at < (${to}::date + 1)::timestamp at time zone ${timeZone}` : sql``} ${meetingId ? sql`and m.id = ${meetingId}` : sql``}`;
  const likes = (col: ReturnType<typeof sql.raw>) => sql.join(terms.map((t) => sql`${col} ilike ${`%${t.replace(/[\\%_]/g, (c) => `\\${c}`)}%`}`), sql` or `);
  const score = sql.join(terms.map((t) => sql`(s.text ilike ${`%${t.replace(/[\\%_]/g, (c) => `\\${c}`)}%`})::int`), sql` + `);
  const [segs, sums] = await Promise.all([
    db.execute<{ id: string; meeting_id: string; title: string; held_at: Date; text: string; start_ms: number; speaker_label: string; score: number }>(sql`
      select s.id, m.id as meeting_id, p.title, m.held_at, s.text, s.start_ms, s.speaker_label, (${score}) as score
      from transcript_segments s join transcripts t on t.id = s.transcript_id join meetings m on m.id = t.meeting_id join pages p on p.id = m.id
      where m.workspace_id = ${user.workspaceId} and p.deleted_at is null and not s.is_suppressed and ${visibleSql(user, vis)} ${range}
        and (${likes(sql.raw("s.text"))})
      order by score desc, m.held_at desc, s.start_ms limit 60`),
    db.execute<{ meeting_id: string; title: string; held_at: Date; body: string }>(sql`
      select m.id as meeting_id, p.title, m.held_at,
        concat_ws(' ', x.tldr, x.overview, (select string_agg(e->>'text', ' ') from jsonb_array_elements(x.key_points || x.decisions) e), (select string_agg(i->>'text', ' ') from jsonb_array_elements(x.sections) sc, jsonb_array_elements(sc->'items') i)) as body
      from meeting_summaries x join meetings m on m.id = x.meeting_id join pages p on p.id = m.id
      where x.is_current and m.workspace_id = ${user.workspaceId} and p.deleted_at is null and ${visibleSql(user, vis)} ${range}
        and (${likes(sql.raw("concat_ws(' ', x.tldr, x.overview, x.key_points::text, x.decisions::text, x.sections::text)"))})
      order by m.held_at desc limit 30`),
  ]);
  const cands = [
    ...[...sums].map((r) => ({ meetingId: r.meeting_id, title: r.title, heldAt: new Date(r.held_at), text: r.body.slice(0, 700), atMs: null as number | null, segmentId: null as string | null, score: termScore(r.body, terms) + 0.5, kind: "summary" as const })),
    ...[...segs].map((r) => ({ meetingId: r.meeting_id, title: r.title, heldAt: new Date(r.held_at), text: r.text.slice(0, 500), atMs: Number(r.start_ms), segmentId: r.id, score: Number(r.score), kind: "transcript" as const })),
  ].sort((a, b) => b.score - a.score);
  // Per meeting: the person's transcript scope, and no restricted linked page (salary tables never go to a prompt).
  const ok = new Map<string, { transcript: boolean; blocked: boolean }>();
  const passages: Passage[] = [];
  const access = await meetingAccessMany(user, cands.map((c) => c.meetingId));
  for (const c of cands) {
    if (passages.length >= MAX_PASSAGES) break;
    let g = ok.get(c.meetingId);
    if (!g) {
      const a = access.get(c.meetingId);
      const linked = a?.meeting.linkedPageId ? await pageLevel(user, a.meeting.linkedPageId) : null;
      g = { transcript: Boolean(a?.scope.transcript), blocked: !a || Boolean(linked?.restricted) };
      ok.set(c.meetingId, g);
    }
    if (g.blocked || (c.kind === "transcript" && !g.transcript)) continue;
    passages.push({ n: passages.length + 1, meetingId: c.meetingId, title: c.title || "Untitled meeting", heldAt: c.heldAt.toISOString(), text: c.kind === "transcript" ? `${clock(c.atMs ?? 0)} ${c.text}` : c.text, atMs: c.atMs, segmentId: c.segmentId });
  }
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
