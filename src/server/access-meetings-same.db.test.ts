/*
 * 7.3 meeting pages for staff: what worked before the access fixes still works. Uses only calls that existed before them.
 * Run alone: pnpm exec tsx --env-file=.env --test src/server/access-meetings-same.db.test.ts
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { eq, inArray } from "drizzle-orm";
import { purgeAuditLog } from "./test-support/purge-audit";

after(async () => {
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
  setTimeout(() => process.exit(), 3000).unref();
});
const skip = !process.env.DATABASE_URL;
process.env.NEXT_PUBLIC_COLLAB_URL = "ws://127.0.0.1:9";
process.env.COLLAB_APPEND_TIMEOUT_MS = "500";
process.env.COLLAB_SECRET ??= "y".repeat(40);
const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const stub = (id: string, exports: object) => {
  const f = id.startsWith(".") ? `${process.cwd()}/src/server/${id.slice(2)}.ts` : req.resolve(id);
  req.cache[f] = { id: f, filename: f, loaded: true, exports } as never;
};
let me: unknown = null;
stub("server-only", {});
stub("next/cache", { revalidatePath: () => {}, revalidateTag: () => {}, updateTag: () => {}, unstable_cache: <T,>(fn: T) => fn });
stub("next/headers", { cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }), headers: async () => new Headers() });
stub("./session", { getCurrentUser: async () => me, getSignedInUser: async () => me, getBaseUser: async () => me, getSignedInEmail: async () => null });
const load = <T,>(p: string) => req(`${process.cwd()}/${p}`) as T;

test("staff keep what they had on meeting pages", { skip, timeout: 120_000 }, async (t) => {
  const { db, schema } = load<typeof import("./db")>("src/server/db/index.ts");
  const { pages, users, workspaces, teamspaces, teamspaceMembers, pageShares, meetings, meetingAttendees } = schema;
  const tag = `zz-same-${Date.now()}`;
  const [ws] = await db.insert(workspaces).values({ name: `ZZ ${tag}` }).returning();
  const person = async (name: string) => (await db.insert(users).values({ workspaceId: ws.id, email: `${name}-${tag}@example.com`, name, role: "member" }).returning())[0];
  try {
    const owner = await person("own");
    const [ts] = await db.insert(teamspaces).values({ workspaceId: ws.id, name: `ZZ ${tag}`, createdBy: owner.id }).returning();
    await db.insert(teamspaceMembers).values({ teamspaceId: ts.id, userId: owner.id, role: "owner", sidebarPosition: "a0" });
    const meeting = async (v: Partial<typeof meetings.$inferInsert> = {}, p: Partial<typeof pages.$inferInsert> = {}) => {
      const [pg] = await db.insert(pages).values({ workspaceId: ws.id, createdBy: owner.id, ownerId: owner.id, position: "a0", title: "ZZ", kind: "meeting", ...p }).returning();
      await db.insert(meetings).values({ id: pg.id, workspaceId: ws.id, ownerUserId: owner.id, mode: "online", language: "en", heldAt: new Date(), status: "scheduled", ...v });
      return pg.id;
    };
    const teammate = async (name: string) => {
      const u = await person(name);
      await db.insert(teamspaceMembers).values({ teamspaceId: ts.id, userId: u.id, role: "member", sidebarPosition: "a0" });
      return u;
    };
    const sharing = () => load<typeof import("./meetings/sharing")>("src/server/meetings/sharing.ts");
    const tokenOf = async (as: typeof owner, id: string) => {
      me = as;
      const r = await load<typeof import("./share-actions")>("src/server/share-actions.ts").collabToken(id);
      return r.ok ? (JSON.parse(Buffer.from(r.token.split(".")[0], "base64url").toString()) as { l: string }).l : null;
    };
    const shared = async (name: string, level: "view" | "edit", scope?: object) => {
      const [u, id] = [await person(name), await meeting()];
      await sharing().shareMeeting(owner, id, { principals: [{ kind: "user", id: u.id }], level, scope });
      return { u, id };
    };

    await t.test("The notes page opens at the same level: shares, attendees, teamspace and page context.", async () => {
      for (const [name, level, scope] of [["v", "view", undefined], ["e", "edit", undefined], ["nojoin", "edit", { join_link: false, attendees: false, agenda: false }], ["notr", "view", { transcript: false }]] as const) {
        const { u, id } = await shared(name, level, scope);
        assert.equal(await tokenOf(u, id), level, name);
      }
      const att = await person("att");
      const a = await meeting();
      await db.insert(meetingAttendees).values({ meetingId: a, userId: att.id, displayName: "att", addedBy: owner.id });
      assert.equal(await tokenOf(att, a), "edit", "attendee");
      const mate = await teammate("mate");
      assert.equal(await tokenOf(mate, await meeting({ contextType: "teamspace", contextId: ts.id, teamspaceId: ts.id, contextAccess: "follow" })), "edit", "teamspace context");
      const [linked] = await db.insert(pages).values({ workspaceId: ws.id, teamspaceId: ts.id, createdBy: owner.id, position: "a0", title: "ZZ project" }).returning();
      assert.equal(await tokenOf(mate, await meeting({ contextType: "page", contextId: linked.id, contextAccess: "follow" })), "view", "page context");
      const all = await meeting();
      await db.insert(pageShares).values({ pageId: all, workspaceWide: true, level: "view", createdBy: owner.id });
      assert.equal(await tokenOf(await person("anyone"), all), "view", "organisation-wide page share");
    });

    await t.test("A meeting page from early data, with no meetings row, keeps the page rules for members and is closed to guests.", async () => {
      const [pg] = await db.insert(pages).values({ workspaceId: ws.id, teamspaceId: ts.id, createdBy: owner.id, position: "a0", title: "ZZ old", kind: "meeting" }).returning();
      const mate = await teammate("oldmate");
      const [guest] = await db.insert(users).values({ workspaceId: ws.id, email: `oldguest-${tag}@example.com`, name: "oldguest", role: "guest" }).returning();
      await db.insert(pageShares).values({ pageId: pg.id, userId: guest.id, level: "view", createdBy: owner.id });
      const P = load<typeof import("./pages")>("src/server/pages.ts");
      const level = async (u: typeof owner) => (await P.pageAccess(u, pg.id))?.level ?? null;
      const many = async (u: typeof owner) => (await P.pageLevels(u, await db.select().from(pages).where(eq(pages.id, pg.id)))).get(pg.id) ?? null;
      assert.deepEqual([await level(mate), await many(mate), await tokenOf(mate, pg.id)], ["edit", "edit", "edit"]);
      assert.deepEqual([await level(guest), await many(guest), await tokenOf(guest, pg.id)], [null, null, null]);
    });

    await t.test("Filing the page: an edit share and a teamspace owner can trash it; an attendee without a share cannot.", async () => {
      const trash = async (as: typeof owner, id: string) => ((me = as), (await load<typeof import("./actions")>("src/server/actions.ts").trashPage(id)).ok);
      const { u, id } = await shared("trasher", "edit");
      assert.equal(await trash(u, id), true, "edit share");
      const att = await person("att2");
      const a = await meeting();
      await db.insert(meetingAttendees).values({ meetingId: a, userId: att.id, displayName: "att2", addedBy: owner.id });
      assert.equal(await trash(att, a), false, "attendee only");
      const boss = await person("boss");
      await db.insert(teamspaceMembers).values({ teamspaceId: ts.id, userId: boss.id, role: "owner", sidebarPosition: "a0" });
      assert.equal(await trash(boss, await meeting({}, { teamspaceId: ts.id, ownerId: null })), true, "teamspace owner");
    });
  } finally {
    await purgeAuditLog(db, [ws.id]);
    await db.delete(meetings).where(eq(meetings.workspaceId, ws.id));
    await db.delete(schema.notifications).where(eq(schema.notifications.workspaceId, ws.id));
    await db.delete(pages).where(inArray(pages.workspaceId, [ws.id]));
    await db.delete(teamspaces).where(eq(teamspaces.workspaceId, ws.id));
    await db.delete(users).where(eq(users.workspaceId, ws.id));
    await db.delete(workspaces).where(eq(workspaces.id, ws.id));
  }
});
