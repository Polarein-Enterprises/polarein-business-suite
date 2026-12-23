/*
 * 7.3 "Since last time": which earlier meetings count, and that a person gets only the parts of each they may read.
 * Skipped without DATABASE_URL; run with pnpm tsx --env-file=.env --test src/server/meetings/brief.db.test.ts.
 */
import { purgeAuditLog } from "../test-support/purge-audit";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { eq, inArray, sql } from "drizzle-orm";

// Who may open a task row is judged by src/server/pages.ts, the web app's: its "server-only" guard is stubbed here.
const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const guard = req.resolve("server-only");
req.cache[guard] = { id: guard, filename: guard, loaded: true, exports: {} } as never;

const skip = !process.env.DATABASE_URL;
const tmp = mkdtempSync(path.join(process.cwd(), "data-test-"));
process.env.MEETINGS_DATA_DIR = tmp;
process.env.PBS_STT_FAKE = "1";
process.env.MEETINGS_LIVE_TRANSCRIPT = "1";

after(async () => {
  rmSync(tmp, { recursive: true, force: true });
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});

test("since last time: related meetings, scope by part, finished items, other organisations", { skip, timeout: 120_000 }, async () => {
  const { db, schema } = await import("../db");
  const svc = await import("./service");
  const sharing = await import("./sharing");
  const { meetingBrief } = await import("./brief");
  const { workspaces, users, meetings, meetingSummaries, meetingActionItems, pages, databaseProps } = schema;
  const tag = Date.now();
  const [ws] = await db.insert(workspaces).values({ name: `ZZ zz-brief-${tag}` }).returning();
  const [ws2] = await db.insert(workspaces).values({ name: `ZZ zz-brief-other-${tag}` }).returning();
  const NOW = new Date("2026-12-23T06:00:00Z");
  try {
    const person = async (name: string, role: "member" | "guest" = "member", w = ws.id) => (await db.insert(users).values({ workspaceId: w, email: `${name}-${w.slice(0, 6)}-${tag}@example.com`.toLowerCase(), name, role }).returning())[0];
    const [owner, invited, noItems, guest, stranger] = [await person("Owner"), await person("Invited"), await person("Noitems"), await person("Guest", "guest"), await person("Stranger", "member", ws2.id)];
    const brief = (who: typeof owner, id: string) => meetingBrief(who, id, NOW);
    type Item = { text: string; owner?: string; due?: string; done?: boolean; dismissed?: boolean; row?: string };
    /** A meeting of `who`: planned when `at` is ahead of NOW, else held with notes. */
    const meeting = async (who: typeof owner, title: string, at: string, set: Partial<typeof meetings.$inferInsert> = {}, notes: { tldr?: string; overview?: string; decisions?: string[]; questions?: string[] } | null = {}, items: Item[] = [], lines: string[] = []) => {
      const planned = new Date(at) > NOW;
      const { meetingId, recordingId } = await svc.startMeeting(who, { mode: lines.length ? "in_person" : "notes_only", language: "en", title, attendees: [], consent: true });
      if (lines.length) await svc.appendTranscriptSegments(meetingId, recordingId!, "mic", lines.map((text, i) => ({ startMs: i * 5000, endMs: i * 5000 + 4000, text, speaker: "speaker_1" })), "live", { mode: "in_person" });
      await db.update(meetings).set({ status: planned ? "scheduled" : "ready", heldAt: new Date(at), ...set }).where(eq(meetings.id, meetingId));
      const segs = [...(await db.execute<{ id: string }>(sql`select s.id from transcript_segments s join transcripts t on t.id = s.transcript_id where t.meeting_id = ${meetingId} order by s.start_ms`))];
      if (!planned && notes)
        await db.insert(meetingSummaries).values({
          meetingId, versionNo: 1, isCurrent: true, status: "ready", trigger: "stop", model: "fake", promptVersion: "t", language: "en", inputHash: "h", tldr: notes.tldr ?? null, overview: notes.overview ?? null,
          decisions: (notes.decisions ?? []).map((text, n) => ({ id: `d${n}`, text, segment_ids: segs[n] ? [segs[n].id] : [] })),
          openQuestions: (notes.questions ?? []).map((text, n) => ({ id: `q${n}`, text, segment_ids: [] })),
        });
      if (items.length) await db.insert(meetingActionItems).values(items.map((i, n) => ({ meetingId, source: "ai" as const, text: i.text, ownerName: i.owner ?? null, dueDate: i.due ?? null, doneAt: i.done ? new Date() : null, status: i.dismissed ? ("dismissed" as const) : i.row ? ("sent" as const) : ("proposed" as const), taskRowId: i.row ?? null, position: `a${n}` })));
      return { id: meetingId, segs: segs.map((s) => s.id) };
    };

    // A task table of the owner's with a status column; one row finished, one in progress.
    const [table] = await db.insert(pages).values({ workspaceId: ws.id, title: "ZZ tasks", kind: "database", ownerId: owner.id, createdBy: owner.id, position: "a0" }).returning();
    const [status] = await db.insert(databaseProps).values({ databasePageId: table.id, name: "Status", type: "status", position: "a0", options: [{ id: "todo", name: "To do", color: "gray", group: "todo" }, { id: "doing", name: "In progress", color: "blue", group: "in_progress" }, { id: "done", name: "Done", color: "green", group: "complete" }] }).returning();
    const row = async (title: string, option: string) => (await db.insert(pages).values({ workspaceId: ws.id, title, parentId: table.id, ownerId: owner.id, createdBy: owner.id, position: `a${title.length}`, props: { [status.id]: option } }).returning())[0].id;
    const [rowDone, rowDoing] = [await row("ZZ ship the fix", "done"), await row("ZZ write the guide", "doing")];

    // 1. Series beats title. The planned meeting is in series S; A is the series' last meeting (older), B only shares the title (newer).
    const S = "11111111-1111-4111-8111-111111111111";
    const planned = await meeting(owner, `ZZ ${tag} weekly sync`, "2026-12-24T05:00:00Z", { options: { seriesId: S } });
    const a = await meeting(owner, `ZZ ${tag} renamed once`, "2026-12-10T05:00:00Z", { options: { seriesId: S } },
      { tldr: "Pricing was settled. The rest moved to next week.", decisions: ["Keep the price", "Ship on Monday", "d3", "d4", "d5", "d6"], questions: ["Who tells the client?"] },
      [
        { text: "Call the printer", owner: "Rohit", due: "2026-12-30" },
        { text: "Send the quote", owner: "Kasif", due: "2026-12-12" },
        { text: "Already ticked", done: true },
        { text: "Thrown away", dismissed: true },
        { text: "Fix shipped", row: rowDone },
        { text: "Guide", owner: "Asha", row: rowDoing },
        { text: "No date" },
      ], ["we keep the price", "and ship on monday"]);
    const b = await meeting(owner, `ZZ ${tag} weekly sync`, "2026-12-20T05:00:00Z", {}, { tldr: "Title twin." }, [{ text: "From the title twin", due: "2026-12-11" }]);
    await meeting(owner, `ZZ ${tag} something else`, "2026-12-21T05:00:00Z", {}, { tldr: "Unrelated." }, [{ text: "Unrelated item" }]);
    await meeting(owner, `ZZ ${tag} weekly sync`, "2026-12-22T05:00:00Z", {}, null, [{ text: "No notes yet" }]); // held, without notes: not used
    await meeting(owner, `ZZ ${tag} weekly sync`, "2026-12-26T05:00:00Z", { options: { seriesId: S } }); // later than the planned one

    const full = (await brief(owner, planned.id))!;
    assert.deepEqual([full.last.id, full.last.title, full.last.line], [a.id, `ZZ ${tag} renamed once`, "Pricing was settled."]);
    assert.deepEqual(full.decisions.map((d) => d.text), ["Keep the price", "Ship on Monday", "d3", "d4", "d5"], "up to five");
    assert.equal(full.decisions[0].href, `/meetings/${a.id}?seg=${a.segs[0]}`, "a decision opens at its line");
    assert.deepEqual(full.questions, [{ text: "Who tells the client?", href: `/meetings/${a.id}?tab=notes` }]);
    // Overdue first (oldest due first), then by due day, then undated; done, dismissed and completed-task items are left out.
    assert.deepEqual(full.open.map((i) => i.task?.title ?? i.text), ["From the title twin", "Send the quote", "Call the printer", "ZZ write the guide", "No date"]);
    assert.deepEqual(full.open.map((i) => i.overdue), [true, true, false, false, false]);
    const guide = full.open.find((i) => i.text === "Guide")!;
    assert.deepEqual([guide.task, guide.href, guide.owner], [{ title: "ZZ write the guide", status: "In progress" }, `/p/${rowDoing}`, "Asha"]);
    assert.deepEqual([full.open[1].owner, full.open[1].due, full.open[1].href], ["Kasif", "2026-12-12", `/meetings/${a.id}?tab=actions`]);
    assert.equal(JSON.stringify(full).includes("Unrelated"), false);
    assert.equal(JSON.stringify(full).includes("No notes yet"), false);

    // 2. A person who can open the planned meeting but not the earlier ones sees nothing of them.
    await sharing.shareMeeting(owner, planned.id, { principals: [{ kind: "user", id: invited.id }, { kind: "user", id: noItems.id }], level: "view" });
    assert.equal(await brief(invited, planned.id), null);
    // Shared the title twin only: that one is all they get, the series meeting stays unseen.
    await sharing.shareMeeting(owner, b.id, { principals: [{ kind: "user", id: invited.id }], level: "view" });
    const some = (await brief(invited, planned.id))!;
    assert.deepEqual([some.last.id, some.open.map((i) => i.text), some.decisions], [b.id, ["From the title twin"], []]);

    // 3. A share without action items: the summary parts show, no item; a task row they can't open tells them nothing.
    await sharing.shareMeeting(owner, a.id, { principals: [{ kind: "user", id: noItems.id }], level: "view", scope: { transcript: false, notes: false, action_items: false, audio: false } });
    const part = (await brief(noItems, planned.id))!;
    assert.deepEqual([part.last.id, part.last.line, part.open, part.decisions.length], [a.id, "Pricing was settled.", [], 5]);
    assert.equal(part.decisions[0].href, `/meetings/${a.id}?tab=notes`, "no transcript, so no line to open");
    await sharing.shareMeeting(owner, a.id, { principals: [{ kind: "user", id: invited.id }], level: "view" });
    const noRow = (await brief(invited, planned.id))!;
    assert.equal(JSON.stringify(noRow).includes("ZZ write the guide") || JSON.stringify(noRow).includes("In progress") || JSON.stringify(noRow).includes("/p/"), false, "the row's title and status stay with those who can open it");
    assert.ok(noRow.open.some((i) => i.text === "Guide" && i.task === null));

    // 4. Guests get nothing; another organisation never, by content or by asking.
    await sharing.shareMeeting(owner, planned.id, { principals: [{ kind: "user", id: guest.id }], level: "view" });
    assert.equal(await brief(guest, planned.id), null);
    await meeting(stranger, `ZZ ${tag} weekly sync`, "2026-12-21T05:00:00Z", { options: { seriesId: S } }, { tldr: "Other firm." }, [{ text: "Other firm's item" }]);
    assert.equal(JSON.stringify(await brief(owner, planned.id)).includes("Other firm"), false);
    await assert.rejects(brief(stranger, planned.id), /doesn't exist or you can't open/);
    await assert.rejects(brief(await person("Outsider"), planned.id), /doesn't exist or you can't open/);

    // 5. A meeting of a restricted page stays out.
    const [secret] = await db.insert(pages).values({ workspaceId: ws.id, title: "ZZ payroll", ownerId: owner.id, createdBy: owner.id, position: "a1", accessRestricted: true }).returning();
    await db.update(meetings).set({ linkedPageId: secret.id }).where(eq(meetings.id, a.id));
    assert.equal((await brief(owner, planned.id))!.last.id, b.id);
    await db.update(meetings).set({ linkedPageId: null }).where(eq(meetings.id, a.id));

    // 6. The same repeating calendar event counts as a series; the same page with a similar title beats the same title alone.
    const [project] = await db.insert(pages).values({ workspaceId: ws.id, title: "ZZ project", ownerId: owner.id, createdBy: owner.id, position: "a2" }).returning();
    const ctx = { contextType: "page" as const, contextId: project.id };
    const p2 = await meeting(owner, `ZZ ${tag} Sprint 13 planning`, "2026-12-25T05:00:00Z", { ...ctx, externalEventId: `ev${tag}_20261225T050000Z` });
    const sameTitle = await meeting(owner, `ZZ ${tag} Sprint 13 planning`, "2026-12-19T05:00:00Z", {}, { tldr: "Same title." });
    const sameCtx = await meeting(owner, `ZZ ${tag} Sprint 12 planning`, "2026-12-12T05:00:00Z", ctx, { tldr: "Same page." });
    assert.deepEqual((await brief(owner, p2.id))!.last.id, sameCtx.id);
    const sameEvent = await meeting(owner, `ZZ ${tag} moved`, "2026-12-05T05:00:00Z", { externalEventId: `ev${tag}_20261205T050000Z` }, { overview: "The first sentence is long enough to stand. A second one follows." });
    await meeting(owner, `ZZ ${tag} other event`, "2026-12-06T05:00:00Z", { externalEventId: `ev${tag}x_20261206T050000Z` }, { tldr: "Another event." });
    const ev = (await brief(owner, p2.id))!;
    assert.deepEqual([ev.last.id, ev.last.line], [sameEvent.id, "The first sentence is long enough to stand."]);
    assert.ok(sameTitle.id);
    // Nothing related: nothing shown.
    const lone = await meeting(owner, `ZZ ${tag} one of a kind`, "2026-12-27T05:00:00Z");
    assert.equal(await brief(owner, lone.id), null);

    // 7. However many items were sent, a finished or trashed task is never shown as open.
    const T = "22222222-2222-4222-8222-222222222222";
    const many = await meeting(owner, `ZZ ${tag} many`, "2026-12-28T05:00:00Z", { options: { seriesId: T } });
    const finished: Item[] = [];
    for (let i = 0; i < 45; i++) finished.push({ text: `Sent ${i}`, row: await row(`ZZ sent ${i}`, "done") });
    const binned = await row("ZZ binned", "doing");
    await db.update(pages).set({ deletedAt: new Date() }).where(eq(pages.id, binned));
    await meeting(owner, `ZZ ${tag} many before`, "2026-12-18T05:00:00Z", { options: { seriesId: T } }, { tldr: "Many." }, [...finished, { text: "Binned", row: binned }, { text: "Really open" }]);
    assert.deepEqual((await brief(owner, many.id))!.open.map((i) => i.text), ["Really open"]);
  } finally {
    for (const w of [ws.id, ws2.id]) {
      const ids = (await db.select({ id: users.id }).from(users).where(eq(users.workspaceId, w))).map((u) => u.id);
      await db.execute(sql`delete from meeting_jobs where payload->>'recordingId' in (select r.id::text from recordings r join meetings m on m.id = r.meeting_id where m.workspace_id = ${w}) or payload->>'meetingId' in (select id::text from meetings where workspace_id = ${w})`);
      await db.execute(sql`delete from notifications where workspace_id = ${w}`);
      await purgeAuditLog(db, [w]);
      await db.execute(sql`delete from pages where workspace_id = ${w} and parent_id is not null`);
      await db.execute(sql`delete from pages where workspace_id = ${w}`);
      if (ids.length) await db.delete(users).where(inArray(users.id, ids));
      await db.delete(workspaces).where(eq(workspaces.id, w));
    }
  }
});
