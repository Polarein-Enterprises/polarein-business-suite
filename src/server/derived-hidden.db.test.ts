/*
 * 7.6 AC-25, R36-B to D: numbers and names worked out from a table's columns (teamspace progress, a sub-table's "1 of 2
 * done", the meeting destinations) say nothing about a column hidden from the reader.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { eq } from "drizzle-orm";
import * as S from "./db/schema";
import { as, load, makeWorld } from "./search/test-world";

after(() => (globalThis as unknown as { sql?: { end(): Promise<void> } }).sql?.end());

const opt = (n: string, group: string) => ({ id: `o_${n}`, name: n, color: "gray", group }) as never;

test("derived numbers and names leave hidden columns out", async (t) => {
  const w = await makeWorld();
  const { db, member, owner } = w;
  const hide = (id: string, on = true) => db.update(S.databaseProps).set({ hiddenFrom: on ? ["member"] : [] }).where(eq(S.databaseProps.id, id));
  try {
    const T = await w.mk({ title: "ZZ T", kind: "database" });
    await db.insert(S.pageShares).values({ pageId: T.id, userId: member.id, level: "full", createdBy: owner.id });
    const name = await w.prop(T.id, "Name", "title");
    const st = await w.prop(T.id, "Phase", "status", { position: "a1", options: [opt("SecretTodo", "todo"), opt("SecretDone", "complete")] });
    const mod = await w.prop(T.id, "Module", "select", { position: "a2", options: [opt("SecretModA", "")] });
    const due = await w.prop(T.id, "Due", "date", { position: "a3" });
    await w.mk({ parentId: T.id, title: "ZZ one", position: "a1", props: { [st.id]: "o_SecretDone", [mod.id]: "o_SecretModA", [due.id]: "2027-02-14" } });
    await w.mk({ parentId: T.id, title: "ZZ two", position: "a2", props: { [st.id]: "o_SecretTodo" } });

    await t.test("teamspace progress (R36-B)", async () => {
      const { progressFor } = load<typeof import("./teamspace-progress")>("teamspace-progress");
      const read = async (who = member) => {
        const r = await progressFor(who as never, T.id);
        assert.ok(r.ok);
        return r.progress;
      };
      const all = await read();
      assert.deepEqual([all.percent, all.byStatus.length, all.modules[0].dueDate], [50, 2, "2027-02-14"]);
      await hide(due.id);
      assert.deepEqual([(await read()).modules[0].dueDate, (await read()).modules[0].done], [null, 1]);
      await hide(mod.id);
      assert.deepEqual([(await read()).modules, (await read()).byStatus.length], [[], 2]);
      await hide(mod.id, false);
      await hide(st.id);
      const p = await read();
      assert.deepEqual([p.percent, p.byStatus, p.modules], [50, [], []]);
      assert.equal((await read(owner)).byStatus.length, 2, "the owner sees it all");
    });

    await t.test("a sub-table's progress (R36-C)", async () => {
      const U = await w.mk({ title: "ZZ U", kind: "database" });
      await w.prop(U.id, "Name", "title");
      const sub = await w.prop(U.id, "Items", "subtable", { position: "a1" });
      const u1 = await w.mk({ parentId: U.id, title: "ZZ u" });
      const C = await w.mk({ parentId: u1.id, title: "ZZ items", kind: "database", props: { inline: true } });
      await w.prop(C.id, "Name", "title");
      const cs = await w.prop(C.id, "S", "status", { position: "a1", options: [opt("t", "todo"), opt("d", "complete")] });
      await w.mk({ parentId: C.id, title: "c1", position: "a1", props: { [cs.id]: "o_d" } });
      await w.mk({ parentId: C.id, title: "c2", position: "a2", props: { [cs.id]: "o_t" } });
      const read = async () => {
        const v = (await load<typeof import("./databases")>("databases").getDatabase(member as never, U as never)).rows[0].computed![sub.id] as { n: number; done: number; total: number };
        return [v.n, v.done, v.total];
      };
      assert.deepEqual(await read(), [2, 1, 2]);
      await hide(cs.id);
      assert.deepEqual(await read(), [2, 0, 0]);
    });

    await t.test("meeting destinations (R36-D)", async () => {
      const M = load<typeof import("./meetings/summary")>("meetings/summary");
      const note = await w.prop(T.id, "SecretNote", "text", { position: "a4" });
      const map = { title: name.id, detail: note.id, fixed: [{ field_id: st.id, value: "o_SecretDone" }] };
      await hide(st.id, false);
      const made = await M.saveTaskTarget(owner as never, { name: `ZZ dest ${T.id.slice(0, 8)}`, tableId: T.id, fieldMap: map });
      await hide(st.id);
      await hide(note.id);
      const mine = async (who = member) => (await M.listTaskTargets(who as never)).find((x) => x.id === made.id)!;
      const seen = await mine();
      assert.ok(!JSON.stringify(seen).includes("Secret") && !JSON.stringify(seen).includes(note.id), JSON.stringify(seen));
      assert.deepEqual(seen.problems, []);
      assert.deepEqual((await mine(owner)).fieldMap, map, "the owner sees the whole mapping");
      // Mapping a column one can't see is refused as a column that isn't there, without its name.
      await assert.rejects(M.saveTaskTarget(member as never, { name: "ZZ mine", tableId: T.id, fieldMap: { title: name.id, detail: note.id } }), (e: Error) => /no longer exists/.test(e.message) && !e.message.includes("Secret"));
      // The admin's own mapping of a hidden column survives a save by someone who never saw it.
      await db.update(S.meetingTaskTargets).set({ createdBy: member.id }).where(eq(S.meetingTaskTargets.id, made.id));
      await M.saveTaskTarget(member as never, { id: made.id, name: made.name, tableId: T.id, fieldMap: seen.fieldMap });
      assert.deepEqual((await mine(owner)).fieldMap, map);
    });
  } finally {
    await w.cleanup();
  }
});
