/*
 * 7.3 phase D against Postgres: no AI call without a key; notes from a fake model (kind, manual points kept on
 * regenerate); routing and review; confirm fanning out to two teamspaces (once, even run twice); a confirmer who can't
 * edit makes a suggestion that an editor accepts; assignee notified; the "New from meetings today" strip and saved views.
 * No real API: a local fake answers the model call. Skipped without DATABASE_URL; run with
 * pnpm tsx --env-file=.env --test src/server/meetings/tasks.db.test.ts.
 */
import { purgeAuditLog } from "../test-support/purge-audit";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { and, eq, inArray, sql } from "drizzle-orm";

// Who may open a task table is judged by src/server/pages.ts, the web app's: its "server-only" guard is stubbed here.
const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const guard = req.resolve("server-only");
req.cache[guard] = { id: guard, filename: guard, loaded: true, exports: {} } as never;

const skip = !process.env.DATABASE_URL;
const tmp = mkdtempSync(path.join(process.cwd(), "data-test-"));
process.env.MEETINGS_DATA_DIR = tmp;
process.env.NEXT_PUBLIC_COLLAB_URL = "ws://127.0.0.1:9"; // the notes page write fails fast; the real collab server on :1234 is never touched
process.env.COLLAB_APPEND_TIMEOUT_MS = "1500";
process.env.COLLAB_SECRET ??= "y".repeat(40);
delete process.env.ANTHROPIC_API_KEY; // the first half of the test has no key at all
delete process.env.ANTHROPIC_BASE_URL;

const calls: string[] = [];
const fake = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const j = JSON.parse(body);
    calls.push(j.messages[0].content);
    const refs = [...String(j.system[1].text).matchAll(/\[(t\d+)\]/g)].map((m) => m[1]);
    const input = {
      title: "Sprint retro",
      headlines: [{ heading: "The demo landed", bullets: [{ text: "Demo landed", segment_ids: refs.slice(0, 1) }] }],
      decisions: [{ text: "Try pairing on reviews", segment_ids: refs.slice(0, 1) }],
      action_items: [{ text: "Set up review pairing", owner_name: "Bob", priority: "high", project_hint: "ZZ team B", due_date: "2030-12-20", segment_ids: refs.slice(0, 1) }],
      discussion: [{ topic: "What went well", points: [{ text: "The demo", segment_ids: [] }] }],
    };
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ content: [{ type: "tool_use", name: "submit_meeting_notes", input }], usage: { input_tokens: 10, output_tokens: 5 } }));
  });
});
after(async () => {
  fake.close();
  rmSync(tmp, { recursive: true, force: true });
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});

test("phase D: notes, routing, confirm fan-out, suggestion path, strip", { skip, timeout: 120_000 }, async () => {
  const { db, schema } = await import("../db");
  const svc = await import("./service");
  const sum = await import("./summary");
  const ai = await import("./ai");
  const tasks = await import("./tasks");
  const { workspaces, users, pages, meetings, meetingSummaries, meetingActionItems, notifications, teamspaces, teamspaceMembers, pageOrigins, databaseViews, databaseProps } = schema;
  const tag = `zz-d-${Date.now()}`;
  const [ws] = await db.insert(workspaces).values({ name: `ZZ ${tag}` }).returning();
  try {
    const person = async (name: string, role: "owner" | "admin" | "member" | "guest") => (await db.insert(users).values({ workspaceId: ws.id, email: `${name.replace(/\s/g, "")}-${tag}@example.com`, name, role }).returning())[0];
    const me = await person("Confirmer", "member");
    const bob = await person("Bob", "member");
    const ownerC = await person("Owner C", "member");
    const guest = await person("Guesty", "guest");
    const team = async (name: string, members: [typeof me, "owner" | "member" | "viewer"][]) => {
      const [t] = await db.insert(teamspaces).values({ workspaceId: ws.id, name, createdBy: me.id }).returning();
      for (const [u, role] of members) await db.insert(teamspaceMembers).values({ teamspaceId: t.id, userId: u.id, role, sidebarPosition: "a0" });
      return t;
    };
    const A = await team(`ZZ team A ${tag}`, [[me, "owner"], [bob, "member"]]);
    const B = await team(`ZZ team B ${tag}`, [[me, "member"], [bob, "member"]]);
    const C = await team(`ZZ team C ${tag}`, [[me, "viewer"], [ownerC, "owner"]]);
    const D = await team(`ZZ team D ${tag}`, [[me, "member"]]); // no tasks table

    // 1. No key: no summary row, no outbound call, plain message; manual decisions still work.
    const { meetingId } = await svc.startMeeting(me, { title: "ZZ sprint retro", mode: "notes_only", language: "en", attendees: [{ userId: bob.id }], consent: true, context: { type: "teamspace", id: A.id } });
    await db.update(meetings).set({ status: "ready" }).where(eq(meetings.id, meetingId));
    let outbound = 0;
    const spy = (async () => ((outbound += 1), new Response("{}"))) as typeof fetch;
    assert.equal(await ai.aiConfigured(ws.id), false);
    await assert.rejects(ai.callTool(ws.id, { tool: "submit_meeting_notes", model: "x" }, spy), /need an AI key/);
    assert.equal(outbound, 0);
    assert.deepEqual(await sum.requestSummary(me, meetingId, "regenerate"), { status: "no_key" });
    assert.equal((await db.select().from(meetingSummaries).where(eq(meetingSummaries.meetingId, meetingId))).length, 0);
    await sum.addManualPoint(me, meetingId, { kind: "decision", text: "Use pairing on reviews" });
    await sum.addManualPoint(me, meetingId, { kind: "point", text: "Sprint felt long" });
    const manual = (await db.select().from(meetingSummaries).where(eq(meetingSummaries.meetingId, meetingId)))[0];
    assert.equal(manual.trigger, "manual");
    assert.equal(manual.decisions.length, 1);
    assert.equal(manual.decisions[0].manual, true);

    // 2. A key (fake local model): structured notes saved, kind from the title, manual points carried over.
    assert.deepEqual(await svc.saveMyNotes(me, meetingId, 1, [{ id: "n1", type: "paragraph", props: {}, content: [{ type: "text", text: "retro: demo landed, pairing on reviews, Bob sets it up for team B by 20 Dec 2030", styles: {} }], children: [] }]), { ok: true, version: 2 });
    fake.listen(0);
    await new Promise((r) => fake.once("listening", r));
    const port = (fake.address() as { port: number }).port;
    process.env.ANTHROPIC_API_KEY = "test-key";
    process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${port}/v1/messages`;
    const q = await sum.requestSummary(me, meetingId, "regenerate");
    assert.equal(q.status, "queued");
    await sum.runSummary((q as { summaryId: string }).summaryId, 0);
    const cur = (await db.select().from(meetingSummaries).where(and(eq(meetingSummaries.meetingId, meetingId), eq(meetingSummaries.isCurrent, true))))[0];
    assert.equal(cur.status, "ready");
    assert.equal(cur.noteKind, "retro");
    assert.equal(cur.tldr, "The demo landed");
    assert.equal(cur.topics[0].title, "The demo landed");
    assert.equal(cur.sections[0].title, "What went well");
    assert.deepEqual(cur.decisions.map((d) => d.text), ["Try pairing on reviews", "Use pairing on reviews"], "AI decision, then the manual one carried over");
    assert.ok(cur.keyPoints.some((k) => k.manual && k.text === "Sprint felt long"));
    assert.match(calls[0], /submit_meeting_notes/);
    const items0 = await db.select().from(meetingActionItems).where(eq(meetingActionItems.meetingId, meetingId));
    assert.equal(items0[0].priority, "high");
    assert.equal(items0[0].projectHint, "ZZ team B");
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_BASE_URL;

    // 3. Task tables: found by name (A), created on request (B, mapped), none (D), missing (C is detected but read-only for me).
    assert.equal(await tasks.taskTableOf(A.id, me), null);
    const tA = await tasks.createTasksTable(me, A.id);
    assert.equal(tA.title, "Tasks");
    assert.equal(tA.source, "mapped", "the owner's create also maps it");
    assert.ok(tA.fieldMap.owner && tA.fieldMap.due && tA.fieldMap.priority);
    const tB = await tasks.createTasksTable(me, B.id);
    const tCid = (await db.insert(pages).values({ workspaceId: ws.id, teamspaceId: C.id, kind: "database", title: "Tasks", position: "a0", createdBy: ownerC.id }).returning())[0].id;
    for (const [i, n] of ["Name", "Assignee", "Due"].entries()) await db.insert(databaseProps).values({ databasePageId: tCid, name: n, type: ["title", "person", "date"][i] as "title", position: `a${i}` });
    assert.equal((await tasks.taskTableOf(C.id, me))?.source, "detected");
    assert.equal(await tasks.taskTableOf(D.id, me), null);
    await assert.rejects(tasks.createTasksTable(guest, D.id), /can't add a table/);
    const salary = await db.insert(pages).values({ workspaceId: ws.id, teamspaceId: D.id, kind: "database", title: "Tasks salaries", position: "a0", createdBy: me.id, accessRestricted: true }).returning();
    assert.equal(await tasks.taskTableOf(D.id, me), null, "a restricted table is never offered");
    void salary;

    // 4. Review suggests teams; the confirmer edits.
    const add = async (text: string, extra: Record<string, unknown> = {}) => (await sum.addActionItem(me, meetingId, { text, ...extra })) as typeof meetingActionItems.$inferSelect;
    const i1 = await add("Draft the A estimate", { ownerUserId: me.id, dueDate: "2026-12-18" });
    const i2 = await add("Prepare the demo", { ownerUserId: bob.id });
    const i3 = await add("Ping the ZZ team C owner about tokens");
    const i4 = await add("Reorganise the board", { ownerUserId: guest.id });
    const rev = await tasks.reviewActionItems(me, meetingId);
    const sug = (id: string) => rev.items.find((i) => i.id === id)!.teamspaceId;
    assert.equal(sug(items0[0].id), B.id, "the project hint names team B");
    assert.equal(sug(i1.id), A.id, "the meeting's team");
    assert.equal(rev.teams.find((t) => t.id === B.id)?.table?.title, "Tasks");
    assert.equal(rev.teams.find((t) => t.id === C.id)?.canAdd, false);
    assert.equal(rev.teams.find((t) => t.id === A.id)?.canAdd, true);
    assert.equal(rev.teams.find((t) => t.id === D.id)?.table, null);

    // 5. Confirm: three items to two teams; run twice, still three rows; assignee notified; fields filled.
    const decisions = [
      { id: i1.id, teamspaceId: A.id },
      { id: i2.id, teamspaceId: A.id, priority: "medium" as const },
      { id: items0[0].id, teamspaceId: B.id, ownerUserId: bob.id },
    ];
    const first = await tasks.confirmActionItems(me, meetingId, { items: decisions });
    assert.deepEqual(first.results.map((r) => r.ok), [true, true, true]);
    const again = await tasks.confirmActionItems(me, meetingId, { items: decisions });
    assert.deepEqual(again.results.map((r) => r.rowId), first.results.map((r) => r.rowId), "the same rows, nothing new");
    const rowsIn = async (tableId: string) => db.select().from(pages).where(and(eq(pages.parentId, tableId), sql`${pages.deletedAt} is null`));
    const rA = await rowsIn(tA.tableId);
    const rB = await rowsIn(tB.tableId);
    assert.equal(rA.length, 2);
    assert.equal(rB.length, 1);
    assert.deepEqual(rA.map((r) => r.title).sort(), ["Draft the A estimate", "Prepare the demo"]);
    const estimate = rA.find((r) => r.title === "Draft the A estimate")!;
    assert.deepEqual(estimate.props![tA.fieldMap.owner!], [me.id]);
    assert.equal(estimate.props![tA.fieldMap.due!], "2026-12-18");
    assert.match(String(estimate.props![tA.fieldMap.meeting_link!]), new RegExp(`/meetings/${meetingId}$`), "the Meeting column links back");
    const setup = rB[0];
    assert.equal(setup.title, "Set up review pairing");
    assert.ok(setup.props![tB.fieldMap.priority!], "priority High set from the item");
    assert.equal(setup.props![tB.fieldMap.due!], "2030-12-20");
    const notes = await db.select().from(notifications).where(and(eq(notifications.userId, bob.id), sql`${notifications.sourceId} like 'meeting-task:%'`));
    assert.equal(notes.length, 2, "Bob is told once per task, not twice");
    assert.equal((await db.select().from(notifications).where(and(eq(notifications.userId, me.id), sql`${notifications.sourceId} like 'meeting-task:%'`))).length, 0, "you aren't notified about your own confirm");
    const sentItems = await db.select().from(meetingActionItems).where(inArray(meetingActionItems.id, [i1.id, i2.id, items0[0].id]));
    assert.ok(sentItems.every((i) => i.status === "sent" && i.reviewStatus === "confirmed" && i.taskRowId));
    assert.equal((await db.select().from(pageOrigins).where(eq(pageOrigins.sourceId, meetingId))).length, 3);
    // One notice per task: the 7.7 assignment loop must not announce the same person a second time, but they still follow the row.
    const { assignmentTick } = await import("../../../server/notify-events");
    await assignmentTick(db.$client);
    assert.equal((await db.select().from(notifications).where(and(eq(notifications.userId, bob.id), eq(notifications.kind, "assignment")))).length, 0, "no second notice");
    assert.equal((await db.execute(sql`select 1 from follows where user_id = ${bob.id} and page_id = ${setup.id} and reason = 'assigned'`)).length, 1);

    // 6. A team I can't edit: a suggestion, no row; the owner accepts it; an assignee outside a team is refused.
    const toC = await tasks.confirmActionItems(me, meetingId, { items: [{ id: i3.id, teamspaceId: C.id }] });
    assert.equal(toC.results[0].ok, true);
    assert.equal(toC.results[0].suggestedTo, ownerC.id);
    assert.equal((await rowsIn(tCid)).length, 0);
    const [s3] = await db.select().from(meetingActionItems).where(eq(meetingActionItems.id, i3.id));
    assert.equal(s3.status, "suggested");
    const sn = (await db.select().from(notifications).where(and(eq(notifications.userId, ownerC.id), sql`${notifications.sourceId} like 'meeting-suggest:%'`)))[0];
    assert.equal(sn.detail?.suggestion, i3.id);
    await assert.rejects(tasks.acceptSuggestion(me, i3.id), /isn't yours|can't add rows/);
    assert.ok((await tasks.mySuggestions(ownerC)).some((s) => s.id === i3.id));
    await tasks.acceptSuggestion(ownerC, i3.id);
    assert.equal((await rowsIn(tCid)).length, 1);
    await tasks.acceptSuggestion(ownerC, i3.id).catch(() => undefined);
    assert.equal((await rowsIn(tCid)).length, 1, "accepting twice adds nothing");
    const bad = await tasks.confirmActionItems(me, meetingId, { items: [{ id: i4.id, teamspaceId: A.id }] });
    assert.equal(bad.results[0].ok, false);
    assert.match(bad.results[0].error!, /can't see/);
    const noTable = await tasks.confirmActionItems(me, meetingId, { items: [{ id: i4.id, teamspaceId: D.id, ownerUserId: null }] });
    assert.match(noTable.results[0].error!, /no Tasks table/);
    const made = await tasks.confirmActionItems(me, meetingId, { items: [{ id: i4.id, teamspaceId: D.id, ownerUserId: null }], createTables: [D.id] });
    assert.equal(made.results[0].ok, true, "Create a Tasks table, then the task");
    assert.equal((await tasks.taskTableOf(D.id, me))?.title, "Tasks");

    // 6b. "Send to tasks" makes the same task as Review: From meeting mark, priority, starting status, and only for an assignee who can open it.
    const target = await sum.saveTaskTarget(me, { name: "ZZ A tasks", tableId: tA.tableId, fieldMap: { title: tA.fieldMap.title, owner: tA.fieldMap.owner, due: tA.fieldMap.due } });
    const j1 = await add("Send the minutes", { ownerUserId: bob.id });
    await db.update(meetingActionItems).set({ priority: "high" }).where(eq(meetingActionItems.id, j1.id));
    const out = await add("Show the guest around", { ownerUserId: guest.id });
    const stranger = await add("Audit the A accounts", { ownerUserId: ownerC.id });
    await db.update(teamspaces).set({ visibility: "closed" }).where(eq(teamspaces.id, A.id));
    const sent = await sum.sendActionItems(me, meetingId, [j1.id, out.id, stranger.id], target.id);
    assert.deepEqual(sent.results.map((r) => r.ok), [true, false, false]);
    assert.match(sent.results[1].error!, /can't open/);
    assert.match(sent.results[2].error!, /can't open/);
    const rowId = sent.results[0].rowId!;
    assert.equal((await tasks.rowOrigin(rowId))?.meetingId, meetingId, "marked From meeting");
    const [row] = await db.select().from(pages).where(eq(pages.id, rowId));
    const propsA = await db.select().from(databaseProps).where(eq(databaseProps.databasePageId, tA.tableId));
    assert.ok(row.props![tA.fieldMap.priority!], "priority set");
    assert.ok(row.props![propsA.find((x) => x.type === "status")!.id], "starting status set");
    await db.delete(pageOrigins).where(eq(pageOrigins.pageId, rowId));

    // 7. The strip: today's meeting rows only; saved views untouched.
    const spec = { type: "table", sorts: [{ propId: "x", dir: "asc" }] };
    const [view] = await db.insert(databaseViews).values({ databasePageId: tA.tableId, name: "ZZ sorted", spec, position: "a0", createdBy: me.id }).returning();
    const [manualRow] = await db.insert(pages).values({ workspaceId: ws.id, teamspaceId: A.id, parentId: tA.tableId, title: "Typed by hand", position: "b0", rowNumber: 9, createdBy: me.id }).returning();
    const [old] = await db.insert(pages).values({ workspaceId: ws.id, teamspaceId: A.id, parentId: tA.tableId, title: "Yesterday", position: "b1", rowNumber: 10, createdBy: me.id }).returning();
    await db.insert(pageOrigins).values({ pageId: old.id, source: "meeting", sourceId: meetingId, createdOn: "2020-01-01" });
    const strip = await tasks.newFromMeetingsToday(ws.id, tA.tableId);
    assert.deepEqual(strip.map((r) => r.title).sort(), ["Draft the A estimate", "Prepare the demo"]);
    assert.ok(strip.every((r) => r.meetingId === meetingId));
    assert.ok(!strip.some((r) => r.id === manualRow.id || r.id === old.id));
    assert.deepEqual((await tasks.newFromMeetingsToday(ws.id, tB.tableId)).map((r) => r.title), ["Set up review pairing"]);
    assert.equal((await tasks.newFromMeetingsToday(ws.id, tA.tableId, new Date("2020-01-01T06:00:00Z"))).length, 1, "another day shows that day's rows");
    assert.deepEqual((await db.select().from(databaseViews).where(eq(databaseViews.id, view.id)))[0].spec, spec, "sorts untouched");
    assert.equal((await tasks.rowOrigin(estimate.id))?.meetingId, meetingId);
    assert.equal(await tasks.rowOrigin(manualRow.id), null);
  } finally {
    const ids = (await db.select({ id: users.id }).from(users).where(eq(users.workspaceId, ws.id))).map((u) => u.id);
    await db.execute(sql`delete from notifications where workspace_id = ${ws.id}`);
    await purgeAuditLog(db, [ws.id]);
    await db.execute(sql`delete from meeting_action_items where meeting_id in (select id from meetings where workspace_id = ${ws.id})`);
    await db.execute(sql`delete from teamspace_task_tables where teamspace_id in (select id from teamspaces where workspace_id = ${ws.id})`);
    await db.execute(sql`delete from pages where workspace_id = ${ws.id} and parent_id is not null`);
    await db.execute(sql`delete from pages where workspace_id = ${ws.id}`);
    await db.execute(sql`delete from teamspace_members where teamspace_id in (select id from teamspaces where workspace_id = ${ws.id})`);
    await db.execute(sql`delete from teamspaces where workspace_id = ${ws.id}`);
    await db.execute(sql`delete from meeting_templates where workspace_id = ${ws.id}`);
    if (ids.length) await db.delete(users).where(inArray(users.id, ids));
    await db.delete(workspaces).where(eq(workspaces.id, ws.id));
  }
});

test("R33-3: a task table that is closed to someone isn't taken for a missing one", { skip, timeout: 60_000 }, async () => {
  const { db, schema } = await import("../db");
  const svc = await import("./service");
  const tasks = await import("./tasks");
  const { workspaces, users, pages, teamspaces, teamspaceMembers, teamspaceTaskTables, meetingActionItems } = schema;
  const tag = `zz-r333-${Date.now()}`;
  const [ws] = await db.insert(workspaces).values({ name: `ZZ ${tag}` }).returning();
  try {
    const person = async (name: string, role: "admin" | "member") => (await db.insert(users).values({ workspaceId: ws.id, email: `${name}-${tag}@example.com`, name, role }).returning())[0]!;
    const me = await person("member", "member");
    const admin = await person("admin", "admin");
    const other = await person("other", "member");
    const [t] = await db.insert(teamspaces).values({ workspaceId: ws.id, name: `ZZ ${tag}`, createdBy: other.id }).returning();
    for (const u of [me, admin, other]) await db.insert(teamspaceMembers).values({ teamspaceId: t!.id, userId: u.id, role: "member", sidebarPosition: "a0" });
    // The chosen table sits under a restricted page that neither of them can open.
    const [closed] = await db.insert(pages).values({ workspaceId: ws.id, teamspaceId: t!.id, kind: "page", title: "ZZ closed", accessRestricted: true, position: "a0", createdBy: other.id }).returning();
    const [chosen] = await db.insert(pages).values({ workspaceId: ws.id, teamspaceId: t!.id, parentId: closed!.id, kind: "database", title: "Tasks", position: "a0", createdBy: other.id }).returning();
    await db.insert(teamspaceTaskTables).values({ teamspaceId: t!.id, tableId: chosen!.id, fieldMap: { title: "title" }, setBy: other.id });
    const unchanged = async () => {
      assert.equal((await db.select().from(pages).where(and(eq(pages.teamspaceId, t!.id), eq(pages.kind, "database")))).length, 1, "no other table is made");
      assert.equal((await db.select().from(teamspaceTaskTables).where(eq(teamspaceTaskTables.teamspaceId, t!.id)))[0]!.tableId, chosen!.id, "the choice stays");
    };

    const CLOSED = /This teamspace's task table isn't open to you/;
    for (const who of [me, admin]) await assert.rejects(tasks.createTasksTable(who, t!.id), CLOSED);
    await unchanged();
    const { meetingId } = await svc.startMeeting(me, { title: "ZZ closed table", mode: "notes_only", language: "en", consent: true });
    const [item] = await db.insert(meetingActionItems).values({ meetingId, source: "person", text: "ZZ do it", position: "a0" }).returning();
    for (const createTables of [undefined, [t!.id]]) {
      const r = await tasks.confirmActionItems(me, meetingId, { items: [{ id: item!.id, teamspaceId: t!.id }], createTables });
      assert.equal(r.results[0]!.ok, false);
      assert.match(r.results[0]!.error!, CLOSED);
    }
    await unchanged();
    // The same without a chosen table: one named "Tasks" that they can't open.
    await db.delete(teamspaceTaskTables).where(eq(teamspaceTaskTables.teamspaceId, t!.id));
    await assert.rejects(tasks.createTasksTable(me, t!.id), CLOSED);
  } finally {
    const ids = (await db.select({ id: users.id }).from(users).where(eq(users.workspaceId, ws.id))).map((u) => u.id);
    await db.execute(sql`delete from notifications where workspace_id = ${ws.id}`);
    await purgeAuditLog(db, [ws.id]);
    await db.execute(sql`delete from meeting_action_items where meeting_id in (select id from meetings where workspace_id = ${ws.id})`);
    await db.execute(sql`delete from teamspace_task_tables where teamspace_id in (select id from teamspaces where workspace_id = ${ws.id})`);
    await db.execute(sql`delete from pages where workspace_id = ${ws.id} and parent_id is not null`);
    await db.execute(sql`delete from pages where workspace_id = ${ws.id}`);
    await db.execute(sql`delete from teamspace_members where teamspace_id in (select id from teamspaces where workspace_id = ${ws.id})`);
    await db.execute(sql`delete from teamspaces where workspace_id = ${ws.id}`);
    await db.execute(sql`delete from meeting_templates where workspace_id = ${ws.id}`);
    if (ids.length) await db.delete(users).where(inArray(users.id, ids));
    await db.delete(workspaces).where(eq(workspaces.id, ws.id));
  }
});

test("an item about a task that is already there links to it instead of making a second one", { skip, timeout: 120_000 }, async () => {
  const { db, schema } = await import("../db");
  const svc = await import("./service");
  const sum = await import("./summary");
  const tasks = await import("./tasks");
  const { workspaces, users, pages, meetings, meetingActionItems, notifications, teamspaces, teamspaceMembers, pageOrigins, databaseProps } = schema;
  const tag = `zz-link-${Date.now()}`;
  const [ws] = await db.insert(workspaces).values({ name: `ZZ ${tag}` }).returning();
  try {
    const person = async (name: string, role: "admin" | "member") => (await db.insert(users).values({ workspaceId: ws.id, email: `${name}-${tag}@example.com`, name, role }).returning())[0]!;
    const me = await person("Reviewer", "member");
    const asha = await person("Asha", "member");
    const ravi = await person("Ravi", "member");
    const lead = await person("Lead", "member");
    const team = async (name: string, members: [typeof me, "owner" | "member" | "viewer"][]) => {
      const [t] = await db.insert(teamspaces).values({ workspaceId: ws.id, name, createdBy: lead.id }).returning();
      for (const [u, role] of members) await db.insert(teamspaceMembers).values({ teamspaceId: t!.id, userId: u.id, role, sidebarPosition: "a0" });
      return t!;
    };
    const A = await team(`ZZ A ${tag}`, [[lead, "owner"], [me, "member"], [asha, "member"], [ravi, "member"]]);
    const B = await team(`ZZ B ${tag}`, [[me, "member"], [asha, "member"]]);
    const C = await team(`ZZ C ${tag}`, [[me, "viewer"], [lead, "owner"]]); // I can read its table, not edit it
    const tA = await tasks.createTasksTable(me, A.id);
    const tB = await tasks.createTasksTable(me, B.id);
    const tC = await tasks.createTasksTable(lead, C.id);
    const propsA = await db.select().from(databaseProps).where(eq(databaseProps.databasePageId, tA.tableId));
    const statusA = propsA.find((p) => p.type === "status")!;
    const doneId = statusA.options!.find((o) => o.group === "complete" || o.name === "Done")!.id;
    let n = 0;
    const rowIn = async (t: { tableId: string }, ts: string, title: string, props: Record<string, unknown> = {}) =>
      (await db.insert(pages).values({ workspaceId: ws.id, teamspaceId: ts, parentId: t.tableId, title, props, position: `c${String(n++).padStart(3, "0")}`, rowNumber: 100 + n * 50, createdBy: lead.id }).returning())[0]!;
    const invoice = await rowIn(tA, A.id, "Send invoice to Asha");
    const ios = await rowIn(tA, A.id, "Fix login bug on iOS", { [tA.fieldMap.owner!]: [ravi.id], [tA.fieldMap.due!]: "2026-12-20" });
    await rowIn(tA, A.id, "Archive the old price list", { [statusA.id]: doneId });
    const inB = await rowIn(tB, B.id, "Send invoice to Asha", { [tB.fieldMap.owner!]: [asha.id] });
    const inC = await rowIn(tC, C.id, "ZZ secret roadmap review notes");
    for (let i = 0; i < 40; i++) await rowIn(tA, A.id, `ZZ filler ${i} send something`);
    const rowsIn = async (tableId: string) => (await db.select().from(pages).where(and(eq(pages.parentId, tableId), sql`${pages.deletedAt} is null`))).length;
    const before = { A: await rowsIn(tA.tableId), B: await rowsIn(tB.tableId) };

    const meeting = async (title: string) => {
      const { meetingId } = await svc.startMeeting(me, { title, mode: "notes_only", language: "en", consent: true, context: { type: "teamspace", id: A.id } });
      await db.update(meetings).set({ status: "ready" }).where(eq(meetings.id, meetingId));
      return meetingId;
    };
    const m1 = await meeting("ZZ weekly");
    const add = async (m: string, text: string, extra: Record<string, unknown> = {}) => (await sum.addActionItem(me, m, { text, ...extra })) as typeof meetingActionItems.$inferSelect;
    const i1 = await add(m1, "Send the invoices to Asha", { ownerUserId: asha.id, dueDate: "2026-12-28" });
    const i2 = await add(m1, "Fix the login bug on iOS", { ownerUserId: ravi.id, dueDate: "2026-12-24" });
    const i3 = await add(m1, "Send invoice to Ravi");
    const i4 = await add(m1, "Fix login bug on Android");
    const i5 = await add(m1, "Archive the old price list");
    const i6 = await add(m1, "ZZ secret roadmap review notes");
    const i7 = await add(m1, "Write the onboarding guide");

    // 1. Review offers the match, per team; near misses, done rows and tables I can't add to are never named.
    const rev = await tasks.reviewActionItems(me, m1);
    const ex = (id: string) => rev.items.find((i) => i.id === id)!.existing;
    assert.deepEqual(ex(i1.id)[A.id], { rowId: invoice.id, title: "Send invoice to Asha", assignees: [], due: null, status: null });
    assert.deepEqual(ex(i1.id)[B.id], { rowId: inB.id, title: "Send invoice to Asha", assignees: ["Asha"], due: null, status: null }, "another team's table has its own match");
    assert.deepEqual(ex(i2.id)[A.id], { rowId: ios.id, title: "Fix login bug on iOS", assignees: ["Ravi"], due: "2026-12-20", status: null });
    assert.deepEqual(ex(i3.id), {}, "to Ravi is not to Asha");
    assert.deepEqual(ex(i4.id), {}, "Android is not iOS");
    assert.deepEqual(ex(i5.id), {}, "a done task isn't offered");
    assert.deepEqual(ex(i6.id), {}, "nothing from a table I can't add to");
    assert.ok(!JSON.stringify(rev).includes(inC.id));

    // 2. A hidden column never leaves. Without its due date the task is still offered; whose it is can't be hidden and compared, so nothing is.
    const hide = (cols: string[], from: string[]) => db.update(databaseProps).set({ hiddenFrom: from as never }).where(inArray(databaseProps.id, cols));
    const iosFor = async () => (await tasks.reviewActionItems(me, m1)).items.find((i) => i.id === i2.id)!.existing[A.id];
    await hide([tA.fieldMap.due!], ["member"]);
    assert.deepEqual(await iosFor(), { rowId: ios.id, title: "Fix login bug on iOS", assignees: ["Ravi"], due: null, status: null });
    await hide([tA.fieldMap.owner!], ["member"]);
    assert.equal(await iosFor(), undefined);
    await hide([tA.fieldMap.owner!, tA.fieldMap.due!], []);

    // 3. A row closed to me inside the open table is not named either.
    await db.update(pages).set({ accessRestricted: true }).where(eq(pages.id, invoice.id));
    assert.equal((await tasks.reviewActionItems(me, m1)).items.find((i) => i.id === i1.id)!.existing[A.id], undefined);
    const shut = await tasks.confirmActionItems(me, m1, { items: [{ id: i1.id, teamspaceId: A.id, linkRowId: invoice.id }] });
    assert.equal(shut.results[0]!.ok, false);
    assert.match(shut.results[0]!.error!, /can't edit that task/);
    await db.update(pages).set({ accessRestricted: false }).where(eq(pages.id, invoice.id));

    // 4. Link: one row stays one row; empty cells are filled; the assignee is told once; twice changes nothing.
    const link = { items: [{ id: i1.id, teamspaceId: A.id, linkRowId: invoice.id }] };
    const first = await tasks.confirmActionItems(me, m1, link);
    assert.deepEqual(first.results.map((r) => [r.ok, r.rowId, r.linked]), [[true, invoice.id, true]]);
    const again = await tasks.confirmActionItems(me, m1, link);
    assert.equal(again.results[0]!.rowId, invoice.id);
    assert.equal(await rowsIn(tA.tableId), before.A, "no new row");
    const [inv] = await db.select().from(pages).where(eq(pages.id, invoice.id));
    assert.deepEqual(inv!.props![tA.fieldMap.owner!], [asha.id]);
    assert.equal(inv!.props![tA.fieldMap.due!], "2026-12-28", "an empty due date is filled");
    assert.equal(inv!.lastEditedBy, me.id);
    assert.equal(inv!.title, "Send invoice to Asha", "the title is the task's own");
    const [s1] = await db.select().from(meetingActionItems).where(eq(meetingActionItems.id, i1.id));
    assert.deepEqual([s1!.status, s1!.reviewStatus, s1!.taskRowId], ["sent", "confirmed", invoice.id]);
    assert.equal((await db.select().from(notifications).where(and(eq(notifications.userId, asha.id), eq(notifications.sourceId, `meeting-task:${i1.id}`)))).length, 1, "told once");
    const { assignmentTick } = await import("../../../server/notify-events");
    await assignmentTick(db.$client);
    assert.equal((await db.select().from(notifications).where(and(eq(notifications.userId, asha.id), eq(notifications.kind, "assignment"), eq(notifications.pageId, invoice.id)))).length, 0, "the assignment loop doesn't tell her again");
    assert.equal((await db.select().from(pageOrigins).where(eq(pageOrigins.pageId, invoice.id))).length, 0, "a task made by hand isn't marked as made from the meeting");

    // 5. The due date moves only when asked; someone already assigned is neither replaced nor told.
    await db.update(pages).set({ props: sql`${pages.props} || ${JSON.stringify({ [tA.fieldMap.priority!]: null })}::jsonb` }).where(eq(pages.id, ios.id));
    const keep = await tasks.confirmActionItems(me, m1, { items: [{ id: i2.id, teamspaceId: A.id, linkRowId: ios.id, priority: "high" }] });
    assert.equal(keep.results[0]!.ok, true);
    let [bug] = await db.select().from(pages).where(eq(pages.id, ios.id));
    assert.equal(bug!.props![tA.fieldMap.due!], "2026-12-20", "not moved without the tick");
    assert.ok(bug!.props![tA.fieldMap.priority!], "an empty priority is filled");
    assert.deepEqual(bug!.props![tA.fieldMap.owner!], [ravi.id]);
    assert.equal((await db.select().from(notifications).where(and(eq(notifications.userId, ravi.id), sql`${notifications.sourceId} like 'meeting-task:%'`))).length, 0, "already his: not told");

    // 6. A second meeting about the same task: the same row again, and now the date is moved; two items may share a row.
    const m2 = await meeting("ZZ weekly, a week later");
    const k1 = await add(m2, "Fix login bug on iOS", { ownerUserId: ravi.id, dueDate: "2026-12-31" });
    const k2 = await add(m2, "Fix the iOS login bug", { ownerUserId: asha.id });
    const k3 = await add(m2, "Fix login bug on iOS today", { ownerUserId: ravi.id });
    const rev2 = await tasks.reviewActionItems(me, m2);
    assert.equal(rev2.items.find((i) => i.id === k1.id)!.existing[A.id]?.rowId, ios.id);
    assert.equal(rev2.items.find((i) => i.id === k2.id)!.existing[A.id], undefined, "the same words for someone else: not offered");
    const moved = await tasks.confirmActionItems(me, m2, { items: [{ id: k1.id, teamspaceId: A.id, linkRowId: ios.id, updateDue: true }, { id: k2.id, teamspaceId: A.id, linkRowId: ios.id }, { id: k3.id, teamspaceId: A.id, linkRowId: ios.id }] });
    assert.deepEqual(moved.results.map((r) => r.rowId), [ios.id, undefined, ios.id]);
    assert.match(moved.results[1]!.error!, /can't take this item/, "Ravi's task can't take Asha's item");
    [bug] = await db.select().from(pages).where(eq(pages.id, ios.id));
    assert.equal(bug!.props![tA.fieldMap.due!], "2026-12-31");
    assert.deepEqual(bug!.props![tA.fieldMap.owner!], [ravi.id], "a filled assignee stays");
    assert.equal(await rowsIn(tA.tableId), before.A);

    // 7. Picking the other team links that team's row; a row of another table is refused.
    const m3 = await meeting("ZZ billing");
    const b1 = await add(m3, "Send invoice to Asha", { ownerUserId: asha.id });
    const wrong = await tasks.confirmActionItems(me, m3, { items: [{ id: b1.id, teamspaceId: B.id, linkRowId: invoice.id }] });
    assert.match(wrong.results[0]!.error!, /task is gone/, "team A's row is not in team B's table");
    assert.equal((await db.select().from(meetingActionItems).where(eq(meetingActionItems.id, b1.id)))[0]!.status, "proposed");
    const other = await tasks.confirmActionItems(me, m3, { items: [{ id: b1.id, teamspaceId: B.id, linkRowId: inB.id }] });
    assert.equal(other.results[0]!.rowId, inB.id);
    assert.equal(await rowsIn(tB.tableId), before.B);

    // 8. A table I can't edit: no link (plain refusal), and its rows stay as they were.
    const c1 = await add(m3, "ZZ secret roadmap review notes");
    const no = await tasks.confirmActionItems(me, m3, { items: [{ id: c1.id, teamspaceId: C.id, linkRowId: inC.id }] });
    assert.equal(no.results[0]!.ok, false);
    assert.match(no.results[0]!.error!, /can't edit .*tasks/);
    assert.equal((await db.select().from(pages).where(eq(pages.id, inC.id)))[0]!.lastEditedBy, null);

    // 9. The row is trashed between Review and Confirm: refused, nothing made; without the link a new task is made as before.
    const d1 = await add(m3, "Write the onboarding guide");
    const guide = await rowIn(tA, A.id, "Write the onboarding guide");
    assert.equal((await tasks.reviewActionItems(me, m3)).items.find((i) => i.id === d1.id)!.existing[A.id]?.rowId, guide.id);
    await db.update(pages).set({ deletedAt: new Date() }).where(eq(pages.id, guide.id));
    const gone = await tasks.confirmActionItems(me, m3, { items: [{ id: d1.id, teamspaceId: A.id, linkRowId: guide.id }] });
    assert.equal(gone.results[0]!.ok, false);
    assert.match(gone.results[0]!.error!, /task is gone/);
    assert.equal(await rowsIn(tA.tableId), before.A);
    assert.equal((await tasks.reviewActionItems(me, m3)).items.find((i) => i.id === d1.id)!.existing[A.id], undefined);
    const fresh = await tasks.confirmActionItems(me, m3, { items: [{ id: d1.id, teamspaceId: A.id }, { id: i7.id, teamspaceId: A.id }] });
    assert.equal(fresh.results[0]!.ok, true);
    assert.equal(fresh.results[0]!.linked, undefined);
    assert.equal(await rowsIn(tA.tableId), before.A + 1, "i7 belongs to another meeting: only d1 made a row");
    assert.equal((await db.select().from(pageOrigins).where(eq(pageOrigins.pageId, fresh.results[0]!.rowId!))).length, 1);

    // 10. "Make a new one" beside a match (no linkRowId) still makes its own row.
    const two = await tasks.confirmActionItems(me, m1, { items: [{ id: i7.id, teamspaceId: A.id }] });
    assert.equal(two.results[0]!.ok, true);
    assert.notEqual(two.results[0]!.rowId, fresh.results[0]!.rowId);
    assert.equal(await rowsIn(tA.tableId), before.A + 2);

    // 11. "Send to tasks": the very same open task for the same person is linked, anything else makes a row.
    const target = await sum.saveTaskTarget(me, { name: "ZZ A tasks", tableId: tA.tableId, fieldMap: { title: tA.fieldMap.title, owner: tA.fieldMap.owner, due: tA.fieldMap.due } });
    const e1 = await add(m3, "send invoice to Asha!", { ownerUserId: asha.id });
    const e2 = await add(m3, "Send invoice to Asha", { ownerUserId: ravi.id });
    const sent = await sum.sendActionItems(me, m3, [e1.id, e2.id], target.id);
    assert.deepEqual(sent.results.map((r) => r.ok), [true, true]);
    assert.equal(sent.results[0]!.rowId, invoice.id, "the same title and assignee: linked");
    assert.notEqual(sent.results[1]!.rowId, invoice.id, "for someone else: its own task");
    assert.equal(await rowsIn(tA.tableId), before.A + 3);

    // 12. A row that can only be read: linked, never written (locked), or refused (view only).
    const base = await rowsIn(tA.tableId);
    const locked = await rowIn(tA, A.id, "Renew the vendor hosting contract");
    await db.update(pages).set({ pageOptions: { locked: true } as never }).where(eq(pages.id, locked.id));
    const f1 = await add(m3, "Renew the vendor hosting contract", { ownerUserId: asha.id, dueDate: "2026-12-29" });
    const onLocked = await tasks.confirmActionItems(me, m3, { items: [{ id: f1.id, teamspaceId: A.id, linkRowId: locked.id, updateDue: true }] });
    assert.deepEqual([onLocked.results[0]!.ok, onLocked.results[0]!.rowId], [true, locked.id]);
    const [still] = await db.select().from(pages).where(eq(pages.id, locked.id));
    assert.deepEqual([still!.props, still!.lastEditedBy], [{}, null], "nothing is written into a locked row");
    assert.equal((await db.select().from(notifications).where(eq(notifications.sourceId, `meeting-task:${f1.id}`))).length, 0, "nobody is told of an assignment that wasn't made");

    // 13. Closed between Review and Confirm, someone else's by now, or closed with the status column hidden from me.
    const audit = await rowIn(tA, A.id, "Book the yearly fire audit");
    const g1 = await add(m3, "Book the yearly fire audit", { ownerUserId: asha.id });
    assert.equal((await tasks.reviewActionItems(me, m3)).items.find((i) => i.id === g1.id)!.existing[A.id]?.rowId, audit.id);
    const tryLink = async () => (await tasks.confirmActionItems(me, m3, { items: [{ id: g1.id, teamspaceId: A.id, linkRowId: audit.id }] })).results[0]!;
    await db.update(pages).set({ props: { [tA.fieldMap.owner!]: [ravi.id] } }).where(eq(pages.id, audit.id));
    assert.match((await tryLink()).error!, /can't take this item\. Choose Make a new one/);
    await db.update(pages).set({ props: { [statusA.id]: doneId } }).where(eq(pages.id, audit.id));
    assert.match((await tryLink()).error!, /can't take this item/);
    await db.update(databaseProps).set({ hiddenFrom: ["member"] }).where(eq(databaseProps.id, statusA.id));
    assert.equal((await tasks.reviewActionItems(me, m3)).items.find((i) => i.id === g1.id)!.existing[A.id], undefined, "a finished task isn't offered, also when its status is hidden");
    assert.match((await tryLink()).error!, /can't take this item/);
    const hiddenSend = await sum.sendActionItems(me, m3, [g1.id], target.id);
    assert.notEqual(hiddenSend.results[0]!.rowId, audit.id, "Send to tasks makes its own row");
    await db.update(databaseProps).set({ hiddenFrom: [] }).where(eq(databaseProps.id, statusA.id));

    // 14. The other way round is not the same task; a table without a status column gives no silent link.
    await rowIn(tA, A.id, "Do not renew the parking permit");
    const h1 = await add(m3, "Renew the parking permit");
    assert.equal((await tasks.reviewActionItems(me, m3)).items.find((i) => i.id === h1.id)!.existing[A.id], undefined);
    const plain = await rowIn(tA, A.id, "Water the office plants");
    const w1 = await add(m3, "Water the office plants");
    await db.update(databaseProps).set({ type: "select" }).where(eq(databaseProps.id, statusA.id));
    const noSign = await sum.sendActionItems(me, m3, [w1.id], target.id);
    assert.equal(noSign.results[0]!.ok, true);
    assert.notEqual(noSign.results[0]!.rowId, plain.id, "no way to tell it is open: a new row, as before");
    await db.update(databaseProps).set({ type: "status" }).where(eq(databaseProps.id, statusA.id));
    assert.equal(await rowsIn(tA.tableId), base + 6, "four rows added here by hand, two by sending");
    void [i3, i4, i5, i6];
  } finally {
    const ids = (await db.select({ id: users.id }).from(users).where(eq(users.workspaceId, ws.id))).map((u) => u.id);
    await db.execute(sql`delete from notifications where workspace_id = ${ws.id}`);
    await purgeAuditLog(db, [ws.id]);
    await db.execute(sql`delete from meeting_action_items where meeting_id in (select id from meetings where workspace_id = ${ws.id})`);
    await db.execute(sql`delete from meeting_task_targets where workspace_id = ${ws.id}`);
    await db.execute(sql`delete from teamspace_task_tables where teamspace_id in (select id from teamspaces where workspace_id = ${ws.id})`);
    await db.execute(sql`delete from pages where workspace_id = ${ws.id} and parent_id is not null`);
    await db.execute(sql`delete from pages where workspace_id = ${ws.id}`);
    await db.execute(sql`delete from teamspace_members where teamspace_id in (select id from teamspaces where workspace_id = ${ws.id})`);
    await db.execute(sql`delete from teamspaces where workspace_id = ${ws.id}`);
    await db.execute(sql`delete from meeting_templates where workspace_id = ${ws.id}`);
    if (ids.length) await db.delete(users).where(inArray(users.id, ids));
    await db.delete(workspaces).where(eq(workspaces.id, ws.id));
  }
});
