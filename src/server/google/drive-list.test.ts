/*
 * 7.5 picker listing against a fake Drive: Google decides who sees what, 50 rows first, the 60 s cache, shortcuts, search text,
 * ancestors and a new folder. Run: pnpm exec tsx --test src/server/google/drive-list.test.ts
 */
import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { resetDriveLimiter } from "./drive-client";
import { createDriveFolder, FIRST_PAGE, getDriveAncestors, listDriveFolder, listDriveRoots, resetDriveListCache, searchDrive } from "./drive-list";
import { asPerson, FOLDER, fakeDrive, SHORTCUT } from "./_fake-drive";

after(async () => {
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});
beforeEach(() => (resetDriveLimiter(), resetDriveListCache()));
const ctx = (userId: string) => ({ workspaceId: "w", userId, email: `${userId}@example.com` });
const VIEW = ["https://www.googleapis.com/auth/drive.readonly"];

function tree() {
  const d = fakeDrive();
  d.add({ id: "root-ta", name: "My Drive", mimeType: FOLDER, acl: ["ta"] });
  d.add({ id: "clients", name: "Clients", mimeType: FOLDER, parents: ["root-ta"], acl: "*" });
  for (let i = 1; i <= 120; i++) d.add({ id: `f${i}`, name: `File ${i}`, parents: ["clients"], acl: "*" });
  d.add({ id: "secret", name: "Only Ana", parents: ["clients"], acl: ["ta"] });
  d.add({ id: "sc1", name: "Shortcut to Clients", mimeType: SHORTCUT, parents: ["root-ta"], acl: ["ta"], shortcutTo: "clients" });
  d.drives.push({ id: "sd1", name: "Team drive", acl: ["ta"] });
  return d;
}

test("roots: My Drive and the shared drives this person can open", async () => {
  const d = tree();
  const r = await listDriveRoots(ctx("ua"), asPerson(d, "ta", VIEW));
  assert.equal(r.myDrive.id, "root-ta");
  assert.deepEqual(r.sharedDrives.map((x) => x.name), ["Team drive"]);
  assert.deepEqual((await listDriveRoots(ctx("ub"), asPerson(d, "tb", VIEW))).sharedDrives, []);
});

test("first page is 50 rows, the next page 100, folders first, then no more", async () => {
  const d = tree();
  const deps = asPerson(d, "ta", VIEW);
  const p1 = await listDriveFolder(ctx("ua"), "clients", {}, deps);
  assert.equal(p1.items.length, FIRST_PAGE);
  assert.ok(p1.next);
  const p2 = await listDriveFolder(ctx("ua"), "clients", { cursor: p1.next }, deps);
  assert.equal(p2.items.length, 100 > 71 ? 71 : 100); // 121 rows in all (120 + the one only Ana can see)
  assert.equal(p2.next, null);
  assert.match(d.seen[0].url, /fields=nextPageToken%2Cfiles/);
  assert.match(d.seen[0].url, /orderBy=folder%2Cname_natural/);
  assert.match(d.seen[0].url, /pageSize=50/);
});

test("two people get different rows from the same folder", async () => {
  const d = tree();
  const ana = await listDriveFolder(ctx("ua"), "clients", { cursor: "50" }, asPerson(d, "ta", VIEW));
  const bo = await listDriveFolder(ctx("ub"), "clients", { cursor: "50" }, asPerson(d, "tb", VIEW));
  assert.ok(ana.items.some((i) => i.name === "Only Ana"));
  assert.ok(!bo.items.some((i) => i.name === "Only Ana"));
});

test("a shortcut shows its target's name type and id, so picking it returns the target", async () => {
  const d = tree();
  const l = await listDriveFolder(ctx("ua"), "root-ta", {}, asPerson(d, "ta", VIEW));
  const sc = l.items.find((i) => i.shortcut)!;
  assert.deepEqual([sc.id, sc.isFolder, sc.unavailable], ["clients", true, false]);
});

test("folder mode asks Drive for folders only; the answer is kept 60 s and fresh skips it", async () => {
  const d = tree();
  const deps = asPerson(d, "ta", VIEW);
  let t = 1_000_000;
  const now = () => t;
  await listDriveFolder(ctx("ua"), "root-ta", { mode: "folder" }, deps, now);
  assert.match(decodeURIComponent(d.seen[0].url.replace(/\+/g, " ")), /mimeType = 'application\/vnd\.google-apps\.folder'/);
  await listDriveFolder(ctx("ua"), "root-ta", { mode: "folder" }, deps, now);
  assert.equal(d.seen.length, 1, "second call came from the cache");
  await listDriveFolder(ctx("ua"), "root-ta", { mode: "folder", fresh: true }, deps, now);
  assert.equal(d.seen.length, 2);
  t += 61_000;
  await listDriveFolder(ctx("ua"), "root-ta", { mode: "folder" }, deps, now);
  assert.equal(d.seen.length, 3, "expired after 60 s");
  // another person never shares someone's cache entry
  await listDriveFolder(ctx("ub"), "root-ta", { mode: "folder" }, asPerson(d, "tb", VIEW), now);
  assert.equal(d.seen.length, 4);
});

test("a folder made here drops that folder's cache and appears in the next listing", async () => {
  const d = tree();
  const deps = asPerson(d, "ta");
  await listDriveFolder(ctx("ua"), "clients", { mode: "folder" }, deps);
  const made = await createDriveFolder(ctx("ua"), "clients", "  Photos  ", deps);
  assert.equal(made.name, "Photos");
  const again = await listDriveFolder(ctx("ua"), "clients", { mode: "folder" }, deps);
  assert.ok(again.items.some((i) => i.name === "Photos"));
});

test("creating a folder needs saving to Drive and a name of 1 to 255 characters", async () => {
  const d = tree();
  await assert.rejects(createDriveFolder(ctx("ua"), "clients", "X", asPerson(d, "ta", VIEW)), (e: { code?: string }) => e.code === "SCOPE_MISSING");
  for (const bad of ["", "   ", "x".repeat(256)]) await assert.rejects(createDriveFolder(ctx("ua"), "clients", bad, asPerson(d, "ta")), (e: { code?: string }) => e.code === "VALIDATION");
});

test("search escapes quotes and backslashes and can stay in one folder", async () => {
  const d = tree();
  d.add({ id: "q1", name: "Bo's \\ plan", parents: ["clients"], acl: "*" });
  const deps = asPerson(d, "ta", VIEW);
  const r = await searchDrive(ctx("ua"), "Bo's \\", { folderId: "clients" }, deps);
  assert.deepEqual(r.items.map((i) => i.name), ["Bo's \\ plan"]);
  assert.match(decodeURIComponent(d.seen[0].url.replace(/\+/g, " ")), /name contains 'Bo\\'s \\\\'/);
  assert.match(decodeURIComponent(d.seen[0].url.replace(/\+/g, " ")), /'clients' in parents/);
  assert.deepEqual((await searchDrive(ctx("ua"), "   ", {}, deps)).items, []);
});

test("ids that could change the query are refused before Google is asked", async () => {
  const d = tree();
  for (const bad of ["a' or '1'='1", "../x", "a b"]) await assert.rejects(listDriveFolder(ctx("ua"), bad, {}, asPerson(d, "ta", VIEW)), (e: { code?: string }) => e.code === "VALIDATION");
  assert.equal(d.seen.length, 0);
});

test("ancestors walk up to the root, nearest last", async () => {
  const d = tree();
  d.add({ id: "deep", name: "Deep", mimeType: FOLDER, parents: ["clients"], acl: "*" });
  const chain = await getDriveAncestors(ctx("ua"), "deep", asPerson(d, "ta", VIEW));
  assert.deepEqual(chain.map((c) => c.name), ["My Drive", "Clients", "Deep"]);
});
