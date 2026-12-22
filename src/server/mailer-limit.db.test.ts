/* Review round 6, W5: invitation mail and its retries have their own limit and don't count against sending pages. Run alone. */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { eq } from "drizzle-orm";
import { load } from "./platform-test-env.test";
import { outbox } from "./db/schema";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;

test("invitations and their retries don't use up the hourly send limit", { skip, timeout: 60_000 }, async () => {
  const { makeWorld } = load<typeof import("./notify-world.test")>("notify-world.test");
  const { sentLastHour } = load<typeof import("./mailer")>("mailer");
  const w = await makeWorld("mailer-limit");
  try {
    for (const itemRef of ["invitation", "invitation-retry", "invitation-retry", "page:x", null])
      await w.db.insert(outbox).values({ workspaceId: w.A.id, senderId: w.alice.id, to: "zz@example.com", subject: "ZZ", html: "", text: "", status: "failed", itemRef } as never);
    assert.equal(await sentLastHour(w.alice.id), 2);
  } finally {
    await w.db.delete(outbox).where(eq(outbox.workspaceId, w.A.id));
    await w.cleanup();
  }
});
