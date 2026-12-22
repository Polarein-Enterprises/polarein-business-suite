/*
 * Shared fixture for the search DB tests (not a test itself). Two throw-away organisations "ZZ search A/B", removed by cleanup().
 * Stubs as in access-regression.db.test.ts: the signed-in person is whoever `as()` last chose.
 */
import { createRequire } from "node:module";
import { eq, inArray, sql } from "drizzle-orm";
import * as Y from "yjs";
import { uuids } from "./doc-builder";
import { auditLog, databaseProps, pageDocs, pageShares, pages, teamspaceMembers, teamspaces, users, workspaces } from "../db/schema";

const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const stub = (id: string, exports: object) => {
  const f = id.startsWith(".") ? `${process.cwd()}/src/server/${id.slice(2)}.ts` : req.resolve(id);
  req.cache[f] = { id: f, filename: f, loaded: true, exports } as never;
};
export const load = <T,>(m: string) => req(`${process.cwd()}/src/server/${m}.ts`) as T;

let me: typeof users.$inferSelect;
export const as = (u: typeof users.$inferSelect) => (me = u);
stub("server-only", {});
stub("next/cache", { revalidatePath: () => {}, revalidateTag: () => {}, updateTag: () => {}, unstable_cache: <T,>(fn: T) => fn });
stub("./session", { getCurrentUser: async () => me, getSignedInUser: async () => me });

/** A page body as the editor stores it (blockGroup > blockContainer > paragraph|heading > text), plus optional comment threads in the "threads" root. */
export function bodyState(lines: string[], opts: { comment?: string; heading?: string } = {}): Uint8Array {
  const doc = new Y.Doc();
  const frag = doc.getXmlFragment("document-store");
  const group = new Y.XmlElement("blockGroup");
  frag.insert(0, [group]);
  const blocks: Y.XmlElement[] = [];
  const add = (kind: string, text: string) => {
    const c = new Y.XmlElement("blockContainer");
    const p = new Y.XmlElement(kind);
    const t = new Y.XmlText();
    p.insert(0, [t]);
    c.insert(0, [p]);
    blocks.push(c);
    return t;
  };
  const texts: [Y.XmlText, string][] = [];
  if (opts.heading) texts.push([add("heading", opts.heading), opts.heading]);
  for (const l of lines) texts.push([add("paragraph", l), l]);
  group.insert(0, blocks);
  for (const [t, s] of texts) t.insert(0, s);
  if (opts.comment) {
    const thread = new Y.Map<unknown>();
    const comments = new Y.Array<Y.Map<unknown>>();
    const c = new Y.Map<unknown>();
    c.set("userId", "x");
    c.set("body", opts.comment);
    comments.push([c]);
    thread.set("comments", comments);
    doc.getMap<unknown>("threads").set("t1", thread);
  }
  return Y.encodeStateAsUpdate(doc);
}

export async function makeWorld() {
  const { db } = load<typeof import("../db/index")>("db/index");
  const tag = Date.now() + Math.floor(Math.random() * 1000);
  const [A] = await db.insert(workspaces).values({ name: "ZZ search A" }).returning();
  const [B] = await db.insert(workspaces).values({ name: "ZZ search B" }).returning();
  const person = (ws: string, name: string, role: "owner" | "admin" | "member" | "guest" = "member") =>
    db.insert(users).values({ workspaceId: ws, email: `${name}-${tag}@example.com`, name, role }).returning().then((r) => r[0]);
  const owner = await person(A.id, "owner", "owner");
  const admin = await person(A.id, "admin", "admin");
  const member = await person(A.id, "member");
  const member2 = await person(A.id, "member2");
  const guest = await person(A.id, "guest", "guest");
  const bOwner = await person(B.id, "bowner", "owner");
  const ts = (ws: string, name: string, visibility: "open" | "private", by: string) =>
    db.insert(teamspaces).values({ workspaceId: ws, name: `ZZ ${name} ${tag}`, visibility, createdBy: by }).returning().then((r) => r[0]);
  const home = await ts(A.id, "home", "open", owner.id);
  const secret = await ts(A.id, "secret", "private", owner.id);
  const bHome = await ts(B.id, "bhome", "open", bOwner.id);
  const join = (t: string, u: string, role: "owner" | "member" = "member") => db.insert(teamspaceMembers).values({ teamspaceId: t, userId: u, role, sidebarPosition: "a0" });
  await join(home.id, owner.id, "owner");
  await join(secret.id, owner.id, "owner");
  for (const u of [admin, member, member2]) await join(home.id, u.id);
  await join(secret.id, admin.id);
  await join(secret.id, member.id);
  await join(bHome.id, bOwner.id, "owner");

  const mk = async (v: Partial<typeof pages.$inferInsert> & { body?: Uint8Array | null }) => {
    const { body, ...rest } = v;
    const [p] = await db.insert(pages).values({ workspaceId: A.id, ownerId: null, createdBy: owner.id, position: "a0", title: "ZZ", teamspaceId: home.id, lastEditedAt: new Date(), lastEditedBy: owner.id, ...rest }).returning();
    if (body) await db.insert(pageDocs).values({ pageId: p.id, state: body as never });
    return p;
  };
  const share = (pageId: string, userId: string, level: "view" | "comment" | "edit" | "full" = "view") => db.insert(pageShares).values({ pageId, userId, level, createdBy: owner.id });
  const prop = (databasePageId: string, name: string, type: string, extra: Partial<typeof databaseProps.$inferInsert> = {}) =>
    db.insert(databaseProps).values({ databasePageId, name, type: type as never, position: "a0", ...extra }).returning().then((r) => r[0]);

  const cleanup = async () => {
    const ids = [A.id, B.id];
    await db.execute(sql.raw(`delete from search_documents where workspace_id in ('${A.id}','${B.id}')`));
    await db.execute(sql.raw(`delete from search_index_state where workspace_id in ('${A.id}','${B.id}')`));
    // audit_log is append-only unless a purge says so (pbs.purge), as in access-regression.db.test.ts
    await db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('pbs.purge', 'on', true)`);
      await tx.delete(auditLog).where(inArray(auditLog.workspaceId, ids));
    });
    await db.execute(sql.raw(`delete from files where workspace_id in ('${A.id}','${B.id}')`));
    const ps = await db.select({ id: pages.id }).from(pages).where(inArray(pages.workspaceId, ids));
    if (ps.length) {
      const pid = ps.map((p) => p.id);
      await db.execute(sql`update pages set parent_id = null where id = any(${uuids(pid)})`);
      await db.delete(pages).where(inArray(pages.id, pid));
    }
    await db.delete(teamspaceMembers).where(inArray(teamspaceMembers.teamspaceId, [home.id, secret.id, bHome.id]));
    await db.delete(teamspaces).where(inArray(teamspaces.workspaceId, ids));
    await db.delete(users).where(inArray(users.workspaceId, ids));
    await db.delete(workspaces).where(inArray(workspaces.id, ids));
  };
  return { db, A, B, tag, owner, admin, member, member2, guest, bOwner, home, secret, bHome, mk, share, prop, cleanup, eq };
}
