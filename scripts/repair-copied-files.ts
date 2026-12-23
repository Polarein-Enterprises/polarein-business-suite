/*
 * R34-6: gives copies made earlier their own file rows (src/server/file-repair.ts). Adds rows only; safe to run again.
 * It also counts the leftover files of pages deleted earlier, and removes them only with --delete-leftovers.
 *   pnpm exec tsx scripts/repair-copied-files.ts [--dry-run] [--delete-leftovers]      (DATABASE_URL from the environment)
 */
import { sql } from "drizzle-orm";
import { db } from "../src/server/db";
import { asSystem, withWorkspace } from "../src/server/db/tenant";
import { fileLeftovers, repairCopiedFiles } from "../src/server/file-repair";

const dryRun = process.argv.includes("--dry-run");
const remove = !dryRun && process.argv.includes("--delete-leftovers");
const organisations = await asSystem(async () => [...(await db.execute<{ id: string }>(sql`select id from workspaces where deleted_at is null`))]);
let added = 0;
let unproved = 0;
let left = 0;
let bytes = 0;
for (const w of organisations) {
  const r = await withWorkspace(w.id, () => repairCopiedFiles(w.id, { dryRun }));
  added += r.added;
  unproved += r.unproved;
  // After the repair: a copy's new row keeps the bytes a leftover shares with it.
  const l = await withWorkspace(w.id, () => fileLeftovers(w.id, { remove }));
  left += l.files;
  bytes += l.bytes;
}
console.log(`${dryRun ? "Would add" : "Added"} ${added} file row(s). ${unproved} link(s) to another page's file have no proof of a copy and were left as they are.`);
console.log(`${left} leftover file(s), ${(bytes / 1048576).toFixed(1)} MB: ${remove ? "removed (the bytes go after 7 days)" : "kept (--delete-leftovers removes them)"}.`);
process.exit(0);
