/*
 * 7.5 phase 9 (GW-11) against Postgres and a fake Drive: a blank Doc lands in the chosen folder and is linked and recorded, no
 * sharing path is ever called, a missing write scope makes no call, a guest is refused. Run alone:
 *   pnpm exec tsx --env-file=.env --test src/server/google/drive-create.db.test.ts
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { eq } from "drizzle-orm";

const req = createRequire(import.meta.url);
const so = req.resolve("server-only");
req.cache[so] = { id: so, filename: so, loaded: true, exports: {} } as never;
const skip = !process.env.DATABASE_URL;
after(async () => {
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});
const G = "https://www.googleapis.com/auth/";

async function world() {
  const { db, schema } = await import("../db");
  const { seal } = await import("../secret-box");
  const { fakeDrive, asPerson, FOLDER } = await import("./_fake-drive");
  const { resetDriveLimiter } = await import("./drive-client");
  resetDriveLimiter();
  const tag = `zz-p9-${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const [ws] = await db.insert(schema.workspaces).values({ name: `ZZ ${tag}` }).returning();
  const person = async (name: string, role: "member" | "guest" = "member") => (await db.insert(schema.users).values({ workspaceId: ws.id, email: `${name}-${tag}@example.com`, name, role }).returning())[0];
  const ana = await person("ana");
  const gus = await person("gus", "guest");
  await db.insert(schema.userConnections).values({ workspaceId: ws.id, userId: ana.id, provider: "google", accountEmail: ana.email, scopes: [G + "drive", "openid"], accessSealed: seal("at"), refreshSealed: seal("rt"), expiresAt: new Date(Date.now() + 3600_000), status: "connected" });
  const d = fakeDrive();
  d.add({ id: "FOLDERAAA01", name: "Docs", mimeType: FOLDER, acl: ["tok-ana"] });
  const U = (x: typeof ana) => ({ id: x.id, workspaceId: x.workspaceId, email: x.email, role: x.role });
  const cleanup = async () => {
    await db.delete(schema.googleCreatedFiles).where(eq(schema.googleCreatedFiles.workspaceId, ws.id));
    await db.delete(schema.driveAccessCache);
    await db.delete(schema.driveFileLinks).where(eq(schema.driveFileLinks.workspaceId, ws.id));
    await db.delete(schema.userConnections).where(eq(schema.userConnections.workspaceId, ws.id));
    await db.delete(schema.users).where(eq(schema.users.workspaceId, ws.id));
    await db.delete(schema.workspaces).where(eq(schema.workspaces.id, ws.id));
  };
  return { db, schema, d, ana, gus, U, cleanup, deps: asPerson(d, "tok-ana"), asPerson };
}

test("a blank Doc is created in the chosen folder, linked and recorded; sharing is never called", { skip }, async () => {
  const w = await world();
  try {
    const { createGoogleFile } = await import("./drive-create");
    const r = await createGoogleFile(w.U(w.ana), { kind: "doc", name: "  Notes  ", folderId: "FOLDERAAA01", folderName: "Docs" }, w.deps);
    const created = [...w.d.files.values()].find((f) => f.id === "new-1" || f.name === "Notes");
    assert.equal(created?.mimeType, "application/vnd.google-apps.document");
    assert.deepEqual(created?.parents, ["FOLDERAAA01"]);
    assert.equal(r.card.name, "Notes");
    const [row] = await w.db.select().from(w.schema.googleCreatedFiles).where(eq(w.schema.googleCreatedFiles.linkId, r.linkId));
    assert.equal(row.kind, "doc");
    assert.equal(row.parentFolderName, "Docs");
    assert.equal(row.inSharedDrive, false);
    assert.ok(w.d.seen.length > 0 && w.d.seen.every((s) => !/permissions/i.test(s.url)));
  } finally {
    await w.cleanup();
  }
});

test("without the write scope nothing is called; a guest is refused", { skip }, async () => {
  const w = await world();
  try {
    const { createGoogleFile } = await import("./drive-create");
    const view = w.asPerson(w.d, "tok-ana", [G + "drive.readonly"]);
    await assert.rejects(createGoogleFile(w.U(w.ana), { kind: "sheet", name: "X", folderId: "FOLDERAAA01", folderName: "Docs" }, view), { code: "SCOPE_MISSING" });
    await assert.rejects(createGoogleFile(w.U(w.gus), { kind: "doc", name: "X", folderId: "FOLDERAAA01", folderName: "Docs" }, w.deps), { code: "FORBIDDEN" });
    assert.equal(w.d.seen.length, 0);
  } finally {
    await w.cleanup();
  }
});
