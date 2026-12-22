/*
 * 7.5 phase 5 (GW-9, GW-12) against Postgres and a fake Google: the preview address and the content route's answer are given only
 * to a viewer whose own check is `open`, with the exact headers, never another person's token. Run alone:
 *   pnpm exec tsx --env-file=.env --test src/server/google/drive-preview.db.test.ts
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { inArray, eq } from "drizzle-orm";

const req = createRequire(import.meta.url);
const so = req.resolve("server-only");
req.cache[so] = { id: so, filename: so, loaded: true, exports: {} } as never;
const skip = !process.env.DATABASE_URL;
after(async () => {
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});
const G = "https://www.googleapis.com/auth/";
const PNG = new Uint8Array([137, 80, 78, 71]);

async function world() {
  const { db, schema } = await import("../db");
  const { seal } = await import("../secret-box");
  const { fakeDrive } = await import("./_fake-drive");
  const { resetDriveLimiter } = await import("./drive-client");
  resetDriveLimiter();
  const tag = `zz-p5-${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const [ws] = await db.insert(schema.workspaces).values({ name: `ZZ ${tag}` }).returning();
  const person = async (name: string, role: "member" | "guest" = "member") => (await db.insert(schema.users).values({ workspaceId: ws.id, email: `${name}-${tag}@example.com`, name, role }).returning())[0];
  const ana = await person("ana");
  const bo = await person("bo");
  const cy = await person("cy", "guest");
  for (const u of [ana, bo]) await db.insert(schema.userConnections).values({ workspaceId: ws.id, userId: u.id, provider: "google", accountEmail: u.email, scopes: [G + "calendar", G + "drive.readonly", "openid"], accessSealed: seal("at"), refreshSealed: seal("rt"), expiresAt: new Date(Date.now() + 3600_000), status: "connected" });
  const d = fakeDrive();
  const media: string[] = [];
  const base = d.fetch;
  // The fake knows files.get; this adds alt=media and one thumbnail address, recording whose token asked.
  const fetchX = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const tok = (new Headers(init?.headers).get("authorization") ?? "").replace("Bearer ", "");
    if (url.hostname === "lh3.googleusercontent.com") {
      d.seen.push({ method: "GET", url: url.toString(), auth: `Bearer ${tok}` });
      return new Response(PNG, { status: 200, headers: { "content-type": "image/png" } });
    }
    const m = /\/files\/([^/]+)$/.exec(url.pathname);
    if (m && url.searchParams.get("alt") === "media") {
      d.seen.push({ method: "GET", url: url.toString(), auth: `Bearer ${tok}` });
      const f = d.files.get(m[1]);
      if (!f || !(f.acl === "*" || f.acl.includes(tok))) return new Response("{}", { status: 404 });
      media.push(tok);
      return new Response(PNG, { status: 200, headers: { "content-type": f.mimeType, ...(m[1] === "CHUNKED0001" ? {} : { "content-length": String(PNG.length) }) } }); // a chunked answer has no length
    }
    if (m && url.searchParams.get("fields") === "thumbnailLink") {
      d.seen.push({ method: "GET", url: url.toString(), auth: `Bearer ${tok}` });
      return Response.json({ thumbnailLink: `https://lh3.googleusercontent.com/t/${m[1]}=s220` });
    }
    return base(input, init);
  }) as typeof fetch;
  const tokens: Record<string, string> = { [ana.id]: "tok-ana", [bo.id]: "tok-bo" };
  const deps = { fetch: fetchX, sleep: async () => {}, token: async (c: { userId: string }) => ({ ok: true as const, token: tokens[c.userId] ?? "tok-x" }) };
  const U = (x: typeof ana) => ({ id: x.id, workspaceId: x.workspaceId, email: x.email, role: x.role });
  const [page] = await db.insert(schema.pages).values({ workspaceId: ws.id, ownerId: ana.id, createdBy: ana.id, position: "a0", title: "ZZ page" }).returning();
  await db.insert(schema.pageShares).values([bo, cy].map((u) => ({ pageId: page.id, userId: u.id, level: "view" as const, createdBy: ana.id })));
  const link = async (driveId: string) => {
    const { linkDriveItem, attachLinkToPage } = await import("./drive-links");
    const r = await linkDriveItem(U(ana), driveId, deps);
    await attachLinkToPage(r.linkId, page.id, ws.id); // as the link action does
    return r;
  };
  const cleanup = async () => {
    const linkIds = (await db.select({ id: schema.driveFileLinks.id }).from(schema.driveFileLinks).where(eq(schema.driveFileLinks.workspaceId, ws.id))).map((l) => l.id);
    if (linkIds.length) await db.delete(schema.driveAccessRequests).where(inArray(schema.driveAccessRequests.linkId, linkIds));
    await db.delete(schema.notifications).where(eq(schema.notifications.workspaceId, ws.id));
    await db.delete(schema.driveFileLinks).where(eq(schema.driveFileLinks.workspaceId, ws.id));
    await db.delete(schema.userConnections).where(eq(schema.userConnections.workspaceId, ws.id));
    await db.delete(schema.pageShares).where(eq(schema.pageShares.pageId, page.id));
    await db.delete(schema.pages).where(eq(schema.pages.workspaceId, ws.id));
    await db.delete(schema.users).where(eq(schema.users.workspaceId, ws.id));
    await db.delete(schema.workspaces).where(eq(schema.workspaces.id, ws.id));
  };
  return { d, deps, U, ana, bo, cy, media, cleanup, link, page };
}

test("the preview address and the bytes go only to a viewer whose own check is open", { skip, timeout: 60_000 }, async () => {
  const w = await world();
  try {
    const { linkDriveItem } = await import("./drive-links");
    const { getDrivePreviewUrl, serveDriveContent } = await import("./drive-preview");
    w.d.add({ id: "DOCFILE0001", name: "Plan", mimeType: "application/vnd.google-apps.document", acl: ["tok-ana"] });
    w.d.add({ id: "IMGFILE0001", name: "Logo", mimeType: "image/png", acl: ["tok-ana"], size: "4" });
    w.d.add({ id: "SVGFILE0001", name: "Vec", mimeType: "image/svg+xml", acl: ["tok-ana"], size: "4" });
    w.d.add({ id: "BIGFILE0001", name: "Big", mimeType: "image/jpeg", acl: ["tok-ana"], size: String(26 * 1024 * 1024) });
    const doc = await w.link("DOCFILE0001");
    const img = await w.link("IMGFILE0001");
    const svg = await w.link("SVGFILE0001");
    const big = await w.link("BIGFILE0001");
    // ana's cached `open` exists for every file; bo has none and no access.
    const a = await getDrivePreviewUrl(w.U(w.ana), doc.linkId, { pageId: w.page.id }, w.deps);
    assert.equal(a?.state, "open");
    assert.match(a?.url ?? "", /^https:\/\/docs\.google\.com\/document\/d\/DOCFILE0001\/preview\?authuser=ana-/);
    w.d.seen.length = 0;
    const b = await getDrivePreviewUrl(w.U(w.bo), doc.linkId, { pageId: w.page.id }, w.deps);
    assert.deepEqual(b, { state: "no_access", url: null });
    assert.deepEqual(await getDrivePreviewUrl(w.U(w.cy), doc.linkId, { pageId: w.page.id }, w.deps), { state: "external", url: null });
    assert.ok(w.d.seen.length > 0 && w.d.seen.every((s) => s.auth === "Bearer tok-bo"), "bo's check used bo's token only");

    // content: refused for every non-open state, even with a known link id
    for (const u of [w.bo, w.cy]) {
      for (const v of ["full", "thumb"] as const) {
        const r = await serveDriveContent(w.U(u), img.linkId, v, w.page.id, w.deps);
        assert.ok(r.status === 403 && !(await r.text()).includes("PNG") && r.headers.get("content-disposition") === null);
      }
    }
    assert.deepEqual(w.media, [], "no bytes were fetched for bo or the guest");
    // open: exact headers, bytes streamed
    const ok = await serveDriveContent(w.U(w.ana), img.linkId, "full", w.page.id, w.deps);
    assert.equal(ok.status, 200);
    assert.deepEqual([...new Uint8Array(await ok.arrayBuffer())], [...PNG]);
    assert.equal(ok.headers.get("x-content-type-options"), "nosniff");
    assert.equal(ok.headers.get("content-disposition"), "inline");
    assert.equal(ok.headers.get("cache-control"), "private, max-age=300");
    assert.equal(ok.headers.get("content-type"), "image/png");
    assert.deepEqual(w.media, ["tok-ana"]);
    // SVG and over 25 MB: the thumbnail, never the raw bytes
    w.media.length = 0;
    for (const l of [svg, big]) {
      const t = await serveDriveContent(w.U(w.ana), l.linkId, "full", w.page.id, w.deps);
      assert.equal(t.status, 200);
      assert.equal(t.headers.get("content-type"), "image/png");
      assert.equal(t.headers.get("x-content-type-options"), "nosniff");
      await t.arrayBuffer();
    }
    assert.deepEqual(w.media, [], "no raw bytes for SVG or a 26 MB file");
    // no content-length (chunked): never streamed whole, the thumbnail is served instead
    w.d.add({ id: "CHUNKED0001", name: "Chunked", mimeType: "image/png", acl: ["tok-ana"], size: "4" });
    const chunked = await w.link("CHUNKED0001");
    w.d.seen.length = 0;
    const ch = await serveDriveContent(w.U(w.ana), chunked.linkId, "full", w.page.id, w.deps);
    assert.equal(ch.status, 200);
    assert.ok(w.d.seen.some((s) => s.url.includes("lh3.googleusercontent.com")), "served from the thumbnail");
    await ch.arrayBuffer();
    // a document has no content route answer worth serving but never leaks: it falls to the thumbnail path only for open viewers
    const noType = await serveDriveContent(w.U(w.bo), doc.linkId, "full", w.page.id, w.deps);
    assert.equal(noType.status, 403);
  } finally {
    await w.cleanup();
  }
});

test("losing access between the check and the fetch gives the state, not bytes", { skip, timeout: 60_000 }, async () => {
  const w = await world();
  try {
    const { linkDriveItem } = await import("./drive-links");
    const { serveDriveContent } = await import("./drive-preview");
    w.d.add({ id: "IMGFILE0002", name: "Logo", mimeType: "image/png", acl: ["tok-ana"], size: "4" });
    const l = await w.link("IMGFILE0002");
    w.d.files.get("IMGFILE0002")!.acl = ["tok-bo"]; // ana's cached open is still fresh, Google says no
    const r = await serveDriveContent(w.U(w.ana), l.linkId, "full", w.page.id, w.deps);
    assert.equal(r.status, 403);
    assert.deepEqual(await r.json(), { state: "no_access" });
  } finally {
    await w.cleanup();
  }
});

test("the content route gives no bytes when the page doesn't hold the link or the viewer can't open it", { skip, timeout: 60_000 }, async () => {
  const w = await world();
  try {
    const { serveDriveContent } = await import("./drive-preview");
    const { db, schema } = await import("../db");
    w.d.add({ id: "IMGFILE0002", name: "Logo", mimeType: "image/png", acl: "*", size: "4" });
    const img = await w.link("IMGFILE0002");
    const [other] = await db.insert(schema.pages).values({ workspaceId: w.ana.workspaceId, ownerId: w.ana.id, createdBy: w.ana.id, position: "a1", title: "ZZ other" }).returning();
    await db.insert(schema.pageShares).values({ pageId: other.id, userId: w.bo.id, level: "view", createdBy: w.ana.id });
    w.media.length = 0;
    const mismatched = await serveDriveContent(w.U(w.bo), img.linkId, "full", other.id, w.deps); // bo can open `other`, which doesn't hold the link
    assert.equal(mismatched.status, 404);
    const hidden = await serveDriveContent(w.U(w.cy), img.linkId, "full", other.id, w.deps); // cy can't open `other`
    assert.equal(hidden.status, 404);
    assert.deepEqual(w.media, [], "no bytes were fetched");
    assert.equal((await serveDriveContent(w.U(w.bo), img.linkId, "full", w.page.id, w.deps)).status, 200);
  } finally {
    await w.cleanup();
  }
});
