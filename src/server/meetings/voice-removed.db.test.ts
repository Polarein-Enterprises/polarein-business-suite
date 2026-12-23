/*
 * 7.3 MT-21: a voice profile and its sample go when the person leaves the organisation, not when they are only deactivated.
 * Skipped without DATABASE_URL; run alone: pnpm exec tsx --env-file=.env --test src/server/meetings/voice-removed.db.test.ts
 */
import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { eq } from "drizzle-orm";
import { users, voiceProfiles } from "../db/schema";
import { as, load, makeWorld } from "../search/test-world";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());

test("7.3 voice profiles of people who left", { skip: !process.env.DATABASE_URL }, async () => {
  const tmp = await mkdtemp(path.join(tmpdir(), "zz-voice-"));
  process.env.MEETINGS_DATA_DIR = tmp;
  const w = await makeWorld();
  const org = load<typeof import("../org-actions")>("org-actions");
  const enrol = async (u: { id: string; workspaceId: string }) => {
    const key = `ws/${u.workspaceId}/voice/${u.id}.webm`;
    await mkdir(path.dirname(path.join(tmp, key)), { recursive: true });
    await writeFile(path.join(tmp, key), "zz");
    await w.db.insert(voiceProfiles).values({ workspaceId: u.workspaceId, userId: u.id, sampleKey: key, status: "pending", consentedAt: new Date(), consentText: "ZZ" });
    return path.join(tmp, key);
  };
  const has = async (u: { id: string }) => (await w.db.select().from(voiceProfiles).where(eq(voiceProfiles.userId, u.id))).length === 1;
  const there = (file: string) => access(file).then(() => true, () => false);
  try {
    const [leaver, paused, stays, other] = [await enrol(w.member), await enrol(w.member2), await enrol(w.admin), await enrol(w.bOwner)];
    as(w.owner);
    assert.ok((await org.setMemberActive(w.member2.id, false)).ok);
    assert.deepEqual([await has(w.member2), await there(paused)], [true, true], "deactivated: kept");
    assert.ok((await org.removeMember(w.member.id)).ok);
    assert.deepEqual([await has(w.member), await there(leaver)], [false, false]);
    assert.deepEqual([await has(w.admin), await there(stays), await has(w.bOwner), await there(other)], [true, true, true, true]);

    // Removed before this existed: the background pass clears them, with a sample of another format left behind.
    await w.db.update(users).set({ active: false, removedAt: new Date() }).where(eq(users.id, w.member2.id));
    const left = paused.replace(".webm", ".m4a");
    await writeFile(left, "zz");
    await load<typeof import("./voice-removed")>("meetings/voice-removed").dropRemovedVoices();
    assert.deepEqual([await has(w.member2), await there(paused), await there(left)], [false, false, false]);
    assert.deepEqual([await has(w.admin), await has(w.bOwner)], [true, true]);
  } finally {
    await w.cleanup().catch(() => undefined);
    await rm(tmp, { recursive: true, force: true });
  }
});
