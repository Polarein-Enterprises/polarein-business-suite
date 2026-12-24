/*
 * Runs the clean-up pass (src/lib/meetings/cleanup.ts) over a finished transcript with the organisation's own AI key,
 * just before the notes are written. The engine's text stays in original_text, so "Show edits" and Undo work; a line a
 * person edited or reverted is never touched again. No key, or any failure: the notes are written from the text as it is.
 */
import { and, asc, eq, gt, isNull, sql } from "drizzle-orm";
import { cleanupRequest, CLEANUP_BATCH, parseCleaned, rejectReason } from "../../lib/meetings/cleanup";
import { CHAT_MARK } from "../../lib/meetings/call-names";
import { speakerName, wordCount } from "../../lib/meetings/transcript";
import { db, schema } from "../db";
import { aiConfigured, callTool } from "./ai";
import { workspaceMeta } from "./core";
import { meetingVocabulary, organisationNames } from "./vocabulary";

const { meetings, transcripts, transcriptSegments, meetingAttendees, users } = schema;

/** Clean-up requests out at once for one meeting (a two-hour meeting has about 50; more at once could meet the key's rate limit). */
const BATCHES_AT_ONCE = 6;

type Done = { at: string; changed: number; kept: number; inputTokens: number; outputTokens: number };
/** Stored beside the other transcript metrics (jsonb), so no column is needed. */
const doneOf = (metrics: unknown) => (metrics as { cleanup?: Done }).cleanup;

export async function cleanTranscript(meetingId: string): Promise<Done | null> {
  const [m] = await db.select().from(meetings).where(eq(meetings.id, meetingId));
  const [t] = await db.select().from(transcripts).where(eq(transcripts.meetingId, meetingId));
  if (!m || !t || t.status !== "ready" || !(await aiConfigured(m.workspaceId))) return null;
  const last = doneOf(t.metrics);
  const startedAt = new Date();
  // Lines already cleaned, edited or reverted by a person are left out; so is everything a finished pass has seen.
  const rows = await db
    .select({ id: transcriptSegments.id, text: transcriptSegments.text, label: transcriptSegments.speakerLabel, recordingId: transcriptSegments.recordingId, channel: transcriptSegments.channel, startMs: transcriptSegments.startMs })
    .from(transcriptSegments)
    .where(and(eq(transcriptSegments.transcriptId, t.id), eq(transcriptSegments.isSuppressed, false), isNull(transcriptSegments.originalText), isNull(transcriptSegments.editedBy), isNull(transcriptSegments.editedAt), sql`not starts_with(${transcriptSegments.text}, ${CHAT_MARK})`, last ? gt(transcriptSegments.createdAt, new Date(last.at)) : undefined))
    .orderBy(asc(transcriptSegments.startMs), asc(transcriptSegments.id));
  if (!rows.length) return last ?? null;
  const [{ settings }, vocabulary, own, attendees] = await Promise.all([
    workspaceMeta(m.workspaceId),
    meetingVocabulary(meetingId),
    organisationNames(m.workspaceId),
    db.select().from(meetingAttendees).where(eq(meetingAttendees.meetingId, meetingId)),
  ]);
  const owners = new Map(attendees.filter((a) => a.speakerLabel).map((a) => [a.speakerLabel!, a.displayName]));
  // Colleagues' names, for the check only: they never leave the server.
  const people = (await db.select({ name: users.name }).from(users).where(and(eq(users.workspaceId, m.workspaceId), eq(users.active, true), isNull(users.removedAt)))).map((u) => u.name);
  const unsure = (t.metrics as { unsure?: Record<string, string[]> }).unsure ?? {};
  const done: Done = { at: startedAt.toISOString(), changed: 0, kept: 0, inputTokens: 0, outputTokens: 0 };
  let failed = false;
  const tidy = async (batch: typeof rows) => {
    const lines = batch.map((r, j) => ({ ref: `L${j + 1}`, speaker: speakerName(r.label, owners, m.mode), text: r.text }));
    let cleaned: Map<string, string> | null = null;
    for (let attempt = 0; attempt < 2 && !cleaned; attempt++) {
      try {
        const { input, usage } = await callTool(m.workspaceId, cleanupRequest(settings.summaryModel, lines, vocabulary));
        done.inputTokens += usage.input_tokens ?? 0;
        done.outputTokens += usage.output_tokens ?? 0;
        cleaned = parseCleaned(input);
      } catch (e) {
        console.warn("[meetings] clean-up batch failed:", (e as Error).message.slice(0, 160));
        if (!(e as { retryable?: boolean }).retryable) break;
      }
    }
    if (!cleaned) {
      // The service is down or refuses: don't send the rest; the notes use the engine's text and a later run tries again.
      failed = true;
      return;
    }
    for (const [j, r] of batch.entries()) {
      const next = cleaned.get(`L${j + 1}`);
      if (next === undefined || next === r.text) continue;
      if (rejectReason(r.text, next, vocabulary, { unsure: unsure[`${r.recordingId}:${r.channel}:${r.startMs}`], people, own })) {
        done.kept++;
        continue;
      }
      // Only if nobody edited the line while the model was busy.
      const set = await db
        .update(transcriptSegments)
        .set({ text: next, originalText: r.text, updatedAt: new Date() })
        .where(and(eq(transcriptSegments.id, r.id), isNull(transcriptSegments.editedAt), eq(transcriptSegments.text, r.text)))
        .returning({ id: transcriptSegments.id });
      done.changed += set.length;
    }
  };
  // The batches don't depend on each other, so a few are out at once: the notes wait for the slowest, not for the sum.
  let at = 0;
  const lane = async () => {
    while (!failed && at < rows.length) await tidy(rows.slice(at, (at += CLEANUP_BATCH)));
  };
  await Promise.all(Array.from({ length: BATCHES_AT_ONCE }, lane));
  if (failed) return null;
  const all = await db.select({ text: transcriptSegments.text }).from(transcriptSegments).where(and(eq(transcriptSegments.transcriptId, t.id), eq(transcriptSegments.isSuppressed, false)));
  await db
    .update(transcripts)
    .set({ metrics: { ...t.metrics, cleanup: done } as typeof t.metrics, wordCount: all.reduce((n, s) => n + wordCount(s.text), 0), updatedAt: new Date() })
    .where(eq(transcripts.id, t.id));
  return done;
}
