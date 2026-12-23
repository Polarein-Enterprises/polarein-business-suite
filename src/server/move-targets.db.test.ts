/*
 * "Move to…" searched on the server (findMoveTargets) held against the whole list the picker gets for a small
 * workspace (moveTargets): the same pages for owner, admin, member, guest and client, with the same titles above them,
 * on the random organisation of test-support/random-tree. OLD_DATA=<path> also holds the list against an earlier copy of
 * page-data.ts. With PBS_RLS=1 the reading runs limited to the organisation.
 * Run alone: pnpm exec tsx --env-file=.env --test src/server/move-targets.db.test.ts
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, test } from "node:test";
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

test("searching the move targets finds what the whole list holds", { skip, timeout: 600_000 }, async () => {
  const { db, schema } = load<typeof import("./db")>("src/server/db/index.ts");
  const P = load<typeof import("./pages")>("src/server/pages.ts");
  const { pages, workspaces } = schema;
  const { ws, people, made } = await randomTree(db, schema, `zz-levels-${Date.now()}`, Number(process.env.SEED ?? 7));
  const flat = (l: { id: string; parentId: string | null; title: string; teamspaceId: string | null }[]) => l.map((p) => `${p.id} under ${p.parentId ?? "-"} in ${p.teamspaceId ?? "mine"} ${p.title}`).sort();
  const D = load<typeof import("./page-data")>("src/server/page-data.ts");
  const Old = process.env.OLD_DATA ? load<typeof import("./page-data")>(process.env.OLD_DATA) : null;
  const { withWorkspace } = load<typeof import("./db/tenant")>("src/server/db/tenant.ts");
  D.MOVE_TARGETS.found = 1000;
  let compared = 0;
  await withWorkspace(ws.id, async () => {
  const [role] = await db.$client<{ user: string }[]>`select current_user as user`;
  assert.equal(role.user === "pbs_app", process.env.PBS_RLS === "1", "the role in use");
  for (const u of people) {
    const who = `${u.name} (${u.role})`;
    const { pages: list } = await D.moveTargets(u);
    if (Old) assert.deepEqual(flat(list), flat((await Old.moveTargets(u)).pages), `${who}: now and before`);
    const byId = new Map(list.map((p) => [p.id, p]));
    // What the picker shows: pages reached from a home, one title under the other.
    const shown = new Map<string, string>();
    const walk = (parentId: string | null, above: string) => {
      for (const p of list.filter((x) => x.parentId === parentId)) {
        shown.set(p.id, above);
        walk(p.id, `${above}/${p.title}`);
      }
    };
    walk(null, "");
    const got = await D.findMoveTargets(u, "");
    assert.deepEqual(got.map((p) => `${p.id} ${p.path.map((x) => `/${x}`).join("")}`).sort(), [...shown].map(([id, above]) => `${id} ${above}`).sort(), who);
    for (const p of got.slice(0, 3)) {
      const one = await D.findMoveTargets(u, p.title);
      assert.ok(one.some((x) => x.id === p.id), `${who}: ${p.title} by title`);
      assert.ok(one.every((x) => byId.has(x.id)), `${who}: only pages of the list`);
    }
    const parent = got.find((p) => got.some((c) => byId.get(c.id)?.parentId === p.id));
    if (parent) {
      const without = await D.findMoveTargets(u, "", parent.id);
      for (const x of without) for (let c: string | null | undefined = x.id; c; c = byId.get(c)?.parentId) assert.notEqual(c, parent.id, `${who}: a page offered inside itself`);
    }
    compared += got.length;
  }
  // Past the mark the picker is told to search, and gets the recent ones only.
  D.MOVE_TARGETS.all = 3;
  D.MOVE_TARGETS.found = 5;
  const long = await D.moveTargets(people[0]!);
  assert.equal(long.pages.length, 0);
  assert.ok(long.recent && long.recent.length > 0 && long.recent.length <= 5);
  });
  assert.ok(compared > 50, `compared ${compared}`);
});
