/*
 * 7.3 phase G: a guest with a Summary-only share, and a member with no access, get nothing hidden and can change
 * nothing, through every service entry the actions and /api/meetings routes use. Skipped without DATABASE_URL; run with
 * pnpm tsx --env-file=.env --test src/server/meetings/hardening.db.test.ts.
 */
import { purgeAuditLog } from "../test-support/purge-audit";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { eq, inArray, sql } from "drizzle-orm";

const skip = !process.env.DATABASE_URL;
const tmp = mkdtempSync(path.join(process.cwd(), "data-test-"));
process.env.MEETINGS_DATA_DIR = tmp;
process.env.PBS_STT_FAKE = "1";
process.env.MEETINGS_LIVE_TRANSCRIPT = "1"; // these checks are about the live transcript path

after(async () => {
  rmSync(tmp, { recursive: true, force: true });
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});

test("guest and outsider views never leak hidden parts and can't change anything", { skip, timeout: 90_000 }, async () => {
  const { db, schema } = await import("../db");
  const svc = await import("./service");
  const sharing = await import("./sharing");
  const people = await import("./people");
  const ctxs = await import("./context");
  const admin = await import("./admin");
  const ask = await import("./ask");
  const { meetingExport } = await import("./export");
  const { workspaces, users, meetings } = schema;
  const [ws] = await db.insert(workspaces).values({ name: `ZZ zz-hard-${Date.now()}` }).returning();
  try {
    const person = async (name: string, role: "member" | "guest") => (await db.insert(users).values({ workspaceId: ws.id, email: `${name}-${ws.id.slice(0, 6)}@example.com`.toLowerCase(), name, role }).returning())[0];
    const owner = await person("Owner", "member");
    const outsider = await person("Outsider", "member");
    const guest = await person("Guest", "guest");
    const { meetingId: id } = await svc.startMeeting(owner, { mode: "notes_only", language: "en", attendees: [], consent: true, title: "ZZ hardening", agenda: "Secret agenda" });
    await db.update(meetings).set({ platform: "jitsi", platformStatus: "ready", joinUrl: "https://meet.jit.si/zz-hard", status: "ready", phoneNumber: "+910000000000", location: "Room 1" }).where(eq(meetings.id, id));
    await sharing.shareMeeting(owner, id, { principals: [{ kind: "user", id: guest.id }], level: "view", scope: { transcript: false, notes: false, action_items: false, audio: false, agenda: false, join_link: false, attendees: false } });

    // The guest's view: summary only.
    const v = await svc.getMeeting(guest, id);
    assert.deepEqual([v.meeting.agenda, v.meeting.location, v.meeting.joinUrl, v.meeting.phoneNumber, v.transcript, v.notepad, v.ownerNotes], [null, null, null, null, null, null, null]);
    assert.ok(v.attendees.every((a) => a.userId === guest.id));
    assert.equal(JSON.stringify(v).includes("meet.jit.si"), false);
    await assert.rejects(svc.getTranscript(guest, id), /doesn't exist|can't open|FORBIDDEN|not/i);
    await assert.rejects(svc.getMyNotes(guest, id));
    await assert.rejects(svc.saveMyNotes(guest, id, 0, []));
    await assert.rejects(admin.audioFile(guest, "00000000-0000-4000-8000-000000000000", "mixed"));
    const ex = await meetingExport(guest, id);
    assert.equal(JSON.stringify(ex).includes("Secret agenda"), false);

    // Nothing writable, for the guest or a member with no access.
    for (const who of [guest, outsider]) {
      await assert.rejects(svc.updateMeetingDetails(who, id, { title: "x" }));
      await assert.rejects(svc.setMeetingAttendees(who, id, { userIds: [who.id] }));
      await assert.rejects(svc.deleteMeeting(who, id));
      await assert.rejects(svc.deleteMeetingForever(who, id));
      await assert.rejects(svc.cancelMeeting(who, id));
      await assert.rejects(svc.takeOverMeeting(who, id));
      await assert.rejects(ctxs.moveMeetingContext(who, id, { context: { type: "personal" } }));
      await assert.rejects(ctxs.previewMoveContext(who, id, { context: { type: "personal" } }));
      await assert.rejects(sharing.getSharing(who, id));
      await assert.rejects(sharing.shareMeeting(who, id, { principals: [{ kind: "user", id: who.id }], level: "view" }));
      await assert.rejects(people.addAttendees(who, id, { userIds: [who.id] }));
      await assert.rejects(people.transferOwnership(who, id, who.id));
      await assert.rejects(admin.updateMeetingSettings(who, { askEnabled: false }));
    }
    await assert.rejects(ask.askMeetings(guest, { question: "agenda" }), /guests/i);
    await assert.rejects(svc.startMeeting(guest, { mode: "notes_only", language: "en", attendees: [], consent: true }), /Guests can't/);
    await assert.rejects(svc.scheduleMeeting(guest, { title: "x", startsAt: new Date(Date.now() + 3_600_000) }), /Guests can't/);
    await assert.rejects(svc.getMeeting(outsider, id), /doesn't exist|can't open/);
    assert.equal((await svc.searchMeetings(outsider, "hardening")).length, 0);
  } finally {
    const ids = (await db.select({ id: users.id }).from(users).where(eq(users.workspaceId, ws.id))).map((u) => u.id);
    await db.execute(sql`delete from meeting_jobs where payload->>'meetingId' in (select id::text from meetings where workspace_id = ${ws.id})`);
    await db.execute(sql`delete from notifications where workspace_id = ${ws.id}`);
    await purgeAuditLog(db, [ws.id]);
    await db.execute(sql`delete from pages where workspace_id = ${ws.id} and parent_id is not null`);
    await db.execute(sql`delete from pages where workspace_id = ${ws.id}`);
    if (ids.length) await db.delete(users).where(inArray(users.id, ids));
    await db.delete(workspaces).where(eq(workspaces.id, ws.id));
  }
});
