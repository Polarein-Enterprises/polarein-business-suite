/*
 * 7.3 end to end against Postgres (skipped without DATABASE_URL; run with
 * pnpm tsx --env-file=.env --test src/server/meetings/meetings.db.test.ts). Needs ffmpeg on PATH.
 * The services use the shared pool (not a transaction), so the test makes its own workspace and deletes it after.
 * Speech: the dev-fake provider. Claude: a local fake answering the named tools (ANTHROPIC_BASE_URL), which also
 * checks the requests carry the cached transcript and never the salary table's title.
 */
import { purgeAuditLog } from "../test-support/purge-audit";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { after, before, test } from "node:test";
import { and, eq, inArray, sql } from "drizzle-orm";

const skip = !process.env.DATABASE_URL;
// The fake notes answer says "tomorrow": the notes check works the date out from the meeting's day (India, the default zone), so the answer carries the real one.
const dayIn = (ms: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(ms);
const TOMORROW = dayIn(Date.now() + 86_400_000);
const TOMORROW_LABEL = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }).format(new Date(`${TOMORROW}T12:00:00Z`)).replace(`, ${dayIn(Date.now()).slice(0, 4)}`, "");
const tmp = mkdtempSync(path.join(process.cwd(), "data-test-"));
process.env.MEETINGS_DATA_DIR = tmp;
// Speech models installed on a dev machine must not change this test's fake transcript (the speaker clean-up would relabel it).
for (const k of ["SHERPA_SEGMENTATION_MODEL", "SHERPA_EMBEDDING_MODEL", "SHERPA_VAD_MODEL"]) delete process.env[k];
process.env.PBS_STT_FAKE = "1";
process.env.MEETINGS_LIVE_TRANSCRIPT = "1"; // these checks are about the live transcript path
process.env.PBS_STT_POLL_MS = "200";
process.env.ANTHROPIC_API_KEY = "test-key";
process.env.COLLAB_SECRET ??= "y".repeat(40);

const seen: { tool: string; body: string }[] = [];
const claude = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const j = JSON.parse(body);
    const tool = /Call the (\w+) tool/.exec(j.messages[0].content)?.[1] ?? "";
    seen.push({ tool, body });
    const refs = [...String(j.system[1].text).matchAll(/\[(t\d+)\]/g)].map((m) => m[1]);
    const input =
      tool === "submit_meeting_notes"
        ? {
            title: "Daily sync",
            headlines: [
              { heading: "The login bug is the main blocker", bullets: [{ text: "@Member owns the fix", segment_ids: refs.slice(0, 1) }] },
              { heading: "Version 2 ships on Monday", bullets: [{ text: "The banner goes to the client first", segment_ids: refs.slice(1, 2) }] },
              { heading: "Tracking stays in the tasks table", bullets: [{ text: "Nothing moves to email", segment_ids: [] }] },
            ],
            open_questions: [{ text: "Who tests the banner?", segment_ids: [] }],
            discussion: [{ topic: "The login key expired", points: [{ text: "Member said the login key expired (name unclear)", segment_ids: refs.slice(0, 1) }] }, { topic: "The banner is nearly ready", points: [{ text: "Owner Person will send the banner by Friday", segment_ids: [] }] }],
            decisions: [{ text: "Ship v2 on Monday", segment_ids: refs.slice(1, 2) }],
            action_items: [
              { text: "Fix the login bug", owner_name: "Member", due_text: "tomorrow", due_date: TOMORROW, segment_ids: refs.slice(0, 1) },
              { text: "Send the revised banner to the client", owner_name: "Owner Person", due_text: "by Monday", due_date: null, segment_ids: [] }, // a day the transcript names, or the notes check drops it
            ],
          }
        : {
            sections: [
              {
                title: "Action items",
                items: [
                  ...[...String(j.messages[0].content).matchAll(/\[([0-9a-z-]+)\] /g)].map((m) => ({ type: "user_block", block_id: m[1] })),
                  { type: "ai_block", kind: "bullet", text: "Priya fixes the login bug by tomorrow", segment_ids: refs.slice(0, 1) },
                ],
              },
            ],
          };
    if (j.stream) {
      // The notes request streams: the tool input arrives as JSON pieces (the real API's event shapes).
      const json = JSON.stringify(input);
      const ev = (type: string, d: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`;
      res.writeHead(200, { "content-type": "text/event-stream" }).end(
        ev("message_start", { message: { usage: { input_tokens: 100, cache_read_input_tokens: 80 } } }) +
          ev("content_block_start", { index: 0, content_block: { type: "tool_use", name: tool, input: {} } }) +
          [json.slice(0, 40), json.slice(40, 300), json.slice(300)].map((p) => ev("content_block_delta", { index: 0, delta: { type: "input_json_delta", partial_json: p } })).join("") +
          ev("content_block_stop", { index: 0 }) +
          ev("message_delta", { usage: { output_tokens: 20 } }),
      );
      return;
    }
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ content: [{ type: "tool_use", name: tool, input }], usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 80 } }));
  });
});

// The collab server in miniature: stores each page body in page_docs like server/collab.ts, so the notes page can be read back.
let collab: { destroy(): Promise<void> } | null = null;
before(async () => {
  if (skip) return;
  const { Server } = await import("@hocuspocus/server");
  const Y = await import("yjs");
  const { db } = await import("../db");
  const port = 18_000 + Math.floor(Math.random() * 1000);
  const server = new Server({
    port,
    address: "127.0.0.1",
    quiet: true,
    debounce: 50,
    async onLoadDocument({ documentName, document }) {
      const r = await db.execute<{ state: Buffer }>(sql`select state from page_docs where page_id = ${documentName}`);
      if (r[0]) Y.applyUpdate(document, new Uint8Array(r[0].state));
      return document;
    },
    async onStoreDocument({ documentName, document }) {
      const state = Buffer.from(Y.encodeStateAsUpdate(document));
      await db.execute(sql`insert into page_docs (page_id, state, updated_at) values (${documentName}, ${state}, now()) on conflict (page_id) do update set state = excluded.state`);
    },
  });
  await server.listen();
  collab = server;
  process.env.NEXT_PUBLIC_COLLAB_URL = `ws://127.0.0.1:${port}`;
  await new Promise<void>((r) => claude.listen(0, "127.0.0.1", r));
  const a = claude.address();
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${typeof a === "object" && a ? a.port : 0}/v1/messages`;
});
after(async () => {
  await collab?.destroy();
  claude.close();
  rmSync(tmp, { recursive: true, force: true });
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});

/** A few seconds of tone as an ogg file, cut into pieces like the browser's safety copy. */
function toneChunks(seconds: number, pieceMs = 1000) {
  const file = path.join(tmp, `tone-${seconds}.ogg`);
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", `sine=frequency=440:duration=${seconds}`, "-ac", "1", "-c:a", "libopus", file]);
  const bytes = readFileSync(file);
  const n = Math.ceil(seconds * 1000 / pieceMs);
  const size = Math.ceil(bytes.length / n);
  return Array.from({ length: n }, (_, i) => new Uint8Array(bytes.subarray(i * size, (i + 1) * size)));
}
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

test("meetings end to end: start, access, chunks, transcript, notes, stop, worker, summary, enhance, tasks, sharing, retention, upload, search", { skip, timeout: 120_000 }, async () => {
  const { db, schema } = await import("../db");
  const svc = await import("./service");
  const sum = await import("./summary");
  const admin = await import("./admin");
  const tpl = await import("./templates");
  const core = await import("./core");
  const { drain } = await import("../../../server/meetings-worker");
  const { workspaces, users, pages, meetings, transcriptSegments, recordings, recordingChunks, meetingActionItems, meetingSummaries, notifications, databaseProps, pageShares, meetingJobs } = schema;
  const tag = `zz-mt-${Date.now()}`;
  const [ws] = await db.insert(workspaces).values({ name: `ZZ ${tag}` }).returning();
  process.env.MEETINGS_JOBS_WORKSPACE = ws.id; // drain() takes only this test's jobs, never a real user's
  try {
    const person = async (name: string, role: "owner" | "admin" | "member" | "guest") => (await db.insert(users).values({ workspaceId: ws.id, email: `${name.replace(/\s/g, "")}-${tag}@example.com`, name, role }).returning())[0];
    const owner = await person("Owner Person", "owner");
    const member = await person("Member", "member");
    const outsider = await person("Outsider", "member");
    const guest = await person("Client Guest", "guest");

    // Templates are seeded once.
    const templates = await tpl.listMeetingTemplates(owner);
    assert.ok(templates.length >= 5);
    assert.equal((await tpl.listMeetingTemplates(owner)).length, templates.length);
    const scrum = templates.find((t) => t.name === "Morning scrum")!;

    // A salary-like restricted table, linked to the meeting: its title must never reach Claude.
    const [salary] = await db.insert(pages).values({ workspaceId: ws.id, ownerId: owner.id, title: `Team Salaries ${tag}`, kind: "database", position: "a0", createdBy: owner.id, accessRestricted: true }).returning();

    // Start: consent required, one live meeting per person.
    await assert.rejects(svc.startMeeting(owner, { mode: "in_person", language: "hinglish", attendees: [], consent: false }));
    const { meetingId, recordingId } = await svc.startMeeting(owner, { templateId: scrum.id, mode: "in_person", language: "hinglish", attendees: [{ userId: member.id }, { name: "Ravi (client)", email: "ravi@example.com" }], linkedPageId: salary.id, consent: true });
    await assert.rejects(svc.startMeeting(owner, { mode: "in_person", language: "en", attendees: [], consent: true }), (e: Error) => /already recording/.test(e.message));
    const [m] = await db.select().from(meetings).where(eq(meetings.id, meetingId));
    assert.equal(m.consentVersion, 1);
    assert.match(m.consentText!, /audio is deleted as soon as the transcript is ready/);
    assert.equal(m.templateSnapshot.name, "Morning scrum");
    assert.ok((await db.select().from(notifications).where(and(eq(notifications.userId, member.id), eq(notifications.pageId, meetingId)))).length);

    // Access: owner full, attendee edit, others nothing (list, search, filter all agree).
    assert.equal((await core.meetingAccess(owner, meetingId))?.level, "full");
    assert.equal((await core.meetingAccess(member, meetingId))?.level, "edit");
    assert.equal(await core.meetingAccess(outsider, meetingId), null);
    assert.equal(await core.meetingAccess(guest, meetingId), null);
    assert.deepEqual(await core.filterVisibleMeetings(outsider, [meetingId]), []);
    assert.equal((await svc.listMeetings(outsider, {})).items.length, 0);
    assert.equal((await svc.listMeetings(member, {})).items[0]?.id, meetingId);

    // Safety copy: idempotent pieces, damaged ones refused.
    const pieces = toneChunks(6);
    for (const [i, b] of pieces.entries()) await svc.uploadRecordingChunk(owner, recordingId!, { channel: "mic", seq: i, startMs: i * 1000, durationMs: 1000, mime: "audio/ogg", sha256: sha(b), bytes: b });
    assert.equal((await svc.uploadRecordingChunk(owner, recordingId!, { channel: "mic", seq: 0, startMs: 0, durationMs: 1000, mime: "audio/ogg", sha256: sha(pieces[0]), bytes: pieces[0] })).duplicate, true);
    await assert.rejects(svc.uploadRecordingChunk(owner, recordingId!, { channel: "mic", seq: 99, startMs: 0, durationMs: 1000, mime: "audio/ogg", sha256: "00", bytes: pieces[0] }));
    await assert.rejects(svc.uploadRecordingChunk(member, recordingId!, { channel: "mic", seq: 50, startMs: 0, durationMs: 1000, mime: "audio/ogg", sha256: sha(pieces[0]), bytes: pieces[0] }));
    assert.equal((await db.select().from(recordingChunks).where(eq(recordingChunks.recordingId, recordingId!))).length, pieces.length);

    // Live finals (what the gateway saves): idempotent on (recording, channel, start).
    const finals = [
      { startMs: 0, endMs: 2500, text: "Priya, login bug कल तक fix कर देना", speaker: "speaker_1" },
      { startMs: 3000, endMs: 5500, text: "We decided to ship v2 on Monday.", speaker: "speaker_2" },
    ];
    assert.equal((await svc.appendTranscriptSegments(meetingId, recordingId!, "mic", finals, "live", { mode: "in_person", delays: [800, 1200] })).length, 2);
    assert.equal((await svc.appendTranscriptSegments(meetingId, recordingId!, "mic", finals, "live", { mode: "in_person" })).length, 0);

    // Notes: optimistic versions; the notepad is private.
    const notes = [{ id: "n1", type: "paragraph", props: {}, content: [{ type: "text", text: "login bug — Priya", styles: {} }], children: [] }];
    const saved = await svc.saveMyNotes(owner, meetingId, 1, notes);
    assert.deepEqual(saved, { ok: true, version: 2 });
    const stale = await svc.saveMyNotes(owner, meetingId, 1, []);
    assert.equal(stale.ok, false);
    assert.equal((await svc.getMyNotes(member, meetingId)).content.length, 0);

    // Pause, resume, stop; a second stop changes nothing.
    await svc.pauseMeeting(owner, meetingId);
    await assert.rejects(svc.pauseMeeting(member, meetingId));
    await svc.resumeMeeting(owner, meetingId);
    await svc.stopMeeting(owner, meetingId);
    assert.equal((await svc.stopMeeting(owner, meetingId)).already, true);

    // Start without type or language (the dialog sends neither): the most used type and the workspace default language.
    const bare = await svc.startMeeting(owner, { mode: "in_person", attendees: [], consent: true });
    const [bm] = await db.select().from(meetings).where(eq(meetings.id, bare.meetingId));
    assert.equal(bm.language, "hinglish");
    assert.ok(bm.templateId);
    await svc.stopMeeting(owner, bare.meetingId);
    await svc.deleteMeeting(owner, bare.meetingId);
    const [rec] = await db.select().from(recordings).where(eq(recordings.id, recordingId!));
    assert.equal(rec.status, "finalizing");
    assert.ok(rec.deleteAfter);
    assert.equal(rec.pauses.length, 1);

    // The worker: finalize (ffmpeg), repair, summary and enhance through the fake Claude.
    await db.update(meetingJobs).set({ runAt: new Date() }).where(sql`${meetingJobs.payload}->>'recordingId' = ${recordingId}`);
    for (let i = 0; i < 20; i++) {
      await db.update(meetingJobs).set({ runAt: new Date() }).where(eq(meetingJobs.status, "queued"));
      await db.update(meetingSummaries).set({ createdAt: new Date(0) }).where(eq(meetingSummaries.meetingId, meetingId)); // an old request: only queued or running transcription still holds the notes back
      await drain();
      const [mm] = await db.select().from(meetings).where(eq(meetings.id, meetingId));
      const [n] = await db.select().from(schema.meetingNotes).where(and(eq(schema.meetingNotes.meetingId, meetingId), eq(schema.meetingNotes.userId, owner.id)));
      if (mm.status === "ready" && mm.summaryStatus === "ready" && n.enhanceStatus === "ready") break;
    }
    const view = await svc.getMeeting(owner, meetingId);
    assert.equal(view.meeting.status, "ready");
    assert.equal(view.recordings[0].status, "ready");
    // No audio is kept: once the transcript is final the recording's files are gone and it is marked removed.
    assert.deepEqual(view.recordings[0].audio, []);
    const [done] = await db.select().from(recordings).where(eq(recordings.id, recordingId!));
    assert.equal(done.deleteStatus, "deleted");
    assert.deepEqual(done.finalFiles, {});
    assert.equal(existsSync(path.join(tmp, "ws", ws.id, recordingId!)), false);
    assert.equal((await db.select().from(recordingChunks).where(eq(recordingChunks.recordingId, recordingId!))).length, 0);
    assert.equal(view.summary?.overview, "The login bug is the main blocker. Version 2 ships on Monday. Tracking stays in the tasks table");
    const segIds = new Set((await svc.getTranscript(owner, meetingId)).segments.map((s) => s.id)); // this meeting only (other runs may leave rows)
    assert.ok(view.summary!.keyPoints[0].segment_ids.every((s) => segIds.has(s)));
    const items = await db.select().from(meetingActionItems).where(eq(meetingActionItems.meetingId, meetingId));
    assert.equal(items.length, 2);
    assert.equal(items.find((i) => i.text === "Fix the login bug")?.ownerUserId, member.id);
    assert.equal(view.meeting.actionItemsTotal, 2);
    // The notes are the meeting's own page body, in Claude's layout (read back from page_docs, which the stand-in collab server wrote).
    const { getDocument } = await import("@blocknote/server-util/dom");
    const win = getDocument().defaultView!;
    Object.assign(globalThis, { window: win, document: win.document });
    for (const k of ["Node", "HTMLElement", "Element", "DOMParser", "MutationObserver", "getComputedStyle", "Text"] as const) (globalThis as any)[k] ??= (win as any)[k];
    const { ServerBlockNoteEditor } = await import("@blocknote/server-util");
    const { BlockNoteSchema, createInlineContentSpec, defaultInlineContentSpecs } = await import("@blocknote/core");
    // The page editor's person chip (components/editor/blocks.tsx), as far as reading the doc needs it.
    const mention = createInlineContentSpec({ type: "mention", propSchema: { kind: { default: "user" }, id: { default: "" }, label: { default: "" }, mid: { default: "" }, by: { default: "" } }, content: "none" }, { render: () => ({ dom: document.createElement("span") }) } as never);
    const noteSchema = BlockNoteSchema.create({ inlineContentSpecs: { ...defaultInlineContentSpecs, mention } });
    const Y = await import("yjs");
    const pageBlocks = async (wantIn?: (b: any[]) => boolean) => {
      for (let i = 0; i < 40; i++) {
        const r = await db.execute<{ state: Buffer }>(sql`select state from page_docs where page_id = ${meetingId}`);
        if (r[0]) {
          const doc = new Y.Doc();
          Y.applyUpdate(doc, new Uint8Array(r[0].state));
          const blocks = ServerBlockNoteEditor.create({ schema: noteSchema }).yDocToBlocks(doc, "document-store") as any[];
          if (!wantIn || wantIn(blocks)) return blocks;
        }
        await new Promise((r) => setTimeout(r, 100));
      }
      throw new Error("the notes page was not written");
    };
    const text = (b: any) => (Array.isArray(b.content) ? b.content.map((c: any) => c.text ?? (c.type === "mention" ? `@${c.props.label}` : "")).join("") : "");
    const blocks1 = await pageBlocks((b) => b.some((x) => x.type === "checkListItem"));
    const heads = (level: number) => blocks1.filter((b) => b.type === "heading" && b.props.level === level).map(text);
    assert.equal(blocks1[0].type, "paragraph", "the summary opens the page; the title is the page's own");
    assert.deepEqual(heads(2), ["Key points", "Action items", "Decisions", "Open questions", "Discussion"]);
    assert.deepEqual(heads(3), ["The login key expired", "The banner is nearly ready"]);
    const key = blocks1.filter((b) => b.type === "bulletListItem").slice(0, 3);
    assert.deepEqual(key.map((b) => [b.content[0].text, b.content[0].styles.bold]), [["The login bug is the main blocker.", true], ["Version 2 ships on Monday.", true], ["Tracking stays in the tasks table.", true]]);
    const steps = blocks1.filter((b) => b.type === "checkListItem").map((b) => text(b).replace(/ \d+:\d\d$/, ""));
    assert.deepEqual(steps, [`Fix the login bug · @Member · ${TOMORROW_LABEL}`, "Send the revised banner to the client · @Owner Person · by Monday"], "every action item is on the page, once");
    const linked = blocks1.find((b: any) => text(b).startsWith("Member said"));
    assert.match(JSON.stringify(linked.content), /"type":"link","href":"\/meetings\/[0-9a-f-]+\?seg=[0-9a-f-]+"/, "a fact that cites a line links to the transcript at that moment");
    const enhanced = view.notepad!.enhancedContent as { id: string; ai?: boolean }[];
    assert.deepEqual(enhanced.filter((b) => b.id === "n1"), [notes[0]]);
    assert.ok(enhanced.some((b) => b.ai));
    // Prompts: transcript cached, salary title never sent.
    assert.ok(seen.length >= 2);
    const asked = JSON.parse(seen.find((x) => x.tool === "submit_meeting_notes")!.body); // the clean-up of the ready transcript may ask first
    assert.ok(asked.stream === true && asked.max_tokens >= 32000, "the notes request streams with room for a long answer");
    for (const s of seen) {
      assert.ok(!s.body.includes("Team Salaries"));
      if (s.tool !== "submit_clean_lines") assert.match(s.body, /"cache_control":\{"type":"ephemeral"\}/);
    }

    // Fix the transcript → banner → regenerate keeps sent items.
    const [seg] = await db.select().from(transcriptSegments).where(inArray(transcriptSegments.id, [...segIds])).orderBy(transcriptSegments.startMs).limit(1); // the 0 ms login-bug line, never the Monday one searched below
    await assert.rejects(svc.editTranscriptSegment(outsider, seg.id, "x"));
    await svc.editTranscriptSegment(member, seg.id, "Priya, please fix the login bug by tomorrow.");
    assert.equal((await svc.getMeeting(owner, meetingId)).meeting.transcriptEditedSinceSummary, true);
    await svc.revertTranscriptSegment(member, seg.id);
    assert.equal((await db.select().from(transcriptSegments).where(eq(transcriptSegments.id, seg.id)))[0].text, seg.text);

    // Send to tasks: into a table, once, owner and due date mapped.
    const [table] = await db.insert(pages).values({ workspaceId: ws.id, ownerId: owner.id, title: `Tasks ${tag}`, kind: "database", position: "a1", createdBy: owner.id }).returning();
    const [titleP, ownerP, dueP, linkP] = await db
      .insert(databaseProps)
      .values([
        { databasePageId: table.id, name: "Title", type: "title", position: "a0" },
        { databasePageId: table.id, name: "Assignee", type: "person", position: "a1" },
        { databasePageId: table.id, name: "Due", type: "date", position: "a2" },
        { databasePageId: table.id, name: "Meeting", type: "url", position: "a3" },
      ])
      .returning();
    await assert.rejects(sum.saveTaskTarget(owner, { name: "Tasks", tableId: table.id, fieldMap: { title: titleP.id, owner: dueP.id } }));
    const target = await sum.saveTaskTarget(owner, { name: "Tasks", tableId: table.id, fieldMap: { title: titleP.id, owner: ownerP.id, due: dueP.id, meeting_link: linkP.id }, isDefault: true });
    const fix = items.find((i) => i.text === "Fix the login bug")!;
    await assert.rejects(sum.sendActionItems(member, meetingId, [fix.id], target.id), (e: Error) => /can't open it/.test(e.message)); // the owner's private table: the member can't even open it
    const closed = await sum.sendActionItems(owner, meetingId, [fix.id], target.id); // Priya (member) can't open the owner's private table
    assert.match(closed.results[0].error!, /can't open/);
    await db.insert(schema.pageShares).values({ pageId: table.id, userId: member.id, level: "view", createdBy: owner.id });
    const sent = await sum.sendActionItems(owner, meetingId, [fix.id], target.id);
    const again = await sum.sendActionItems(owner, meetingId, [fix.id], target.id);
    assert.equal(sent.results[0].ok, true);
    assert.equal(again.results[0].rowId, sent.results[0].rowId);
    const rows = await db.select().from(pages).where(eq(pages.parentId, table.id));
    assert.equal(rows.length, 1);
    assert.equal(rows[0].title, "Fix the login bug");
    assert.deepEqual(rows[0].props?.[ownerP.id], [member.id]);
    assert.equal(rows[0].props?.[dueP.id], TOMORROW);
    assert.match(String(rows[0].props?.[linkP.id]), new RegExp(`/meetings/${meetingId}(\\?seg=[0-9a-f-]+)?$`));
    assert.equal((await svc.getMeeting(owner, meetingId)).meeting.actionItemsSent, 1);

    assert.equal((await sum.requestSummary(owner, meetingId, "regenerate")).status, "unchanged"); // the revert left the input as it was
    await svc.editTranscriptSegment(member, seg.id, "Priya, please fix the login bug by tomorrow.");
    await sum.requestSummary(owner, meetingId, "regenerate");
    await db.update(meetingJobs).set({ runAt: new Date() }).where(eq(meetingJobs.status, "queued"));
    await drain();
    const blocks2 = await pageBlocks();
    assert.equal(blocks2.filter((b) => text(b) === "Key points").length, 1, "regenerate replaces the notes, it doesn't add a second copy");
    assert.equal((await db.execute(sql`select 1 from page_versions where page_id = ${meetingId}`)).length, 1, "the earlier body is kept as a page version");
    const versions = await sum.listSummaryVersions(owner, meetingId);
    assert.equal(versions.length, 2);
    assert.equal(versions.find((v) => v.isCurrent)?.versionNo, 2);
    const after2 = await db.select().from(meetingActionItems).where(eq(meetingActionItems.meetingId, meetingId));
    assert.equal(after2.find((i) => i.id === fix.id)?.status, "sent");
    assert.equal(after2.filter((i) => i.text === "Fix the login bug").length, 1); // the matching new item was skipped

    // Sharing: a client share sees the summary only; transcript and audio are NOT_FOUND.
    const [share] = await db.insert(pageShares).values({ pageId: meetingId, userId: guest.id, level: "view", createdBy: owner.id }).returning();
    // A guest counts only a share made for guests (7.9), with the client defaults.
    await db.insert(schema.meetingShareScopes).values({ meetingId, shareId: share.id, isGuest: true, includeTranscript: false, createdBy: owner.id });
    const gv = await svc.getMeeting(guest, meetingId);
    assert.equal(gv.level, "view");
    assert.equal(gv.transcript, null);
    assert.equal(gv.notepad, null);
    assert.deepEqual(gv.recordings[0].audio, []);
    await assert.rejects(svc.getTranscript(guest, meetingId), (e: Error) => /doesn't exist/.test(e.message));
    await assert.rejects(admin.audioFile(guest, recordingId!, "mic"));
    await admin.setShareScope(owner, meetingId, share.id, { action_items: true, notes: false, transcript: true, audio: false });
    assert.ok((await svc.getTranscript(guest, meetingId)).segments.length > 0);

    // Search: the transcript word for those who may see it; nothing for others.
    const hits = await svc.searchMeetings(member, "Monday");
    assert.equal(hits[0]?.id, meetingId);
    assert.deepEqual(await svc.searchMeetings(outsider, "Monday"), []);
    assert.equal((await svc.findTranscriptHit(member, meetingId, "Monday"))?.startMs, 3000);

    // Retention (a recording made before audio stopped being kept): due date passes → due + reminder; audio stays until someone confirms.
    const oldDir = path.join(tmp, "ws", ws.id, recordingId!);
    mkdirSync(oldDir, { recursive: true });
    writeFileSync(path.join(oldDir, "mic.webm"), "old audio");
    await db.update(recordings).set({ deleteAfter: "2020-01-01", deleteStatus: "kept", audioDeletedAt: null, finalFiles: { mic: { storage_key: path.relative(tmp, path.join(oldDir, "mic.webm")), mime: "audio/webm", size_bytes: 9 } } }).where(eq(recordings.id, recordingId!));
    await admin.queueAudioReminders();
    const [due] = await db.select().from(recordings).where(eq(recordings.id, recordingId!));
    assert.equal(due.deleteStatus, "due");
    assert.ok(existsSync(path.join(tmp, due.finalFiles.mic!.storage_key)));
    assert.ok((await db.select().from(notifications).where(and(eq(notifications.userId, owner.id), sql`${notifications.sourceId} like 'audio-due:%'`))).length);
    await assert.rejects(admin.confirmAudioDeletion(member, [recordingId!]));
    await admin.confirmAudioDeletion(owner, [recordingId!]);
    await db.update(meetingJobs).set({ runAt: new Date() }).where(eq(meetingJobs.status, "queued"));
    await drain();
    const [gone] = await db.select().from(recordings).where(eq(recordings.id, recordingId!));
    assert.equal(gone.deleteStatus, "deleted");
    assert.ok(!existsSync(path.join(tmp, due.finalFiles.mic!.storage_key)));
    assert.ok((await svc.getTranscript(owner, meetingId)).segments.length > 0);

    // Trash and restore keep everything.
    await svc.deleteMeeting(owner, meetingId);
    assert.equal((await svc.listMeetings(owner, {})).items.length, 0);
    await svc.restoreMeeting(owner, meetingId);
    assert.equal((await svc.getMeeting(owner, meetingId)).summary?.versionNo, 2);

    // Upload (and the phone-call import path): pieces, transcription by the fake service, summary.
    const tone = toneChunks(4, 4000);
    await assert.rejects(svc.startRecordingUpload(owner, { sourceName: "call.exe", sizeBytes: 10, heldAt: new Date(), language: "en", attendees: [], consent: true }));
    const up = await svc.startRecordingUpload(owner, { sourceName: "call.ogg", sizeBytes: tone[0].byteLength, heldAt: new Date(Date.now() - 3600_000), language: "en", attendees: [], consent: true, kind: "phone_call", phoneNumber: "+91 98765 43210" });
    await assert.rejects(svc.completeRecordingUpload(owner, up.recordingId!));
    await svc.uploadRecordingChunk(owner, up.recordingId!, { channel: "upload", seq: 0, startMs: 0, durationMs: 0, mime: "audio/ogg", sha256: sha(tone[0]), bytes: tone[0] });
    await svc.completeRecordingUpload(owner, up.recordingId!);
    for (let i = 0; i < 20; i++) {
      await db.update(meetingJobs).set({ runAt: new Date() }).where(eq(meetingJobs.status, "queued"));
      await drain();
      const [um] = await db.select().from(meetings).where(eq(meetings.id, up.meetingId));
      const [us] = await db.select().from(meetingSummaries).where(eq(meetingSummaries.meetingId, up.meetingId));
      if (um.status === "ready" && us && ["ready", "failed"].includes(us.status)) break;
      await new Promise((r) => setTimeout(r, 300));
    }
    const uv = await svc.getMeeting(owner, up.meetingId);
    assert.equal(uv.meeting.mode, "phone_call");
    assert.equal(uv.meeting.status, "ready");
    assert.ok((uv.transcript?.segmentCount ?? 0) > 0);
    // A few seconds of tone is under 30 s of speech with no notes: the summary is refused as too short (Summary logic 3).
    assert.equal(uv.meeting.summaryStatus, "none"); // quiet: the page says "Too short to summarise", the meeting is not "Summary failed"
    assert.equal((await db.select().from(meetingSummaries).where(eq(meetingSummaries.meetingId, up.meetingId)))[0].error, "Not enough conversation to summarize.");
    assert.ok(uv.recordings[0].deleteAfter);
  } finally {
    // Clean up everything in the test workspace (FK order).
    const ids = (await db.select({ id: users.id }).from(users).where(eq(users.workspaceId, ws.id))).map((u) => u.id);
    await db.execute(sql`delete from meeting_jobs where payload->>'recordingId' in (select r.id::text from recordings r join meetings m on m.id = r.meeting_id where m.workspace_id = ${ws.id}) or payload->>'meetingId' in (select id::text from meetings where workspace_id = ${ws.id}) or payload->>'summaryId' in (select s.id::text from meeting_summaries s join meetings m on m.id = s.meeting_id where m.workspace_id = ${ws.id})`);
    await db.execute(sql`delete from notifications where workspace_id = ${ws.id}`);
    await purgeAuditLog(db, [ws.id]);
    await db.execute(sql`delete from meeting_action_items where meeting_id in (select id from meetings where workspace_id = ${ws.id})`);
    await db.execute(sql`update meeting_templates set default_task_target_id = null where workspace_id = ${ws.id}`);
    await db.execute(sql`delete from meeting_task_targets where workspace_id = ${ws.id}`);
    await db.execute(sql`delete from pages where workspace_id = ${ws.id} and parent_id is not null`);
    await db.execute(sql`delete from pages where workspace_id = ${ws.id}`);
    await db.execute(sql`delete from meeting_templates where workspace_id = ${ws.id}`);
    if (ids.length) await db.delete(users).where(inArray(users.id, ids));
    await db.delete(workspaces).where(eq(workspaces.id, ws.id));
  }
});
