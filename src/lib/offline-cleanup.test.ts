import assert from "node:assert/strict";
import { test } from "node:test";
import { clearOfflineDocs, fetchCollabToken, legacyOfflineDocName, migrateLegacyOfflineDoc, offlineDocName, shouldClearOfflineCopy, storesFor } from "./offline-cleanup";

test("H2: copies are named per person, so View as never shares or deletes another person's copy", async () => {
  assert.equal(offlineDocName("u1", "p1"), "pbs-page:u1:p1");
  assert.notEqual(offlineDocName("u1", "p1"), offlineDocName("u2", "p1"));
  assert.equal(legacyOfflineDocName("p1"), "pbs-page:p1");
  // Delete forever takes every copy of the deleted pages (anyone's and the legacy one), nothing else.
  const names = ["pbs-page:u1:p1", "pbs-page:u2:p1", "pbs-page:p1", "pbs-page:u1:p2", "other-db", "pbs-page:u1:p10"];
  assert.deepEqual(storesFor(names, ["p1"]), ["pbs-page:u1:p1", "pbs-page:u2:p1", "pbs-page:p1"]);
  await clearOfflineDocs(["p1"]); // no IndexedDB in node: a no-op, not a crash
});

test("H2: a legacy copy is read into the first opener's doc, then removed; none means no work", async () => {
  const calls: string[] = [];
  const deps = (names: string[]) => ({
    list: async () => names,
    load: async (n: string) => (calls.push(`load ${n}`), { close: () => calls.push(`close ${n}`) }),
    remove: async (n: string) => void calls.push(`remove ${n}`),
  });
  assert.equal(await migrateLegacyOfflineDoc("p1", deps(["pbs-page:u1:p1", "pbs-page:p1"])), true);
  assert.deepEqual(calls, ["load pbs-page:p1", "close pbs-page:p1", "remove pbs-page:p1"]);
  calls.length = 0;
  assert.equal(await migrateLegacyOfflineDoc("p1", deps(["pbs-page:u1:p1"])), false);
  assert.deepEqual(calls, []);
  // A failed load keeps the legacy store.
  const failing = { ...deps(["pbs-page:p1"]), load: async () => Promise.reject(new Error("blocked")) };
  assert.equal(await migrateLegacyOfflineDoc("p1", failing), false);
  assert.deepEqual(calls, []);
});

test("H1: only an explicit denial is a denial; errors, 500s, timeouts and vanished server actions keep the copy", async () => {
  assert.deepEqual(await fetchCollabToken(async () => ({ ok: true, token: "t" })), { kind: "token", token: "t" });
  assert.deepEqual(await fetchCollabToken(async () => ({ ok: false, reason: "denied" })), { kind: "denied" });
  const errors = [
    () => Promise.reject(new Error('Failed to find Server Action "abc". This request might be from an older or newer deployment.')),
    () => Promise.reject(new Error("An unexpected response was received from the server.")), // a 500
    () => Promise.reject(new TypeError("Failed to fetch")), // offline
    () => Promise.resolve(undefined as never), // HMR swapped the action out
    () => Promise.resolve({ ok: true, token: "" } as never),
  ];
  for (const call of errors) assert.equal((await fetchCollabToken(call)).kind, "error");
  const hang = await fetchCollabToken(() => new Promise(() => {}), 20); // a timeout
  assert.equal(hang.kind, "error");
});

test("H1: the copy is cleared only on a denial with nothing unsynced", () => {
  assert.equal(shouldClearOfflineCopy({ denied: true, unsynced: false }), true);
  assert.equal(shouldClearOfflineCopy({ denied: true, unsynced: true }), false);
  assert.equal(shouldClearOfflineCopy({ denied: false, unsynced: false }), false);
  assert.equal(shouldClearOfflineCopy({ denied: false, unsynced: true }), false);
});
