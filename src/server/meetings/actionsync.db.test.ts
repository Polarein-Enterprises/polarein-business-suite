/*
 * 7.3 notes like Claude's notetaker, against Postgres: action items are one list shared by the notes page and the Action
 * items tab (a tick on either side shows on both), Regenerate keeps ticked items and their ids, @names become person
 * chips only for attendees and workspace members, and chips the notes generator writes never notify anyone.
 * No real API (a local fake answers the model call) and no real collab server (a throwaway one on a free port).
 * Skipped without DATABASE_URL; run with pnpm tsx --env-file=.env --test src/server/meetings/actionsync.db.test.ts.
 */
import { purgeAuditLog } from "../test-support/purge-audit";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { Server } from "@hocuspocus/server";
import postgres from "postgres";
import * as Y from "yjs";
import { eq, inArray, sql } from "drizzle-orm";

const skip = !process.env.DATABASE_URL;
const tmp = mkdtempSync(path.join(process.cwd(), "data-test-"));
process.env.MEETINGS_DATA_DIR = tmp;
process.env.NEXT_PUBLIC_COLLAB_URL = "ws://127.0.0.1:9"; // until the throwaway collab server is up
process.env.COLLAB_APPEND_TIMEOUT_MS = "1500";
process.env.COLLAB_SECRET ??= "y".repeat(40);

let answer: unknown[] = [];
const fake = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const j = JSON.parse(body);
    const refs = [...String(j.system[1].text).matchAll(/\[(t\d+)\]/g)].map((m) => m[1]);
    const input = {
      title: "ZZ sync",
      headlines: [{ heading: "Release plan", bullets: [{ text: "@Priya Sharma owns the release and @Zed Unknown reviews it", segment_ids: refs.slice(0, 1) }] }],
      decisions: [{ text: "Ship on Monday", segment_ids: [] }],
      action_items: answer.map((a) => ({ ...(a as object), segment_ids: refs.slice(0, 1) })),
      discussion: [{ topic: "Dates", points: [{ text: "Bob confirmed the date", segment_ids: [] }] }],
    };
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ content: [{ type: "tool_use", name: "submit_meeting_notes", input }], usage: { input_tokens: 1, output_tokens: 1 } }));
  });
});
after(async () => {
  fake.close();
  rmSync(tmp, { recursive: true, force: true });
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});

test("notes: shared action list, regenerate keeps ticks, chips only for known people and never notify", { skip, timeout: 120_000 }, async () => {
  const { db, schema } = await import("../db");
  const svc = await import("./service");
  const sum = await import("./summary");
  const { notesBlocks } = await import("../../lib/meetings/notes-page");
  const { appendToDoc, appendBlocks, withDoc } = await import("../collab-append");
  const { actionBoxes, isChecked } = await import("../../lib/meetings/action-blocks");
  const { personMentions, SILENT_MENTION } = await import("../../lib/mentions");
  const { syncActionDone } = await import("../../../server/meeting-actions-sync");
  const { notifyMentions } = await import("../../../server/notify-mentions");
  const { workspaces, users, meetings, meetingActionItems, notifications } = schema;
  const raw = postgres(process.env.DATABASE_URL!, { max: 2 });
  const tag = `zz-as-${Date.now()}`;
  const [ws] = await db.insert(workspaces).values({ name: `ZZ ${tag}` }).returning();
  let collab: Server | undefined;
  try {
    const person = async (name: string) => (await db.insert(users).values({ workspaceId: ws.id, email: `${name.replace(/\s/g, "")}-${tag}@example.com`, name, role: "member" }).returning())[0];
    const me = await person("Mia Owner");
    const bob = await person("Bob Attendee");
    await person("Priya Sharma"); // a member, not an attendee: still a chip
    process.env.MEETINGS_JOBS_WORKSPACE = ws.id;
    const { meetingId } = await svc.startMeeting(me, { title: "ZZ sync", mode: "notes_only", language: "en", attendees: [{ userId: bob.id }], consent: true, context: { type: "personal" } });
    await db.update(meetings).set({ status: "ready" }).where(eq(meetings.id, meetingId));
    await svc.saveMyNotes(me, meetingId, 1, [{ id: "n1", type: "paragraph", props: {}, content: [{ type: "text", text: "release talk", styles: {} }], children: [] }]);
    fake.listen(0);
    await new Promise((r) => fake.once("listening", r));
    process.env.ANTHROPIC_API_KEY = "test-key";
    process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(fake.address() as { port: number }).port}/v1/messages`;
    const generate = async () => {
      const q = await sum.requestSummary(me, meetingId, "regenerate");
      await sum.runSummary((q as { summaryId: string }).summaryId, 0);
    };
    const items = () => db.select().from(meetingActionItems).where(eq(meetingActionItems.meetingId, meetingId)).orderBy(sql`${meetingActionItems.position} collate "C"`);

    answer = [
      { text: "Write the release notes", owner_name: "Priya", due_text: "Friday" },
      { text: "Book the demo room", owner_name: "Bob" },
      { text: "Email the vendor", owner_name: "Zed Unknown" },
    ];
    await generate();
    const first = await items();
    assert.equal(first.length, 3);

    // The notes page: boxes carry the item ids, owners are chips only for known people, the chips are silent.
    const page = async () => {
      const { people, members } = await sum.notesPeople(meetingId, ws.id);
      const blocks = notesBlocks({ topics: [{ title: "Release plan", points: [{ text: "@Priya Sharma owns the release and @Zed Unknown reviews it" }] }], decisions: [], sections: [], actionItems: await sum.notesActions(meetingId) }, { heldAt: new Date(), timeZone: "UTC", people, members });
      // Pages written before 24 Dec 2026 hold a second box for a task, "<id>~n"; both must keep following each other.
      return [...blocks, ...blocks.flatMap((b) => (b.type === "checkListItem" ? [{ ...b, id: `${b.id}~n` }] : []))];
    };
    const doc = new Y.Doc();
    appendToDoc(doc, await page());
    const boxes = actionBoxes(doc);
    assert.equal(boxes.size, 3);
    assert.equal(boxes.get(first[0].id)!.length, 2, "both boxes of the same item");
    const chips = (d: Y.Doc) => {
      const out: Y.XmlElement[] = [];
      const walk = (n: Y.XmlFragment | Y.XmlElement) => n.toArray().forEach((c) => c instanceof Y.XmlElement && (c.nodeName === "mention" ? out.push(c) : walk(c)));
      walk(d.getXmlFragment("document-store"));
      return out;
    };
    const labels = chips(doc).map((c) => String(c.getAttribute("label")));
    assert.ok(labels.includes("Priya Sharma") && labels.includes("Bob Attendee"), "members and attendees become chips");
    assert.ok(!labels.some((l) => /Zed/.test(l)), "an unknown name stays plain text");
    assert.ok(chips(doc).every((c) => c.getAttribute("by") === SILENT_MENTION));
    assert.deepEqual(personMentions(doc), [], "the notes generator's chips are not mentions");
    const count = async () => (await db.select().from(notifications).where(eq(notifications.workspaceId, ws.id))).length;
    const before = await count();
    assert.equal(await notifyMentions(raw, meetingId, doc), 0);
    assert.equal(await count(), before, "no inbox notification");
    // A person typing a chip by hand still notifies (positive control).
    const typed = new Y.Doc();
    appendToDoc(typed, [{ type: "paragraph", text: "hi" }]);
    const para = (typed.getXmlFragment("document-store").get(0) as Y.XmlElement).get(0) as Y.XmlElement;
    const chip = new Y.XmlElement("mention");
    for (const [k, v] of Object.entries({ kind: "user", id: bob.id, label: "Bob Attendee", mid: "m1", by: me.id })) chip.setAttribute(k, v);
    (para.get(0) as Y.XmlElement).insert(0, [chip]);
    assert.equal(await notifyMentions(raw, meetingId, typed), 1);

    // Page to tab: a tick on one box marks the item done and ticks its other box. Unticking undoes it.
    boxes.get(first[0].id)![1].setAttribute("checked", true as never);
    assert.equal(await syncActionDone(raw, meetingId, doc), 1);
    assert.ok((await items())[0].doneAt);
    assert.ok(actionBoxes(doc).get(first[0].id)!.every(isChecked));
    actionBoxes(doc).get(first[0].id)![0].setAttribute("checked", false as never);
    assert.equal(await syncActionDone(raw, meetingId, doc), 1);
    assert.equal((await items())[0].doneAt, null);
    assert.ok(!actionBoxes(doc).get(first[0].id)!.some(isChecked));
    assert.equal(await syncActionDone(raw, meetingId, doc), 0, "idempotent");

    // Through a real collab server (throwaway): page to tab, then tab to page.
    const saved = new Map<string, Uint8Array>(); // the page_docs of the throwaway server
    collab = new Server({
      address: "127.0.0.1", port: 0, quiet: true, debounce: 50, maxDebounce: 100,
      async onLoadDocument({ documentName, document }) { const st = saved.get(documentName); if (st) Y.applyUpdate(document, st); return document; },
      async onStoreDocument({ documentName, document }) { await syncActionDone(raw, documentName, document); saved.set(documentName, Y.encodeStateAsUpdate(document)); },
    });
    await collab.listen();
    process.env.NEXT_PUBLIC_COLLAB_URL = `ws://127.0.0.1:${collab.address.port}`;
    await appendBlocks(meetingId, await page(), true);
    await withDoc(meetingId, (d) => actionBoxes(d).get(first[1].id)![0].setAttribute("checked", true as never)); // a person ticks it in the editor
    for (let i = 0; i < 40 && !(await items())[1].doneAt; i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok((await items())[1].doneAt, "ticked on the page: done in the tab");
    await sum.setActionDone(me, first[2].id, true); // ticked in the tab
    let seen: boolean[] = [];
    await withDoc(meetingId, (d) => (seen = actionBoxes(d).get(first[2].id)!.map(isChecked)));
    assert.deepEqual(seen, [true, true], "ticked in the tab: ticked on the page (both boxes)");
    assert.ok((await items())[2].doneAt);
    await sum.setActionDone(me, first[2].id, false);
    await withDoc(meetingId, (d) => (seen = actionBoxes(d).get(first[2].id)!.map(isChecked)));
    assert.deepEqual(seen, [false, false]);
    process.env.NEXT_PUBLIC_COLLAB_URL = "ws://127.0.0.1:9";
    await assert.rejects(sum.setActionDone(me, first[2].id, true), /couldn't be reached/);
    assert.equal((await items())[2].doneAt, null, "a tick the page can't take is undone");
    process.env.NEXT_PUBLIC_COLLAB_URL = `ws://127.0.0.1:${collab.address.port}`;

    // Regenerate: matching items keep their rows, ids and ticks; unmatched undone AI items are replaced.
    answer = [
      { text: "Write the release notes", owner_name: "Priya" }, // same item
      { text: "Book the demo room", owner_name: "Bob" }, // same, done on the page
      { text: "Draft the launch post", owner_name: "Mia Owner" }, // new
    ];
    await db.execute(sql`update meeting_summaries set input_hash = 'older' where meeting_id = ${meetingId}`); // the conversation changed
    await generate();
    const again = await items();
    assert.deepEqual(again.slice(0, 2).map((i) => i.id), [first[0].id, first[1].id], "stable ids");
    assert.ok(!again[0].doneAt && again[1].doneAt, "done state survives");
    assert.ok(!again.some((i) => i.id === first[2].id), "the unmatched undone item was replaced");
    assert.equal(again.length, 3);
    assert.equal(again[2].text, "Draft the launch post");
    // A ticked item the new notes no longer mention stays.
    await db.update(meetingActionItems).set({ doneAt: new Date() }).where(eq(meetingActionItems.id, again[2].id));
    answer = [{ text: "Write the release notes", owner_name: "Priya" }];
    await db.execute(sql`update meeting_summaries set input_hash = 'old' where meeting_id = ${meetingId}`); // the conversation changed
    await generate();
    assert.ok((await items()).some((i) => i.id === again[2].id && i.doneAt), "a done item is never dropped");
  } finally {
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_BASE_URL;
    await collab?.destroy();
    const ids = (await db.select({ id: users.id }).from(users).where(eq(users.workspaceId, ws.id))).map((u) => u.id);
    await db.execute(sql`delete from notifications where workspace_id = ${ws.id}`);
    await purgeAuditLog(db, [ws.id]);
    await db.execute(sql`delete from meeting_action_items where meeting_id in (select id from meetings where workspace_id = ${ws.id})`);
    await db.execute(sql`delete from pages where workspace_id = ${ws.id} and parent_id is not null`);
    await db.execute(sql`delete from pages where workspace_id = ${ws.id}`);
    await db.execute(sql`delete from meeting_templates where workspace_id = ${ws.id}`);
    if (ids.length) await db.delete(users).where(inArray(users.id, ids));
    await db.delete(workspaces).where(eq(workspaces.id, ws.id));
    await raw.end();
  }
});
