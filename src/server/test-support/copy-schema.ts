/* The empty tables of one test database copied into another, for tests that need a database of their own. */
import { execFileSync } from "node:child_process";

export function copySchema(from: string, to: string) {
  const dump = execFileSync("pg_dump", ["--schema-only", "--no-owner", "--no-privileges", from], { encoding: "utf8", maxBuffer: 64 * 1024 ** 2 });
  // pg_dump 17 and later sets this for the restore; an older server (CI runs 16) doesn't know it.
  const sql = dump.replace(/^SET transaction_timeout = 0;$/m, "");
  execFileSync("psql", ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-d", to], { input: sql, stdio: ["pipe", "ignore", "pipe"] });
}
