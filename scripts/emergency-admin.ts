/*
 * 7.8 GP-2 (7.6 emergency access): a sign-in link for an existing owner or admin when email and Google sign-in are broken.
 * Server command line only, dedicated installs only:
 *   sudo deploy/polarein emergency-admin admin@firm.in      (asks first; --yes skips the question)
 * The link works once, for 15 minutes; only its hash is stored. It creates no account and changes no role.
 */
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import postgres from "postgres";
import { hashToken, MAGIC_LINK_MINUTES, newToken, normalizeEmail } from "../src/lib/auth";

const { values, positionals } = parseArgs({ options: { yes: { type: "boolean" } }, allowPositionals: true });

class Refused extends Error {}
let sql: postgres.Sql | undefined;

try {
  const email = normalizeEmail(positionals[0] ?? "");
  if (positionals.length !== 1 || !email.includes("@")) throw new Refused("Usage: emergency-admin <email of an owner or admin> [--yes]");
  if (process.env.DEPLOYMENT !== "dedicated") throw new Refused("emergency-admin only runs on a dedicated install (DEPLOYMENT=dedicated).");
  const origin = (process.env.APP_URL ?? "").replace(/\/+$/, "");
  if (!origin) throw new Refused("APP_URL is not set.");
  const url = process.env.DATABASE_URL;
  if (!url) throw new Refused("DATABASE_URL is not set.");
  sql = postgres(url, { max: 1, onnotice: () => {} });

  const find = (q: postgres.Sql | postgres.TransactionSql) => q`
    select u.id, u.workspace_id, u.name, u.role::text as role, w.name as workspace
    from users u join workspaces w on w.id = u.workspace_id
    where u.email = ${email} and u.active and u.removed_at is null and u.role in ('owner', 'admin') and w.deleted_at is null`;
  const found = await find(sql);
  if (!found.length) throw new Refused("No active owner or admin has that email address. Nothing was changed.");

  console.log(`This makes a sign-in link for ${email} (${found.map((r) => `${r.role} of ${r.workspace}`).join(", ")}).`);
  console.log(`Anyone who has the link can sign in as them. It works once, for ${MAGIC_LINK_MINUTES} minutes, signs them in for 2 hours, is written to the Audit log and the other admins are told.`);
  if (!values.yes) {
    if (!process.stdin.isTTY) throw new Refused("Not confirmed. Run it in a terminal, or add --yes.");
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await rl.question("Type yes to continue: ");
    rl.close();
    if (answer.trim() !== "yes") throw new Refused("Stopped. Nothing was changed.");
  }

  const token = newToken();
  await sql.begin(async (tx) => {
    const rows = await find(tx);
    if (!rows.length) throw new Refused("No active owner or admin has that email address. Nothing was changed.");
    await tx`insert into login_tokens (id, email, expires_at, emergency) values (${hashToken(token)}, ${email}, now() + make_interval(mins => ${MAGIC_LINK_MINUTES}), true)`;
    for (const r of rows)
      await tx`insert into audit_log (workspace_id, actor_label, action, target_type, target_id, target_label)
        values (${r.workspace_id}, 'Server command line', 'auth.emergency_link', 'user', ${r.id}, ${r.name})`;
  });
  console.log(`\n${origin}/login?t=${token}\n`);
} catch (e) {
  console.error(e instanceof Refused ? e.message : `[emergency-admin] ${(e as Error).message}`);
  process.exitCode = 1;
} finally {
  await sql?.end();
}
