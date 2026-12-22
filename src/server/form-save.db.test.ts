/*
 * Forms: every builder setting saves and reloads (pnpm exec tsx --env-file=.env --test src/server/form-save.db.test.ts).
 * Own workspace "ZZ form save", deleted at the end. No mail.
 */
import { purgeAuditLog } from "./test-support/purge-audit";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createRequire } from "node:module";
import { and, eq } from "drizzle-orm";
import { auditLog, databaseForms, databaseProps, notifications, pages, rowTemplates, users, workspaces } from "./db/schema";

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
stub("next/cache", { revalidatePath: () => {}, refresh: () => {} });
stub("./session", { getCurrentUser: async () => me, getSignedInUser: async () => me });

test("form builder: every setting saves and reloads", { skip }, async () => {
  const { db } = load<typeof import("./db/index")>("db/index");
  const F = load<typeof import("./form-actions")>("form-actions");
  const [ws] = await db.insert(workspaces).values({ name: "ZZ form save" }).returning();
  try {
    const tag = Date.now();
    const mk = (name: string) => db.insert(users).values({ workspaceId: ws.id, email: `zz-${name}-${tag}@example.com`, name, role: name === "owner" ? "owner" : "member" }).returning().then((r) => r[0]);
    const [owner, a, b] = [await mk("owner"), await mk("ana"), await mk("bo")];
    const [table] = await db.insert(pages).values({ workspaceId: ws.id, ownerId: owner.id, createdBy: owner.id, position: "a0", title: "ZZ table", kind: "database" }).returning();
    const [p1] = await db.insert(databaseProps).values({ databasePageId: table.id, name: "Name", type: "title", position: "a0" }).returning();
    const [p2] = await db.insert(databaseProps).values({ databasePageId: table.id, name: "Note", type: "text", position: "a1" }).returning();
    const [tpl] = await db.insert(rowTemplates).values({ databasePageId: table.id, name: "ZZ tpl", defaults: {}, position: "a0", createdBy: owner.id }).returning();
    me = owner;

    const made = await F.createDatabaseForm(table.id);
    assert.ok(made.ok, JSON.stringify(made));
    const id = made.data.id;
    const until = new Date(Date.now() + 7 * 864e5).toISOString();
    // Exactly what the builder sends (FormBuilderDialog.saveForm).
    const r = await F.updateDatabaseForm(id, {
      title: "Hello", description: "Intro", thankYou: "Thanks!", name: "My form", status: "open", access: "members", submitLabel: "Send",
      redirectUrl: "https://example.com/done", acceptUntil: until, maxSubmissions: 5, rowTemplateId: tpl.id, notifyUserIds: [a.id, b.id], notifyOwners: false,
      fields: [{ propId: p2.id, required: true }, { propId: p1.id, required: false, hidden: false }],
    });
    assert.ok(r.ok, JSON.stringify(r));
    const list = await F.listDatabaseForms(table.id);
    assert.ok(list.ok);
    const f = list.data.forms[0];
    assert.deepEqual(
      { name: f.name, title: f.title, description: f.description, thankYou: f.thankYou, status: f.status, access: f.access, submitLabel: f.submitLabel, redirectUrl: f.redirectUrl, acceptUntil: f.acceptUntil, maxSubmissions: f.maxSubmissions, rowTemplateId: f.rowTemplateId, notifyUserIds: f.notifyUserIds, notifyOwners: f.notifyOwners },
      { name: "My form", title: "Hello", description: "Intro", thankYou: "Thanks!", status: "open", access: "members", submitLabel: "Send", redirectUrl: "https://example.com/done", acceptUntil: until, maxSubmissions: 5, rowTemplateId: tpl.id, notifyUserIds: [a.id, b.id], notifyOwners: false },
    );
    assert.deepEqual(f.fields.map((x) => [x.propId, !!x.required]), [[p2.id, true], [p1.id, false]]);
    // Clearing optional settings saves too.
    const c = await F.updateDatabaseForm(id, { title: "Hello", description: null, thankYou: "Thanks!", fields: f.fields, redirectUrl: null, acceptUntil: null, maxSubmissions: null, rowTemplateId: null, notifyUserIds: [], status: "draft", access: "public" });
    assert.ok(c.ok, JSON.stringify(c));
    const g = (await F.listDatabaseForms(table.id)) as { ok: true; data: { forms: { status: string; maxSubmissions: number | null; notifyUserIds: string[] }[] } };
    assert.equal(g.data.forms[0].status, "draft");
    assert.equal(g.data.forms[0].maxSubmissions, null);
    assert.deepEqual(g.data.forms[0].notifyUserIds, []);

    // Scheduled opening for chosen people: every setting saves and reloads.
    const soon = new Date(Date.now() + 3_600_000).toISOString();
    const sch = await F.updateDatabaseForm(id, { title: "Hello", thankYou: "Thanks!", fields: f.fields, status: "draft", access: "chosen", chosenUserIds: [a.id], opensAt: soon, opensRepeat: "weekly" });
    assert.ok(sch.ok, JSON.stringify(sch));
    const h = (await F.listDatabaseForms(table.id)) as { ok: true; data: { forms: { access: string; chosenUserIds: string[]; opensAt: string | null; opensRepeat: string | null; token: string }[] } };
    assert.deepEqual([h.data.forms[0].access, h.data.forms[0].chosenUserIds, h.data.forms[0].opensAt, h.data.forms[0].opensRepeat], ["chosen", [a.id], soon, "weekly"]);
    const past = await F.updateDatabaseForm(id, { title: "Hello", thankYou: "Thanks!", fields: f.fields, opensAt: new Date(Date.now() - 60_000).toISOString() });
    assert.equal(past.ok, false, "an opening time in the past is refused");
    const stranger = await F.updateDatabaseForm(id, { title: "Hello", thankYou: "Thanks!", fields: f.fields, chosenUserIds: ["4f7c1d0e-8a2b-4c3d-9e5f-6a7b8c9d0e1f"] });
    assert.equal(stranger.ok, false, "chosen people come from this workspace");

    // The scheduler: nothing before the time; at the time it opens once and tells the chosen person once.
    const { openDueForms } = load<typeof import("../../server/forms-opening")>("../../server/forms-opening");
    const sql = (globalThis as unknown as { sql: Parameters<typeof openDueForms>[0] }).sql;
    const token = h.data.forms[0].token;
    const later = new Date(Date.now() + 2 * 3_600_000);
    const opened = () => db.select().from(databaseForms).where(eq(databaseForms.id, id)).then((r) => r[0]);
    assert.equal((await opened()).status, "draft");
    await openDueForms(sql, new Date(Date.now() + 1000), [id]);
    assert.equal((await opened()).status, "draft", "not yet");
    await openDueForms(sql, later, [id]);
    const o = await opened();
    assert.equal(o.status, "open");
    assert.ok(o.opensAt && o.opensAt > later, "weekly repeat moves to the next week");
    assert.equal(o.opensAt!.getTime() - new Date(soon).getTime(), 7 * 864e5, "same India wall time a week on");
    const told = () => db.select().from(notifications).where(and(eq(notifications.workspaceId, ws.id), eq(notifications.kind, "reminder")));
    assert.deepEqual((await told()).map((n) => n.userId), [a.id]);
    assert.equal((await told())[0].kind, "reminder");
    assert.equal(((await told())[0].detail as { href: string }).href, `/f/${token}`);
    await openDueForms(sql, later, [id]);
    assert.equal((await told()).length, 1, "a second tick does nothing");

    // A chosen-people form refuses everyone else, server-side.
    const { submitForm } = load<typeof import("./form-submit")>("form-submit");
    const post = (user: typeof owner | null) => {
      const fd = new FormData();
      fd.set("_hp", "");
      fd.set("_t", String(Date.now() - 10_000));
      fd.set("payload", JSON.stringify({ [p1.id]: "Hi", [p2.id]: "x" }));
      return submitForm(new Request("http://localhost/x", { method: "POST", body: fd }), token, user);
    };
    assert.equal((await post(null)).status, 401);
    assert.equal((await post(b)).status, 403, "signed in but not chosen");
    assert.equal((await post(owner)).status, 403, "even the owner is not chosen");
    assert.equal((await post(a)).status, 201, "the chosen person can answer");
    // Not repeating: opens once, then the time is cleared.
    await F.updateDatabaseForm(id, { title: "Hello", thankYou: "Thanks!", fields: f.fields, status: "draft", opensAt: new Date(Date.now() + 5000).toISOString(), opensRepeat: null });
    await openDueForms(sql, new Date(Date.now() + 60_000), [id]);
    const once = await opened();
    assert.deepEqual([once.status, once.opensAt, once.opensRepeat], ["open", null, null]);
    assert.equal((await told()).length, 2, "a new opening time tells again, once");
  } finally {
    await purgeAuditLog(db, [ws.id]);
    await db.delete(notifications).where(eq(notifications.workspaceId, ws.id));
    await db.delete(pages).where(eq(pages.workspaceId, ws.id)).catch(() => {});
    await db.delete(users).where(eq(users.workspaceId, ws.id));
    await db.delete(workspaces).where(eq(workspaces.id, ws.id));
  }
});
