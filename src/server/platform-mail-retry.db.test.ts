/*
 * 7.7 SN-7 and 7.8 GP-7: a mail that surely did not go out is tried again with a back-off; anything unsure is not (skipped
 * without DATABASE_URL; run alone). Nothing leaves the machine: SMTP points at a closed local port.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { eq } from "drizzle-orm";
import { load, me } from "./platform-test-env.test";
import { invitations, notifications, outbox, users, workspaces } from "./db/schema";
import { purgeAuditLog } from "./test-support/purge-audit";
import { createRequire } from "node:module";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;
const req = createRequire(`${process.cwd()}/src/server/x.ts`);
req.cache[req.resolve("next/headers")] = { id: "nh", filename: "nh", loaded: true, exports: { headers: async () => new Headers({ host: "localhost:3100" }), cookies: async () => ({ get: () => undefined }) } } as never;

const smtp = { mode: "smtp" as const, smtp: { host: "127.0.0.1", port: 1, secure: false, user: "", fromName: "PBS", fromAddress: "zz@example.com" } };

test("only a failure that surely sent nothing is retried", () => {
  const { safeToRetry } = load<typeof import("./mail-transport-shared")>("mail-transport-shared");
  for (const e of [{ message: "connect ECONNREFUSED 127.0.0.1:1", code: "ESOCKET" }, { message: "Connection timeout" }, { message: "Greeting never received" }, { responseCode: 451, command: "DATA" }, { code: "EAUTH", responseCode: 535 }]) assert.equal(safeToRetry(e), true, JSON.stringify(e));
  for (const e of [{ message: "Timeout", code: "ETIMEDOUT", command: "CONN" }, { message: "Connection closed unexpectedly", code: "ECONNECTION", command: "CONN" }, { responseCode: 550, command: "RCPT TO" }, new Error("boom")]) assert.equal(safeToRetry(e), false, String((e as { message?: string }).message));
});

test("alert and invitation mail: retried with a back-off, given up after the fifth try", { skip, timeout: 90_000 }, async () => {
  const { makeWorld } = load<typeof import("./notify-world.test")>("notify-world.test");
  const E = load<typeof import("../../server/email-send")>("../../server/email-send");
  const { notify } = load<typeof import("./notify")>("notify");
  const I = load<typeof import("./general/invitation-actions")>("general/invitation-actions");
  const R = load<typeof import("./general/invitation-retry")>("general/invitation-retry");
  // The closed port is on this machine, which a workspace's SMTP setup may not reach: allowed for this test only.
  load<typeof import("./smtp-host")>("smtp-host").smtpNet.allow = (host) => host === "127.0.0.1";
  const w = await makeWorld("mail");
  const mailSetup = (email: object) => w.db.update(workspaces).set({ settings: { email } }).where(eq(workspaces.id, w.A.id));
  const item = async () => (await w.db.select().from(notifications).where(eq(notifications.userId, w.bob.id)))[0];
  try {
    await mailSetup(smtp);
    await notify(w.sql, { workspaceId: w.A.id, userId: w.bob.id, event: "mention.created", actorId: w.alice.id, pageId: w.P.id, sourceId: "m:1", aimed: true });
    await w.db.update(notifications).set({ emailState: "pending", emailDueAt: new Date() }).where(eq(notifications.userId, w.bob.id));
    let now = new Date(Date.now() + 1000);
    for (const [i, wait] of E.MAIL_RETRY_MINUTES.entries()) {
      await E.emailSweep(w.sql, now);
      const n = await item();
      assert.deepEqual([n.emailState, (n.params as { mail_tries?: number }).mail_tries, n.emailDueAt?.getTime()], ["pending", i + 1, now.getTime() + wait * 60_000]);
      now = new Date(now.getTime() + wait * 60_000 + 1000);
    }
    await E.emailSweep(w.sql, now);
    assert.equal((await item()).emailState, "failed");

    // Invitations: the same link goes again, and the row says sent once it does.
    const jobs: { job: () => Promise<void>; ms: number }[] = [];
    R.retryTimer.run = (job, ms) => void jobs.push({ job, ms });
    me.user = w.root;
    const res = await I.createInvitations({ text: `zz-retry-${w.tag}@example.com` });
    assert.ok(res.ok, JSON.stringify(res));
    const inv = async () => (await w.db.select().from(invitations).where(eq(invitations.workspaceId, w.A.id)))[0];
    assert.equal((await inv()).emailStatus, "failed");
    assert.deepEqual(jobs.map((j) => j.ms), [60_000]);
    await jobs[0].job();
    assert.equal(jobs.length, 2, "still refused: the next try is queued");
    // A retry reads the mail settings again: with Email switched off since, nothing is sent and the retries end.
    const tries = async () => (await w.db.select().from(outbox).where(eq(outbox.itemRef, "invitation-retry"))).filter((r) => r.workspaceId === w.A.id).length;
    const before = await tries();
    await mailSetup({ ...smtp, mode: "off" } as never);
    await jobs[1].job();
    assert.equal(await tries(), before, "nothing sent with the old settings");
    assert.equal(jobs.length, 2, "and no further try");
    await mailSetup(smtp);
    // A cancelled invitation stops the retries.
    await w.db.update(invitations).set({ status: "revoked" }).where(eq(invitations.workspaceId, w.A.id));
    await jobs[1].job();
    assert.equal(jobs.length, 2, "a cancelled invitation is not mailed again");
  } finally {
    await w.db.delete(outbox).where(eq(outbox.workspaceId, w.A.id));
    await w.db.delete(invitations).where(eq(invitations.workspaceId, w.A.id));
    await w.db.delete(notifications).where(eq(notifications.workspaceId, w.A.id));
    await purgeAuditLog(w.db, [w.A.id, w.B.id]);
    await w.db.delete(users).where(eq(users.email, `zz-retry-${w.tag}@example.com`)).catch(() => {});
    await w.cleanup();
  }
});
