/*
 * 7.8 phase 9 against Postgres (skipped without DATABASE_URL; run alone:
 * pnpm exec tsx --env-file=.env --test src/server/general/general-settings.db.test.ts). Own "ZZ general-9" organisations,
 * removed at the end. No mail, no network: the signed-in person is `me`, uploads are refused or parsed before any byte is stored
 * except the logo and one tiny form file.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createRequire } from "node:module";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { and, eq, inArray, isNull, ne } from "drizzle-orm";
import { apiTokens, auditLog, databaseForms, databaseProps, files, fileMoves, pages, platformSettings, teamspaces, users, workspaces } from "../db/schema";
import { purgeAuditLog } from "../test-support/purge-audit";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;
const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const stub = (id: string, exports: object) => {
  const f = req.resolve(id);
  req.cache[f] = { id: f, filename: f, loaded: true, exports } as never;
};
const load = <T,>(m: string) => req(`${process.cwd()}/${m}`) as T;

type User = typeof users.$inferSelect;
let me: User;
const MB = 1024 * 1024;

test("phase 9: upload limit, settings saves, roles and audit, branding, about, Trash retention", { skip, timeout: 240_000 }, async () => {
  const uploads = await mkdtemp(path.join(tmpdir(), "zz-general9-"));
  process.env.UPLOAD_DIR = uploads;
  stub("server-only", {});
  stub("next/cache", { revalidatePath: () => {}, revalidateTag: () => {}, updateTag: () => {}, unstable_cache: <T,>(fn: T) => fn });
  stub("next/headers", { cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }), headers: async () => new Headers() });
  const { db } = load<typeof import("../db")>("src/server/db/index.ts");
  stub("./session", { VIEW_AS_COOKIE: "pbs_view_as", viewAsAllowed: () => false, getCurrentUser: async () => me, getSignedInUser: async () => me, getBaseUser: async () => me, getSignedInEmail: async () => me.email });

  const G = load<typeof import("./general-settings-actions")>("src/server/general/general-settings-actions.ts");
  const S = load<typeof import("../settings-actions")>("src/server/settings-actions.ts");
  const { uploadLimit } = load<typeof import("./upload-limit")>("src/server/general/upload-limit.ts");

  const tag = Date.now();
  const [ws] = await db.insert(workspaces).values({ name: "ZZ general-9" }).returning();
  const [other] = await db.insert(workspaces).values({ name: "ZZ general-9 other", settings: { "workspace.trashDays": 7, "workspace.trashFrom": "2000-01-01T00:00:00Z" } }).returning();
  try {
    const person = (w: string, name: string, role: User["role"]) => db.insert(users).values({ workspaceId: w, email: `zz-g9-${name}-${tag}@example.com`, name, role }).returning().then((r) => r[0]);
    const owner = await person(ws.id, "owner", "owner");
    const admin = await person(ws.id, "admin", "admin");
    const member = await person(ws.id, "member", "member");
    const guest = await person(ws.id, "guest", "guest");
    const stranger = await person(other.id, "stranger", "owner");
    /** The session reads the row on each request; the stub has to be told. */
    const fresh = async () => void (me = (await db.select().from(users).where(eq(users.id, me.id)))[0]);
    const userSettings = async (u: User) => (await db.select({ s: users.settings }).from(users).where(eq(users.id, u.id)))[0].s as Record<string, unknown>;
    const wsSettings = async () => (await db.select({ s: workspaces.settings }).from(workspaces).where(eq(workspaces.id, ws.id)))[0].s as Record<string, unknown>;
    const lines = async (action: string) => db.select().from(auditLog).where(and(eq(auditLog.workspaceId, ws.id), eq(auditLog.action, action))).orderBy(auditLog.createdAt); // without an order Postgres may hand back a later line first
    const ok = async (p: Promise<{ ok: boolean; error?: string }>) => {
      const r = await p;
      assert.equal(r.ok, true, r.error);
      return r as { ok: true; message?: string };
    };
    const no = async (p: Promise<{ ok: boolean; error?: string }>, re: RegExp) => {
      const r = await p;
      assert.equal(r.ok, false);
      assert.match(r.error!, re);
    };

    /* One upload limit ------------------------------------------------------------------------------------------ */
    me = member;
    const Files = load<typeof import("../../app/api/files/route")>("src/app/api/files/route.ts");
    const Imp = load<typeof import("../../app/api/pages/import/route")>("src/app/api/pages/import/route.ts");
    const Drive = load<typeof import("../../app/api/drive/upload/route")>("src/app/api/drive/upload/route.ts");
    const sized = (url: string, bytes: number, headers: Record<string, string> = {}) => new Request(`http://zz.example${url}`, { method: "POST", headers: { "content-length": String(bytes), ...headers }, body: "x" });
    const statuses = async (mb: number) => [
      (await Files.POST(sized("/api/files", mb * MB + 64 * 1024 + 1))).status,
      (await Files.POST(sized("/api/files", mb * MB))).status,
      (await Imp.POST(sized("/api/pages/import", mb * MB + 64 * 1024 + 1))).status,
      (await Imp.POST(sized("/api/pages/import", mb * MB))).status,
    ];
    const driveTooBig = async (bytes: number) => (await (await Drive.POST(sized(`/api/drive/upload?pageId=${ws.id}&folderId=zzfolder0001`, 1, { "x-pbs-size": String(bytes) }))).json()) as { error: string };
    assert.deepEqual(await uploadLimit(ws.id), { mb: 25, bytes: 25 * MB }, "nothing stored is today");
    assert.deepEqual(await statuses(25), [413, 400, 413, 400], "over 25 MB refused before the body; at 25 MB it gets as far as parsing");
    assert.equal((await driveTooBig(25 * MB + 1)).error, "Files can be up to 25 MB.");
    assert.deepEqual(await (await Files.GET()).json(), { maxMb: 25 });

    await no(G.saveWorkspaceGeneralSettings({ "workspace.maxUploadMb": 50 }), /owners and admins/);
    me = admin;
    await no(G.saveWorkspaceGeneralSettings({ "workspace.maxUploadMb": 101 }), /at most 100 MB/);
    await ok(G.saveWorkspaceGeneralSettings({ "workspace.maxUploadMb": 50 }));
    assert.equal((await db.select().from(platformSettings).where(eq(platformSettings.workspaceId, ws.id)))[0].maxUploadMb, 50);
    assert.equal((await lines("platform.updated")).length, 1);
    assert.equal((await wsSettings())?.["workspace.maxUploadMb"], undefined, "stored once, in platform_settings");
    me = member;
    assert.deepEqual(await statuses(50), [413, 400, 413, 400]);
    assert.deepEqual(await uploadLimit(other.id), { mb: 25, bytes: 25 * MB }, "another organisation keeps its own");
    await db.update(platformSettings).set({ maxUploadMb: 500 }).where(eq(platformSettings.workspaceId, ws.id));
    assert.equal((await uploadLimit(ws.id)).mb, 100, "an older, larger stored value is capped");
    await db.update(platformSettings).set({ maxUploadMb: 1 }).where(eq(platformSettings.workspaceId, ws.id));

    // Drive upload and both moves refuse by the same value, before anything is read or sent.
    const [table] = await db.insert(pages).values({ workspaceId: ws.id, ownerId: owner.id, createdBy: owner.id, position: "a0", title: "ZZ enquiries", kind: "database" }).returning();
    const Dest = load<typeof import("../google/drive-upload-dest")>("src/server/google/drive-upload-dest.ts");
    const Moves = load<typeof import("../google/drive-moves")>("src/server/google/drive-moves.ts");
    await assert.rejects(Dest.uploadFileToDrive(member as never, { pageId: table.id, folderId: "zzfolder0001", name: "a", mime: "text/plain", size: 2 * MB, source: (async function* () {})() as never }), /up to 1 MB/);
    const [big] = await db.insert(files).values({ workspaceId: ws.id, pageId: table.id, name: "zz.bin", mime: "application/octet-stream", size: 2 * MB, storageKey: "zz/none", createdBy: owner.id }).returning();
    await assert.rejects(Moves.moveFileToDrive(member, { fileId: big.id, folder: { id: "zzfolder0001", name: "ZZ" } }), /app's limit is 1 MB/);
    assert.equal((await db.select().from(fileMoves).where(eq(fileMoves.workspaceId, ws.id))).length, 0);

    // Forms: the organisation of the form decides, not a signed-in one.
    const [prop] = await db.insert(databaseProps).values({ databasePageId: table.id, name: "Docs", type: "files", position: "a0" }).returning();
    const token = `zzg9form${tag}`.padEnd(24, "x");
    await db.insert(databaseForms).values({ databasePageId: table.id, token, name: "ZZ form", title: "ZZ form", status: "open", access: "public", createdBy: owner.id, fields: [{ propId: prop.id }] });
    const { submitForm } = load<typeof import("../form-submit")>("src/server/form-submit.ts");
    const tooBig = await submitForm(sized("/api/forms/x/submit", MB + 256 * 1024 + 1), token, null);
    assert.deepEqual([tooBig.status, (await tooBig.json()).error], [413, "Submission exceeds 1 MB."]);
    const fd = new FormData();
    fd.set("_t", String(Date.now() - 10_000));
    fd.set("payload", "{}");
    fd.append(`file:${prop.id}`, new File([new Uint8Array(MB + 1)], "zz.txt", { type: "text/plain" }));
    const over = await submitForm(new Request("http://zz.example/api/forms/x/submit", { method: "POST", body: fd }), token, null);
    assert.deepEqual([over.status, (await over.json()).error], [413, "Uploaded files exceed 1 MB."]);
    const Forms = load<typeof import("../form-actions")>("src/server/form-actions.ts");
    const shown = await Forms.loadPublicForm(token);
    assert.equal(shown.state === "open" && shown.maxUploadMb, 1);

    // The API reads the token's organisation.
    me = owner;
    const Tokens = load<typeof import("../api-token-actions")>("src/server/api-token-actions.ts");
    const made = await Tokens.createApiToken({ name: "ZZ g9", mode: "write", scopes: [{ type: "table", id: table.id }] });
    const V1 = load<typeof import("../../app/api/v1/files/route")>("src/app/api/v1/files/route.ts");
    const api = await V1.POST(sized("/api/v1/files", MB + 64 * 1024 + 1, { authorization: `Bearer ${made.token}` }));
    assert.equal(api.status, 413, "the API refuses over the limit before reading");

    /* A person's settings ---------------------------------------------------------------------------------------- */
    me = member;
    await ok(S.saveSettings({ "ui.theme": "dark" }));
    await ok(G.saveMyGeneralSettings({ "general.language": "hi", "general.hideTips": false, "tables.dateFormat": "dmy", "tables.timeFormat": "24h", "tables.weekStart": "monday", "tables.currency": "INR", "tables.numberLocale": "en-IN", "general.timezone": "Asia/Kolkata" }));
    const picked = { "general.language": "hi", "general.hideTips": false, "tables.dateFormat": "dmy", "tables.timeFormat": "24h", "tables.weekStart": "monday", "tables.currency": "INR", "tables.numberLocale": "en-IN", "general.timezone": "Asia/Kolkata" };
    assert.deepEqual(await userSettings(member), { "ui.theme": "dark", ...picked }, "built-in choices are stored, and the theme stays");
    await fresh();
    assert.deepEqual((await G.getMyGeneralSettings()).mine, picked);

    // The older screen sends only what it can see; nothing 7.8 stored is lost.
    const { "general.language": _l, "general.hideTips": _h, ...formats } = picked;
    void _l, _h;
    await ok(S.saveSettings({ "ui.theme": "light", "general.timezone": formats["general.timezone"] }));
    assert.deepEqual(await userSettings(member), { "ui.theme": "light", ...picked });
    await fresh();
    await ok(S.updateSettings({ "ui.density": "compact" }));
    assert.deepEqual(await userSettings(member), { "ui.theme": "light", "ui.density": "compact", ...picked }, "a one-key change works with the new keys stored");
    await fresh();
    await ok(S.updateSettings({ "tables.dateFormat": null }));
    assert.equal((await userSettings(member))["tables.dateFormat"], undefined, "null still clears");
    await ok(S.saveSettings({ "tables.currency": "USD" }));
    assert.equal((await userSettings(member))["tables.currency"], "USD", "another value replaces the built-in choice");

    // Two saves at once, many times over.
    for (let i = 0; i < 8; i++) {
      const lang = i % 2 ? "en" : "hi";
      await Promise.all([ok(S.saveSettings({ "ui.theme": i % 2 ? "dark" : "light" })), ok(G.saveMyGeneralSettings({ "general.language": lang }))]);
      const s = await userSettings(member);
      assert.deepEqual([s["ui.theme"], s["general.language"]], [i % 2 ? "dark" : "light", lang], `round ${i}`);
    }
    await ok(G.saveMyGeneralSettings({ "general.language": null }));
    assert.equal((await userSettings(member))["general.language"], undefined);
    assert.equal((await userSettings(member))["ui.theme"], "dark");

    await no(G.saveMyGeneralSettings({ "workspace.language": "hi" }), /./);
    await no(G.saveMyGeneralSettings({ "ui.theme": "dark" }), /./);
    me = guest;
    await ok(G.saveMyGeneralSettings({ "general.language": "hi", "general.timezone": "Europe/London" }));
    await no(G.saveMyGeneralSettings({ "general.hideTips": true }), /Guests/);

    /* The organisation's settings -------------------------------------------------------------------------------- */
    for (const who of [member, guest]) {
      me = who;
      await no(G.saveWorkspaceGeneralSettings({ "login.message": "x" }), /owners and admins/);
      await assert.rejects(G.getWorkspaceGeneralSettings(), { code: "FORBIDDEN" });
    }
    me = admin;
    const [space] = await db.insert(teamspaces).values({ workspaceId: ws.id, name: "ZZ space", createdBy: owner.id }).returning();
    const [theirs] = await db.insert(teamspaces).values({ workspaceId: other.id, name: "ZZ theirs", createdBy: stranger.id }).returning();
    await no(G.saveWorkspaceGeneralSettings({ "invites.teamspaceIds": [theirs.id] }), /teamspaces of this organisation/);
    await ok(G.saveWorkspaceGeneralSettings({ "invites.teamspaceIds": [space.id], "welcome.enabled": false, "login.message": "Hello", "tables.dateFormat": "dmy", "workspace.timezone": "Asia/Kolkata" }));
    let s = await wsSettings();
    assert.deepEqual([s["welcome.enabled"], s["login.message"], s["tables.dateFormat"], s["workspace.timezone"]], [false, "Hello", "dmy", "Asia/Kolkata"]);
    const [line] = await lines("workspace.settings");
    assert.equal(line.actorId, admin.id);
    assert.deepEqual((line.detail as { changes: Record<string, unknown> }).changes["login.message"], { from: null, to: "Hello" });
    await ok(G.saveWorkspaceGeneralSettings({ "login.message": "Hello" }));
    assert.equal((await lines("workspace.settings")).length, 1, "nothing changed, nothing written");

    await ok(S.saveWorkspaceSettings({ "ui.accent": "teal" }));
    s = await wsSettings();
    assert.deepEqual([s["welcome.enabled"], s["login.message"], s["tables.dateFormat"], s["workspace.timezone"], s["ui.accent"]], [false, "Hello", "dmy", "Asia/Kolkata", "teal"], "the appearance save keeps them");
    for (let i = 0; i < 8; i++) {
      await Promise.all([ok(S.saveWorkspaceSettings({ "ui.accent": i % 2 ? "teal" : "pink" })), ok(G.saveWorkspaceGeneralSettings({ "support.contact": `zz ${i}` }))]);
      s = await wsSettings();
      assert.deepEqual([s["ui.accent"], s["support.contact"]], [i % 2 ? "teal" : "pink", `zz ${i}`], `round ${i}`);
    }
    await ok(G.saveWorkspaceGeneralSettings({ "login.message": null }));
    s = await wsSettings();
    assert.deepEqual([s["login.message"], s["ui.accent"]], [undefined, "teal"]);

    // Google domain: retyped, both values in the log.
    await no(G.saveWorkspaceGeneralSettings({ "workspace.googleDomain": "zz.example" }), /again to confirm/);
    await no(G.saveWorkspaceGeneralSettings({ "workspace.googleDomain": "zz.example" }, "zz.exampl"), /again to confirm/);
    assert.match((await ok(G.saveWorkspaceGeneralSettings({ "workspace.googleDomain": "@ZZ.example" }, "zz.example"))).message!, /3 people have an address outside zz\.example/);
    await ok(G.saveWorkspaceGeneralSettings({ "workspace.googleDomain": "zz2.example" }, "ZZ2.example"));
    const domains = (await lines("workspace.domain_changed")).map((l) => l.detail);
    assert.deepEqual(domains.at(-1), { from: "zz.example", to: "zz2.example" });

    /* About ------------------------------------------------------------------------------------------------------- */
    const About = load<typeof import("./about")>("src/server/general/about.ts");
    const realFetch = globalThis.fetch;
    globalThis.fetch = async () => {
      throw new Error("no network in this test");
    };
    try {
      for (const who of [member, guest]) {
        me = who;
        await assert.rejects(About.getAboutInfo(), { code: "FORBIDDEN" });
      }
      me = admin;
      const info = await About.getAboutInfo();
      assert.deepEqual([info.people, info.teamspaces, info.checks.length > 0], [4, 1, true]);
      const text = JSON.stringify(info);
      for (const secret of [uploads, process.env.DATABASE_URL!, "localhost", "postgres:", "no network"]) assert.equal(text.includes(secret), false);
    } finally {
      globalThis.fetch = realFetch;
    }

    /* Branding before sign-in ------------------------------------------------------------------------------------ */
    const { getPublicBranding } = load<typeof import("./public-branding")>("src/server/general/public-branding.ts");
    assert.equal(await getPublicBranding(), null, "several organisations: none is named");
    const { saveFileBytes } = load<typeof import("../files")>("src/server/files.ts");
    const logo = await saveFileBytes(ws.id, admin.id, { bytes: new Uint8Array([137, 80, 78, 71]), name: "zz.png", mime: "image/png", pageId: null });
    await db.update(workspaces).set({ settings: { ...(await wsSettings()), org: { logoUrl: `/api/files/${logo.id}` }, "login.message": "Hi" } }).where(eq(workspaces.id, ws.id));
    const rollback = new Error("rollback");
    await assert.rejects(
      db.transaction(async (tx) => {
        await tx.update(workspaces).set({ deletedAt: new Date() }).where(and(ne(workspaces.id, ws.id), isNull(workspaces.deletedAt)));
        assert.deepEqual(await getPublicBranding(tx), { name: "ZZ general-9", logo: "data:image/png;base64,iVBORw==", loginMessage: "Hi", language: "en" });
        throw rollback;
      }),
      rollback,
    );

    /* Trash retention -------------------------------------------------------------------------------------------- */
    const T = load<typeof import("../../../server/trash-retention")>("server/trash-retention.ts");
    const ago = (days: number) => new Date(Date.now() - days * 86_400_000);
    let n = 0;
    const page = async (title: string, over: Partial<typeof pages.$inferInsert> = {}, w = ws.id, by = owner.id) => {
      const id = crypto.randomUUID();
      return (await db.insert(pages).values({ id, workspaceId: w, ownerId: by, createdBy: by, position: `b${n++}`, title, ...(over.deletedAt ? { trashRootId: id } : {}), ...over }).returning())[0];
    };
    const old = await page("ZZ old", { deletedAt: ago(40) });
    const child = await page("ZZ old child", { parentId: old.id, deletedAt: ago(40), trashRootId: old.id });
    const recent = await page("ZZ recent", { deletedAt: ago(3) });
    const live = await page("ZZ live");
    const holdsLive = await page("ZZ holds live", { deletedAt: ago(40) });
    await page("ZZ live child", { parentId: holdsLive.id });
    const theirs2 = await page("ZZ theirs old", { deletedAt: ago(40) }, other.id, stranger.id);
    const left = async () => (await db.select({ id: pages.id }).from(pages).where(inArray(pages.id, [old.id, child.id, recent.id, live.id, holdsLive.id]))).length;

    assert.deepEqual(await T.purgeTrash(new Date(), [ws.id]), {}, "Never (the default) removes nothing");
    assert.equal(await left(), 5);
    me = admin;
    await ok(G.saveWorkspaceGeneralSettings({ "workspace.trashDays": 30 }));
    const from = Date.parse((await wsSettings())["workspace.trashFrom"] as string);
    assert.ok(Math.abs(from - (Date.now() + T.TRASH_GRACE_DAYS * 86_400_000)) < 60_000);
    assert.deepEqual(await T.purgeTrash(new Date(), [ws.id]), {}, "choosing a period deletes nothing at once");
    await ok(S.saveWorkspaceSettings({}));
    assert.equal((await wsSettings())["workspace.trashDays"], 30);
    assert.deepEqual(await T.purgeTrash(new Date(from + 1000), [ws.id]), { [ws.id]: 2 });
    assert.equal(await left(), 3, "only the old entry and its subpage went");
    assert.equal((await db.select().from(pages).where(eq(pages.id, theirs2.id))).length, 1);
    const [gone] = await lines("workspace.trash_purged");
    assert.deepEqual([gone.actorId, gone.detail], [null, { pages: 2, days: 30 }]);
    assert.deepEqual(await T.purgeTrash(new Date(from + 1000), [ws.id]), {});
    assert.equal((await lines("workspace.trash_purged")).length, 1);
    await ok(G.saveWorkspaceGeneralSettings({ "workspace.trashDays": 0 }));
    assert.equal((await wsSettings())["workspace.trashFrom"], undefined);
    // A period with no recorded start removes nothing.
    await db.update(workspaces).set({ settings: { "workspace.trashDays": 7 } }).where(eq(workspaces.id, ws.id));
    assert.deepEqual(await T.purgeTrash(new Date(Date.now() + 365 * 86_400_000), [ws.id]), {});
  } finally {
    const ids = [ws.id, other.id];
    await db.delete(apiTokens).where(inArray(apiTokens.workspaceId, ids));
    await purgeAuditLog(db, ids);
    await db.delete(pages).where(inArray(pages.workspaceId, ids));
    await db.delete(teamspaces).where(inArray(teamspaces.workspaceId, ids));
    await db.delete(files).where(inArray(files.workspaceId, ids));
    await db.delete(users).where(inArray(users.workspaceId, ids));
    await db.delete(workspaces).where(inArray(workspaces.id, ids));
    await rm(uploads, { recursive: true, force: true });
  }
});
