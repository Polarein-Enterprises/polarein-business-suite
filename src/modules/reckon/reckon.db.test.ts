/*
 * Who gets what from a Reckon block (skipped without DATABASE_URL):
 * pnpm exec tsx --env-file=.env --test src/modules/reckon/reckon.db.test.ts
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { eq, inArray } from "drizzle-orm";
import { databaseProps, pageDocs, pages, pageShares, statusTransitions, users, workspaces } from "@/server/db/schema";
import type { ReckonReport, SheetInput } from "./contract";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;
const req = createRequire(import.meta.url);
const so = req.resolve("server-only");
req.cache[so] = { id: so, filename: so, loaded: true, exports: {} } as never;

const SECRET = "TOPSECRET-5521";

test("the report reads the table as the person asking sees it", { skip }, async () => {
  const { db } = await import("@/server/db");
  const { reckonAnswer, readSheet } = await import("./server");
  const { copyPageTree } = await import("@/server/duplicate");
  const Y = await import("yjs");
  const [ws, far] = await db.insert(workspaces).values([{ name: "ZZ reckon" }, { name: "ZZ reckon other" }]).returning();
  try {
    const tag = Date.now();
    const person = async (name: string, role: "admin" | "member" | "guest", workspaceId = ws.id) => (await db.insert(users).values({ workspaceId, email: `${name}-${tag}@example.com`, name: `ZZ ${name}`, role }).returning())[0];
    const [admin, member, viewer, stranger, guest, outsider] = [await person("admin", "admin"), await person("member", "member"), await person("viewer", "member"), await person("stranger", "member"), await person("guest", "guest"), await person("outsider", "admin", far.id)];
    const [host] = await db.insert(pages).values({ workspaceId: ws.id, ownerId: admin.id, createdBy: admin.id, position: "a0", title: "ZZ host" }).returning();
    const [table] = await db.insert(pages).values({ workspaceId: ws.id, ownerId: admin.id, createdBy: admin.id, parentId: host.id, position: "a0", title: "ZZ sheet", kind: "database" }).returning();
    const col = async (name: string, type: string, position: string, more: object = {}) => (await db.insert(databaseProps).values({ databasePageId: table.id, name, type: type as never, options: [], config: {}, position, ...more }).returning())[0];
    const options = [{ id: "open", name: "Open", color: "gray", group: "todo" }, { id: "done", name: "Done", color: "green", group: "complete" }];
    await col("Name", "title", "a0");
    const status = await col("Status", "status", "a1", { options });
    const staff = await col("Staff status", "status", "a2", { options, hiddenFrom: ["member"] });
    const pay = await col(SECRET, "text", "a3", { hiddenFrom: ["member"] });
    const who = await col("Owner", "person", "a4");
    const [one, gone] = await db.insert(pages).values(["ZZ one", "ZZ trashed"].map((title, i) => ({ workspaceId: ws.id, ownerId: admin.id, createdBy: admin.id, parentId: table.id, position: `a${i}`, title, props: { [status.id]: "open", [staff.id]: "open", [pay.id]: SECRET, [who.id]: [member.id] }, deletedAt: i ? new Date() : null }))).returning();
    // As the trigger of 7.2-status-transitions.sql writes them (not every test database has it).
    await db.insert(statusTransitions).values([status.id, staff.id].map((propId) => ({ pageId: one.id, propId, fromOption: "open", toOption: "done", by: admin.id })));
    await db.insert(pageShares).values([{ pageId: host.id, userId: member.id, level: "full", createdBy: admin.id }, { pageId: host.id, userId: viewer.id, level: "view", createdBy: admin.id }, { pageId: host.id, userId: guest.id, level: "view", createdBy: admin.id }]);

    const seen: SheetInput[] = [];
    const engine = { buildReport: (s: SheetInput) => (seen.push(s), { summary: "ZZ" } as ReckonReport) };
    const ask = (u: typeof admin, id = table.id, o = {}) => reckonAnswer(u as never, id, o, engine).then((a) => a.state);

    assert.equal(await ask(admin), "ready");
    const full = seen.pop()!;
    assert.deepEqual(full.rows.map((r) => r.id), [one.id], "a row in Trash isn't counted");
    assert.deepEqual(full.changes?.map((c) => [c.columnId, c.from, c.to]).sort(), [[status.id, "open", "done"], [staff.id, "open", "done"]].sort());
    assert.equal(full.viewer.role, "lead");

    // A hidden column reaches neither the columns, the values, the history nor a correction that names it.
    assert.equal(await ask(member, table.id, { columns: { status: staff.id, title: null } }), "ready");
    const cut = seen.pop()!;
    assert.ok(!JSON.stringify(cut).includes(SECRET) && !JSON.stringify(cut).includes(staff.id) && !JSON.stringify(cut).includes(pay.id));
    assert.deepEqual(cut.overrides?.columns, { title: null });
    assert.deepEqual(cut.people, [{ id: member.id, name: "ZZ member" }]);
    assert.equal(cut.viewer.role, "lead", "Full access manages the table");
    assert.equal(await ask(viewer), "ready");
    assert.equal(seen.pop()!.viewer.role, "member");

    assert.equal(await ask(viewer), "ready");
    assert.equal(seen.length, 0, "asked again with nothing changed: the kept report");
    await db.update(pages).set({ title: "ZZ one, renamed" }).where(eq(pages.id, one.id));
    assert.equal(await ask(viewer), "ready");
    assert.equal(seen.pop()?.rows[0].values[full.columns[0].id], "ZZ one, renamed", "any change works it out anew");

    // Guests: nothing, even on a page shared with them. Others can't tell "not shared" from "no such table".
    assert.equal(await ask(guest), "hidden");
    for (const u of [stranger, outsider]) assert.equal(await ask(u), "unavailable");
    for (const id of [host.id, one.id, gone.id, crypto.randomUUID(), "not-an-id"]) assert.equal(await ask(admin, id), "unavailable");
    assert.equal(seen.length, 0, "nothing was read for them");
    assert.deepEqual(await reckonAnswer(admin as never, table.id, {}, null), { state: "hidden" }, "without Reckon's folder the module is off");

    // A copied page: its block points at the copied table, and the corrections at the copied columns.
    const doc = new Y.Doc();
    const el = new Y.XmlElement("reckon");
    doc.getXmlFragment("document-store").insert(0, [el]);
    el.setAttribute("databaseId", table.id);
    el.setAttribute("overrides", JSON.stringify({ columns: { status: staff.id } }));
    await db.insert(pageDocs).values({ pageId: host.id, state: Y.encodeStateAsUpdate(doc) });
    const copy = await db.transaction((tx) => copyPageTree(tx, admin.id, host));
    const [body] = await db.select().from(pageDocs).where(eq(pageDocs.pageId, copy));
    const out = new Y.Doc();
    Y.applyUpdate(out, body.state!);
    const at = (out.getXmlFragment("document-store").get(0) as InstanceType<typeof Y.XmlElement>).getAttributes() as Record<string, string>;
    const [table2] = await db.select().from(pages).where(eq(pages.parentId, copy));
    assert.equal(at.databaseId, table2.id);
    const cols2 = await db.select().from(databaseProps).where(eq(databaseProps.databasePageId, table2.id));
    assert.equal(JSON.parse(at.overrides).columns.status, cols2.find((c) => c.name === "Staff status")!.id);

    await db.update(pages).set({ deletedAt: new Date() }).where(eq(pages.id, table.id));
    assert.equal(await readSheet(admin as never, table.id, {}), "unavailable", "a table in Trash");
  } finally {
    const mine = inArray(pages.workspaceId, [ws.id, far.id]);
    const ids = (await db.select({ id: pages.id }).from(pages).where(mine)).map((r) => r.id);
    if (ids.length) {
      await db.delete(pageShares).where(inArray(pageShares.pageId, ids));
      await db.delete(databaseProps).where(inArray(databaseProps.databasePageId, ids));
      await db.update(pages).set({ parentId: null }).where(mine);
      await db.delete(pages).where(mine);
    }
    await db.delete(users).where(inArray(users.workspaceId, [ws.id, far.id]));
    await db.delete(workspaces).where(inArray(workspaces.id, [ws.id, far.id]));
  }
});
