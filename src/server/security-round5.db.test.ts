/*
 * Security review round 5 against a database (skipped without DATABASE_URL; run alone). S4: the public sign-in form answers
 * before any mail is handed over. S2: the app's mailer never reaches a private address. S3: how long a large recheck takes.
 * Nothing leaves the machine.
 */
import assert from "node:assert/strict";
import net from "node:net";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { eq } from "drizzle-orm";
import { load } from "./platform-test-env.test";
import { loginTokens, outbox, users } from "./db/schema";
import { purgeAuditLog } from "./test-support/purge-audit";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;
const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const stub = (spec: string, exports: object) => {
  const f = req.resolve(spec);
  req.cache[f] = { id: f, filename: f, loaded: true, exports } as never;
};
stub("next/headers", { headers: async () => new Headers({ host: "localhost:3100" }), cookies: async () => ({ get: () => undefined }) });
const later: (() => Promise<unknown>)[] = [];
stub("next/server", { after: (task: () => Promise<unknown>) => void later.push(task) });

test("sign-in links are sent after the reply, and the mailer refuses a private host", { skip, timeout: 120_000 }, async () => {
  process.env.APP_URL = "http://localhost:3100";
  process.env.PBS_SMTP_HOST = "127.0.0.1"; // the operator's own mailer: allowed on a private address
  process.env.PBS_SMTP_FROM = "pbs@example.com";
  let hits = 0;
  // Takes the connection and never greets: a mail server that is slow to answer.
  const held: net.Socket[] = [];
  const slow = net.createServer((s) => (hits++, held.push(s)));
  await new Promise<void>((ok) => slow.listen(0, "127.0.0.1", ok)); // any free port: a fixed one may be taken
  process.env.PBS_SMTP_PORT = String((slow.address() as net.AddressInfo).port);
  const { makeWorld } = load<typeof import("./notify-world.test")>("notify-world.test");
  const Au = load<typeof import("./auth-actions")>("auth-actions");
  const M = load<typeof import("./mailer")>("mailer");
  const w = await makeWorld("sec5");
  try {
    const known = `zz-sec5-${w.tag}@example.com`; // lower case, as sign-in stores and looks up addresses
    await w.db.update(users).set({ email: known }).where(eq(users.id, w.bob.id));
    const t0 = Date.now();
    const yes = await Au.requestEmailLink(known);
    const no = await Au.requestEmailLink(`zz-nobody-${w.tag}@example.com`);
    assert.ok(Date.now() - t0 < 5_000, `answered without waiting for the mail server (${Date.now() - t0} ms)`);
    assert.deepEqual(yes, no);
    assert.equal(hits, 0, "nothing is sent before the reply");
    assert.equal(later.length, 2, "known and unknown addresses take the same path");

    // The queued work still sends, records and logs as before.
    const sending = Promise.all(later.map((task) => task()));
    for (let i = 0; i < 200 && !hits; i++) await new Promise((ok) => setTimeout(ok, 25));
    held.forEach((s) => s.destroy());
    await sending;
    assert.equal(hits, 1, "one link, for the account that exists");
    assert.deepEqual((await w.db.select().from(outbox).where(eq(outbox.workspaceId, w.A.id))).map((r) => [r.to, r.itemRef, r.status]), [[known, "login", "failed"]]);

    // S2: a workspace's own setup can't reach this machine, even with a listener there.
    const mail = { to: "a@example.com", subject: "s", html: "h", text: "t" };
    const [r] = await M.deliver({ mode: "smtp", smtp: { host: "127.1", port: 2525, secure: false, user: "", fromName: "PBS", fromAddress: "a@example.com" } }, [mail], { workspaceId: w.A.id, senderId: w.bob.id, itemRef: "zz:sec5" });
    assert.equal(r.status, "failed");
    assert.match(r.error ?? "", /mail provider/);
  } finally {
    slow.close();
    delete process.env.PBS_SMTP_HOST;
    await w.db.delete(loginTokens).where(eq(loginTokens.email, `zz-sec5-${w.tag}@example.com`));
    await w.db.delete(outbox).where(eq(outbox.workspaceId, w.A.id));
    await purgeAuditLog(w.db, [w.A.id, w.B.id]);
    await w.cleanup();
  }
});

test("a recheck of 2,000 open page connections finishes well inside a tick", { skip, timeout: 120_000 }, async () => {
  const { makeWorld } = load<typeof import("./notify-world.test")>("notify-world.test");
  const { recheck } = await import("../../server/access-recheck");
  const w = await makeWorld("sec5b");
  const { default: postgres } = await import("postgres");
  const sql = postgres(process.env.DATABASE_URL!, { max: 5 });
  try {
    const { pages } = await import("./db/schema");
    const made = await w.db.insert(pages).values(Array.from({ length: 2000 }, (_, n) => ({ workspaceId: w.A.id, parentId: w.P.id, teamspaceId: w.P.teamspaceId, title: `ZZ ${n}`, position: `a${String(n).padStart(5, "0")}`, createdBy: w.alice.id }))).returning({ id: pages.id });
    const conns = made.map((p) => ({ userId: w.bob.id, pageId: p.id, claim: "edit" as const }));
    const t0 = Date.now();
    const out = await recheck(sql, conns);
    const ms = Date.now() - t0;
    console.log(`recheck: ${conns.length} pairs in ${ms} ms`);
    assert.equal(out.size, 2000);
    assert.ok(ms < 60_000);
    await w.db.delete(pages).where(eq(pages.parentId, w.P.id));
  } finally {
    await sql.end();
    await purgeAuditLog(w.db, [w.A.id, w.B.id]);
    await w.cleanup();
  }
});
