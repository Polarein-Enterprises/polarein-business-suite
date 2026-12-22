/*
 * 7.6 AC-12 public links against Postgres (skipped without DATABASE_URL;
 * pnpm exec tsx --env-file=.env --test src/server/public-links.db.test.ts). Workspace "ZZ public links", deleted at the end.
 */
import assert from "node:assert/strict";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { after, test } from "node:test";
import { createRequire } from "node:module";
import { eq } from "drizzle-orm";
import { purgeAuditLog } from "./test-support/purge-audit";
import { files, pages, shareLinks, users, workspaces } from "./db/schema";

// loadPublicPage starts the page-converter worker thread (src/server/blocknote.ts); it keeps this process alive until it is stopped.
after(async () => {
  await (globalThis as { pbsBlocknote?: { worker: { terminate: () => Promise<number> } } }).pbsBlocknote?.worker.terminate();
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});
const skip = !process.env.DATABASE_URL;
const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const stub = (id: string, exports: object) => {
  const f = id.startsWith(".") ? `${process.cwd()}/src/server/${id.slice(2)}.ts` : req.resolve(id);
  req.cache[f] = { id: f, filename: f, loaded: true, exports } as never;
};
const load = <T,>(m: string) => req(`${process.cwd()}/src/server/${m}.ts`) as T;
let ip = "203.0.113.1";
stub("server-only", {});
stub("next/headers", { headers: async () => new Headers({ "x-forwarded-for": ip }) });
process.env.TRUST_PROXY = "1";
process.env.APP_SECRET ||= "test-secret-test-secret-test-secret";

test("public links: identical failures, tokens, files from the shared page only, rate limit, view count, headers", { skip }, async () => {
  const { db } = load<typeof import("./db/index")>("db/index");
  const ps = load<typeof import("./public-share")>("public-share");
  const route = req(`${process.cwd()}/src/app/s/[token]/f/[id]/route.ts`) as typeof import("../app/s/[token]/f/[id]/route");
  const { randomBytes } = await import("node:crypto");
  const [ws] = await db.insert(workspaces).values({ name: "ZZ public links" }).returning();
  const keys: string[] = [];
  try {
    const [u] = await db.insert(users).values({ workspaceId: ws.id, email: `pl-${Date.now()}@example.com`, name: "Owner" }).returning();
    const mk = async (title: string, deletedAt: Date | null = null) =>
      (await db.insert(pages).values({ workspaceId: ws.id, ownerId: u.id, createdBy: u.id, title, position: "a0", deletedAt }).returning())[0];
    const [pa, pb, trashed] = [await mk("ZZ A"), await mk("ZZ B"), await mk("ZZ trashed", new Date())];
    const link = async (pageId: string, token: string, extra: Partial<typeof shareLinks.$inferInsert> = {}) =>
      (await db.insert(shareLinks).values({ token, pageId, level: "view", createdBy: u.id, ...extra }).returning())[0];
    const newTok = randomBytes(32).toString("base64url");
    const oldTok = randomBytes(18).toString("base64url");
    const la = await link(pa.id, newTok);
    await link(pb.id, oldTok);
    const revoked = await link(pa.id, randomBytes(32).toString("base64url"), { revokedAt: new Date() });
    const expired = await link(pa.id, randomBytes(32).toString("base64url"), { expiresAt: new Date(Date.now() - 1000) });
    const tr = await link(trashed.id, randomBytes(32).toString("base64url"));

    // New tokens are 256-bit (43 characters); the old shorter ones still open.
    assert.ok(newTok.length >= 43);
    assert.equal((await ps.loadPublicPage(newTok))?.page.title, "ZZ A");
    assert.equal((await ps.loadPublicPage(oldTok))?.page.title, "ZZ B");

    // Every failure is the same null (the page turns it into one not-found).
    for (const t of ["x".repeat(43), "short", "../../etc", "x".repeat(200), revoked.token, expired.token, tr.token]) assert.equal(await ps.loadPublicPage(t), null, t);

    // View count.
    await ps.countView(la.id);
    await ps.countView(la.id);
    const [row] = await db.select().from(shareLinks).where(eq(shareLinks.id, la.id));
    assert.equal(row.viewCount, 2);
    assert.ok(row.lastViewedAt);

    // Files: only the shared page's own; anything else (another page, unknown id, bad token) is the same 404.
    const put = async (pageId: string) => {
      const [f] = await db.insert(files).values({ workspaceId: ws.id, pageId, name: "a.txt", mime: "text/plain", size: 2, storageKey: `zz-public/${Date.now()}-${Math.random()}`, createdBy: u.id }).returning();
      await mkdir(path.dirname(path.join(process.env.UPLOAD_DIR || path.join(process.cwd(), "uploads"), f.storageKey!)), { recursive: true });
      await writeFile(path.join(process.env.UPLOAD_DIR || path.join(process.cwd(), "uploads"), f.storageKey!), "hi");
      keys.push(path.join(process.env.UPLOAD_DIR || path.join(process.cwd(), "uploads"), f.storageKey!));
      return f;
    };
    const [fa, fb] = [await put(pa.id), await put(pb.id)];
    const get = (token: string, id: string) => route.GET(new Request("http://x"), { params: Promise.resolve({ token, id }) } as never);
    const ok = await get(newTok, fa.id);
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get("cache-control"), "private, no-store");
    assert.equal(await ok.text(), "hi");
    const refused = [await get(newTok, fb.id), await get(newTok, crypto.randomUUID()), await get("nope".repeat(8), fa.id), await get(revoked.token, fa.id)];
    for (const r of refused) assert.deepEqual([r.status, await r.text()], [404, "Not found"]);

    // Rate limit: per address, then back to normal for another address.
    ip = "198.51.100.77";
    let allowed = 0;
    for (let i = 0; i < ps.PUBLIC_RATE.perIp + 5; i++) if (await ps.ipAllowed("page")) allowed++;
    assert.equal(allowed, ps.PUBLIC_RATE.perIp);
    assert.equal(await ps.ipAllowed("page"), false);
    assert.equal((await get(newTok, fa.id)).status, 200, "pages and files count separately");
    ip = "198.51.100.78";
    assert.equal(await ps.ipAllowed("page"), true);
    assert.equal(await ps.linkAllowed(la.id, "page"), true);
  } finally {
    for (const k of keys) await rm(k, { force: true });
    await purgeAuditLog(db, [ws.id]);
    await db.delete(files).where(eq(files.workspaceId, ws.id));
    await db.delete(pages).where(eq(pages.workspaceId, ws.id));
    await db.delete(users).where(eq(users.workspaceId, ws.id));
    await db.delete(workspaces).where(eq(workspaces.id, ws.id));
  }
});

test("headers on /s/*: no-store, noindex, no-referrer, nosniff; robots disallows /s/", async () => {
  const cfg = await readFile("next.config.ts", "utf8");
  const block = cfg.split("\n").find((l) => l.includes('source: "/s/:path*"')) ?? "";
  for (const h of ['"Cache-Control", value: "private, no-store"', '"X-Robots-Tag", value: "noindex, nofollow"', '"Referrer-Policy", value: "no-referrer"', '"X-Content-Type-Options", value: "nosniff"']) assert.ok(block.includes(h), h);
  const robots = (await import("../app/robots")).default();
  assert.deepEqual(robots.rules, { userAgent: "*", disallow: "/s/" });
});
