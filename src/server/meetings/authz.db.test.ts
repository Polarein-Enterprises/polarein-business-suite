/*
 * Access-control hardening for meetings against Postgres: an editor can't hand out edit rights (F10), the task-table
 * admin helpers stay inside the person's own organisation (F12), and only owners and admins set the firm's default
 * destination or change someone else's (F14). Skipped without DATABASE_URL; run with
 * pnpm exec tsx --env-file=.env --test src/server/meetings/authz.db.test.ts.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { and, eq } from "drizzle-orm";
import { createRequire } from "node:module";

// The lists name only pages the reader may open (pages.ts, which is the web app's: "server-only").
const req = createRequire(`${process.cwd()}/src/server/x.ts`);
req.cache[req.resolve("server-only")] = { id: "server-only", filename: "server-only", loaded: true, exports: {} } as never;

const skip = !process.env.DATABASE_URL;
const tmp = mkdtempSync(path.join(process.cwd(), "data-test-"));
process.env.MEETINGS_DATA_DIR = tmp;
process.env.PBS_STT_FAKE = "1";

after(async () => {
  rmSync(tmp, { recursive: true, force: true });
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});

test("meetings authz: attendee roles, task tables across organisations, destinations", { skip, timeout: 90_000 }, async () => {
  const { db, schema } = await import("../db");
  const svc = await import("./service");
  const people = await import("./people");
  const tasks = await import("./tasks");
  const sum = await import("./summary");
  const { workspaces, users, meetingAttendees, teamspaces, pages, databaseProps } = schema;
  const tag = `zz-az-${Date.now()}`;
  const [ws] = await db.insert(workspaces).values({ name: `ZZ ${tag}` }).returning();
  const [other] = await db.insert(workspaces).values({ name: `ZZ other ${tag}` }).returning();
  try {
    const person = async (name: string, role: "owner" | "admin" | "member", workspaceId = ws.id) =>
      (await db.insert(users).values({ workspaceId, email: `${name}-${tag}@example.com`.toLowerCase(), name, role }).returning())[0];
    const owner = await person("Owner", "member");
    const editor = await person("Editor", "member");
    const added = await person("Added", "member");
    const added2 = await person("Added2", "member");
    const admin = await person("Admin", "admin");
    const foreignAdmin = await person("Foreign", "admin", other.id);
    const notes = { mode: "notes_only" as const, language: "en" as const, attendees: [], consent: true as const };
    const { meetingId: id } = await svc.startMeeting(owner, { ...notes, title: "ZZ authz meeting" });
    const rowOf = async (userId: string) => (await db.select().from(meetingAttendees).where(and(eq(meetingAttendees.meetingId, id), eq(meetingAttendees.userId, userId))))[0];

    // F10: the owner chooses the role; an editor's additions are Viewers, however the request is written.
    await people.addAttendees(owner, id, { userIds: [editor.id], role: "host" });
    assert.equal((await rowOf(editor.id)).role, "host");
    await people.addAttendees(editor, id, { userIds: [added.id], role: "host" });
    assert.equal((await rowOf(added.id)).role, "viewer");
    await svc.setMeetingAttendees(editor, id, [{ userId: editor.id }, { userId: added.id }, { userId: added2.id }]);
    assert.equal((await rowOf(added2.id)).role, "viewer", "replacing the list as an editor adds Viewers too");
    // Remove and re-add as an editor can't lift the role either.
    await people.removeAttendee(editor, id, (await rowOf(added.id)).id);
    await people.addAttendees(editor, id, { userIds: [added.id], role: "attendee" });
    assert.equal((await rowOf(added.id)).role, "viewer");
    // The owner still hands out edit rights.
    await people.removeAttendee(owner, id, (await rowOf(added.id)).id);
    await people.addAttendees(owner, id, { userIds: [added.id], role: "attendee" });
    assert.equal((await rowOf(added.id)).role, "attendee");

    // F12: another organisation's admin can't read or change this organisation's task table choice.
    const [ts] = await db.insert(teamspaces).values({ workspaceId: ws.id, name: `ZZ ${tag}`, createdBy: owner.id }).returning();
    await assert.rejects(tasks.listTeamspaceTables(foreignAdmin, ts.id), /Only a teamspace owner or an admin/);
    await assert.rejects(tasks.setTaskTable(foreignAdmin, ts.id, null), /Only a teamspace owner or an admin/);
    assert.deepEqual(await tasks.listTeamspaceTables(admin, ts.id), []);

    // F14: destinations. A member adds their own, can't make it the default, can't touch another's.
    const [table] = await db.insert(pages).values({ workspaceId: ws.id, ownerId: owner.id, title: `Tasks ${tag}`, kind: "database", position: "a1", createdBy: owner.id, teamspaceId: ts.id }).returning();
    const [titleP] = await db.insert(databaseProps).values({ databasePageId: table.id, name: "Title", type: "title", position: "a0" }).returning();
    await db.insert(schema.teamspaceMembers).values([owner, editor, admin].map((u) => ({ teamspaceId: ts.id, userId: u.id, role: "member" as const, sidebarPosition: "a0" })));
    const mine = await sum.saveTaskTarget(owner, { name: "Mine", tableId: table.id, fieldMap: { title: titleP.id } });
    await assert.rejects(sum.saveTaskTarget(owner, { name: "Mine", tableId: table.id, fieldMap: { title: titleP.id }, isDefault: true }), /Only owners and admins can set the default/);
    await assert.rejects(sum.saveTaskTarget(editor, { id: mine.id, name: "Hijacked", tableId: table.id, fieldMap: { title: titleP.id } }), /Only the person who made this destination/);
    await sum.deleteTaskTarget(editor, mine.id);
    assert.equal((await db.select().from(schema.meetingTaskTargets).where(eq(schema.meetingTaskTargets.id, mine.id)))[0].deletedAt, null, "another member's delete did nothing");
    const asAdmin = await sum.saveTaskTarget(admin, { id: mine.id, name: "Admin edit", tableId: table.id, fieldMap: { title: titleP.id }, isDefault: true });
    assert.equal(asAdmin.isDefault, true);
    await sum.deleteTaskTarget(owner, mine.id);
  } finally {
    await db.delete(workspaces).where(eq(workspaces.id, ws.id)).catch(() => {});
    await db.delete(workspaces).where(eq(workspaces.id, other.id)).catch(() => {});
  }
});
