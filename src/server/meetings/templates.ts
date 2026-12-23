/* 7.3 MT-5 meeting templates: list (seeding the starters once per workspace), create, edit, duplicate, move, delete. */
import { and, eq, gt, isNull, ne, sql } from "drizzle-orm";
import { generateKeyBetween, generateNKeysBetween } from "fractional-indexing";
import { keyForDrop } from "../positions";
import { lockRows } from "../table-engine";
import { z } from "zod";
import { pickNoteKind } from "../../lib/meetings/notes";
import { STARTER_TEMPLATES, templateInputSchema } from "../../lib/meetings/templates";
import { db, schema } from "../db";
import { MeetingError, type User } from "./core";

const { meetingTemplates, meetingTaskTargets, workspaces, users } = schema;
const SEEDED = "meetings.templatesSeeded";

/** Inserts the starter templates the first time a workspace lists them (spec seedStarterMeetingTemplates). */
export async function ensureStarterTemplates(workspaceId: string, by: string) {
  await db.transaction(async (tx) => {
    const [ws] = await tx.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, workspaceId)).for("update");
    if (!ws || ws.settings?.[SEEDED]) return;
    const keys = generateNKeysBetween(null, null, STARTER_TEMPLATES.length);
    await tx
      .insert(meetingTemplates)
      .values(STARTER_TEMPLATES.map((t, i) => ({ workspaceId, name: t.name, description: t.description, iconEmoji: t.iconEmoji, sections: t.sections, summaryInstructions: t.summaryInstructions ?? null, noteKind: pickNoteKind({ templateName: t.name }), defaultMode: t.defaultMode ?? null, position: keys[i], createdBy: by, updatedBy: by })))
      .onConflictDoNothing();
    await tx.update(workspaces).set({ settings: sql`${workspaces.settings} || ${JSON.stringify({ [SEEDED]: true })}::jsonb` }).where(eq(workspaces.id, workspaceId));
  });
}

export async function listMeetingTemplates(user: User) {
  if (user.role !== "guest") await ensureStarterTemplates(user.workspaceId, user.id);
  return db
    .select()
    .from(meetingTemplates)
    .where(and(eq(meetingTemplates.workspaceId, user.workspaceId), isNull(meetingTemplates.deletedAt)))
    .orderBy(sql`${meetingTemplates.position} collate "C"`);
}
export type MeetingTemplate = Awaited<ReturnType<typeof listMeetingTemplates>>[number];

const canEdit = (user: User) => {
  if (user.role === "guest") throw new MeetingError("FORBIDDEN", "Guests can't change meeting templates.");
};
async function mine(user: User, id: string) {
  const [t] = await db.select().from(meetingTemplates).where(and(eq(meetingTemplates.id, z.uuid().parse(id)), eq(meetingTemplates.workspaceId, user.workspaceId), isNull(meetingTemplates.deletedAt)));
  if (!t) throw new MeetingError("NOT_FOUND", "This template was removed.");
  return t;
}
async function checkAttendees(user: User, ids: string[] | undefined) {
  if (!ids?.length) return ids;
  const ok = await db.select({ id: users.id }).from(users).where(and(eq(users.workspaceId, user.workspaceId), eq(users.active, true), ne(users.role, "guest")));
  const set = new Set(ok.map((o) => o.id));
  return [...new Set(ids)].filter((i) => set.has(i));
}
async function checkTarget(user: User, id: string | null | undefined) {
  if (!id) return;
  const [ok] = await db.select({ id: meetingTaskTargets.id }).from(meetingTaskTargets).where(and(eq(meetingTaskTargets.id, id), eq(meetingTaskTargets.workspaceId, user.workspaceId)));
  if (!ok) throw new MeetingError("NOT_FOUND", "That task destination is gone.");
}
const dupName = (e: unknown) => {
  if ((e as { code?: string })?.code === "23505" || (e as { cause?: { code?: string } })?.cause?.code === "23505") throw new MeetingError("CONFLICT", "Another template already has this name.");
  throw e;
};

export async function createMeetingTemplate(user: User, raw: unknown) {
  canEdit(user);
  const input = templateInputSchema.parse(raw);
  await checkTarget(user, input.defaultTaskTargetId);
  const [last] = await db.select({ p: meetingTemplates.position }).from(meetingTemplates).where(and(eq(meetingTemplates.workspaceId, user.workspaceId), isNull(meetingTemplates.deletedAt))).orderBy(sql`${meetingTemplates.position} collate "C" desc`).limit(1);
  const [t] = await db
    .insert(meetingTemplates)
    .values({ ...input, defaultAttendeeIds: (await checkAttendees(user, input.defaultAttendeeIds)) ?? [], workspaceId: user.workspaceId, position: generateKeyBetween(last?.p ?? null, null), createdBy: user.id, updatedBy: user.id })
    .returning()
    .catch(dupName);
  return t;
}

export async function updateMeetingTemplate(user: User, id: string, raw: unknown) {
  canEdit(user);
  const t = await mine(user, id);
  const patch = templateInputSchema.partial().parse(raw);
  const next = templateInputSchema.parse({ ...t, ...patch }); // re-validate the whole template (sections rules)
  if (patch.defaultTaskTargetId !== t.defaultTaskTargetId) await checkTarget(user, patch.defaultTaskTargetId);
  await db
    .update(meetingTemplates)
    .set({ ...patch, sections: next.sections, defaultAttendeeIds: patch.defaultAttendeeIds ? await checkAttendees(user, patch.defaultAttendeeIds) : undefined, updatedBy: user.id, updatedAt: new Date() })
    .where(eq(meetingTemplates.id, t.id))
    .catch(dupName);
}

export async function duplicateMeetingTemplate(user: User, id: string) {
  canEdit(user);
  const t = await mine(user, id);
  const [next] = await db.select({ p: meetingTemplates.position }).from(meetingTemplates).where(and(eq(meetingTemplates.workspaceId, user.workspaceId), isNull(meetingTemplates.deletedAt), gt(sql`${meetingTemplates.position} collate "C"`, sql`${t.position} collate "C"`))).orderBy(sql`${meetingTemplates.position} collate "C"`).limit(1);
  let name = `${t.name} (copy)`.slice(0, 60);
  for (let i = 2; (await db.select({ id: meetingTemplates.id }).from(meetingTemplates).where(and(eq(meetingTemplates.workspaceId, user.workspaceId), isNull(meetingTemplates.deletedAt), sql`lower(${meetingTemplates.name}) = lower(${name})`))).length; i++) name = `${t.name} (copy ${i})`.slice(0, 60);
  const { id: _i, createdAt: _c, updatedAt: _u, useCount: _n, lastUsedAt: _l, ...rest } = t;
  const [copy] = await db.insert(meetingTemplates).values({ ...rest, name, position: generateKeyBetween(t.position, next?.p ?? null), useCount: 0, createdBy: user.id, updatedBy: user.id }).returning();
  return copy;
}

export async function moveMeetingTemplate(user: User, id: string, beforeId: string | null, afterId: string | null) {
  canEdit(user);
  const t = await mine(user, id);
  if (beforeId) await mine(user, beforeId);
  if (afterId) await mine(user, afterId);
  await db.transaction(async (tx) => {
    await lockRows(tx, user.workspaceId);
    const position = await keyForDrop(tx, { table: "meeting_templates", where: sql`workspace_id = ${user.workspaceId} and deleted_at is null` }, beforeId, afterId, t.id);
    await tx.update(meetingTemplates).set({ position, updatedBy: user.id, updatedAt: new Date() }).where(eq(meetingTemplates.id, t.id));
  });
}

export async function deleteMeetingTemplate(user: User, id: string) {
  canEdit(user);
  const t = await mine(user, id);
  await db.update(meetingTemplates).set({ deletedAt: new Date(), updatedBy: user.id }).where(eq(meetingTemplates.id, t.id));
}
