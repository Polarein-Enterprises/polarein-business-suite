/*
 * PRD 7.2 Forms (TB-11) against Postgres (skipped without DATABASE_URL; run with
 * pnpm exec tsx --env-file=.env --test src/server/form-submit.db.test.ts). submitForm opens its own transactions, so
 * this test writes ZZ rows into a throw-away workspace and deletes it at the end. No mail is sent.
 */
import { purgeAuditLog } from "./test-support/purge-audit";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import path from "node:path";
import { after, test } from "node:test";
import { eq, inArray } from "drizzle-orm";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;
// server-only throws outside Next's server build; stub it for this file.
const req = createRequire(import.meta.url);
const so = req.resolve("server-only");
req.cache[so] = { id: so, filename: so, loaded: true, exports: {} } as never;

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 0x1f, 0x15, 0xc4, 0x89, 0, 0, 0, 0x0d, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0, 1, 0, 0, 5, 0, 1, 0x0d, 0x0a, 0x2d, 0xb4, 0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);

test("against the database: forms per the PRD", { skip }, async () => {
  process.env.UPLOAD_DIR = await mkdtemp(path.join(tmpdir(), "zz-forms-"));
  process.env.TRUST_PROXY = "true";
  const { db, schema } = await import("./db");
  const { submitForm } = await import("./form-submit");
  const { dailyIpHash, formReading, FORM_READING_BUDGET } = await import("./form-submit");
  const { loadPublicForm } = await import("./form-actions");
  const { FORM_CLOSED } = await import("@/lib/forms");
  const { workspaces, users, pages, databaseProps, databaseForms, formSubmissions, pageOrigins, rowTemplates, notifications, pageShares, files } = schema;

  const stamp = Date.now();
  const [ws] = await db.insert(workspaces).values({ name: `ZZ forms ${stamp}` }).returning();
  try {
    const mkUser = (name: string) => db.insert(users).values({ workspaceId: ws.id, email: `zz-form-${stamp}-${name}@example.com`, name, role: "member" }).returning().then((r) => r[0]);
    const [owner, tell, member, outsider] = [await mkUser("owner"), await mkUser("tell"), await mkUser("member"), await mkUser("outsider")];
    const [table] = await db.insert(pages).values({ workspaceId: ws.id, ownerId: owner.id, createdBy: owner.id, position: "a0", title: "ZZ enquiries", kind: "database" }).returning();
    const prop = async (name: string, type: string, position: string, options: { id: string; name: string; color: "gray" }[] = []) =>
      (await db.insert(databaseProps).values({ databasePageId: table.id, name, type: type as never, options, position }).returning())[0];
    const title = await prop("Name", "title", "a0");
    const note = await prop("Message", "text", "a1");
    const source = await prop("Source", "select", "a2", [{ id: "web", name: "Website", color: "gray" }, { id: "phone", name: "Phone", color: "gray" }]);
    const prio = await prop("Priority", "select", "a3", [{ id: "high", name: "High", color: "gray" }, { id: "low", name: "Low", color: "gray" }]);
    const docs = await prop("Documents", "files", "a4");
    const who = await prop("Owner", "person", "a5");
    const [tpl] = await db.insert(rowTemplates).values({ databasePageId: table.id, name: "ZZ enquiry", defaults: { [prio.id]: "high" }, position: "a0", createdBy: owner.id }).returning();
    await db.insert(pageShares).values([member, tell].map((u) => ({ pageId: table.id, userId: u.id, level: "view" as const, createdBy: owner.id })));

    let n = 0;
    const mkForm = async (extra: Partial<typeof databaseForms.$inferInsert> = {}) => {
      const token = `zzform${stamp}${n++}`.padEnd(24, "x");
      const [f] = await db
        .insert(databaseForms)
        .values({
          databasePageId: table.id,
          token,
          name: "Website enquiry",
          title: "Website enquiry",
          status: "open",
          access: "public",
          createdBy: owner.id,
          rowTemplateId: tpl.id,
          notifyUserIds: [tell.id],
          fields: [
            { propId: title.id, required: true },
            { propId: note.id, label: "Your message" },
            { propId: source.id, hidden: true, defaultValue: "web" },
            { propId: docs.id },
            { propId: who.id },
          ],
          ...extra,
        })
        .returning();
      return f;
    };
    const post = (token: string, payload: Record<string, unknown>, opts: { ip?: string; age?: number; hp?: string; files?: File[]; user?: typeof owner | null; now?: Date } = {}) => {
      const fd = new FormData();
      const now = opts.now ?? new Date();
      fd.set("_hp", opts.hp ?? "");
      fd.set("_t", String(now.getTime() - (opts.age ?? 10_000)));
      fd.set("payload", JSON.stringify(payload));
      for (const f of opts.files ?? []) fd.append(`file:${docs.id}`, f);
      const req = new Request("http://localhost/api/forms/x/submit", { method: "POST", body: fd, headers: { "x-forwarded-for": opts.ip ?? "203.0.113.7" } });
      return submitForm(req, token, opts.user ?? null, { now });
    };
    const rowsOf = () => db.select().from(pages).where(eq(pages.parentId, table.id));

    // Done when: a public enquiry, filled in by someone not signed in, adds a row with the right values and a file.
    const form = await mkForm();
    const file = new File([PNG], "plan.png", { type: "image/png" });
    const ok = await post(form.token, { [title.id]: "Asha", [note.id]: "Hello", [source.id]: "phone", [who.id]: [owner.id] }, { files: [file], ip: "198.51.100.1" });
    assert.equal(ok.status, 201);
    const body = (await ok.json()) as { id: string; thankYou: string };
    const [row] = await rowsOf();
    assert.equal(row.title, "Asha");
    const cells = row.props as Record<string, unknown>;
    assert.equal(cells[note.id], "Hello");
    assert.equal(cells[source.id], "web", "preset value wins over anything sent");
    assert.equal(cells[who.id], undefined, "person question is not on public forms");
    assert.equal(cells[prio.id], "high", "template defaults applied");
    assert.equal(row.createdBy, owner.id, "technical creator is the form's creator");
    const attached = await db.select().from(files).where(eq(files.pageId, row.id));
    assert.equal(attached.length, 1);
    assert.equal(cells[docs.id] && (cells[docs.id] as { name: string }[])[0].name, "plan.png");
    // Source and counts.
    const [origin] = await db.select().from(pageOrigins).where(eq(pageOrigins.pageId, row.id));
    assert.deepEqual([origin.source, origin.sourceId], ["form", form.id]);
    assert.equal((await db.select().from(databaseForms).where(eq(databaseForms.id, form.id)))[0].submissionsCount, 1);
    const subs = await db.select().from(formSubmissions).where(eq(formSubmissions.formId, form.id));
    assert.deepEqual(subs.map((s) => [s.outcome, s.rowId, s.submittedBy]), [["accepted", body.id, null]]);
    assert.ok(subs[0].ipHash && subs[0].ipHash !== "198.51.100.1" && !subs[0].ipHash.includes("198.51"), "only a hash is kept");
    // Alert to "Tell these people", without the answers.
    const alerts = await db.select().from(notifications).where(eq(notifications.userId, tell.id));
    assert.equal(alerts.length, 1);
    assert.ok(!JSON.stringify(alerts[0]).includes("Asha") && !JSON.stringify(alerts[0]).includes("Hello"));
    // SN-14: a "form" item on the table, not on the row, and unread ones for one form fold.
    assert.deepEqual([alerts[0].kind, alerts[0].pageId, alerts[0].groupKey], ["form", form.databasePageId, `form:${form.id}`]);
    // Required question left empty; more than 5 files; a disguised type.
    assert.equal((await post(form.token, { [note.id]: "x" }, { ip: "198.51.100.2" })).status, 400);
    const six = Array.from({ length: 6 }, (_, i) => new File([PNG], `p${i}.png`, { type: "image/png" }));
    assert.equal((await post(form.token, { [title.id]: "Z" }, { files: six, ip: "198.51.100.2" })).status, 400);
    const fake = new File([new TextEncoder().encode("<html><script>1</script>")], "x.png", { type: "image/png" });
    assert.equal((await post(form.token, { [title.id]: "Z" }, { files: [fake], ip: "198.51.100.2" })).status, 400);
    assert.equal((await rowsOf()).length, 1, "nothing was written for refused answers");

    // Spam: honeypot and too fast. Thank-you, no row, counted as spam_blocked.
    for (const o of [{ hp: "bot" }, { age: 1000 }]) {
      const r = await post(form.token, { [title.id]: "Bot" }, { ...o, ip: "198.51.100.3" });
      assert.equal(r.status, 200);
      assert.equal(((await r.json()) as { ok: boolean }).ok, true);
    }
    assert.equal((await rowsOf()).length, 1);
    assert.equal((await db.select().from(formSubmissions).where(eq(formSubmissions.outcome, "spam_blocked"))).filter((s) => s.formId === form.id).length, 2);

    // Done when: the 11th answer in a minute from one address is refused.
    const minute = new Date(Math.floor(Date.now() / 60_000) * 60_000 + 5_000);
    const busy = await mkForm();
    const results: number[] = [];
    for (let i = 0; i < 11; i++) results.push((await post(busy.token, { [title.id]: `Q${i}` }, { ip: "198.51.100.9", now: minute })).status);
    assert.deepEqual(results, [...Array(10).fill(201), 429]);
    // 100 a day per address.
    const daily = await mkForm();
    await db.insert(formSubmissions).values(Array.from({ length: 100 }, () => ({ formId: daily.id, ipHash: dailyIpHash("198.51.100.50", process.env.APP_SECRET ?? ""), outcome: "accepted" as const })));
    assert.equal((await post(daily.token, { [title.id]: "late" }, { ip: "198.51.100.50" })).status, 429);

    // Per-form daily caps hold even when the client address is unknown (no TRUST_PROXY), and one address can't use them up for others.
    const capForm = await mkForm();
    const nextMidnight = new Date((Math.floor(Date.now() / 86_400_000) + 1) * 86_400_000);
    const { formRateLimits } = schema;
    const noIp = (files: File[] = []) => {
      const fd = new FormData();
      fd.set("_hp", "");
      fd.set("_t", String(Date.now() - 10_000));
      fd.set("payload", JSON.stringify({ [title.id]: "cap" }));
      for (const f of files) fd.append(`file:${docs.id}`, f);
      return submitForm(new Request("http://localhost/api/forms/x/submit", { method: "POST", body: fd }), capForm.token, null, { now: new Date() });
    };
    process.env.TRUST_PROXY = "";
    try {
      assert.equal((await noIp()).status, 201, "below the cap an unknown address can still answer");
      await db.insert(formRateLimits).values({ bucket: `day:${capForm.id}`, windowStart: nextMidnight, hits: 500 }).onConflictDoUpdate({ target: [formRateLimits.bucket, formRateLimits.windowStart], set: { hits: 500 } });
      assert.equal((await noIp()).status, 429, "501st answer of the day is refused");
      await db.delete(formRateLimits).where(eq(formRateLimits.bucket, `day:${capForm.id}`));
      await db.insert(formRateLimits).values({ bucket: `dayMiB:${capForm.id}`, windowStart: nextMidnight, hits: 500 }).onConflictDoUpdate({ target: [formRateLimits.bucket, formRateLimits.windowStart], set: { hits: 500 } });
      assert.equal((await noIp([new File([PNG], "a.png", { type: "image/png" })])).status, 429, "uploads over the daily byte cap are refused");
      assert.equal((await noIp()).status, 201, "answers without files still work");
    } finally {
      process.env.TRUST_PROXY = "true";
    }

    // Anonymous uploads stop at the 25 MB default even when the organisation allows more; members keep the organisation's limit.
    const MB = 1024 * 1024;
    await db.insert(schema.platformSettings).values({ workspaceId: ws.id, maxUploadMb: 100 });
    const sized = (token: string, bytes: number, user: typeof owner | null = null) => submitForm(new Request("http://localhost/x", { method: "POST", body: "x", headers: { "content-length": String(bytes) } }), token, user);
    const open = await mkForm();
    const over = await sized(open.token, 26 * MB);
    assert.deepEqual([over.status, ((await over.json()) as { error: string }).error], [413, "Submission exceeds 25 MB."]);
    const inside = await mkForm({ access: "members" });
    assert.notEqual((await sized(inside.token, 26 * MB, member)).status, 413);
    const shown = await loadPublicForm(open.token);
    assert.equal(shown.state === "open" && shown.maxUploadMb, 25);
    await db.delete(schema.platformSettings).where(eq(schema.platformSettings.workspaceId, ws.id));

    // Too many public bodies being read at once: 503, members unaffected, and every request gives its bytes back.
    const hold = formReading();
    assert.equal(hold.take(FORM_READING_BUDGET), true, "earlier requests released everything");
    const full = await post(open.token, { [title.id]: "busy" }, { ip: "198.51.100.3" });
    assert.deepEqual([full.status, ((await full.json()) as { error: string }).error], [503, "Too many answers are being sent right now. Please try again in a minute."]);
    assert.equal((await post(inside.token, { [title.id]: "m" }, { user: member })).status, 201);
    hold.release();
    assert.equal((await post(open.token, { [title.id]: "free" }, { ip: "198.51.100.3" })).status, 201);
    const again = formReading();
    assert.equal(again.take(FORM_READING_BUDGET), true);
    again.release();

    // Done when: after "New link" the old link is a 404 (the action swaps the token; the old token matches nothing).
    const relink = await mkForm();
    await db.update(databaseForms).set({ token: `zznew${stamp}`.padEnd(24, "y") }).where(eq(databaseForms.id, relink.id));
    assert.equal((await post(relink.token, { [title.id]: "x" })).status, 404);
    assert.deepEqual(await loadPublicForm(relink.token), { state: "missing" });
    assert.equal((await post(`zznew${stamp}`.padEnd(24, "y"), { [title.id]: "x" }, { ip: "198.51.100.4" })).status, 201);

    // Done when: a form closes by itself on its end date, and after N answers; draft and closed refuse; Trash closes it.
    const dated = await mkForm({ acceptUntil: new Date(Date.now() + 3_600_000) });
    assert.equal((await post(dated.token, { [title.id]: "in time" }, { ip: "198.51.100.5" })).status, 201);
    const late = await post(dated.token, { [title.id]: "too late" }, { ip: "198.51.100.5", now: new Date(Date.now() + 2 * 3_600_000) });
    assert.equal(late.status, 403);
    assert.equal(((await late.json()) as { error: string }).error, FORM_CLOSED);
    await db.update(databaseForms).set({ acceptUntil: new Date(Date.now() - 1000) }).where(eq(databaseForms.id, dated.id));
    assert.deepEqual(await loadPublicForm(dated.token), { state: "closed", message: FORM_CLOSED });
    const capped = await mkForm({ maxSubmissions: 2 });
    for (const s of [201, 201, 403]) assert.equal((await post(capped.token, { [title.id]: "c" }, { ip: "198.51.100.6" })).status, s);
    for (const status of ["draft", "closed"] as const) {
      const f = await mkForm({ status });
      assert.equal((await post(f.token, { [title.id]: "x" }, { ip: "198.51.100.7" })).status, 403);
    }
    const trashed = await mkForm();
    await db.update(pages).set({ deletedAt: new Date() }).where(eq(pages.id, table.id));
    assert.equal((await post(trashed.token, { [title.id]: "x" }, { ip: "198.51.100.8" })).status, 403);
    assert.deepEqual(await loadPublicForm(trashed.token), { state: "closed", message: FORM_CLOSED });
    await db.update(pages).set({ deletedAt: null }).where(eq(pages.id, table.id));
    await db.update(databaseForms).set({ deletedAt: new Date() }).where(eq(databaseForms.id, trashed.id));
    assert.equal((await post(trashed.token, { [title.id]: "x" }, { ip: "198.51.100.8" })).status, 404, "deleted form: link stops working");

    // Members forms: signed in with view access; the row is created by that person; person questions allowed.
    const mf = await mkForm({ access: "members" });
    assert.equal((await post(mf.token, { [title.id]: "M" })).status, 401);
    assert.equal((await post(mf.token, { [title.id]: "M" }, { user: outsider })).status, 403);
    const mine = await post(mf.token, { [title.id]: "From member", [who.id]: [owner.id] }, { user: member, age: 100 });
    assert.equal(mine.status, 201);
    const made = (await rowsOf()).find((r) => r.title === "From member")!;
    assert.equal(made.createdBy, member.id);
    assert.deepEqual((made.props as Record<string, unknown>)[who.id], [owner.id]);
    assert.equal((await db.select().from(formSubmissions).where(eq(formSubmissions.rowId, made.id)))[0].submittedBy, member.id);
  } finally {
    const tables = await db.select({ id: pages.id }).from(pages).where(eq(pages.workspaceId, ws.id));
    await db.delete(files).where(eq(files.workspaceId, ws.id));
    await purgeAuditLog(db, [ws.id]);
    await db.delete(notifications).where(eq(notifications.workspaceId, ws.id));
    await db.delete(pages).where(inArray(pages.id, tables.map((t) => t.id))).catch(() => {});
    await db.delete(pages).where(eq(pages.workspaceId, ws.id));
    await db.delete(users).where(eq(users.workspaceId, ws.id));
    await db.delete(workspaces).where(eq(workspaces.id, ws.id));
  }
});
