/*
 * The sidebar sent level by level, held against the whole tree worked out at once: once every branch has been opened the
 * two must list the same pages, under the same parents, with the same right to edit, and the same "Shared with me". For
 * owners, admins, members, guests and a client, on random trees with restricted pages, rows, synced and inline pages,
 * dashboards, open, closed, private and archived teamspaces, shares to people, teamspaces, groups and the whole
 * organisation (ended ones too), meetings with attendees and contexts, and Trash (whole branches, and a live page left
 * under a trashed one). OLD_PAGES=<path> also holds both against an earlier copy of pages.ts.
 * With PBS_RLS=1 the reading runs as pbs_app, limited to the organisation, as a request does.
 * Run alone: pnpm exec tsx --env-file=.env --test src/server/sidebar-tree.db.test.ts
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { and, eq, isNull } from "drizzle-orm";
import { randomTree } from "./test-support/random-tree";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;
const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const stub = (id: string, exports: object) => {
  const f = id.startsWith(".") ? `${process.cwd()}/src/server/${id.slice(2)}.ts` : req.resolve(id);
  req.cache[f] = { id: f, filename: f, loaded: true, exports } as never;
};
stub("server-only", {});
stub("./session", {});
const load = <T,>(p: string) => req(`${process.cwd()}/${p}`) as T;

test("the sidebar sent in steps lists what the whole tree lists", { skip, timeout: 600_000 }, async () => {
  const { db, schema } = load<typeof import("./db")>("src/server/db/index.ts");
  const P = load<typeof import("./pages")>("src/server/pages.ts");
  const Old = process.env.OLD_PAGES ? load<typeof import("./pages")>(process.env.OLD_PAGES) : null;
  const { withWorkspace } = load<typeof import("./db/tenant")>("src/server/db/tenant.ts");
  const { pages, workspaces } = schema;
  const { ws, people, made } = await randomTree(db, schema, `zz-levels-${Date.now()}`, Number(process.env.SEED ?? 7));
  const flat = (l: { id: string; parentId: string | null; canEdit: boolean; title: string; position: string; teamspaceId: string | null }[]) =>
    l.map((p) => `${p.id} under ${p.parentId ?? "-"} in ${p.teamspaceId ?? "mine"} ${p.canEdit} ${p.position}`).sort();
  let compared = 0;
  let stepped = 0;
  await withWorkspace(ws.id, async () => {
  const [role] = await db.$client<{ user: string }[]>`select current_user as user`;
  assert.equal(role.user === "pbs_app", process.env.PBS_RLS === "1", "the role in use");
  for (const limit of [1, 12, 1000]) {
    P.SIDEBAR.pages = limit;
    for (const u of people) {
      const who = `${u.name} (${u.role}), steps of ${limit}`;
      const whole = await P.allSidebarPages(u);
      const first = await P.getSidebar(u);
      // As the browser does it: open everything that says it has more, and keep only pages whose parent it holds.
      const have = new Map(first.pages.map((p) => [p.id, p]));
      let more = new Set(first.more);
      const asked = new Set<string>();
      for (let round = 0; [...more].some((id) => !asked.has(id)); round++) {
        assert.ok(round < 60, "opening ends");
        const open = [...more].filter((id) => !asked.has(id)).slice(0, 600);
        const next = await P.sidebarBranches(u, open, null);
        stepped++;
        for (const id of open) asked.add(id);
        for (const p of next.pages) if (!have.has(p.id)) have.set(p.id, p);
        more = new Set([...more, ...next.more]);
      }
      for (const p of have.values()) assert.ok(!p.parentId || have.has(p.parentId), `${who}: ${p.title} hangs under a page that wasn't sent`);
      assert.deepEqual(flat([...have.values()]), flat(whole), who);
      if (Old) {
        const before = await Old.getSidebar(u);
        assert.deepEqual(flat(whole), flat(before.pages), `${who}: now and before`);
        assert.deepEqual(first.shared.map((p) => p.id).sort(), before.shared.map((p) => p.id).sort(), `${who}: shared, now and before`);
        assert.deepEqual(first.teamspaces.map((t) => t.id).sort(), before.teamspaces.map((t) => t.id).sort(), `${who}: teamspaces`);
      }
      // "has more" is never said of a page with nothing to show.
      for (const id of first.more) assert.ok(whole.some((p) => p.parentId === id), `${who}: more on a page with nothing under it`);
      // Every page that isn't there yet but should be is under a page that says so.
      const got = new Set(first.pages.map((p) => p.id));
      for (const p of whole) if (!got.has(p.id)) assert.ok(p.parentId && (first.more.includes(p.parentId) || !got.has(p.parentId)), `${who}: ${p.title} can't be reached`);

      // Shared with me, as it was worked out before: from every page.
      const all = await db.select().from(pages).where(and(eq(pages.workspaceId, ws.id), isNull(pages.deletedAt)));
      const byId = new Map(all.map((p) => [p.id, p]));
      const listable = all.filter((p) => byId.get(p.parentId ?? "")?.kind !== "database" && !made.some((m) => m.id === p.parentId && m.kind === "database") && p.kind !== "meeting" && p.kind !== "synced" && !(p.kind === "database" && (p.props as { inline?: string } | null)?.inline === "true"));
      const levels = await P.pageLevels(u, listable);
      const openIds = new Set(listable.filter((p) => levels.get(p.id)).map((p) => p.id));
      const mine = await P.myTeamspaceIds(u);
      const direct = await P.pageLevels(u, listable, { workspace: false });
      const shared = listable.filter((p) => openIds.has(p.id) && !(p.teamspaceId ? mine.includes(p.teamspaceId) : p.ownerId === u.id) && direct.get(p.id) && !(p.parentId && openIds.has(p.parentId))).map((p) => p.id);
      assert.deepEqual(first.shared.map((p) => p.id).sort(), shared.sort(), `${who}: shared`);

      // The way to any page I can open is fetched with it as the current one.
      for (const p of whole.filter((x) => x.parentId).slice(0, 25)) {
        const way = await P.sidebarBranches(u, [], p.id);
        const known = new Set([...first.pages, ...way.pages].map((x) => x.id));
        for (let c: typeof p | undefined = p; c; c = whole.find((x) => x.id === c!.parentId)) assert.ok(known.has(c.id), `${who}: ${p.title} isn't reached`);
      }
      compared += whole.length;
    }
  }
  });
  assert.ok(compared > 300 && stepped > 10, `compared ${compared}, stepped ${stepped}`);
  console.log(`compared ${compared} page listings over ${stepped} fetched branches`);
});
