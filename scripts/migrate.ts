/*
 * 7.8 GP-2 migration runner. Reads DATABASE_URL (no default).
 *   tsx scripts/migrate.ts                        apply what is not recorded yet
 *   tsx scripts/migrate.ts --dry-run              list it only; writes nothing
 *   tsx scripts/migrate.ts --mark a.sql,b.sql     record files as applied WITHOUT running them
 *   tsx scripts/migrate.ts --mark-through x.sql   the same for every file up to and including x.sql
 * New database: drizzle-kit push, --mark 7.3-meetings.sql (push makes all it holds; it cannot run twice), then apply.
 * Database that already has the changes by hand: --mark-through the last file it has, then apply.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { migrate } from "./migrate-lib";

try {
  const { values } = parseArgs({ options: { "dry-run": { type: "boolean" }, mark: { type: "string", multiple: true }, "mark-through": { type: "string" } } });
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  await migrate({
    url,
    dir: path.join(path.dirname(fileURLToPath(import.meta.url)), "../docs/migrations"),
    dryRun: values["dry-run"],
    mark: values.mark?.flatMap((m) => m.split(",")),
    markThrough: values["mark-through"],
  });
} catch (e) {
  console.error(`[migrate] ${(e as Error).message}`);
  process.exit(1);
}
