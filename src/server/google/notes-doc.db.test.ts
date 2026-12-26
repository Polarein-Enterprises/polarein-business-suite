/*
 * Meeting notes as a Google Doc (beyond the PRD, 24 Dec 2026) against Postgres and a fake Google Drive, never a real call: content
 * and escaping, what a person may read, never a shared folder, a second export filling the same Doc, an edited or trashed Doc left alone,
 * token refresh, refused grants, retries, a full Drive, two clicks at once, another organisation's person. Run alone:
 *   pnpm exec tsx --env-file=.env --test src/server/google/notes-doc.db.test.ts
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { after, test } from "node:test";
import { eq, inArray, sql } from "drizzle-orm";
import { purgeAuditLog } from "../test-support/purge-audit";

const req = createRequire(import.meta.url);
const so = req.resolve("server-only");
req.cache[so] = { id: so, filename: so, loaded: true, exports: {} } as never;
const skip = !process.env.DATABASE_URL;
const tmp = mkdtempSync(path.join(process.cwd(), "data-test-"));
process.env.MEETINGS_DATA_DIR = tmp;
process.env.PBS_STT_FAKE = "1";
after(async () => {
  rmSync(tmp, { recursive: true, force: true });
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});

const G = "https://www.googleapis.com/auth/";
const DOC = "application/vnd.google-apps.document";
const FOLDER = "application/vnd.google-apps.folder";
type F = { id: string; name: string; mimeType: string; parents: string[]; trashed: boolean; modifiedTime: string; appProperties: Record<string, string>; html: string; owner: string; canAdd: boolean; canEdit: boolean };
type Fault = { match: (method: string, url: URL) => boolean; times: number; answer: () => Response; /** Google does the work, and only then is the answer lost or refused. */ done?: boolean };

/** Drive as these tests need it: search by our mark, a blank file, a multipart fill that replaces the content, metadata, faults. */
function fakeDocs(o: { keepsOwnTime?: boolean; searchBlind?: boolean } = {}) {
  const files = new Map<string, F>();
  const seen: { method: string; url: string }[] = [];
  const faults: Fault[] = [];
  let n = 0;
  let clock = Date.now(); // the code under test stamps the real time
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
  const refuse = (status: number, reason: string) => json({ error: { code: status, errors: [{ reason }] } }, status);
  const view = (f: F) => ({ id: f.id, name: f.name, mimeType: f.mimeType, parents: f.parents, trashed: f.trashed, modifiedTime: f.modifiedTime, appProperties: f.appProperties, webViewLink: `https://docs.google.com/document/d/${f.id}/edit`, capabilities: { canEdit: f.canEdit, canAddChildren: f.canAdd } });
  const add = (f: Partial<F> & { id: string }) => files.set(f.id, { name: f.id, mimeType: DOC, parents: [], trashed: false, modifiedTime: new Date(clock).toISOString(), appProperties: {}, html: "", owner: "tok-ana", canAdd: true, canEdit: true, ...f });
  const meta = (f: F, b: { name?: string; modifiedTime?: string; appProperties?: Record<string, string | null>; trashed?: boolean }) => {
    if (b.name) f.name = b.name;
    if (b.trashed !== undefined) f.trashed = b.trashed;
    f.appProperties = Object.fromEntries(Object.entries({ ...f.appProperties, ...b.appProperties }).filter(([, v]) => v !== null)) as Record<string, string>; // null takes one away, as in Drive
    clock += 1500; // Google's own clock moves on with every write
    f.modifiedTime = b.modifiedTime && !o.keepsOwnTime ? b.modifiedTime : new Date(clock).toISOString();
  };
  const fetchFake = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const late = faults.find((x) => x.done && x.times > 0 && x.match(init?.method ?? "GET", url));
    if (late) return late.times--, await work(input, init), late.answer();
    return work(input, init);
  }) as unknown as typeof fetch;
  const work = async (input: string | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const h = new Headers(init?.headers);
    const tok = (h.get("authorization") ?? "").replace("Bearer ", "");
    seen.push({ method, url: url.toString() });
    const fault = faults.find((x) => !x.done && x.times > 0 && x.match(method, url));
    if (fault) return fault.times--, fault.answer();
    const up = /^\/upload\/drive\/v3\/files\/([^/]+)$/.exec(url.pathname);
    if (up && method === "PATCH") {
      const f = files.get(up[1]);
      if (!f || f.owner !== tok) return refuse(404, "notFound");
      if (!f.canEdit) return refuse(403, "insufficientFilePermissions");
      const boundary = /boundary=(\S+)/.exec(h.get("content-type") ?? "")?.[1] ?? "";
      const parts = String(init?.body).split(`--${boundary}`).slice(1, -1).map((p) => p.slice(p.indexOf("\r\n\r\n") + 4, -2));
      f.html = parts[1];
      meta(f, JSON.parse(parts[0]));
      return json(view(f));
    }
    const p = url.pathname.replace("/drive/v3", "");
    if (p === "/files" && method === "POST") {
      const b = JSON.parse(String(init?.body)) as { name: string; mimeType: string; parents?: string[]; appProperties?: Record<string, string> };
      const parent = b.parents ? files.get(b.parents[0]) : null;
      if (b.parents && (!parent || parent.owner !== tok)) return refuse(404, "notFound");
      if (parent && !parent.canAdd) return refuse(403, "insufficientFilePermissions");
      const id = `doc${++n}`;
      add({ id, name: b.name, mimeType: b.mimeType, parents: b.parents ?? [`root-${tok}`], appProperties: b.appProperties ?? {}, owner: tok });
      return json(view(files.get(id)!));
    }
    if (p === "/files") {
      const [, key, value] = /appProperties has \{ key='([^']+)' and value='([^']+)' \}/.exec(url.searchParams.get("q") ?? "") ?? [];
      return json({ files: o.searchBlind ? [] : [...files.values()].filter((f) => f.owner === tok && !f.trashed && f.appProperties[key] === value).map(view) });
    }
    const m = /^\/files\/([^/]+)$/.exec(p);
    const f = m ? files.get(m[1]) : null;
    if (!f || f.owner !== tok) return refuse(404, "notFound");
    if (method === "PATCH") meta(f, JSON.parse(String(init?.body)));
    return json(view(f));
  };
  const docs = () => [...files.values()].filter((f) => f.mimeType === DOC);
  return { files, seen, faults, add, docs, fetch: fetchFake, tick: (ms: number) => (clock += ms), now: () => clock };
}
type Fake = ReturnType<typeof fakeDocs>;
const as = (d: Fake, token: string) => ({ fetch: d.fetch, sleep: async () => {}, token: async () => ({ ok: true as const, token }) });

async function world() {
  const { db, schema } = await import("../db");
  const { seal } = await import("../secret-box");
  const svc = await import("../meetings/service");
  const sharing = await import("../meetings/sharing");
  const { resetDriveLimiter } = await import("./drive-client");
  const { exportToGoogleDoc } = await import("./notes-doc");
  resetDriveLimiter();
  const tag = `zz-nd-${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const [ws] = await db.insert(schema.workspaces).values({ name: `ZZ ${tag}` }).returning();
  const [other] = await db.insert(schema.workspaces).values({ name: `ZZ ${tag} other` }).returning();
  const person = async (name: string, role: "member" | "guest" = "member", workspaceId = ws.id) => (await db.insert(schema.users).values({ workspaceId, email: `${name}-${tag}@example.com`.toLowerCase(), name, role }).returning())[0];
  const connect = (u: { id: string; workspaceId: string; email: string }, scopes = [G + "drive", "openid"], expiresAt = new Date(Date.now() + 3600_000)) => db.insert(schema.userConnections).values({ workspaceId: u.workspaceId, userId: u.id, provider: "google", accountEmail: u.email, scopes, accessSealed: seal("at"), refreshSealed: seal("rt"), expiresAt, status: "connected" }).returning();
  const ana = await person("Ana");
  const mia = await person("Mia");
  const gus = await person("Gus", "guest");
  const zed = await person("Zed", "member", other.id);
  await connect(ana);
  await connect(mia);
  await connect(zed);
  const m = await svc.startMeeting(ana, { language: "en", attendees: [], consent: true, mode: "in_person", title: `<script>alert(1)</script> & "Plan"` });
  const id = m.meetingId;
  const [t] = await db.select().from(schema.transcripts).where(eq(schema.transcripts.meetingId, id));
  await db.insert(schema.transcriptSegments).values({ transcriptId: t.id, recordingId: m.recordingId!, channel: "mic", speakerLabel: "mic_1", startMs: 0, endMs: 5000, text: "Spoken <i>words</i> zzsecret" });
  await db.update(schema.transcripts).set({ status: "ready" }).where(eq(schema.transcripts.id, t.id));
  await db.update(schema.meetings).set({ status: "ready", agenda: "Budget <b>first</b>" }).where(eq(schema.meetings.id, id));
  await db.insert(schema.meetingSummaries).values({ meetingId: id, versionNo: 1, isCurrent: true, status: "ready", trigger: "manual", model: "zz", promptVersion: "zz", language: "en", inputHash: "zz", overview: "We agreed <the> plan.", sections: [{ title: "Outline", items: [{ text: "Top point", sub: ["Under it"] }] }] } as typeof schema.meetingSummaries.$inferInsert);
  await db.insert(schema.meetingActionItems).values({ meetingId: id, source: "person", text: "Send the <quote>", ownerName: "Ana", dueDate: "2026-12-31", position: "a0", createdBy: ana.id } as typeof schema.meetingActionItems.$inferInsert);
  await sharing.shareMeeting(ana, id, { principals: [{ kind: "user", id: mia.id }, { kind: "user", id: gus.id }], level: "view", scope: { transcript: false } });
  const d = fakeDocs();
  const cleanup = async () => {
    const wsIds = [ws.id, other.id];
    await db.delete(schema.googleCreatedFiles).where(inArray(schema.googleCreatedFiles.workspaceId, wsIds));
    await db.delete(schema.driveAccessCache);
    await db.delete(schema.driveFileLinks).where(inArray(schema.driveFileLinks.workspaceId, wsIds));
    await db.delete(schema.driveFolderMappings).where(inArray(schema.driveFolderMappings.workspaceId, wsIds));
    await db.delete(schema.userConnections).where(inArray(schema.userConnections.workspaceId, wsIds));
    await db.execute(sql`delete from meeting_jobs where payload->>'meetingId' = ${id}`);
    await db.execute(sql`delete from notifications where workspace_id = ${ws.id}`);
    await db.execute(sql`delete from integrations where workspace_id = ${ws.id}`).catch(() => undefined);
    await purgeAuditLog(db, wsIds);
    await db.execute(sql`delete from pages where workspace_id = ${ws.id} and parent_id is not null`);
    await db.execute(sql`delete from pages where workspace_id = ${ws.id}`);
    await db.delete(schema.users).where(inArray(schema.users.workspaceId, wsIds));
    await db.delete(schema.workspaces).where(inArray(schema.workspaces.id, wsIds));
  };
  return { db, schema, ws, ana, mia, gus, zed, id, d, cleanup, connect, exportToGoogleDoc, go: (o: { transcript?: boolean } = {}, dd: Fake = d) => exportToGoogleDoc(ana, id, { ...o, baseUrl: "https://pbs.example" }, as(dd, "tok-ana")) };
}
const within = (name: string, fn: (w: Awaited<ReturnType<typeof world>>) => Promise<void>) =>
  test(name, { skip, timeout: 60_000 }, async () => {
    const w = await world();
    try {
      await fn(w);
    } finally {
      await w.cleanup();
    }
  });

within("the Doc holds the notes, escaped, with a link back; it is private, in My Drive, recorded and audited", async (w) => {
  const r = await w.go({ transcript: true });
  const [doc] = w.d.docs();
  assert.equal(w.d.docs().length, 1);
  assert.deepEqual([r.outcome, r.url], ["created", `https://docs.google.com/document/d/${doc.id}/edit`]);
  assert.equal(doc.name, `<script>alert(1)</script> & "Plan"`); // a file name is not markup
  assert.deepEqual(doc.parents, ["root-tok-ana"]);
  assert.ok(!/<script|<b>first|<i>words|<the>|<quote>/.test(doc.html), "nothing from the meeting is markup");
  assert.match(doc.html, /<h1>&lt;script&gt;alert\(1\)&lt;\/script&gt; &amp; &quot;Plan&quot;<\/h1>/);
  assert.match(doc.html, /<h2>Agenda<\/h2><p>Budget &lt;b&gt;first&lt;\/b&gt;<\/p>/);
  assert.match(doc.html, /<h2>Summary<\/h2><p>We agreed &lt;the&gt; plan\.<\/p>/);
  assert.match(doc.html, /<h2>Outline<\/h2><ul><li>Top point<ul><li>Under it<\/li><\/ul><\/li><\/ul>/);
  assert.match(doc.html, /<h2>Action items<\/h2><ul><li>Send the &lt;quote&gt; \(Ana\) due 2026-12-31<\/li><\/ul>/);
  assert.match(doc.html, /<h2>Transcript<\/h2><p><b>[^<]+<\/b> \(0:00\): Spoken &lt;i&gt;words&lt;\/i&gt; zzsecret<\/p>/);
  assert.match(doc.html, new RegExp(`<a href="https://pbs.example/meetings/${w.id}">`));
  assert.ok(w.d.seen.every((s) => !/permissions/i.test(s.url)), "sharing is never touched");
  const rows = await w.db.select().from(w.schema.googleCreatedFiles).where(eq(w.schema.googleCreatedFiles.createdBy, w.ana.id));
  assert.deepEqual(rows.map((x) => [x.kind, x.pageId, x.parentFolderId]), [["doc", w.id, "root"]]);
  const audit = await w.db.execute(sql`select count(*)::int as n from audit_log where workspace_id = ${w.ws.id} and action like '%exported%'`);
  assert.ok((audit as unknown as { n: number }[])[0].n >= 1);
  // Without the question answered "yes", no transcript.
  await w.go();
  assert.ok(!w.d.docs()[0].html.includes("zzsecret"));
});

within("only what the person may read; guests and another organisation's person are refused before any call", async (w) => {
  await w.exportToGoogleDoc(w.mia, w.id, { transcript: true }, as(w.d, "tok-mia"));
  const [doc] = w.d.docs();
  assert.equal(doc.owner, "tok-mia");
  assert.ok(doc.html.includes("We agreed") && !doc.html.includes("zzsecret") && !doc.html.includes("Transcript"));
  const calls = w.d.seen.length;
  await assert.rejects(w.exportToGoogleDoc(w.gus, w.id, {}, as(w.d, "tok-gus")), { code: "FORBIDDEN" });
  await assert.rejects(w.exportToGoogleDoc(w.zed, w.id, {}, as(w.d, "tok-zed")), { code: "NOT_FOUND" });
  assert.equal(w.d.seen.length, calls);
  // Mia's Doc is hers: Ana's export doesn't touch it.
  await w.go();
  assert.equal(w.d.docs().length, 2);
});

within("a folder mapped for the meeting's page is not used: its readers may not read what this person may", async (w) => {
  w.d.add({ id: "FOLDERAAA01", name: "Minutes", mimeType: FOLDER });
  await w.db.insert(w.schema.driveFolderMappings).values({ workspaceId: w.ws.id, scopeType: "page", pageId: w.id, driveFolderId: "FOLDERAAA01", folderName: "Minutes", folderPath: "Minutes", setBy: w.ana.id });
  await w.go();
  assert.deepEqual(w.d.docs()[0].parents, ["root-tok-ana"]);
});

within("a second export fills the same Doc, also while Drive's search doesn't know it yet", async (w) => {
  const first = await w.go();
  await w.db.update(w.schema.meetings).set({ agenda: "Changed agenda" }).where(eq(w.schema.meetings.id, w.id));
  const second = await w.go();
  assert.deepEqual([second.outcome, second.url], ["updated", first.url]);
  assert.equal(w.d.docs().length, 1);
  assert.ok(w.d.docs()[0].html.includes("Changed agenda"));
  const blind = fakeDocs({ searchBlind: true });
  await w.db.delete(w.schema.googleCreatedFiles);
  await w.go({}, blind);
  assert.equal((await w.go({}, blind)).outcome, "updated");
  assert.equal(blind.docs().length, 1);
});

within("a Doc edited in Google is left alone: a new one is made and said so; a trashed one is replaced", async (w) => {
  await w.go();
  const [first] = w.d.docs();
  first.html = "typed in Google";
  w.d.tick(60_000);
  first.modifiedTime = new Date(w.d.now()).toISOString();
  const r = await w.go();
  assert.equal(r.outcome, "copy");
  assert.equal(first.html, "typed in Google");
  assert.equal(w.d.docs().length, 2);
  // The new one is the one that is filled from now on.
  const third = await w.go();
  assert.deepEqual([third.outcome, third.url], ["updated", r.url]);
  assert.equal(w.d.docs().length, 2);
  for (const f of w.d.docs()) if (f !== first) f.trashed = true;
  first.trashed = true;
  assert.equal((await w.go()).outcome, "created");
  assert.equal(w.d.docs().filter((f) => !f.trashed).length, 1);
  // One they may no longer edit is not written either.
  w.d.docs().find((f) => !f.trashed)!.canEdit = false;
  assert.equal((await w.go()).outcome, "created");
});

within("when Google stamps its own time, our write is still not taken for an edit", async (w) => {
  const d = fakeDocs({ keepsOwnTime: true });
  await w.go({}, d);
  // The fake moves its clock on the follow-up write too: the time we noted is a moment behind, inside the margin.
  const behind = Date.parse(d.docs()[0].modifiedTime) - Date.parse(d.docs()[0].appProperties.pbsNotesAt);
  assert.ok(behind >= 0 && behind < 5000, String(behind));
  assert.equal((await w.go({}, d)).outcome, "updated");
  assert.equal(d.docs().length, 1);
});

within("an expired token is refreshed once; a refused grant, no connection and view-only Drive answer as elsewhere", async (w) => {
  const integ = await import("../integrations");
  await integ.saveIntegration(w.ws.id, w.ana.id, "google", { clientId: "cid.apps.example", clientSecret: "gsecret-value-0001" });
  const uc = w.schema.userConnections;
  await w.db.update(uc).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(uc.userId, w.ana.id));
  let grant: "ok" | "invalid" = "ok";
  let refreshes = 0;
  const f = (async (input: string | URL, init?: RequestInit) => {
    if (String(input).includes("oauth2.googleapis.com/token")) return refreshes++, grant === "ok" ? new Response(JSON.stringify({ access_token: "tok-ana", expires_in: 3600 })) : new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
    return w.d.fetch(input, init);
  }) as typeof fetch;
  const real = { fetch: f, sleep: async () => {} };
  assert.equal((await w.exportToGoogleDoc(w.ana, w.id, {}, real)).outcome, "created");
  assert.equal(refreshes, 1);
  grant = "invalid";
  await w.db.update(uc).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(uc.userId, w.ana.id));
  await assert.rejects(w.exportToGoogleDoc(w.ana, w.id, {}, real), { code: "NEEDS_RECONNECT", message: "Reconnect Google to use Drive." });
  assert.equal((await w.db.select().from(uc).where(eq(uc.userId, w.ana.id)))[0].status, "expired");
  await assert.rejects(w.go(), { code: "NEEDS_RECONNECT" });
  await w.db.delete(uc).where(eq(uc.userId, w.ana.id));
  const calls = w.d.seen.length;
  await assert.rejects(w.go(), { code: "NOT_CONNECTED", message: "Connect Google to use Drive." });
  await w.connect(w.ana, [G + "drive.readonly"]);
  await assert.rejects(w.go(), (e: { code?: string; missing?: string }) => e.code === "SCOPE_MISSING" && e.missing === "save");
  assert.equal(w.d.seen.length, calls);
  assert.equal(w.d.docs().length, 1);
});

within("429 and 5xx are tried again without a second Doc; a full Drive and a Google that stays down are said plainly", async (w) => {
  const busy = (status: number) => () => new Response("{}", { status });
  w.d.faults.push({ match: (m) => m === "POST", times: 1, answer: busy(429) }, { match: (m, u) => m === "PATCH" && u.pathname.includes("/upload/"), times: 2, answer: busy(503) });
  assert.equal((await w.go()).outcome, "created");
  assert.equal(w.d.docs().length, 1);
  assert.ok(w.d.docs()[0].html.includes("We agreed"));

  const down = fakeDocs();
  down.faults.push({ match: (m, u) => m === "PATCH" && u.pathname.includes("/upload/"), times: 4, answer: busy(503) });
  await w.db.delete(w.schema.googleCreatedFiles);
  await assert.rejects(w.go({}, down), { code: "GOOGLE_UNAVAILABLE" });
  // The blank Doc of the failed run is the one the next run fills.
  assert.equal((await w.go({}, down)).outcome, "updated");
  assert.equal(down.docs().length, 1);
  assert.ok(down.docs()[0].html.includes("We agreed"));

  const full = fakeDocs();
  full.faults.push({ match: (m) => m === "POST", times: 1, answer: () => new Response(JSON.stringify({ error: { code: 403, errors: [{ reason: "storageQuotaExceeded" }] } }), { status: 403 }) });
  await w.db.delete(w.schema.googleCreatedFiles);
  await assert.rejects(w.go({}, full), { code: "LIMIT", message: "Your Google storage is full." });
  assert.equal(full.docs().length, 0);
});

within("two clicks at once make one Doc", async (w) => {
  const [a, b] = await Promise.all([w.go(), w.go()]);
  assert.equal(a.url, b.url);
  assert.equal(w.d.docs().length, 1);
  assert.equal(w.d.seen.filter((s) => s.method === "POST").length, 1);
});

const lost = () => {
  throw new Error("socket hang up");
};
const isFill = (m: string, u: URL) => m === "PATCH" && u.pathname.includes("/upload/");
const isSettle = (m: string, u: URL) => m === "PATCH" && !u.pathname.includes("/upload/");

within("a create whose answer is lost makes no second Doc", async (w) => {
  w.d.faults.push({ match: (m) => m === "POST", times: 1, done: true, answer: lost });
  assert.equal((await w.go()).outcome, "created");
  assert.equal(w.d.docs().length, 1);
  assert.ok(w.d.docs()[0].html.includes("We agreed"));
  // Lost before Google did anything: made once, on the second try.
  const early = fakeDocs();
  early.faults.push({ match: (m) => m === "POST", times: 1, answer: lost });
  await w.db.delete(w.schema.googleCreatedFiles);
  await w.go({}, early);
  assert.equal(early.docs().length, 1);
});

within("a fill whose answer or time note is lost is not taken for a person's edit; a later real edit is", async (w) => {
  // Google converts for a long time, stamps its own time, and every answer is lost.
  const slow = fakeDocs({ keepsOwnTime: true });
  slow.faults.push({ match: isFill, times: 4, done: true, answer: () => (slow.tick(30_000), lost()) });
  await assert.rejects(w.go({}, slow), { code: "GOOGLE_UNAVAILABLE" });
  slow.docs()[0].modifiedTime = new Date(Date.now() + 90_000).toISOString();
  assert.equal((await w.go({}, slow)).outcome, "updated");
  assert.equal(slow.docs().length, 1);
  // The note of the time fails for good (each call has 4 tries, and it is made twice).
  const d = fakeDocs({ keepsOwnTime: true });
  await w.db.delete(w.schema.googleCreatedFiles);
  d.faults.push({ match: isSettle, times: 8, answer: () => new Response("{}", { status: 503 }) });
  assert.equal((await w.go({}, d)).outcome, "created");
  d.docs()[0].modifiedTime = new Date(Date.now() + 90_000).toISOString();
  assert.equal((await w.go({}, d)).outcome, "updated");
  // Settled now, so an edit that follows is respected.
  assert.equal(d.docs()[0].appProperties.pbsNotesFilling, undefined);
  d.docs()[0].modifiedTime = new Date(Date.parse(d.docs()[0].appProperties.pbsNotesAt) + 60_000).toISOString();
  assert.equal((await w.go({}, d)).outcome, "copy");
});

within("a second request with another transcript choice waits and gets its own content, in one Doc", async (w) => {
  const both = await Promise.all([w.go({ transcript: true }), w.go({ transcript: false })]);
  assert.equal(both[0].url, both[1].url);
  assert.equal(w.d.docs().length, 1);
  assert.ok(!w.d.docs()[0].html.includes("zzsecret"), "the later request said: notes only");
});
