/*
 * 7.8 GP-1: every place that reaches across organisations is listed here with why. A new asSystem() or crossOrg() call
 * fails this test until it is added: keep it to the lookup, not the whole handler.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

const ALLOWED: Record<string, [calls: number, why: string]> = {
  "scripts/repair-copied-files.ts": [1, "a one-time command: the list of organisations (each is then repaired inside itself)"],
  "src/app/api/auth/google/callback/route.ts": [1, "sign-in: was this email removed somewhere?"],
  "src/app/invite/[token]/mine.ts": [1, "an invitation link for an organisation not joined yet"],
  "src/server/api/auth.ts": [1, "whose API token is this"],
  "src/server/auth-actions.ts": [2, "using a sign-in link; creating an organisation"],
  "src/server/auth.ts": [10, "sessions (they belong to an email), ending one past its organisations' session lengths (7.6 AC-16); the switcher's names and member counts"],
  "src/server/automations/events.ts": [2, "the outbox loop: whose events are due; whose row was commented on"],
  "src/server/automations/rules.ts": [3, "the alert loops: whose date rules are due, whose firings wait; dropping old log lines"],
  "src/server/workflows/engine.ts": [5, "the workflow loops: whose steps are due, whose schedules are due, whose approver left; parking the steps of paused workflows (only their due time changes); dropping old runs"],
  "src/server/connectors/inbox.ts": [2, "the collab loop's list of due incoming calls and messages (each then runs inside its organisation), and clearing week-old given-up ones"],
  "src/server/emergency.ts": [1, "which organisations the person who used the emergency link administers (each is then told inside itself)"],
  "src/server/meetings/voice-removed.ts": [1, "which removed people still have a voice profile (each is then deleted inside its organisation)"],
  "src/server/connectors/inbound.ts": [1, "whose inbound connector address is this (a hashed token; a deleted organisation or disconnected connection answers nothing)"],
  "src/server/connectors/github.ts": [2, "which organisation holds this GitHub installation: before claiming one, and for a signed webhook"],
  "src/server/connectors/webhooks-in.ts": [1, "whose incoming webhook address is this"],
  "src/server/connectors/whatsapp.ts": [1, "the collab process at start: every organisation's WhatsApp connection, to remove an access token saved earlier (each then rewritten inside its organisation)"],
  "src/server/dashboard-actions.ts": [2, "refuses another organisation's table or view, so it must see them"],
  "src/server/database-actions.ts": [1, "refuses a rollup target that is some other table's column, so it must see them all"],
  "src/server/file-rows.ts": [2, "the daily sweep's list of organisations; whether any organisation still uses a file's bytes"],
  "src/server/files.ts": [1, "the switcher shows the logos of my other organisations"],
  "src/server/form-submit.ts": [1, "hourly cleanup of dead form uploads, every organisation's"],
  "src/server/general/invitation-actions.ts": [1, "whose invitation link is this"],
  "src/server/general/invitations.ts": [2, "signing in accepts invitations everywhere; has this person signed in or joined elsewhere"],
  "src/server/general/public-branding.ts": [1, "signed-out pages: does this server hold exactly one organisation"],
  "src/server/general/setup.ts": [5, "first-run setup belongs to the installation"],
  "src/server/google/connection.ts": [1, "disconnecting: is the same Google account connected in another organisation (then Google is not told to revoke)"],
  "src/server/left-cleanup.ts": [1, "at server start: whose people left by themselves and were never cleaned up (each then handled inside its organisation)"],
  "src/server/mailer.ts": [1, "sign-in links go through the oldest organisation's mail setup"],
  "src/server/mcp/auth.ts": [1, "whose connector token is this"],
  "src/server/mcp/oauth.ts": [4, "whose code, refresh or access token is this"],
  "src/server/notification-prefs-actions.ts": [1, "digest unsubscribe: a signed link, no session"],
  "src/server/notify/can-open.ts": [1, "the recipient's own row, by the id the access check just passed; the meeting check then runs inside its organisation"],
  "src/server/open-signin.ts": [1, "test server only (PBS_OPEN_SIGNIN=1): does it hold exactly one organisation"],
  "src/server/org-lifecycle.ts": [1, "an email's memberships"],
  "src/server/org-security.ts": [3, "whose public link or form token is this; may this email create an organisation"],
  "src/server/outsiders.ts": [4, "finds other organisations' ids in what someone sends, so it must see them"],
  "src/server/push-actions.ts": [2, "one browser's push address moves between organisations with its sign-in"],
  "src/server/sessions.ts": [3, "my signed-in browsers"],
  "src/server/settings-actions.ts": [1, "log out everywhere"],
  "src/server/sign-in-link.ts": [1, "one-time sign-in tokens"],
};

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : /\.(tsx?|mjs)$/.test(e.name) && !/\.test\.ts$/.test(e.name) ? [path.join(dir, e.name)] : []));
}

test("only the listed files reach across organisations", () => {
  const found: Record<string, number> = {};
  for (const file of ["src", "server", "scripts"].flatMap(files)) {
    if (file.startsWith(path.join("src", "server", "db") + path.sep)) continue;
    const n = readFileSync(file, "utf8").match(/\b(asSystem|crossOrg)(<[^>]*>)?\(/g)?.length;
    if (n) found[file.split(path.sep).join("/")] = n;
  }
  assert.deepEqual(found, Object.fromEntries(Object.entries(ALLOWED).map(([f, [n]]) => [f, n])));
});
