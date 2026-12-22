/*
 * 7.6 AC-17 admin log against Postgres (skipped without DATABASE_URL; run alone:
 * pnpm exec tsx --env-file=.env --test src/server/admin-log.db.test.ts). Own workspaces "ZZ admin-log", purged at the end.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createRequire } from "node:module";
import { eq } from "drizzle-orm";
import { auditLog, users, workspaces } from "./db/schema";
import { purgeAuditLog } from "./test-support/purge-audit";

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

test("admin log: same-transaction writes, append-only, labels, filters, paging, formula-safe CSV, log.exported, Member refused, workspace scoped", { skip, timeout: 120_000 }, async () => {
  const { db } = load<typeof import("./db/index")>("db/index");
  const { writeAudit, csvCell } = load<typeof import("./audit")>("audit");
  const { listAudit } = load<typeof import("./security-actions")>("security-actions");
  const { GET } = req(`${process.cwd()}/src/app/api/organisation/audit/export/route.ts`) as typeof import("@/app/api/organisation/audit/export/route");
  const [ws] = await db.insert(workspaces).values({ name: "ZZ admin-log" }).returning();
  const [other] = await db.insert(workspaces).values({ name: "ZZ admin-log other" }).returning();
  try {
    const tag = Date.now();
    const person = (w: string, name: string, role: "admin" | "member") => db.insert(users).values({ workspaceId: w, email: `${name}-${tag}@example.com`, name, role }).returning().then((r) => r[0]);
    const admin = await person(ws.id, "ZZ Admin", "admin");
    const member = await person(ws.id, "ZZ Member", "member");
    const stranger = await person(other.id, "ZZ Stranger", "admin");
    const base = { workspaceId: ws.id, actorId: admin.id, actorLabel: "ZZ Admin" };

    // Same transaction: a rollback removes the line.
    await assert.rejects(db.transaction(async (tx) => { await writeAudit(tx, { ...base, action: "share.created" }); throw new Error("rollback"); }), /rollback/);
    assert.equal((await db.select().from(auditLog).where(eq(auditLog.workspaceId, ws.id))).length, 0);
    await db.transaction((tx) => writeAudit(tx, { ...base, action: "share.created", targetType: "page", targetLabel: "=HYPERLINK(\"x\")", detail: { level: "view", apiToken: "sekret", nested: { password: "p" } } }));
    for (let i = 0; i < 54; i++) await writeAudit(db, { ...base, action: i % 2 ? "link.created" : "user.removed", targetLabel: `Thing ${i}` });
    await writeAudit(db, { workspaceId: other.id, actorId: stranger.id, action: "user.removed", targetLabel: "Theirs" });
    // An old row: no labels at all.
    await db.insert(auditLog).values({ workspaceId: ws.id, actorId: admin.id, action: "org.member", detail: {} });

    // Append-only trigger.
    await assert.rejects(db.update(auditLog).set({ action: "x" }).where(eq(auditLog.workspaceId, ws.id)), (e: unknown) => /append-only|42501/.test(JSON.stringify([(e as Error).message, (e as { cause?: unknown }).cause, String((e as { cause?: { message?: string } }).cause?.message)])));
    await assert.rejects(db.delete(auditLog).where(eq(auditLog.workspaceId, ws.id)));

    // Member refused; admin reads; paging is bounded and complete; no other workspace's lines.
    me = member;
    await assert.rejects(listAudit(), /FORBIDDEN|owners and admins/);
    assert.equal((await GET(new Request("http://x/api/organisation/audit/export"))).status, 403);
    me = admin;
    const p1 = await listAudit();
    assert.equal(p1.rows.length, 50);
    assert.ok(p1.next);
    const p2 = await listAudit({ cursor: p1.next });
    assert.equal(p2.rows.length, 6);
    assert.equal(p2.next, null);
    const all = [...p1.rows, ...p2.rows];
    assert.equal(new Set(all.map((r) => r.id)).size, 56);
    assert.ok(!all.some((r) => r.targetLabel === "Theirs"));
    assert.equal(all.find((r) => r.action === "org.member")?.actor, "ZZ Admin"); // old row falls back to the live name
    // No secrets in detail.
    const first = all.find((r) => r.action === "share.created")!;
    assert.equal(JSON.stringify(first.detail).includes("sekret"), false);
    assert.equal((first.detail.nested as { password: string }).password, "[hidden]");

    // Filters.
    assert.equal((await listAudit({ action: "link.created" })).rows.length, 27);
    assert.equal((await listAudit({ actorId: member.id })).rows.length, 0);
    assert.equal((await listAudit({ target: "thing 5" })).rows.length, 5); // Thing 5, 50 to 53: case-insensitive substring
    assert.equal((await listAudit({ target: "100%" })).rows.length, 0); // LIKE wildcards are literal
    assert.equal((await listAudit({ from: new Date(Date.now() + 86_400_000).toISOString() })).rows.length, 0);
    assert.equal((await listAudit({ to: new Date(Date.now() + 86_400_000).toISOString() })).rows.length, 50);

    // CSV: formula-safe, filtered, and logs itself.
    assert.equal(csvCell("=1+1"), "'=1+1");
    for (const c of ["+1", "-1", "@a", "\tx", "\rx"]) assert.ok(csvCell(c).replace(/^"/, "").startsWith("'"));
    const res = await GET(new Request("http://x/api/organisation/audit/export"));
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.match(res.headers.get("content-disposition") ?? "", /^attachment; filename="admin-log-/);
    const text = await res.text();
    const lines = text.trim().split("\r\n");
    assert.equal(lines.length, 58); // header + 56 rows + the export's own line (written before the stream starts)
    assert.ok(text.includes(`"'=HYPERLINK(""x"")"`));
    assert.ok(!text.includes("sekret") && !text.includes("Theirs"));
    const exported = await db.select().from(auditLog).where(eq(auditLog.action, "log.exported"));
    assert.equal(exported.filter((r) => r.workspaceId === ws.id).length, 1);
    assert.equal(exported[0].actorLabel, "ZZ Admin");
    const filtered = await (await GET(new Request("http://x/api/organisation/audit/export?action=link.created"))).text();
    assert.equal(filtered.trim().split("\r\n").length, 28);
    assert.equal((await GET(new Request("http://x/api/organisation/audit/export?actorId=nope"))).status, 400);
  } finally {
    await purgeAuditLog(db, [ws.id, other.id]);
    for (const w of [ws.id, other.id]) {
      await db.delete(users).where(eq(users.workspaceId, w));
      await db.delete(workspaces).where(eq(workspaces.id, w));
    }
  }
});
