/*
 * 7.9 N3: the names given to the speech engine, the clean-up (and so to Claude and Groq) come only from the meeting
 * itself: no staff list, no other client, and a linked page's title only when every attendee can open it.
 * Throwaway ZZ workspace, no network.
 * Run: pnpm exec tsx --env-file=.env --test src/server/meetings/vocabulary.db.test.ts
 */
import { purgeAuditLog } from "../test-support/purge-audit";
import assert from "node:assert/strict";
import { test } from "node:test";
import { eq, sql } from "drizzle-orm";
import * as Y from "yjs";

const skip = !process.env.DATABASE_URL;

test("hints come from the meeting only", { skip, timeout: 60_000 }, async () => {
  const { db, schema } = await import("../db");
  const svc = await import("./service");
  const { meetingVocabulary, learnedCorrections } = await import("./vocabulary");
  const { appendToDoc } = await import("../collab-append");
  const { workspaces, users, pages, pageDocs, meetings, meetingAttendees, meetingSummaries, clientCompanies } = schema;
  const [ws] = await db.insert(workspaces).values({ name: "ZZ Vocabco Enterprises" }).returning();
  try {
    const person = async (name: string, more: Partial<typeof users.$inferInsert> = {}) => (await db.insert(users).values({ workspaceId: ws.id, email: `${name.replace(/\W/g, "")}-${ws.id.slice(0, 6)}@example.com`, name, role: "member", ...more }).returning())[0];
    const me = await person("ZZ Owner");
    const bob = await person("ZZ Bob");
    const stranger = await person("ZZ Unrelated Staff");
    const company = async (name: string) => (await db.insert(clientCompanies).values({ workspaceId: ws.id, name, createdBy: me.id }).returning())[0];
    const ours = await company("ZZ Our Client Ltd");
    await company("ZZ Other Client Ltd");
    const guest = await person("ZZ Guest", { role: "guest", clientCompanyId: ours.id });
    const { meetingId } = await svc.startMeeting(me, { title: "ZZ vocab meeting", mode: "notes_only", language: "en", attendees: [{ userId: bob.id }], consent: true });
    const [linked] = await db.insert(pages).values({ workspaceId: ws.id, ownerId: me.id, title: "ZZ Private Plan", position: "a0", createdBy: me.id }).returning();
    await db.update(meetings).set({ linkedPageId: linked.id }).where(eq(meetings.id, meetingId));

    const hints = async () => meetingVocabulary(meetingId);
    let v = await hints();
    for (const t of ["ZZ Owner", "ZZ Bob", "ZZ vocab meeting", "ZZ Vocabco", "ZZ Vocabco Enterprises"]) assert.ok(v.includes(t), t);
    for (const t of ["ZZ Unrelated Staff", "ZZ Other Client Ltd", "ZZ Our Client Ltd", "ZZ Private Plan"]) assert.ok(!v.includes(t), `${t} must not be a hint`);

    // Only the owner is left: they can open it.
    await db.delete(meetingAttendees).where(sql`meeting_id = ${meetingId} and user_id = ${bob.id}`);
    assert.ok((await hints()).includes("ZZ Private Plan"));
    // Restricted pages never.
    await db.update(pages).set({ accessRestricted: true }).where(eq(pages.id, linked.id));
    assert.ok(!(await hints()).includes("ZZ Private Plan"));
    await db.update(pages).set({ accessRestricted: false }).where(eq(pages.id, linked.id));
    // Someone from outside: they can open nothing, but their company is the meeting's client.
    await db.insert(meetingAttendees).values({ meetingId, displayName: "ZZ Guest", guestUserId: guest.id, isExternal: true, addedBy: me.id });
    v = await hints();
    assert.ok(v.includes("ZZ Our Client Ltd"));
    assert.ok(!v.includes("ZZ Private Plan") && !v.includes("ZZ Other Client Ltd"));

    // A word put right by hand in earlier notes is known next time, but only when everyone was in that meeting too.
    const old = await svc.startMeeting(me, { title: "ZZ earlier", mode: "notes_only", language: "en", attendees: [{ userId: bob.id }], consent: true });
    await db.insert(meetingSummaries).values({ meetingId: old.meetingId, versionNo: 1, isCurrent: true, status: "ready", trigger: "stop", model: "zz", promptVersion: "zz", language: "en", inputHash: "zz", tldr: "Venue: 47 comments are done." });
    const doc = new Y.Doc();
    appendToDoc(doc, [{ type: "paragraph", text: "Avenue: 47 comments are done." }]);
    const state = Buffer.from(Y.encodeStateAsUpdate(doc));
    await db.insert(pageDocs).values({ pageId: old.meetingId, state }).onConflictDoUpdate({ target: pageDocs.pageId, set: { state } });
    const next = async (attendees: { userId: string }[]) => (await svc.startMeeting(me, { title: "ZZ next", mode: "notes_only", language: "en", attendees, consent: true })).meetingId;
    const [same, other] = [await next([{ userId: bob.id }]), await next([{ userId: bob.id }, { userId: stranger.id }])];
    assert.deepEqual(await learnedCorrections({ id: same }), [{ heard: "Venue", right: "Avenue" }]);
    assert.ok((await meetingVocabulary(same)).includes("Avenue"));
    assert.deepEqual(await learnedCorrections({ id: other }), []);
    assert.ok(!(await meetingVocabulary(other)).includes("Avenue"));
  } finally {
    await db.execute(sql`delete from notifications where workspace_id = ${ws.id}`);
    await purgeAuditLog(db, [ws.id]);
    await db.execute(sql`delete from pages where workspace_id = ${ws.id} and parent_id is not null`);
    await db.execute(sql`delete from pages where workspace_id = ${ws.id}`);
    await db.delete(users).where(eq(users.workspaceId, ws.id)).catch(() => undefined);
    await db.execute(sql`delete from client_companies where workspace_id = ${ws.id}`);
    await db.delete(workspaces).where(eq(workspaces.id, ws.id)).catch(() => undefined);
    await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
  }
});
