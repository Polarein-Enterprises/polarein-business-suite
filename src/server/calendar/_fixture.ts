/*
 * Shared setup for the 7.4 table-source DB tests: one ZZ workspace with a lead (owner of the table), an editor, a viewer, a non-member
 * and a table "ZZ Tasks" with a Due date (date only), Start (date and time) and a text Kind column. server-only is stubbed.
 */
import { createRequire } from "node:module";
import { eq, inArray } from "drizzle-orm";

const req = createRequire(import.meta.url);
const so = req.resolve("server-only");
req.cache[so] = { id: so, filename: so, loaded: true, exports: {} } as never;

export async function fixture() {
  const { db, schema } = await import("../db");
  const { pages, users, workspaces, databaseProps, pageShares } = schema;
  const tag = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const [ws] = await db.insert(workspaces).values({ name: `ZZ cal ${tag}` }).returning();
  const person = async (name: string, role: "member" | "admin" | "guest" = "member") => (await db.insert(users).values({ workspaceId: ws.id, email: `${name}-${tag}@example.com`, name, role }).returning())[0];
  const lead = await person("lead");
  const editor = await person("editor");
  const viewer = await person("viewer");
  const outsider = await person("outsider");
  const guest = await person("guest", "guest");
  const base = { workspaceId: ws.id, ownerId: lead.id, createdBy: lead.id, position: "a0" };
  const [table] = await db.insert(pages).values({ ...base, title: "ZZ Tasks", kind: "database" }).returning();
  const prop = async (name: string, type: string, config: object, position: string) => (await db.insert(databaseProps).values({ databasePageId: table.id, name, type, options: [], config, position } as never).returning())[0];
  const due = await prop("Due", "date", { date: { format: "full", time: "none", range: false } }, "a1");
  const start = await prop("Start", "date", { date: { format: "full", time: "24h", range: false } }, "a2");
  const kind = await prop("Kind", "text", {}, "a3");
  const calc = await prop("Calc", "formula", { formula: { text: "1" } }, "a4");
  await db.insert(pageShares).values([
    { pageId: table.id, userId: editor.id, level: "edit", createdBy: lead.id },
    { pageId: table.id, userId: viewer.id, level: "view", createdBy: lead.id },
  ]);
  let n = 0;
  const row = async (title: string, props: Record<string, unknown>) => (await db.insert(pages).values({ ...base, parentId: table.id, title, props, rowNumber: ++n, position: `b${n}` }).returning())[0];
  async function cleanup() {
    const ids = (await db.select({ id: pages.id }).from(pages).where(eq(pages.workspaceId, ws.id))).map((r) => r.id);
    if (ids.length) {
      await db.delete(schema.notifications).where(eq(schema.notifications.workspaceId, ws.id));
      await db.delete(schema.calendarSources).where(eq(schema.calendarSources.workspaceId, ws.id));
      await db.delete(schema.calendarPrefs).where(eq(schema.calendarPrefs.workspaceId, ws.id));
      await db.delete(pageShares).where(inArray(pageShares.pageId, ids));
      await db.delete(databaseProps).where(inArray(databaseProps.databasePageId, ids));
      await db.update(pages).set({ parentId: null }).where(eq(pages.workspaceId, ws.id));
      await db.delete(pages).where(eq(pages.workspaceId, ws.id));
    }
    await db.delete(users).where(eq(users.workspaceId, ws.id));
    await db.delete(workspaces).where(eq(workspaces.id, ws.id));
  }
  return { db, schema, ws, lead, editor, viewer, outsider, guest, table, due, start, kind, calc, row, cleanup, base };
}
