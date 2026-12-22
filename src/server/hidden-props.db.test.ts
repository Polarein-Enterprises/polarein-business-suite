/*
 * 7.6 AC-25 (phase 10): a column hidden from guests or members is absent at every reader, for them and not for an admin.
 * pnpm exec tsx --env-file=.env --test src/server/hidden-props.db.test.ts (skipped without DATABASE_URL).
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createRequire } from "node:module";
import { eq, inArray } from "drizzle-orm";
import { databaseProps, pageShares, pages, rowLinks, shareLinks, users, workspaces } from "./db/schema";
import { hiddenClosure } from "./hidden-props";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;
const req = createRequire(import.meta.url);
const so = req.resolve("server-only");
req.cache[so] = { id: so, filename: so, loaded: true, exports: {} } as never;

const SECRET = "TOPSECRET-4417";

test("closure: a formula or rollup that reads a hidden column is hidden too, across tables and through other formulas", () => {
  const c = (id: string, databaseId: string, type: string, config: Record<string, unknown> | null, hidden = false) => ({ id, databaseId, type, config, hidden });
  const out = hiddenClosure([
    c("secret", "T", "number", null, true),
    c("f1", "T", "formula", { formula: { deps: ["secret"], ast: null } }),
    c("f2", "T", "formula", { formula: { deps: ["f1"], ast: null } }),
    c("f3", "T", "formula", { formula: { deps: [], ast: { k: "prop", rel: "rel", id: "secret" } } }),
    c("rel", "U", "relation", null),
    c("r1", "U", "rollup", { rollup: { relationPropId: "rel", targetPropId: "secret" } }),
    c("r2", "U", "rollup", { rollup: { relationPropId: "rel", targetPropId: "plain" } }),
    c("plain", "T", "text", null),
    c("f4", "U", "formula", { formula: { deps: ["r1"], ast: null } }),
  ]);
  assert.deepEqual([...out].sort(), ["f1", "f2", "f3", "f4", "r1", "secret"]);
});

test("against the database: every reader drops the hidden column for a member and a guest, never for an admin", { skip }, async () => {
  const { db } = await import("./db");
  const { hiddenPropIds, hiddenForAudience } = await import("./hidden-props");
  const { getDatabase, getRowContext } = await import("./databases");
  const { runView } = await import("./views");
  const { readViewSpec, defaultSpec } = await import("../lib/views/spec");
  const { propForCell, propForSchema } = await import("./prop-access");
  const { loadPublicPage } = await import("./public-share");
  const { onlyViewable } = await import("./relations");
  const [ws] = await db.insert(workspaces).values({ name: "ZZ hidden" }).returning();
  try {
    const tag = Date.now();
    const person = (name: string, role: "owner" | "admin" | "member" | "guest") => db.insert(users).values({ workspaceId: ws.id, email: `${name}-${tag}@example.com`, name, role }).returning().then((r) => r[0]);
    const [admin, member, guest] = [await person("admin", "admin"), await person("member", "member"), await person("guest", "guest")];
    const base = { workspaceId: ws.id, ownerId: admin.id, createdBy: admin.id, position: "a0" };
    const [table] = await db.insert(pages).values({ ...base, title: "ZZ T", kind: "database" }).returning();
    const [other] = await db.insert(pages).values({ ...base, title: "ZZ U", kind: "database" }).returning();
    const p = (t: string, name: string, type: string, config: Record<string, unknown>, position: string, hiddenFrom: ("guest" | "member")[] = []) =>
      db.insert(databaseProps).values({ databasePageId: t, name, type: type as never, options: [], config, position, hiddenFrom }).returning().then((r) => r[0]);
    const title = await p(table.id, "Name", "title", {}, "a0");
    const visible = await p(table.id, "Visible", "text", {}, "a1");
    const secret = await p(table.id, "Secret", "text", {}, "a2", ["guest", "member"]);
    const memberOnly = await p(table.id, "Staff", "text", {}, "a3", ["member"]);
    const calc = await p(table.id, "Calc", "formula", { formula: { text: "", deps: [secret.id], ast: { k: "num", v: 1 } } }, "a4");
    const rel = await p(other.id, "Link", "relation", { relation: { databaseId: table.id } }, "b1");
    const roll = await p(other.id, "Roll", "rollup", { rollup: { relationPropId: rel.id, targetPropId: secret.id, fn: "show_original" } }, "b2");
    const [row] = await db.insert(pages).values({ ...base, parentId: table.id, title: "r1", props: { [visible.id]: "ok", [secret.id]: SECRET, [memberOnly.id]: "STAFFONLY" }, computed: { [calc.id]: `${SECRET}!` } }).returning();
    const [orow] = await db.insert(pages).values({ ...base, parentId: other.id, title: "o1", computed: { [roll.id]: SECRET } }).returning();
    await db.insert(rowLinks).values({ propId: rel.id, fromRowId: orow.id, toRowId: row.id, position: "a0", createdBy: admin.id });
    await db.insert(pageShares).values([
      { pageId: table.id, userId: member.id, level: "edit", createdBy: admin.id },
      { pageId: table.id, userId: guest.id, level: "view", createdBy: admin.id },
      { pageId: other.id, userId: member.id, level: "edit", createdBy: admin.id },
      { pageId: other.id, userId: guest.id, level: "view", createdBy: admin.id },
    ]);
    const asUser = (u: typeof admin) => u as never;

    // 1. The set: admins none; guests lose Secret, Calc and the rollup; members also lose Staff.
    assert.equal((await hiddenPropIds(asUser(admin))).size, 0);
    const g = await hiddenPropIds(asUser(guest));
    assert.deepEqual([...g].sort(), [secret.id, calc.id, roll.id].sort());
    const m = await hiddenPropIds(asUser(member), table.id);
    assert.deepEqual([...m].sort(), [secret.id, memberOnly.id, calc.id].sort());
    assert.equal((await hiddenForAudience(null, ws.id)).size, 0);

    // 2. The table page and a row page.
    for (const u of [member, guest]) {
      const d = await getDatabase(asUser(u), table as never);
      assert.ok(!JSON.stringify(d).includes(SECRET), `${u.role}: table data`);
      assert.ok(!d.props.some((x) => x.id === secret.id || x.id === calc.id));
      assert.ok(d.props.some((x) => x.id === visible.id));
      const ctx = await getRowContext(asUser(u), row as never);
      assert.ok(!JSON.stringify(ctx).includes(SECRET), `${u.role}: row page`);
    }
    assert.ok(!JSON.stringify(await getDatabase(asUser(member), table as never)).includes("STAFFONLY"));
    const adminData = await getDatabase(asUser(admin), table as never);
    assert.ok(JSON.stringify(adminData).includes(SECRET) && JSON.stringify(adminData).includes("STAFFONLY"));
    const guestStaff = await getDatabase(asUser(guest), table as never);
    assert.ok(JSON.stringify(guestStaff).includes("STAFFONLY"), "Staff is hidden from members only");
    // The rollup in the other table is hidden with the column it reads.
    assert.ok(!(await getDatabase(asUser(guest), other as never)).props.some((x) => x.id === roll.id));
    assert.ok(!JSON.stringify(await getDatabase(asUser(guest), other as never)).includes(SECRET));
    assert.ok(JSON.stringify(await getDatabase(asUser(admin), other as never)).includes(SECRET));

    // 3. A view whose filter, sort and group name the hidden column: the part is dropped, the rows stay, no value leaks.
    const props = (await db.select().from(databaseProps).where(eq(databaseProps.databasePageId, table.id))) as never[];
    const spec = readViewSpec({ ...defaultSpec(), filter: { op: "and", children: [{ propId: secret.id, op: "contains", value: "TOP" }] }, sorts: [{ propId: secret.id, dir: "asc" }], group: { propId: secret.id } }, props);
    assert.ok(spec.sorts.length, "the unfiltered spec keeps the sort");
    const asAdmin = await runView(asUser(admin), table.id, spec, {});
    const asMember = await runView(asUser(member), table.id, spec, {});
    assert.equal(asMember.groups.flatMap((x) => x.rows).length, 1, "the filter on a hidden column is dropped, not applied");
    assert.ok(!JSON.stringify(asMember).includes(SECRET));
    assert.ok(asAdmin.groups.length >= 1 && JSON.stringify(asAdmin).includes(SECRET));
    // A toolbar search can't find a hidden value either.
    const found = await runView(asUser(member), table.id, readViewSpec(defaultSpec(), props), { search: "TOPSECRET" });
    assert.equal(found.groups.flatMap((x) => x.rows).length, 0, "search doesn't match hidden values");

    // 4. Writes: a hidden column can't be written or changed by the person it is hidden from; an admin can.
    await assert.rejects(propForCell(asUser(member), row.id, secret.id), /no longer exists/);
    await assert.rejects(propForSchema(asUser(member), secret.id), /no longer exists/);
    assert.equal((await propForCell(asUser(member), row.id, visible.id)).prop.id, visible.id);
    assert.equal((await propForCell(asUser(admin), row.id, secret.id)).prop.id, secret.id);

    // 5. A write's reply keeps hidden computed values on the server.
    const echoed = await onlyViewable(asUser(member), [{ id: row.id, computed: { [calc.id]: "x", keep: "y" } }]);
    assert.deepEqual(echoed[0].computed, { keep: "y" });
    assert.deepEqual((await onlyViewable(asUser(admin), [{ id: row.id, computed: { [calc.id]: "x" } }]))[0].computed, { [calc.id]: "x" });

    // 6. A public link is read signed out: guest rules.
    const token = `zzhidden${tag}abcdefghij`;
    await db.insert(shareLinks).values({ token, pageId: table.id, level: "view", createdBy: admin.id });
    const pub = await loadPublicPage(token);
    assert.ok(pub?.table);
    assert.ok(!JSON.stringify(pub).includes(SECRET) && !pub!.table!.columns.includes("Secret") && !pub!.table!.columns.includes("Calc"));
    assert.ok(pub!.table!.columns.includes("Visible"));
  } finally {
    const ids = (await db.select({ id: pages.id }).from(pages).where(eq(pages.workspaceId, ws.id))).map((r) => r.id);
    if (ids.length) {
      await db.delete(rowLinks).where(inArray(rowLinks.fromRowId, ids));
      await db.delete(shareLinks).where(inArray(shareLinks.pageId, ids));
      await db.delete(pageShares).where(inArray(pageShares.pageId, ids));
      await db.delete(databaseProps).where(inArray(databaseProps.databasePageId, ids));
      await db.update(pages).set({ parentId: null }).where(eq(pages.workspaceId, ws.id));
    }
    await db.delete(pages).where(eq(pages.workspaceId, ws.id));
    await db.delete(users).where(eq(users.workspaceId, ws.id));
    await db.delete(workspaces).where(eq(workspaces.id, ws.id));
  }
});
