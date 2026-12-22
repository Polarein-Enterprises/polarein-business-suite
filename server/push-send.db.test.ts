/*
 * 7.7 phase 7: the push send loop against a local fake push service (no real push service is contacted). Run alone:
 * pnpm exec tsx --env-file=.env --test server/push-send.db.test.ts
 */
import assert from "node:assert/strict";
import { createECDH } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import postgres from "postgres";
import { seal } from "../src/server/secret-box";
import type { PinnedDeps } from "../src/server/net/pinned-request";
import { sendDuePush } from "./push-send";

const skip = !process.env.DATABASE_URL;
const sql = skip ? (null as never) : postgres(process.env.DATABASE_URL!, { max: 3 });
after(async () => { await sql?.end(); });

const ec = createECDH("prime256v1");
ec.generateKeys();
const vapid = { publicKey: ec.getPublicKey().toString("base64url"), privateKey: ec.getPrivateKey().toString("base64url"), subject: "mailto:a@example.com" };

test("push loop: 201 sends; 410 revokes; 429 retries on schedule then fails; closed access and read items are skipped", { skip, timeout: 60_000 }, async () => {
  const tag = `zz-p7-${Date.now()}`;
  let status = 201;
  const bodies: Buffer[] = [];
  const srv = http.createServer((req, res) => { const c: Buffer[] = []; req.on("data", (d) => c.push(d)); req.on("end", () => { bodies.push(Buffer.concat(c)); res.writeHead(status); res.end(); }); });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const port = (srv.address() as AddressInfo).port;
  const pinned: PinnedDeps = { transport: "http", resolve: async () => ["127.0.0.1"], isPublic: () => true, checkUrl: (raw) => { const url = new URL(raw); url.port = String(port); return { ok: true, url, hostname: url.hostname }; } };
  const [ws] = await sql`insert into workspaces (name) values (${`ZZ ${tag}`}) returning id`;
  try {
    const mk = async (n: string, role = "member") => (await sql`insert into users (workspace_id, email, name, role) values (${ws.id}, ${`${n}-${tag}@example.com`}, ${n}, ${role}) returning id`)[0].id as string;
    const [boss, ann, bob] = [await mk("boss", "owner"), await mk("ann"), await mk("bob")];
    const ua = createECDH("prime256v1");
    ua.generateKeys();
    const dev = async (uid: string, n: string) =>
      (await sql`insert into push_subscriptions (workspace_id, user_id, endpoint, p256dh, auth_sealed) values (${ws.id}, ${uid}, ${`https://fcm.googleapis.com/fcm/send/${tag}-${n}`}, ${ua.getPublicKey().toString("base64url")}, ${seal(Buffer.from("0123456789abcdef").toString("base64url"))}) returning id`)[0].id as string;
    const annDev = await dev(ann, "a");
    const bobDev = await dev(bob, "b");
    const note = async (uid: string, src: string, extra: { read?: boolean; page?: string } = {}) =>
      (await sql`insert into notifications (workspace_id, user_id, actor_id, page_id, kind, source_id, read_at, push_state, push_after)
        values (${ws.id}, ${uid}, ${boss}, ${extra.page ?? null}, 'mention', ${`${tag}-${src}`}, ${extra.read ? new Date() : null}, 'pending', now() - interval '1 second') returning id`)[0].id as string;
    const state = async (id: string) => (await sql`select push_state, push_after, params from notifications where id = ${id}`)[0];
    const run = () => sendDuePush(sql, { vapid, pinned });

    // 201: sent, device marked successful, the body is encrypted (the sentence is not visible in it).
    const n1 = await note(ann, "1");
    assert.equal((await run()).sent, 1);
    assert.equal((await state(n1)).push_state, "sent");
    assert.ok(!bodies.at(-1)!.toString().includes("mentioned"));
    assert.ok((await sql`select last_success_at from push_subscriptions where id = ${annDev}`)[0].last_success_at);

    // Read first: skipped, nothing sent.
    const before = bodies.length;
    const n2 = await note(ann, "2", { read: true });
    assert.equal((await run()).skipped, 1);
    assert.equal((await state(n2)).push_state, "skipped");
    assert.equal(bodies.length, before);

    // A page the person cannot open (teamspace they are not in): skipped at send time.
    const [ts] = await sql`insert into teamspaces (workspace_id, name, visibility, created_by) values (${ws.id}, ${`ZZ ${tag}`}, 'private', ${boss}) returning id`;
    const [pg] = await sql`insert into pages (workspace_id, owner_id, created_by, position, title, teamspace_id) values (${ws.id}, null, ${boss}, 'a0', 'ZZ p', ${ts.id}) returning id`;
    const n3 = await note(ann, "3", { page: pg.id });
    await run();
    assert.equal((await state(n3)).push_state, "skipped");

    // 410: the device is revoked once; the item is not left pending.
    status = 410;
    const n4 = await note(bob, "4");
    await run();
    assert.ok((await sql`select revoked_at from push_subscriptions where id = ${bobDev}`)[0].revoked_at);
    assert.notEqual((await state(n4)).push_state, "pending");

    // 429: retried at +30 s, then +2 min, then +10 min, then failed; the device counts the failures.
    status = 429;
    const n5 = await note(ann, "5");
    const t0 = new Date();
    const gaps: number[] = [];
    for (let i = 0; i < 4; i++) {
      const now = new Date(t0.getTime() + i * 3_600_000);
      await sql`update notifications set push_after = ${now} where id = ${n5} and push_state = 'pending'`;
      await sendDuePush(sql, { vapid, pinned, now: () => now });
      const s = await state(n5);
      if (s.push_state === "pending") gaps.push(new Date(s.push_after).getTime() - now.getTime());
    }
    assert.deepEqual(gaps, [30_000, 120_000, 600_000]);
    assert.equal((await state(n5)).push_state, "failed");
    assert.equal((await sql`select failure_count from push_subscriptions where id = ${annDev}`)[0].failure_count, 4);

    // No keys: nothing is touched.
    const n6 = await note(ann, "6");
    assert.deepEqual(await sendDuePush(sql, { vapid: null }), { sent: 0, skipped: 0, retried: 0, failed: 0 });
    assert.equal((await state(n6)).push_state, "pending");
  } finally {
    srv.closeAllConnections();
    srv.close();
    await sql`delete from notifications where workspace_id = ${ws.id}`;
    await sql`delete from push_subscriptions where workspace_id = ${ws.id}`;
    await sql`delete from pages where workspace_id = ${ws.id}`;
    await sql`delete from teamspaces where workspace_id = ${ws.id}`;
    await sql`delete from users where workspace_id = ${ws.id}`;
    await sql`delete from workspaces where id = ${ws.id}`;
  }
});
