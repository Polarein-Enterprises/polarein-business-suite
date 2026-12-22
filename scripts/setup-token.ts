/*
 * 7.8 GP-3: a new one-time setup token for a server whose setup is not finished. Server command line only:
 *   sudo deploy/polarein setup-token          (asks first; --yes skips the question)
 * Only the token's hash is stored, so it is printed once. Reads DATABASE_URL and APP_URL.
 */
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import postgres from "postgres";
import { newSetupToken } from "../src/lib/setup/token";

const { values } = parseArgs({ options: { yes: { type: "boolean" } } });
const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set");
const sql = postgres(url, { max: 1, onnotice: () => {} });

class Refused extends Error {}

/** The wizard is open only with no workspace at all, or while it is the one that just made it. */
async function state(q: postgres.Sql | postgres.TransactionSql) {
  const [row] = await q`select status, workspace_id from setup_state for update`;
  const [{ n }] = await q`select count(*)::int as n from workspaces`;
  if (row?.status === "complete") throw new Refused("Setup is already finished. Sign in, or use emergency-admin.");
  if (n > 0 && row?.status !== "workspace_created") throw new Refused("This server already has a workspace, so there is no setup to do.");
  return { workspaceId: n > 0 ? (row!.workspace_id as string | null) : null };
}

try {
  await state(sql); // refuse before asking
  console.log("This makes a new setup token. Any earlier token and open setup page stop working.");
  if (!values.yes) {
    if (!process.stdin.isTTY) throw new Refused("Not confirmed. Run it in a terminal, or add --yes.");
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await rl.question("Type yes to continue: ");
    rl.close();
    if (answer.trim() !== "yes") throw new Refused("Stopped. Nothing was changed.");
  }
  const { token, hash } = newSetupToken();
  await sql.begin(async (tx) => {
    const { workspaceId } = await state(tx);
    await tx`insert into setup_state (setup_token_hash) values (${hash})
      on conflict (singleton) do update set setup_token_hash = excluded.setup_token_hash, token_failures = 0, locked_until = null, updated_at = now()`;
    if (workspaceId) await tx`insert into audit_log (workspace_id, actor_label, action) values (${workspaceId}, 'Server command line', 'setup.token_reset')`;
  });
  const origin = (process.env.APP_URL ?? "").replace(/\/+$/, "");
  console.log(`\nSetup page:  ${origin}/setup\nSetup token: ${token}\n\nThe token is shown only now.`);
} catch (e) {
  console.error(e instanceof Refused ? e.message : `[setup-token] ${(e as Error).message}`);
  process.exitCode = 1;
} finally {
  await sql.end();
}
