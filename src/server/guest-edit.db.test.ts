/*
 * 7.6 integration against Postgres (skipped without DATABASE_URL; run alone:
 * pnpm exec tsx --env-file=.env --test src/server/guest-edit.db.test.ts): a guest's actions change after sharing (guest and
 * clients-team shares only, validated, audited), and an admin assigns or clears a guest's company. Own workspace "ZZ guest edit".
 */
import { purgeAuditLog } from "./test-support/purge-audit";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createRequire } from "node:module";
import { and, eq } from "drizzle-orm";
import { auditLog, clientCompanies, pageShares, pages, users, workspaces } from "./db/schema";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());

const skip = !process.env.DATABASE_URL;
const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const stub = (id: string, exports: object) => {
  const f = id.startsWith(".") ? `${process.cwd()}/src/server/${id.slice(2)}.ts` : req.resolve(id);
  req.cache[f] = { id: f, filename: f, loaded: true, exports } as never;
};
const load = <T,>(m: string) => req(`${process.cwd()}/src/server/${m}.ts`) as T;
let me: typeof users.$inferSelect;
stub("server-only", {});
stub("next/cache", { revalidatePath: () => {} });
stub("./session", { getCurrentUser: async () => me, getSignedInUser: async () => me });

test("guest actions change after sharing; a guest's company is assigned or cleared", { skip }, async () => {
  const { db } = load<typeof import("./db/index")>("db/index");
  const { invite, setShare, getShareState } = load<typeof import("./share-actions")>("share-actions");
  const co = load<typeof import("./client-company-actions")>("client-company-actions");
  const [ws] = await db.insert(workspaces).values({ name: "ZZ guest edit" }).returning();
  try {
    const tag = Date.now();
    const person = (name: string, role: "owner" | "admin" | "member" | "guest", company: string | null = null) =>
      db.insert(users).values({ workspaceId: ws.id, email: `${name}-${tag}@example.com`, name, role, clientCompanyId: company }).returning().then((r) => r[0]);
    const owner = await person("owner", "owner");
    const m1 = await person("m1", "member");
    const [acme] = await db.insert(clientCompanies).values({ workspaceId: ws.id, name: "ZZ Acme" }).returning();
    const guest = await person("guest", "guest");
    const [page] = await db.insert(pages).values({ workspaceId: ws.id, ownerId: owner.id, createdBy: owner.id, title: "ZZ page", kind: "page", position: "a0" }).returning();

    // Actions after sharing.
    me = owner;
    assert.ok((await invite(page.id, { principals: [{ kind: "user", id: guest.id }], level: "comment", clientActions: ["comment"] })).ok);
    assert.ok((await invite(page.id, { principals: [{ kind: "user", id: m1.id }], level: "view" })).ok);
    const shares = await db.select().from(pageShares).where(eq(pageShares.pageId, page.id));
    const gs = shares.find((s) => s.userId === guest.id)!;
    const ms = shares.find((s) => s.userId === m1.id)!;
    assert.ok((await setShare(page.id, gs.id, "comment", undefined, ["comment", "approve", "forms"])).ok);
    const after1 = (await db.select().from(pageShares).where(eq(pageShares.id, gs.id)))[0];
    assert.deepEqual([...after1.clientActions].sort(), ["approve", "comment", "forms"]);
    assert.equal(after1.level, "comment");
    const st = await getShareState(page.id);
    assert.ok(st.ok && st.data.entries.find((e) => e.id === guest.id)?.clientActions.length === 3);
    assert.ok((await setShare(page.id, gs.id, "comment", undefined, [])).ok);
    assert.deepEqual((await db.select().from(pageShares).where(eq(pageShares.id, gs.id)))[0].clientActions, []);
    assert.ok((await setShare(page.id, gs.id, "comment")).ok); // leaving it out keeps it
    assert.equal((await setShare(page.id, gs.id, "comment", undefined, ["delete" as never])).ok, false);
    assert.equal((await setShare(page.id, ms.id, "view", undefined, ["comment"])).ok, false); // a member has none
    const lines = await db.select().from(auditLog).where(and(eq(auditLog.workspaceId, ws.id), eq(auditLog.action, "share.change")));
    assert.ok(lines.some((l) => JSON.stringify(l.detail).includes("clientActions")));
    me = m1; // no Full access, no change
    assert.equal((await setShare(page.id, gs.id, "comment", undefined, ["forms"])).ok, false);

    // Company: assign, clear, never across workspaces, admins only.
    me = owner;
    assert.ok((await co.moveClient(guest.id, acme.id)).ok);
    assert.equal((await db.select().from(users).where(eq(users.id, guest.id)))[0].clientCompanyId, acme.id);
    const listed = await co.listClients();
    assert.ok(listed.ok && listed.data.find((c) => c.id === guest.id)?.company === "ZZ Acme");
    assert.ok((await co.moveClient(guest.id, null)).ok);
    assert.equal((await db.select().from(users).where(eq(users.id, guest.id)))[0].clientCompanyId, null);
    const again = await co.listClients(); // a guest with no company is still listed
    assert.ok(again.ok && again.data.find((c) => c.id === guest.id)?.companyId === null);
    assert.equal((await co.moveClient(m1.id, null)).ok, false); // not a guest
    assert.equal((await co.moveClient(guest.id, crypto.randomUUID())).ok, false);
    const moved = await db.select().from(auditLog).where(and(eq(auditLog.workspaceId, ws.id), eq(auditLog.action, "client.company.move")));
    assert.equal(moved.length, 2);
    me = m1;
    assert.equal((await co.moveClient(guest.id, null)).ok, false);
  } finally {
    await db.delete(pageShares).where(eq(pageShares.pageId, (await db.select({ id: pages.id }).from(pages).where(eq(pages.workspaceId, ws.id)))[0]?.id ?? crypto.randomUUID()));
    await db.delete(pages).where(eq(pages.workspaceId, ws.id));
    await purgeAuditLog(db, [ws.id]);
    await db.delete(users).where(eq(users.workspaceId, ws.id));
    await db.delete(clientCompanies).where(eq(clientCompanies.workspaceId, ws.id));
    await db.delete(workspaces).where(eq(workspaces.id, ws.id));
  }
});
