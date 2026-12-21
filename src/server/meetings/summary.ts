/*
 * 7.3 MT-3/MT-4/MT-11: summaries, enhanced notes, action items, task destinations and Send to tasks.
 * The Claude calls run in the worker (server/meetings-worker.ts) through runSummary and runEnhance.
 * Only this meeting's content goes to Claude; a linked page's title is left out when it sits under a restricted
 * page (the salary tables), and nothing else from the workspace is sent.
 */
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { generateKeyBetween } from "fractional-indexing";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { fallbackContent, planErrors, planToContent, type NoteBlock } from "../../lib/meetings/enhance";
import { NOTE_KINDS, pickNoteKind, type NoteKind } from "../../lib/meetings/notes";
import { enhanceRetryDelay } from "../../lib/meetings/enhance";
import { enhanceRequest, matchActionOwner, notesRequest, parseNotes, parsePlan, PROMPT_VERSION, systemBlocks, transcriptLines, type MeetingFacts } from "../../lib/meetings/prompt";
import { mergeNotes, splitParts, withRetries } from "../../lib/meetings/parts";
import { notesBlocks } from "../../lib/meetings/notes-page";
import { speakerName, wordOverlap } from "../../lib/meetings/transcript";
import { cleanValue } from "../../lib/props/registry";
import type { Prop } from "../../lib/props/types";
import { setChecks } from "../../lib/meetings/action-blocks";
import { appendBlocks, withDoc, type AppendBlock } from "../collab-append";
import { db, schema } from "../db";
import { loadProps, nextRowNumbers, recompute } from "../table-engine";
import { aiConfigured, callTool, ClaudeError, type ClaudeUsage } from "./ai";
import { adminIds, enqueue, MeetingError, notify, pageLevel, requireMeeting, workspaceMeta, type User } from "./core";

const { teamspaces, meetings, meetingAttendees, meetingNotes, meetingSummaries, meetingActionItems, meetingTaskTargets, meetingTemplates, transcripts, transcriptSegments, pages, users } = schema;
const uuid = z.uuid();

/** Thrown by a job that should run again later; `count` false means the wait doesn't use up a try. */
export class RetryLater extends Error {
  constructor(
    public delayMs: number,
    public count = true,
  ) {
    super("retry later");
  }
}
const SUMMARY_DELAYS = [30_000, 120_000, 600_000];
const WAIT_FOR_REPAIRS_MS = 5 * 3600_000; // notes wait for the transcript: after Stop both channels of a 2-hour meeting are transcribed (up to 2 h each, REPAIR_MAX_MS) and separated (1 h allowed) = 5 h; the usual case is about 1.5 h

/* Context ---------------------------------------------------------------------------------------------- */

async function contextFor(meetingId: string, kindOverride?: string | null) {
  const [m] = await db.select().from(meetings).where(eq(meetings.id, meetingId));
  if (!m) throw new MeetingError("NOT_FOUND", "This meeting is gone.");
  const [[page], attendees, [transcript], notes, { settings, timeZone }, [owner]] = await Promise.all([
    db.select({ title: pages.title }).from(pages).where(eq(pages.id, meetingId)),
    db.select().from(meetingAttendees).where(eq(meetingAttendees.meetingId, meetingId)).orderBy(asc(meetingAttendees.createdAt)),
    db.select().from(transcripts).where(eq(transcripts.meetingId, meetingId)),
    db.select({ n: meetingNotes, name: users.name }).from(meetingNotes).innerJoin(users, eq(users.id, meetingNotes.userId)).where(eq(meetingNotes.meetingId, meetingId)),
    workspaceMeta(m.workspaceId),
    db.select().from(users).where(eq(users.id, m.ownerUserId)),
  ]);
  const segs = transcript
    ? await db
        .select({ id: transcriptSegments.id, startMs: transcriptSegments.startMs, endMs: transcriptSegments.endMs, label: transcriptSegments.speakerLabel, text: transcriptSegments.text })
        .from(transcriptSegments)
        .where(and(eq(transcriptSegments.transcriptId, transcript.id), eq(transcriptSegments.isSuppressed, false)))
        .orderBy(asc(transcriptSegments.startMs), asc(transcriptSegments.id))
    : [];
  const owners = new Map(attendees.filter((a) => a.speakerLabel).map((a) => [a.speakerLabel!, a.displayName]));
  const promptSegs = segs.map((s) => ({ id: s.id, startMs: s.startMs, endMs: s.endMs, speaker: speakerName(s.label, owners, m.mode, owner?.name), text: s.text }));
  const lines = transcriptLines(promptSegs);
  // The linked page's title, unless it sits under a restricted page (salary tables) or the owner can't see it.
  const linked = m.linkedPageId && owner ? await pageLevel(owner, m.linkedPageId) : null;
  const [tpl] = m.templateId ? await db.select({ kind: meetingTemplates.noteKind, name: meetingTemplates.name }).from(meetingTemplates).where(eq(meetingTemplates.id, m.templateId)) : [];
  const contextName = m.contextType === "teamspace" && m.contextId ? (await db.select({ n: teamspaces.name }).from(teamspaces).where(eq(teamspaces.id, m.contextId)))[0]?.n ?? null : null;
  const noteKind = pickNoteKind({ override: kindOverride, templateKind: tpl?.kind, templateName: m.templateSnapshot.name ?? tpl?.name, title: page?.title, contextType: m.contextType, hasClientAttendee: attendees.some((a) => a.isExternal) });
  const facts: MeetingFacts = {
    noteKind,
    contextName,
    title: page?.title ?? "",
    heldAt: m.heldAt,
    timeZone,
    type: m.templateSnapshot.name ?? null,
    linkedTitle: linked?.level && !linked.restricted && !linked.deleted ? linked.title : null,
    attendees: attendees.map((a) => `${a.displayName}${a.isExternal ? " (outside the firm)" : ""}`),
    sections: (m.templateSnapshot.sections ?? []).map((s) => ({ title: s.title, kind: s.kind, hint: s.hint })),
    instructions: m.templateSnapshot.summaryInstructions ?? null,
    summaryLanguage: settings.summaryLanguage,
    notesOnly: !transcript,
  };
  const noteTexts = notes.map((x) => ({ author: x.name, text: x.n.plainText }));
  const system = systemBlocks(facts, lines.text, noteTexts);
  const speechMs = segs.reduce((n, s) => n + (s.endMs - s.startMs), 0);
  const inputHash = createHash("sha256").update(JSON.stringify([settings.summaryModel, PROMPT_VERSION, system])).digest("hex");
  return { m, attendees, transcript, segs, promptSegs, noteTexts, refs: lines.refs, notes, facts, system, settings, speechMs, inputHash, title: page?.title ?? "" };
}

/* Summary ------------------------------------------------------------------------------------------------ */

/**
 * Queues a summary (spec Summary logic 1): one queued or running job per meeting; a regenerate with nothing changed
 * returns the current one. Without an AI key nothing is queued (the page says so). `user` null: Stop or upload.
 */
export async function requestSummary(user: User | null, meetingId: string, trigger: "stop" | "upload" | "regenerate" | "retry", requestedBy: string | null = user?.id ?? null, noteKind?: string | null) {
  if (user) await requireMeeting(user, meetingId, "edit");
  const [{ ws, status }] = await db.select({ ws: meetings.workspaceId, status: meetings.status }).from(meetings).where(eq(meetings.id, meetingId));
  // Nothing was recorded: no summary is queued and no "failed" one is written.
  // A notes-only meeting (typed notes, no recording) can still be summarized from its notes.
  if (status === "not_recorded") {
    const typed = await db.select({ t: meetingNotes.plainText }).from(meetingNotes).where(eq(meetingNotes.meetingId, meetingId));
    if (!typed.some((x) => x.t?.trim())) return { status: "not_recorded" as const };
  }
  if (!(await aiConfigured(ws))) {
    await db.update(meetings).set({ summaryStatus: "none" }).where(eq(meetings.id, meetingId));
    return { status: "no_key" as const };
  }
  const [busy] = await db.select().from(meetingSummaries).where(and(eq(meetingSummaries.meetingId, meetingId), inArray(meetingSummaries.status, ["queued", "running"])));
  if (busy) return { status: "queued" as const, summaryId: busy.id };
  const kind = NOTE_KINDS.includes(noteKind as NoteKind) ? noteKind! : null;
  const ctx = await contextFor(meetingId, kind);
  const [current] = await db.select().from(meetingSummaries).where(and(eq(meetingSummaries.meetingId, meetingId), eq(meetingSummaries.isCurrent, true)));
  if (trigger === "regenerate" && current?.trigger !== "manual" && current?.inputHash === ctx.inputHash) return { status: "unchanged" as const, message: "Nothing has changed since this summary." };
  const [{ n }] = await db.select({ n: sql<number>`coalesce(max(${meetingSummaries.versionNo}), 0)::int` }).from(meetingSummaries).where(eq(meetingSummaries.meetingId, meetingId));
  const short = ctx.transcript && ctx.transcript.status === "ready" && ctx.speechMs < 30_000 && !ctx.notes.some((x) => x.n.plainText.trim());
  const [row] = await db
    .insert(meetingSummaries)
    .values({
      meetingId,
      versionNo: n + 1,
      status: short ? "failed" : "queued",
      error: short ? "Not enough conversation to summarize." : null,
      trigger,
      model: ctx.settings.summaryModel,
      promptVersion: PROMPT_VERSION,
      language: ctx.settings.summaryLanguage === "english" ? "en" : ctx.m.language === "en" ? "en" : "hi",
      inputHash: ctx.inputHash,
      noteKind: kind,
      requestedBy,
    })
    .returning();
  // Too short is a quiet note on the page, not a failed meeting: the meeting keeps summary_status none.
  await db.update(meetings).set({ summaryStatus: short ? "none" : "queued" }).where(eq(meetings.id, meetingId));
  if (!short) await enqueue(db, "summarize", { summaryId: row.id }, { dedupe: `summarize:${meetingId}` });
  return { status: short ? ("too_short" as const) : ("queued" as const), summaryId: row.id };
}

/** Worker job meetings.summarize (spec Summary logic 2-9). */
export async function runSummary(summaryId: string, attempt: number) {
  const [s] = await db.select().from(meetingSummaries).where(eq(meetingSummaries.id, summaryId));
  if (!s || s.status === "ready" || s.status === "failed") return;
  const [t] = await db.select({ status: transcripts.status }).from(transcripts).where(eq(transcripts.meetingId, s.meetingId));
  // Wait for the transcript (transcription after Stop, gap repair) up to WAIT_FOR_REPAIRS_MS after the request, then go with what there is.
  if (t && t.status !== "ready" && Date.now() - s.createdAt.getTime() < WAIT_FOR_REPAIRS_MS) throw new RetryLater(5000, false);
  // The transcript is final here: no real speech and no typed notes means no AI call, just the quiet "too short" state.
  const pre = await contextFor(s.meetingId, s.noteKind);
  if (pre.speechMs < 30_000 && !pre.notes.some((x) => x.n.plainText.trim())) {
    await db.update(meetingSummaries).set({ status: "failed", error: "Not enough conversation to summarize.", finishedAt: new Date() }).where(eq(meetingSummaries.id, s.id));
    await db.update(meetings).set({ summaryStatus: "none", summaryProgress: null }).where(eq(meetings.id, s.meetingId));
    return;
  }
  await db.update(meetingSummaries).set({ status: "running", startedAt: s.startedAt ?? new Date(), attempt: attempt + 1 }).where(eq(meetingSummaries.id, s.id));
  await db.update(meetings).set({ summaryStatus: "running" }).where(eq(meetings.id, s.meetingId));
  const ctx = pre;
  try {
    if (!ctx.segs.length && !ctx.notes.some((x) => x.n.plainText.trim())) throw new ClaudeError("Not enough conversation to summarize.", false);
    const parts = splitParts(ctx.promptSegs);
    const results: { parsed: ReturnType<typeof parseNotes>; usage: ClaudeUsage }[] = [];
    for (const [i, part] of (parts.length > 1 ? parts : [null]).entries()) {
      const progress = part ? `part ${i + 1} of ${parts.length}` : null;
      await db.update(meetings).set({ summaryProgress: progress }).where(eq(meetings.id, s.meetingId));
      const lines = part ? transcriptLines(part) : null;
      const system = lines ? systemBlocks(ctx.facts, lines.text, ctx.noteTexts) : ctx.system;
      const refs = lines?.refs ?? ctx.refs;
      // Each part is tried again on its own, so a failure in part 3 doesn't redo parts 1 and 2.
      results.push(
        await withRetries(async () => {
          const { input, usage } = await callTool(ctx.m.workspaceId, notesRequest(s.model, system, ctx.facts.notesOnly, part ? { n: i + 1, of: parts.length } : undefined));
          try {
            return { parsed: parseNotes(input, refs), usage };
          } catch (e) {
            throw new ClaudeError(`The AI answer didn't fit: ${(e as Error).message}`, true);
          }
        }),
      );
    }
    const parsed = mergeNotes(results.map((r) => r.parsed));
    const usage: ClaudeUsage = { input_tokens: results.reduce((n, r) => n + (r.usage.input_tokens ?? 0), 0), output_tokens: results.reduce((n, r) => n + (r.usage.output_tokens ?? 0), 0), cache_read_input_tokens: results.reduce((n, r) => n + (r.usage.cache_read_input_tokens ?? 0), 0) };
    await saveSummary(s, ctx, parsed, usage);
    await writeNotesPage(s.meetingId, ctx, parsed);
  } catch (e) {
    const err = e instanceof ClaudeError ? e : new ClaudeError("Writing the summary failed.", true);
    await db.update(meetings).set({ summaryProgress: null }).where(eq(meetings.id, s.meetingId));
    if (err.retryable && attempt + 1 < 3) {
      await db.update(meetingSummaries).set({ status: "queued", error: err.message }).where(eq(meetingSummaries.id, s.id));
      await db.update(meetings).set({ summaryStatus: "queued" }).where(eq(meetings.id, s.meetingId));
      throw new RetryLater(SUMMARY_DELAYS[attempt] ?? 600_000);
    }
    await db.update(meetingSummaries).set({ status: "failed", error: err.message, finishedAt: new Date() }).where(eq(meetingSummaries.id, s.id));
    const [cur] = await db.select({ id: meetingSummaries.id }).from(meetingSummaries).where(and(eq(meetingSummaries.meetingId, s.meetingId), eq(meetingSummaries.isCurrent, true)));
    await db.update(meetings).set({ summaryStatus: cur ? "ready" : "failed" }).where(eq(meetings.id, s.meetingId));
    // An account problem (credit, key, model) is for an Admin to fix, so they hear of it too (spec: out of credit).
    const adminProblem = !err.retryable && /Admin should/.test(err.message);
    await notify(db, { workspaceId: ctx.m.workspaceId, userIds: adminProblem ? [ctx.m.ownerUserId, ...(await adminIds(ctx.m.workspaceId))] : [ctx.m.ownerUserId], actorId: null, meetingId: s.meetingId, sourceId: `summary-failed:${s.id}`, subject: `The summary for ${ctx.title || "your meeting"} couldn't be written`, message: err.message });
  }
}

/**
 * The notes are the meeting's own page body (meetings.id = pages.id): written through the collab server, replacing what the
 * last generation wrote. The old body is kept as a page version first (History). A body that can't be written now (collab
 * down) leaves the saved summary and action items in place; Regenerate writes it again.
 */
export async function writeNotesPage(meetingId: string, ctx: Awaited<ReturnType<typeof contextFor>>, parsed: ReturnType<typeof parseNotes>) {
  try {
    const [row] = await db.select({ title: pages.title, props: pages.props }).from(pages).where(eq(pages.id, meetingId));
    const { people, members } = await notesPeople(meetingId, ctx.m.workspaceId);
    const blocks = notesBlocks({ ...parsed, actionItems: await notesActions(meetingId) }, { title: row?.title || parsed.title || "", heldAt: ctx.m.heldAt, timeZone: ctx.facts.timeZone, people, members, link: { meetingId, startOf: (id) => ctx.segs.find((x) => x.id === id)?.startMs } });
    await db.execute(sql`insert into page_versions (page_id, state, editor_ids) select page_id, state, '{}'::uuid[] from page_docs where page_id = ${meetingId}`);
    await appendBlocks(meetingId, blocks, true);
    await db.update(pages).set({ props: { ...(row?.props ?? {}), notesAt: Date.now() } }).where(eq(pages.id, meetingId));
  } catch (e) {
    console.error("[meetings] the notes page couldn't be written:", (e as Error).message);
  }
}

/** The meeting's live action items as the notes page lists them: stored ids (the box is linked to the item), done ticks, owners. */
export async function notesActions(meetingId: string) {
  const items = await db.select().from(meetingActionItems).where(and(eq(meetingActionItems.meetingId, meetingId), ne(meetingActionItems.status, "dismissed"))).orderBy(sql`${meetingActionItems.position} collate "C"`);
  return items.map((i) => ({ id: i.id, text: i.text, ownerName: i.ownerName, ownerUserId: i.ownerUserId, dueText: i.dueText, dueDate: i.dueDate, done: Boolean(i.doneAt), segmentIds: i.sourceSegmentIds }));
}

/** People an @name in the notes may become a chip for: the attendees, then the workspace's active members. Nobody else. */
export async function notesPeople(meetingId: string, workspaceId: string) {
  const att = await db.select({ id: meetingAttendees.userId, name: meetingAttendees.displayName }).from(meetingAttendees).where(and(eq(meetingAttendees.meetingId, meetingId), isNotNull(meetingAttendees.userId)));
  const members = await db.select({ id: users.id, name: users.name }).from(users).where(and(eq(users.workspaceId, workspaceId), eq(users.active, true)));
  return { people: att.map((a) => ({ id: a.id!, name: a.name })), members };
}

/** Meetings summarised before the notes became a page: write their page from the stored summary (once; run at worker start). */
export async function backfillNotesPages() {
  const rows = await db
    .select({ s: meetingSummaries, title: pages.title, heldAt: meetings.heldAt, ws: meetings.workspaceId })
    .from(meetingSummaries)
    .innerJoin(meetings, eq(meetings.id, meetingSummaries.meetingId))
    .innerJoin(pages, eq(pages.id, meetings.id))
    .where(and(eq(meetingSummaries.isCurrent, true), eq(meetingSummaries.status, "ready"), ne(meetingSummaries.trigger, "manual"), isNull(pages.deletedAt), sql`${pages.props}->>'notesAt' is null`))
    .limit(200);
  for (const r of rows) {
    const { timeZone } = await workspaceMeta(r.ws);
    const facts = [...r.s.sections.flatMap((x) => x.items), ...r.s.followUps.map((q) => ({ ...q, text: `Follow-up: ${q.text}` }))];
    const segs = await db.select({ id: transcriptSegments.id, startMs: transcriptSegments.startMs }).from(transcriptSegments).innerJoin(transcripts, eq(transcripts.id, transcriptSegments.transcriptId)).where(eq(transcripts.meetingId, r.s.meetingId));
    const starts = new Map(segs.map((x) => [x.id, x.startMs]));
    const topics = r.s.topics.length ? r.s.topics : [{ title: "Summary", points: r.s.keyPoints }];
    const blocks = notesBlocks({ topics, decisions: r.s.decisions, keyFacts: facts, openQuestions: r.s.openQuestions, actionItems: await notesActions(r.s.meetingId) }, { title: r.title, heldAt: r.heldAt, timeZone, ...(await notesPeople(r.s.meetingId, r.ws)), link: { meetingId: r.s.meetingId, startOf: (id) => starts.get(id) } });
    await appendBlocks(r.s.meetingId, blocks, true);
    await db.update(pages).set({ props: sql`coalesce(${pages.props}, '{}'::jsonb) || ${JSON.stringify({ notesAt: Date.now() })}::jsonb` }).where(eq(pages.id, r.s.meetingId));
  }
}

/** What a person added by hand to the current notes; a regenerate keeps it, apart from the AI's own text. */
function carryManual(prev: typeof meetingSummaries.$inferSelect | undefined) {
  const own = <T extends { manual?: boolean }>(a: T[] | undefined) => (a ?? []).filter((x) => x.manual);
  return { keyPoints: own(prev?.keyPoints), decisions: own(prev?.decisions), openQuestions: own(prev?.openQuestions), topics: [] as typeof meetingSummaries.$inferSelect["topics"] };
}

async function saveSummary(s: typeof meetingSummaries.$inferSelect, ctx: Awaited<ReturnType<typeof contextFor>>, parsed: ReturnType<typeof parseNotes>, usage: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number }) {
  const people = ctx.attendees.map((a) => ({ userId: a.userId, name: a.displayName }));
  await db.transaction(async (tx) => {
    const [prev] = await tx.select().from(meetingSummaries).where(and(eq(meetingSummaries.meetingId, s.meetingId), eq(meetingSummaries.isCurrent, true)));
    const carried = carryManual(prev);
    await tx.update(meetingSummaries).set({ isCurrent: false }).where(and(eq(meetingSummaries.meetingId, s.meetingId), eq(meetingSummaries.isCurrent, true)));
    // The AI's title is only for a meeting nobody named.
    if (parsed.title && !ctx.title.trim()) await tx.update(pages).set({ title: parsed.title }).where(eq(pages.id, s.meetingId));
    await tx
      .update(meetingSummaries)
      .set({ status: "ready", isCurrent: true, overview: parsed.overview, keyPoints: [...parsed.keyPoints, ...carried.keyPoints], decisions: [...parsed.decisions, ...carried.decisions], noteKind: ctx.facts.noteKind ?? null, title: parsed.title, tldr: parsed.tldr, topics: [...parsed.topics, ...carried.topics], openQuestions: [...parsed.openQuestions, ...carried.openQuestions], followUps: parsed.followUps, sections: parsed.sections, inputHash: ctx.inputHash, inputTokens: usage.input_tokens ?? null, outputTokens: usage.output_tokens ?? null, cachedTokens: usage.cache_read_input_tokens ?? null, error: null, finishedAt: new Date(), updatedAt: new Date() })
      .where(eq(meetingSummaries.id, s.id));
    // Regenerating (logic 8): a new item that matches an existing one (same owner or none, 80% of the same words) keeps
    // that row, so its id, done tick and any edit stay; sent, dismissed and person items stay; only older proposed AI
    // items that nothing matches are replaced.
    const existing = await tx.select().from(meetingActionItems).where(eq(meetingActionItems.meetingId, s.meetingId)).orderBy(sql`${meetingActionItems.position} collate "C"`);
    const matched = new Set<string>();
    const fresh: { a: (typeof parsed.actionItems)[number]; owner: string | null }[] = [];
    for (const a of parsed.actionItems) {
      const owner = matchActionOwner(a.ownerName, people);
      const m = existing.find((k) => !matched.has(k.id) && (!k.ownerUserId || !owner || k.ownerUserId === owner) && wordOverlap(a.text, k.text) >= 0.8);
      if (m) matched.add(m.id);
      else fresh.push({ a, owner });
    }
    const stale = existing.filter((i) => i.source === "ai" && i.status === "proposed" && !i.doneAt && !matched.has(i.id));
    if (stale.length) await tx.delete(meetingActionItems).where(inArray(meetingActionItems.id, stale.map((i) => i.id)));
    let pos = existing.filter((i) => !stale.includes(i)).at(-1)?.position ?? null;
    for (const { a, owner } of fresh) {
      pos = generateKeyBetween(pos, null);
      await tx.insert(meetingActionItems).values({ meetingId: s.meetingId, summaryId: s.id, source: "ai", text: a.text, detail: a.detail, ownerUserId: owner, ownerName: a.ownerName, dueDate: a.dueDate, dueText: a.dueText, priority: a.priority, projectHint: a.projectHint, sourceStartMs: a.segmentIds.length ? (ctx.segs.find((x) => x.id === a.segmentIds[0])?.startMs ?? null) : null, sourceSegmentIds: a.segmentIds, position: pos });
    }
    await recount(tx, s.meetingId);
    await tx.update(meetings).set({ summaryStatus: "ready", summaryProgress: null, transcriptEditedSinceSummary: false, updatedAt: new Date() }).where(eq(meetings.id, s.meetingId));
    // Notes only: the summary is what finishes the meeting.
    await tx.update(meetings).set({ status: "ready" }).where(and(eq(meetings.id, s.meetingId), eq(meetings.status, "not_recorded")));
    const [{ total }] = await tx.select({ total: sql<number>`count(*)::int` }).from(meetingActionItems).where(and(eq(meetingActionItems.meetingId, s.meetingId), ne(meetingActionItems.status, "dismissed")));
    await notify(tx, {
      workspaceId: ctx.m.workspaceId,
      userIds: ctx.attendees.flatMap((a) => (a.userId ? [a.userId] : [])),
      actorId: null,
      meetingId: s.meetingId,
      sourceId: `summary-ready:${s.id}`,
      subject: `Summary ready for ${ctx.title || "your meeting"}${total ? `, ${total} action item${total === 1 ? "" : "s"}` : ""}`,
    });
  });
}

async function recount(q: Parameters<Parameters<typeof db.transaction>[0]>[0] | typeof db, meetingId: string) {
  await q
    .update(meetings)
    .set({
      actionItemsTotal: sql`(select count(*) from meeting_action_items i where i.meeting_id = ${meetingId} and i.status <> 'dismissed')`,
      actionItemsSent: sql`(select count(*) from meeting_action_items i where i.meeting_id = ${meetingId} and i.status = 'sent')`,
    })
    .where(eq(meetings.id, meetingId));
}

export async function updateSummary(user: User, summaryId: string, raw: unknown) {
  const [s] = await db.select().from(meetingSummaries).where(eq(meetingSummaries.id, uuid.parse(summaryId)));
  if (!s) throw new MeetingError("NOT_FOUND", "This summary is gone.");
  await requireMeeting(user, s.meetingId, "edit");
  const point = z.object({ id: z.string().max(20), text: z.string().trim().min(1).max(500), segment_ids: z.array(z.string()).max(50), manual: z.boolean().optional() });
  const item = point.extend({ by: z.string().max(80).nullish(), when: z.string().max(80).nullish() });
  const p = z
    .object({
      overview: z.string().trim().max(1200).optional(),
      tldr: z.string().trim().max(280).nullable().optional(),
      keyPoints: z.array(point).max(15).optional(),
      decisions: z.array(point).max(15).optional(),
      topics: z.array(z.object({ id: z.string().max(20), title: z.string().trim().min(1).max(120), points: z.array(point).max(6) })).max(8).optional(),
      openQuestions: z.array(item).max(15).optional(),
      followUps: z.array(item).max(15).optional(),
    })
    .parse(raw);
  await db.update(meetingSummaries).set({ ...p, edited: true, editedBy: user.id, editedAt: new Date(), updatedAt: new Date() }).where(eq(meetingSummaries.id, s.id));
}

/**
 * Notes by hand, no AI key needed: adds a decision, key point or open question to the current notes, making a plain
 * (non-AI) note set if there is none yet. Added items are marked manual and survive a regenerate.
 */
export async function addManualPoint(user: User, meetingId: string, raw: unknown) {
  await requireMeeting(user, meetingId, "edit");
  const { kind, text } = z.object({ kind: z.enum(["decision", "point", "question"]), text: z.string().trim().min(1, "Write something first.").max(500) }).parse(raw);
  return db.transaction(async (tx) => {
    await tx.execute(sql`select 1 from meetings where id = ${meetingId} for update`);
    let [cur] = await tx.select().from(meetingSummaries).where(and(eq(meetingSummaries.meetingId, meetingId), eq(meetingSummaries.isCurrent, true)));
    if (!cur) {
      const [{ n }] = await tx.select({ n: sql<number>`coalesce(max(${meetingSummaries.versionNo}), 0)::int` }).from(meetingSummaries).where(eq(meetingSummaries.meetingId, meetingId));
      [cur] = await tx.insert(meetingSummaries).values({ meetingId, versionNo: n + 1, isCurrent: true, status: "ready", trigger: "manual", model: "manual", promptVersion: "manual", language: "en", inputHash: "manual", requestedBy: user.id, finishedAt: new Date() }).returning();
      await tx.update(meetings).set({ summaryStatus: "ready" }).where(eq(meetings.id, meetingId));
    }
    const id = `${kind[0]}m${Date.now().toString(36)}`;
    const base = { id, text, segment_ids: [] as string[], manual: true };
    const patch = kind === "decision" ? { decisions: [...cur.decisions, base] } : kind === "point" ? { keyPoints: [...cur.keyPoints, base] } : { openQuestions: [...cur.openQuestions, base] };
    await tx.update(meetingSummaries).set({ ...patch, edited: true, editedBy: user.id, editedAt: new Date(), updatedAt: new Date() }).where(eq(meetingSummaries.id, cur.id));
    return { id };
  });
}

export async function listSummaryVersions(user: User, meetingId: string) {
  await requireMeeting(user, meetingId, "view", "summary");
  return db
    .select({ id: meetingSummaries.id, versionNo: meetingSummaries.versionNo, isCurrent: meetingSummaries.isCurrent, status: meetingSummaries.status, trigger: meetingSummaries.trigger, edited: meetingSummaries.edited, error: meetingSummaries.error, createdAt: meetingSummaries.createdAt, finishedAt: meetingSummaries.finishedAt, overview: meetingSummaries.overview })
    .from(meetingSummaries)
    .where(eq(meetingSummaries.meetingId, meetingId))
    .orderBy(desc(meetingSummaries.versionNo));
}

export async function setCurrentSummary(user: User, summaryId: string) {
  const [s] = await db.select().from(meetingSummaries).where(eq(meetingSummaries.id, uuid.parse(summaryId)));
  if (!s || s.status !== "ready") throw new MeetingError("NOT_FOUND", "Only a finished summary can be used.");
  await requireMeeting(user, s.meetingId, "edit");
  await db.transaction(async (tx) => {
    await tx.update(meetingSummaries).set({ isCurrent: false }).where(and(eq(meetingSummaries.meetingId, s.meetingId), eq(meetingSummaries.isCurrent, true)));
    await tx.update(meetingSummaries).set({ isCurrent: true }).where(eq(meetingSummaries.id, s.id));
  });
}

/** "Add to project page" (logic 13): heading, overview, key points, decisions, action items as to-dos, link back. */
export async function copySummaryToPage(user: User, meetingId: string, pageId?: string | null) {
  const a = await requireMeeting(user, meetingId, "view", "summary");
  const target = pageId ?? a.meeting.linkedPageId;
  if (!target) throw new MeetingError("VALIDATION", "Link the meeting to a project or client page first.");
  const p = await pageLevel(user, uuid.parse(target));
  if (!p?.level || p.deleted || !["edit", "full"].includes(p.level)) throw new MeetingError("FORBIDDEN", "You can't edit that page.");
  const [s] = await db.select().from(meetingSummaries).where(and(eq(meetingSummaries.meetingId, meetingId), eq(meetingSummaries.isCurrent, true)));
  if (!s) throw new MeetingError("CONFLICT", "This meeting has no summary yet.");
  const items = a.scope.action_items ? await db.select().from(meetingActionItems).where(and(eq(meetingActionItems.meetingId, meetingId), ne(meetingActionItems.status, "dismissed"))).orderBy(sql`${meetingActionItems.position} collate "C"`) : [];
  const { timeZone } = await workspaceMeta(user.workspaceId);
  const date = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone }).format(a.meeting.heldAt);
  const blocks: AppendBlock[] = [
    { type: "heading", level: 3, text: `${a.title || "Meeting"}, ${date}` },
    { type: "paragraph", text: "Open the meeting", href: `/meetings/${meetingId}` },
    ...(s.overview ? [{ type: "paragraph" as const, text: s.overview }] : []),
    ...(s.keyPoints.length ? [{ type: "paragraph" as const, text: "Key points" }, ...s.keyPoints.map((k) => ({ type: "bulletListItem" as const, text: k.text }))] : []),
    ...(s.decisions.length ? [{ type: "paragraph" as const, text: "Decisions" }, ...s.decisions.map((k) => ({ type: "bulletListItem" as const, text: k.text }))] : []),
    ...items.map((i) => ({ type: "checkListItem" as const, text: `${i.text}${i.ownerName ? ` (${i.ownerName})` : ""}`, checked: false })),
  ];
  await appendBlocks(target, blocks);
  return { pageId: target };
}

/* Enhanced notes -------------------------------------------------------------------------------------------- */

export async function queueEnhance(meetingId: string, userId: string) {
  const [{ ws }] = await db.select({ ws: meetings.workspaceId }).from(meetings).where(eq(meetings.id, meetingId));
  if (!(await aiConfigured(ws))) return { status: "no_key" as const };
  await db.update(meetingNotes).set({ enhanceStatus: "queued", enhanceError: null }).where(and(eq(meetingNotes.meetingId, meetingId), eq(meetingNotes.userId, userId)));
  await enqueue(db, "enhance", { meetingId, userId, requestedAt: Date.now() }, { dedupe: `enhance:${meetingId}:${userId}` });
  return { status: "queued" as const };
}

/** "Enhance my notes" / "Enhance again" (the person's own notepad). */
export async function requestEnhance(user: User, meetingId: string) {
  const a = await requireMeeting(user, meetingId, "view");
  if (!a.isOwner && !a.isAttendee) throw new MeetingError("FORBIDDEN", "Only attendees have a notepad in this meeting.");
  if (a.meeting.status === "recording" || a.meeting.status === "paused") throw new MeetingError("CONFLICT", "Notes are enhanced after the meeting stops.");
  return queueEnhance(meetingId, user.id);
}

/** Worker job meetings.enhance (spec Stop logic 6-12). */
export async function runEnhance(meetingId: string, userId: string, requestedAt: number, attempt: number) {
  const [n] = await db.select().from(meetingNotes).where(and(eq(meetingNotes.meetingId, meetingId), eq(meetingNotes.userId, userId)));
  if (!n) return;
  const [t] = await db.select({ status: transcripts.status }).from(transcripts).where(eq(transcripts.meetingId, meetingId));
  if (t && t.status !== "ready" && Date.now() - requestedAt < WAIT_FOR_REPAIRS_MS) throw new RetryLater(5000, false);
  const ctx = await contextFor(meetingId);
  const blocks = n.content as NoteBlock[];
  const hasNotes = blocks.some((b) => JSON.stringify(b.content ?? "").length > 4);
  if (!ctx.segs.length && !hasNotes) {
    await db.update(meetingNotes).set({ enhanceStatus: "none" }).where(eq(meetingNotes.id, n.id));
    return;
  }
  await db.update(meetingNotes).set({ enhanceStatus: "running" }).where(eq(meetingNotes.id, n.id));
  const [person] = await db.select({ name: users.name }).from(users).where(eq(users.id, userId));
  const sections = (ctx.m.templateSnapshot.sections ?? []).map((s) => ({ title: s.title }));
  const validSegs = new Set(ctx.segs.map((s) => s.id));
  try {
    const req = enhanceRequest(ctx.settings.summaryModel, ctx.system, person?.name ?? "the attendee", blocks, sections);
    let plan = parsePlan((await callTool(ctx.m.workspaceId, req)).input, ctx.refs);
    let errs = planErrors(plan, blocks);
    if (errs.length) {
      // One retry with the problems named, then the fallback layout (logic 8).
      const again = { ...req, messages: [{ role: "user" as const, content: `${req.messages[0].content}\n\nYour previous plan had problems: ${errs.slice(0, 10).join(" ")} Fix them.` }] };
      plan = parsePlan((await callTool(ctx.m.workspaceId, again)).input, ctx.refs);
      errs = planErrors(plan, blocks);
    }
    const content = errs.length ? fallbackContent(plan, blocks, validSegs, randomUUID) : planToContent(plan, blocks, validSegs, randomUUID);
    await db.update(meetingNotes).set({ enhancedContent: content, enhancedFromVersion: n.version, enhancedAt: new Date(), enhanceStatus: "ready", enhanceError: null, updatedAt: new Date() }).where(eq(meetingNotes.id, n.id));
    await db.update(meetings).set({ status: "ready", updatedAt: new Date() }).where(and(eq(meetings.id, meetingId), eq(meetings.status, "not_recorded")));
    await notify(db, { workspaceId: ctx.m.workspaceId, userIds: [userId], actorId: null, meetingId, sourceId: `notes-enhanced:${meetingId}:${n.version}`, subject: `Your notes for ${ctx.title || "the meeting"} are ready` });
  } catch (e) {
    const err = e instanceof ClaudeError ? e : new ClaudeError("Enhancing failed.", true);
    const wait = err.retryable ? enhanceRetryDelay(requestedAt, Date.now()) : null;
    if (wait !== null) {
      await db.update(meetingNotes).set({ enhanceStatus: "queued", enhanceError: "We couldn't enhance your notes yet. We'll keep trying." }).where(eq(meetingNotes.id, n.id));
      throw new RetryLater(wait, false); // uncounted: the 30 minutes, not the try count, ends it
    }
    await db.update(meetingNotes).set({ enhanceStatus: "failed", enhanceError: err.message }).where(eq(meetingNotes.id, n.id));
  }
}

/* Action items -------------------------------------------------------------------------------------------- */

const itemPatch = z.object({
  text: z.string().trim().min(1, "An action item needs text.").max(300).optional(),
  detail: z.string().trim().max(600).nullable().optional(),
  ownerUserId: z.uuid().nullable().optional(),
  ownerName: z.string().trim().max(80).nullable().optional(),
  dueDate: z.iso.date().nullable().optional(),
  dueText: z.string().trim().max(80).nullable().optional(),
  status: z.enum(["proposed", "dismissed"]).optional(),
});

export async function listActionItems(user: User, meetingId: string) {
  await requireMeeting(user, meetingId, "view", "action_items");
  return db
    .select({ item: meetingActionItems, taskTitle: pages.title, taskDeleted: pages.deletedAt })
    .from(meetingActionItems)
    .leftJoin(pages, eq(pages.id, meetingActionItems.taskRowId))
    .where(eq(meetingActionItems.meetingId, meetingId))
    .orderBy(sql`${meetingActionItems.position} collate "C"`);
}

/**
 * Ticks an action item done (or not) from the Action items tab: the database first, then the check boxes on the notes page
 * (collab merges it live). If the page can't be reached the tick is undone, so the tab and the page never disagree.
 */
export async function setActionDone(user: User, itemId: string, done: boolean) {
  const [i] = await db.select().from(meetingActionItems).where(eq(meetingActionItems.id, uuid.parse(itemId)));
  if (!i) throw new MeetingError("NOT_FOUND", "This action item is gone.");
  await requireMeeting(user, i.meetingId, "edit", "action_items");
  await db.update(meetingActionItems).set({ doneAt: done ? new Date() : null, doneBy: done ? user.id : null, updatedAt: new Date() }).where(eq(meetingActionItems.id, i.id));
  await withDoc(i.meetingId, (doc) => setChecks(doc, new Map([[i.id, done]]))).catch(async () => {
    await db.update(meetingActionItems).set({ doneAt: i.doneAt, doneBy: i.doneBy }).where(eq(meetingActionItems.id, i.id));
    throw new MeetingError("CONFLICT", "The notes page couldn't be reached, so this wasn't changed. Try again.");
  });
}

export async function addActionItem(user: User, meetingId: string, raw: unknown) {
  await requireMeeting(user, meetingId, "edit", "action_items");
  const p = itemPatch.extend({ text: z.string().trim().min(1, "An action item needs text.").max(300) }).parse(raw);
  const [last] = await db.select({ p: meetingActionItems.position }).from(meetingActionItems).where(eq(meetingActionItems.meetingId, meetingId)).orderBy(sql`${meetingActionItems.position} collate "C" desc`).limit(1);
  const [row] = await db.insert(meetingActionItems).values({ ...p, status: "proposed", meetingId, source: "person", createdBy: user.id, position: generateKeyBetween(last?.p ?? null, null) }).returning();
  await recount(db, meetingId);
  return row;
}

export async function updateActionItem(user: User, itemId: string, raw: unknown) {
  const [i] = await db.select().from(meetingActionItems).where(eq(meetingActionItems.id, uuid.parse(itemId)));
  if (!i) throw new MeetingError("NOT_FOUND", "This action item is gone.");
  await requireMeeting(user, i.meetingId, "edit", "action_items");
  if (i.status === "sent") throw new MeetingError("CONFLICT", "This item was already sent to tasks. Edit the task instead.");
  const p = itemPatch.parse(raw);
  if (p.ownerUserId) {
    const [u] = await db.select({ id: users.id, name: users.name }).from(users).where(and(eq(users.id, p.ownerUserId), eq(users.workspaceId, user.workspaceId)));
    if (!u) throw new MeetingError("VALIDATION", "Pick someone in this organisation.");
    p.ownerName ??= u.name;
  }
  await db.update(meetingActionItems).set({ ...p, updatedAt: new Date() }).where(eq(meetingActionItems.id, i.id));
  await recount(db, i.meetingId);
}

/* Task destinations (meeting_task_targets) ------------------------------------------------------------------ */

const FIELD_TYPES: Record<string, Prop["type"][]> = { title: ["title", "text"], owner: ["person"], due: ["date"], detail: ["text"], meeting_link: ["url", "text"] };
const targetSchema = z.object({
  id: z.uuid().optional(),
  name: z.string().trim().min(1).max(60),
  tableId: z.uuid(),
  fieldMap: z.object({ title: z.string(), owner: z.string().optional(), due: z.string().optional(), detail: z.string().optional(), meeting_link: z.string().optional(), fixed: z.array(z.object({ field_id: z.string(), value: z.unknown() })).max(10).optional() }),
  isDefault: z.boolean().optional(),
});

async function requireTable(user: User, tableId: string, name = "this table") {
  const p = await pageLevel(user, tableId);
  if (!p?.level || p.deleted || p.kind !== "database") throw new MeetingError("NOT_FOUND", "That table doesn't exist or you can't open it.");
  if (!["edit", "full"].includes(p.level)) throw new MeetingError("FORBIDDEN", `You can't add to ${name}. Pick another table or ask the table's owner.`);
  return p;
}

/** Problems with a mapping against the table's current columns (deleted fields, wrong types). */
export function mappingProblems(map: z.infer<typeof targetSchema>["fieldMap"], props: Prop[]): string[] {
  const out: string[] = [];
  const byId = new Map(props.map((p) => [p.id, p]));
  for (const [key, types] of Object.entries(FIELD_TYPES)) {
    const id = map[key as "title" | "owner" | "due" | "detail" | "meeting_link"];
    if (!id) continue;
    const p = byId.get(id);
    if (!p) out.push(`Field ${key === "meeting_link" ? "Meeting link" : key[0].toUpperCase() + key.slice(1)} no longer exists.`);
    else if (!types.includes(p.type)) out.push(`${p.name} can't hold the ${key.replace("_", " ")}.`);
  }
  for (const f of map.fixed ?? []) {
    const p = byId.get(f.field_id);
    if (!p) out.push("A fixed value's field no longer exists.");
    else if (!["select", "status", "checkbox"].includes(p.type)) out.push(`${p.name} can't take a fixed value.`);
  }
  return out;
}

export async function listTaskTargets(user: User) {
  const rows = await db.select({ t: meetingTaskTargets, table: pages.title }).from(meetingTaskTargets).innerJoin(pages, eq(pages.id, meetingTaskTargets.tableId)).where(and(eq(meetingTaskTargets.workspaceId, user.workspaceId), isNull(meetingTaskTargets.deletedAt), isNull(pages.deletedAt)));
  const out = [];
  for (const r of rows) {
    const lvl = await pageLevel(user, r.t.tableId);
    if (!lvl?.level) continue;
    const props = await loadProps(db as never, r.t.tableId);
    out.push({ ...r.t, tableTitle: r.table, canManage: isAdmin(user) || r.t.createdBy === user.id, canSetDefault: isAdmin(user), canAdd: ["edit", "full"].includes(lvl.level), problems: mappingProblems(r.t.fieldMap, props), props: props.map((p) => ({ id: p.id, name: p.name, type: p.type })) });
  }
  return out;
}

/** The columns of a table the person can add to, for the mapping dialog. */
export async function tableFields(user: User, tableId: string) {
  await requireTable(user, uuid.parse(tableId));
  return (await loadProps(db as never, tableId)).map((p) => ({ id: p.id, name: p.name, type: p.type, options: p.options }));
}

/** Anyone but a guest adds destinations (the spec's "Add destination"); only owners and admins set the firm default or change someone else's. */
const isAdmin = (user: User) => user.role === "owner" || user.role === "admin";
const OTHERS_TARGET = "Only the person who made this destination, or an owner or admin, can change it.";

export async function saveTaskTarget(user: User, raw: unknown) {
  if (user.role === "guest") throw new MeetingError("FORBIDDEN", "Guests can't add destinations.");
  const input = targetSchema.parse(raw);
  if (input.isDefault && !isAdmin(user)) throw new MeetingError("FORBIDDEN", "Only owners and admins can set the default destination.");
  if (input.id && !isAdmin(user)) {
    const [t] = await db.select({ by: meetingTaskTargets.createdBy }).from(meetingTaskTargets).where(and(eq(meetingTaskTargets.id, input.id), eq(meetingTaskTargets.workspaceId, user.workspaceId)));
    if (t && t.by !== user.id) throw new MeetingError("FORBIDDEN", OTHERS_TARGET);
  }
  await requireTable(user, input.tableId);
  const problems = mappingProblems(input.fieldMap, await loadProps(db as never, input.tableId));
  if (problems.length) throw new MeetingError("VALIDATION", problems[0]);
  return db.transaction(async (tx) => {
    if (input.isDefault) await tx.update(meetingTaskTargets).set({ isDefault: false }).where(and(eq(meetingTaskTargets.workspaceId, user.workspaceId), eq(meetingTaskTargets.isDefault, true)));
    const values = { name: input.name, tableId: input.tableId, fieldMap: input.fieldMap, isDefault: input.isDefault ?? false, updatedAt: new Date() };
    try {
      if (input.id) {
        const r = await tx.update(meetingTaskTargets).set(values).where(and(eq(meetingTaskTargets.id, input.id), eq(meetingTaskTargets.workspaceId, user.workspaceId))).returning();
        if (!r.length) throw new MeetingError("NOT_FOUND", "This destination is gone.");
        return r[0];
      }
      return (await tx.insert(meetingTaskTargets).values({ ...values, workspaceId: user.workspaceId, createdBy: user.id }).returning())[0];
    } catch (e) {
      if ((e as { code?: string; cause?: { code?: string } }).code === "23505" || (e as { cause?: { code?: string } }).cause?.code === "23505") throw new MeetingError("CONFLICT", "Another destination has this name.");
      throw e;
    }
  });
}

export async function deleteTaskTarget(user: User, targetId: string) {
  if (user.role === "guest") throw new MeetingError("FORBIDDEN", "Guests can't remove destinations.");
  await db
    .update(meetingTaskTargets)
    .set({ deletedAt: new Date(), isDefault: false })
    .where(and(eq(meetingTaskTargets.id, uuid.parse(targetId)), eq(meetingTaskTargets.workspaceId, user.workspaceId), isAdmin(user) ? undefined : eq(meetingTaskTargets.createdBy, user.id)));
}

/** The destination the Send dialog preselects: the template's, else the firm default (logic 2). */
export async function defaultTargetId(meetingId: string, workspaceId: string) {
  const [m] = await db.select({ templateId: meetings.templateId }).from(meetings).where(eq(meetings.id, meetingId));
  if (m?.templateId) {
    const [t] = await db.select({ id: meetingTemplates.defaultTaskTargetId }).from(meetingTemplates).where(eq(meetingTemplates.id, m.templateId));
    if (t?.id) return t.id;
  }
  const [d] = await db.select({ id: meetingTaskTargets.id }).from(meetingTaskTargets).where(and(eq(meetingTaskTargets.workspaceId, workspaceId), eq(meetingTaskTargets.isDefault, true), isNull(meetingTaskTargets.deletedAt)));
  return d?.id ?? null;
}

/**
 * Send to tasks (logic 4-9): one transaction per item, so one failure never blocks the rest. The item row is locked
 * and its status checked first, so pressing Send twice (or retrying) never makes a second task. The task's body
 * (a link back and the quoted line) is written after, through collab; if that fails the task still exists.
 */
export async function sendActionItems(user: User, meetingId: string, itemIds: string[], targetId: string) {
  const a = await requireMeeting(user, meetingId, "edit", "action_items");
  const [target] = await db.select().from(meetingTaskTargets).where(and(eq(meetingTaskTargets.id, uuid.parse(targetId)), eq(meetingTaskTargets.workspaceId, user.workspaceId), isNull(meetingTaskTargets.deletedAt)));
  if (!target) throw new MeetingError("NOT_FOUND", "This destination was removed.");
  const table = await requireTable(user, target.tableId, target.name);
  const props = await loadProps(db as never, target.tableId);
  const byId = new Map(props.map((p) => [p.id, p]));
  const warnings = mappingProblems(target.fieldMap, props);
  const { timeZone } = await workspaceMeta(user.workspaceId);
  const date = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone }).format(a.meeting.heldAt);
  const appUrl = process.env.APP_URL?.replace(/\/$/, "") ?? "";
  const results: { itemId: string; ok: boolean; rowId?: string; error?: string }[] = [];
  for (const itemId of z.array(z.uuid()).max(100).parse(itemIds)) {
    try {
      const out = await db.transaction(async (tx) => {
        const [item] = await tx.select().from(meetingActionItems).where(and(eq(meetingActionItems.id, itemId), eq(meetingActionItems.meetingId, meetingId))).for("update");
        if (!item) throw new MeetingError("NOT_FOUND", "This action item is gone.");
        if (item.status === "sent") return { rowId: item.taskRowId ?? undefined, item, fresh: false };
        if (item.status === "dismissed") throw new MeetingError("CONFLICT", "Restore this item before sending it.");
        const [owner] = item.ownerUserId ? await tx.select({ id: users.id, active: users.active, role: users.role }).from(users).where(eq(users.id, item.ownerUserId)) : [];
        const ownerIsMember = owner?.active && owner.role !== "guest";
        const titleText = !ownerIsMember && item.ownerName ? `${item.text} (${item.ownerName})` : item.text;
        const cells: Record<string, unknown> = {};
        const put = (propId: string | undefined, value: unknown) => {
          const p = propId ? byId.get(propId) : undefined;
          if (!p || value === null || value === undefined || p.type === "title") return;
          try {
            const v = cleanValue(p as never, value);
            if (v !== null) cells[p.id] = v;
          } catch {
            /* a value the column refuses is left out; the mapping warnings say why */
          }
        };
        const titleProp = byId.get(target.fieldMap.title);
        if (titleProp && titleProp.type !== "title") put(titleProp.id, titleText);
        if (ownerIsMember) put(target.fieldMap.owner, [owner.id]);
        put(target.fieldMap.due, item.dueDate);
        put(target.fieldMap.detail, item.detail);
        put(target.fieldMap.meeting_link, `${appUrl}/meetings/${meetingId}`);
        for (const f of target.fieldMap.fixed ?? []) put(f.field_id, f.value);
        const [last] = await tx.select({ p: pages.position }).from(pages).where(and(eq(pages.parentId, target.tableId), isNull(pages.deletedAt))).orderBy(sql`${pages.position} collate "C" desc`).limit(1);
        const [rowNumber] = await nextRowNumbers(tx as never, target.tableId, 1);
        const [row] = await tx
          .insert(pages)
          .values({ workspaceId: user.workspaceId, teamspaceId: table.teamspaceId, ownerId: table.ownerId, parentId: target.tableId, title: titleProp?.type === "title" ? titleText : "", props: cells, position: generateKeyBetween(last?.p ?? null, null), rowNumber, createdBy: user.id, lastEditedBy: user.id, lastEditedAt: new Date() })
          .returning({ id: pages.id });
        await recompute(tx as never, { id: target.tableId, workspaceId: user.workspaceId }, [row.id]);
        await tx.update(meetingActionItems).set({ status: "sent", taskRowId: row.id, taskTargetId: target.id, sentBy: user.id, sentAt: new Date(), sendError: null, updatedAt: new Date() }).where(eq(meetingActionItems.id, item.id));
        return { rowId: row.id, item, fresh: true };
      });
      if (out.fresh && out.rowId) {
        const quote = out.item.sourceSegmentIds.length ? (await db.select({ text: transcriptSegments.text }).from(transcriptSegments).where(eq(transcriptSegments.id, out.item.sourceSegmentIds[0])))[0]?.text : null;
        await appendBlocks(out.rowId, [{ type: "paragraph", text: `Created from the meeting ${a.title || "Untitled meeting"}, ${date}`, href: `/meetings/${meetingId}` }, ...(quote ? [{ type: "quote" as const, text: quote }] : [])]).catch(() => undefined);
      }
      results.push({ itemId, ok: true, rowId: out.rowId });
    } catch (e) {
      const msg = e instanceof MeetingError ? e.message : "This task couldn't be created. Try again.";
      await db.update(meetingActionItems).set({ sendError: msg }).where(and(eq(meetingActionItems.id, itemId), eq(meetingActionItems.status, "proposed")));
      results.push({ itemId, ok: false, error: msg });
    }
  }
  await recount(db, meetingId);
  return { results, warnings, targetName: target.name };
}
