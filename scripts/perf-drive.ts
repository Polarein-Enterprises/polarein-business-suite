/*
 * 7.5 GW-10 check: the Drive picker's first rows within 2 s at the 95th percentile, on a folder of 5,000 items. Runs the real
 * listing code (listDriveRoots / listDriveFolder, fresh each time so the 60 s cache can't help) against a FAKE Drive that adds a
 * fixed delay to every Google call, so the figure is "our code plus N round trips". Nothing real is called. Prints the numbers.
 *   pnpm exec tsx --env-file=.env scripts/perf-drive.ts          (LATENCY_MS=300 BIG=5000 RUNS=100 to change)
 */
import { asPerson, FOLDER, fakeDrive } from "../src/server/google/_fake-drive";
import { listDriveFolder, listDriveRoots, resetDriveListCache } from "../src/server/google/drive-list";
import { resetDriveLimiter } from "../src/server/google/drive-client";

const LATENCY = Number(process.env.LATENCY_MS ?? 300); // a slow Google round trip
const BIG = Number(process.env.BIG ?? 5000);
const RUNS = Number(process.env.RUNS ?? 100);
const d = fakeDrive({ latencyMs: LATENCY });
d.add({ id: "root-t", name: "My Drive", mimeType: FOLDER, acl: ["t"] });
d.add({ id: "big", name: "Big folder", mimeType: FOLDER, parents: ["root-t"], acl: ["t"] });
for (let i = 0; i < BIG; i++) d.add({ id: `i${i}`, name: `Item ${String(i).padStart(5, "0")}`, mimeType: i % 10 === 0 ? FOLDER : "image/png", parents: ["big"], acl: ["t"], size: "1024" });
for (let i = 0; i < 20; i++) d.drives.push({ id: `sd${i}`, name: `Shared ${i}`, acl: ["t"] });
const deps = { ...asPerson(d, "t", ["https://www.googleapis.com/auth/drive.readonly"]), sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)) };
const ctx = { workspaceId: "w", userId: "perf", email: "perf@example.com" };

const p95 = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.ceil(xs.length * 0.95) - 1)];
async function time(fn: () => Promise<unknown>) {
  const out: number[] = [];
  for (let i = 0; i < RUNS; i++) {
    resetDriveListCache();
    resetDriveLimiter();
    const t = performance.now();
    await fn();
    out.push(performance.now() - t);
  }
  return out;
}
const log = console.log;
console.log = () => {}; // the listing code logs drive_list_ms per call
const picker = await time(async () => {
  await listDriveRoots(ctx, deps);
  return listDriveFolder(ctx, "big", { mode: "any" }, deps);
});
const folderBlock = await time(() => listDriveFolder(ctx, "big", {}, deps));
const next = await time(async () => {
  const p1 = await listDriveFolder(ctx, "big", {}, deps);
  return listDriveFolder(ctx, "big", { cursor: p1.next }, deps);
});
console.log = log;
const row = (n: string, xs: number[]) => `${n.padEnd(34)} p50 ${Math.round(xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)])} ms   p95 ${Math.round(p95(xs))} ms   max ${Math.round(Math.max(...xs))} ms`;
log(`fake Drive: ${BIG} items in the folder, ${LATENCY} ms added to every Google call, ${RUNS} runs each, cache bypassed`);
log(row("picker open (roots + folder)", picker));
log(row("folder block / folder click", folderBlock));
log(row("Show more (two pages)", next));
log(`target: p95 under 2000 ms -> ${p95(picker) < 2000 && p95(folderBlock) < 2000 ? "PASS" : "FAIL"}`);
process.exit(p95(picker) < 2000 && p95(folderBlock) < 2000 ? 0 : 1);
