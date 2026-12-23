/*
 * R33-2: an open page or recording stops being served once its session has ended (signed out, expired, emergency sign-in
 * over, idle or too old); a renewed sign-in is not thrown out. Skipped without DATABASE_URL; run alone:
 * pnpm exec tsx --env-file=.env --test src/server/session-end.db.test.ts
 */
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import { eq } from "drizzle-orm";
import { WebSocket } from "ws";
import { signStreamToken, verifyStreamToken } from "../lib/meetings/rt-token";
import { signCollabToken, verifyCollabToken } from "../lib/collab-token";
import { meetings, recordings, sessions, transcripts } from "./db/schema";
import { load, makeWorld } from "./search/test-world";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());

test("R33-2: an ended session ends open connections", { skip: !process.env.DATABASE_URL }, async (t) => {
  process.env.COLLAB_SECRET = randomBytes(32).toString("hex");
  const w = await makeWorld();
  const made: string[] = [];
  const session = async (email: string, v: Partial<typeof sessions.$inferInsert> = {}) => {
    const id = createHash("sha256").update(randomBytes(32)).digest("hex");
    await w.db.insert(sessions).values({ id, email, expiresAt: new Date(Date.now() + 86400_000), ...v });
    made.push(id);
    return id;
  };
  const sql = (globalThis as unknown as { sql: never }).sql;
  try {
    const page = await w.mk({});
    await t.test("tokens carry the session", () => {
      const s = "a".repeat(64);
      assert.equal(verifyCollabToken(signCollabToken({ u: "u", n: "n", p: page.id, l: "edit", s }, process.env.COLLAB_SECRET!), process.env.COLLAB_SECRET!)?.s, s);
      assert.equal(verifyStreamToken(signStreamToken({ userId: "u", name: "n", meetingId: page.id, level: "edit", role: "watch", session: s }), page.id)?.session, s);
    });

    await t.test("collab: ended sessions close, live and renewed ones stay", async () => {
      const { recheckHocuspocus } = load<{ recheckHocuspocus: typeof import("../../server/access-recheck").recheckHocuspocus }>("../../server/access-recheck");
      const old = new Date(Date.now() - 400 * 86400_000);
      const ids = {
        live: await session(w.member.email),
        expired: await session(w.member.email, { expiresAt: new Date(Date.now() - 1000), emergency: true }),
        signedOut: "f".repeat(64),
        idle: await session(w.member.email, { lastSeen: old }),
        tooOld: await session(w.member.email, { createdAt: old }),
      };
      const closed: Record<string, number> = {};
      const conn = (name: string, s?: string) => ({ context: { userId: w.member.id, level: "edit" as const, session: s }, readOnly: false, close: (e?: { code: number }) => void (closed[name] = e?.code ?? 0) });
      const conns = [...Object.entries(ids).map(([n, s]) => conn(n, s)), conn("untracked")];
      // A client's derived copy has a name the page check skips: the session check still applies.
      const client = conn("clientCopy", ids.expired);
      const hp = { documents: new Map([[page.id, { connections: new Map(conns.map((c) => [c, 0])) }], [`${page.id}:c:${w.guest.id}`, { connections: new Map([[client, 0]]) }]]) };
      await recheckHocuspocus(sql, hp);
      assert.deepEqual(closed, { expired: 4401, signedOut: 4401, idle: 4401, tooOld: 4401, clientCopy: 4401 });
    });

    await t.test("realtime: a socket of an ended session is closed with a code the recorder retries", async () => {
      const m = await w.mk({ kind: "meeting" });
      await w.db.insert(meetings).values({ id: m.id, workspaceId: w.A.id, ownerUserId: w.owner.id, createdBy: w.owner.id, status: "recording", mode: "in_person", language: "en", heldAt: new Date() } as never);
      await w.db.insert(transcripts).values({ meetingId: m.id, provider: "dev-fake", language: "en" } as never);
      await w.db.insert(recordings).values({ meetingId: m.id, kind: "live_mic", status: "open", channels: ["mic"], startedAt: new Date() } as never);
      const { startRealtime, recheckSockets } = load<typeof import("../../server/realtime")>("../../server/realtime");
      const server = startRealtime(0);
      await once(server, "listening");
      const id = await session(w.owner.email);
      const token = signStreamToken({ userId: w.owner.id, name: "o", meetingId: m.id, level: "full", role: "watch", session: id });
      const ws = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}/rt/meetings/${m.id}?token=${token}`);
      try {
        await once(ws, "message");
        await recheckSockets();
        assert.equal(ws.readyState, WebSocket.OPEN, "a live session stays");
        await w.db.delete(sessions).where(eq(sessions.id, id));
        const closing = once(ws, "close");
        await recheckSockets();
        const [code] = await Promise.race([closing, new Promise<number[]>((r) => setTimeout(() => r([0]), 3000))]);
        assert.equal(code, 4401);
      } finally {
        ws.terminate();
        server.close();
      }
    });
  } finally {
    for (const id of made) await w.db.delete(sessions).where(eq(sessions.id, id));
    await w.cleanup().catch((e) => console.error("cleanup", e.message));
  }
});
