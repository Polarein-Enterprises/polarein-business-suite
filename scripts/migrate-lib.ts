/*
 * 7.8 GP-2: applies docs/migrations/*.sql in ORDER and records each in schema_migrations. CLI: scripts/migrate.ts.
 * A new migration file goes at the END of ORDER; the runner refuses to start while one is missing.
 */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import postgres from "postgres";

/** The order the files were written in. 7.3-meetings.sql stays first: it fails on any database that already has the tables, so an unmarked existing database stops before anything changes. */
export const ORDER = [
  "7.3-meetings.sql",
  "inbox-archive.sql",
  "7.0-session-devices.sql",
  "7.4-page-events.sql",
  "7.2-status-transitions.sql",
  "7.4-page-stats.sql",
  "7.3-a-context-platform.sql",
  "7.3-b-integrations.sql",
  "7.3-d-notes-and-task-routing.sql",
  "7.3-c-attendee-roles.sql",
  "7.1-sharing.sql",
  "7.3-g-providers.sql",
  "7.3-h-default-google-meet.sql",
  "7.3-i-whisper-only.sql",
  "7.2-forms-prd.sql",
  "7.2-workspace-options.sql",
  "7.3-action-item-done.sql",
  "7.2.5-object-links.sql",
  "7.2-forms-schedule.sql",
  "7.2-table-versions.sql",
  "7.3-summary-parts-consent.sql",
  "7.3-share-groups.sql",
  "7.4-calendar.sql",
  "7.4-calendar-task-table.sql",
  "7.5-google-connection.sql",
  "7.5-drive.sql",
  "7.5-drive-rest.sql",
  "7.5-drive-link-pages.sql",
  "7.6-access.sql",
  "7.6-notifications-teamspace.sql",
  "7.7-platform.sql",
  "7.7-page-origins-api.sql",
  "7.7-page-origins-mcp.sql",
  "7.8-general.sql",
  "7.8-checks.sql",
  "7.8-rls.sql",
  "7.9-automations.sql",
  "7.9-tables.sql",
];

export type Options = {
  url: string;
  dir: string;
  order?: string[];
  dryRun?: boolean;
  /** "Mark as applied": record these files without running them. Only ever on the operator's say-so. */
  mark?: string[];
  markThrough?: string;
  log?: (line: string) => void;
};

/** Returns the files applied (or marked); with dryRun, the ones that would be. */
export async function migrate({ url, dir, order = ORDER, dryRun, mark, markThrough, log = console.log }: Options): Promise<string[]> {
  const onDisk = (await readdir(dir)).filter((f) => f.endsWith(".sql"));
  const unlisted = onDisk.filter((f) => !order.includes(f));
  if (unlisted.length) throw new Error(`Not in the ordered list (scripts/migrate-lib.ts): ${unlisted.join(", ")}`);
  const gone = order.filter((f) => !onDisk.includes(f));
  if (gone.length) throw new Error(`Listed but not in ${dir}: ${gone.join(", ")}`);

  const marking = mark !== undefined || markThrough !== undefined;
  const named = [...(mark ?? []), ...(markThrough === undefined ? [] : [markThrough])];
  const unknown = named.filter((f) => !order.includes(f));
  if (unknown.length) throw new Error(`Unknown migration: ${unknown.join(", ")}`);
  const through = markThrough === undefined ? [] : order.slice(0, order.indexOf(markThrough) + 1);
  const wanted = marking ? order.filter((f) => through.includes(f) || mark?.includes(f)) : order;

  // One connection, never recycled: the advisory lock lives as long as it does.
  const sql = postgres(url, { max: 1, max_lifetime: null, onnotice: () => {} });
  try {
    if (!dryRun) {
      await sql`select pg_advisory_lock(hashtext('pbs:migrate'))`; // a second run waits here, then finds the work done
      await sql`create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())`;
    }
    const [{ exists }] = await sql`select to_regclass('schema_migrations') is not null as exists`;
    const done = new Set(exists ? (await sql`select name from schema_migrations`).map((r) => r.name as string) : []);
    const todo = wanted.filter((f) => !done.has(f));
    for (const name of todo) {
      if (dryRun) {
        log(`would ${marking ? "mark as applied" : "apply"} ${name}`);
        continue;
      }
      if (marking) {
        await sql`insert into schema_migrations (name) values (${name})`;
        log(`marked as applied ${name}`);
        continue;
      }
      // The files' own begin;/commit; lines would end our transaction early and record a half-applied file.
      // ponytail: every file runs in a transaction; one that can't (CREATE INDEX CONCURRENTLY, using a new enum value) needs an opt-out marker then.
      const body = (await readFile(path.join(dir, name), "utf8")).replace(/^[ \t]*(begin|commit)[ \t]*;[ \t]*$/gim, "");
      try {
        await sql.begin(async (tx) => {
          await tx.unsafe(body);
          await tx`insert into schema_migrations (name) values (${name})`;
        });
      } catch (e) {
        throw new Error(`${name} failed: ${(e as Error).message}`, { cause: e });
      }
      log(`applied ${name}`);
    }
    if (!todo.length) log("nothing to do");
    return todo;
  } finally {
    await sql.end(); // also releases the lock
  }
}
