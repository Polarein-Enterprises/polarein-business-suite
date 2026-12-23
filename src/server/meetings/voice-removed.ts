/*
 * 7.3 MT-21: a voice profile and its sample are deleted when the person leaves the organisation (users.removed_at; a
 * deactivated person keeps theirs). A people row belongs to one organisation, so another organisation's profile is untouched.
 * Run at removal (user-removed.ts) and by the collab process, which also clears people removed before this. No "server-only".
 */
import { rm } from "node:fs/promises";
import path from "node:path";
import { and, eq, isNotNull } from "drizzle-orm";
import { db, schema } from "../db";
import { asSystem, withWorkspace } from "../db/tenant";
import { dataRoot, storagePath } from "./core";

const { users, voiceProfiles } = schema;
/** What saveVoiceSample writes; an earlier sample in another format may still be there. */
const FORMATS = ["m4a", "ogg", "webm"];

/** Deletes the profiles of removed people (of one person, when named). One that fails is tried again at the next pass. */
export async function dropRemovedVoices(userId?: string): Promise<void> {
  const gone = await asSystem(() =>
    db
      .select({ id: voiceProfiles.id, workspaceId: voiceProfiles.workspaceId, userId: voiceProfiles.userId, sampleKey: voiceProfiles.sampleKey })
      .from(voiceProfiles)
      .innerJoin(users, eq(users.id, voiceProfiles.userId))
      .where(and(isNotNull(users.removedAt), userId ? eq(users.id, userId) : undefined)),
  );
  for (const p of gone)
    await withWorkspace(p.workspaceId, async () => {
      const files = FORMATS.map((ext) => path.join(dataRoot(), "ws", p.workspaceId, "voice", `${p.userId}.${ext}`));
      if (p.sampleKey) files.push(storagePath(p.sampleKey));
      for (const file of files) await rm(file, { force: true });
      await db.delete(voiceProfiles).where(eq(voiceProfiles.id, p.id));
    }).catch((e) => console.error("[voice-removed]", (e as Error).name));
}
