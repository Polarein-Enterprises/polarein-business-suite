import { and, eq, lt, sql } from "drizzle-orm";
import { db, schema } from "../db";

const { apiIdempotency: t } = schema;
export const IDEMPOTENCY_TTL_HOURS = 24;

export type IdempotencyStart =
  | { kind: "new" }
  | { kind: "replay"; status: number; body: unknown }
  | { kind: "running" } // the first call hasn't finished: answer 409 CONFLICT, retry shortly
  | { kind: "mismatch" }; // same key, different request: 422 IDEMPOTENCY_MISMATCH

/** Claims (token, key). Run the write only on "new", then call finishIdempotent (or abandonIdempotent on a 5xx so a retry can run). */
export async function startIdempotent(tokenId: string, key: string, fingerprint: string): Promise<IdempotencyStart> {
  await db.delete(t).where(and(eq(t.tokenId, tokenId), eq(t.key, key), lt(t.createdAt, sql`now() - make_interval(hours => ${IDEMPOTENCY_TTL_HOURS})`)));
  const ins = await db.insert(t).values({ tokenId, key, fingerprint, status: "running" }).onConflictDoNothing().returning({ key: t.key });
  if (ins.length) return { kind: "new" };
  const [row] = await db.select().from(t).where(and(eq(t.tokenId, tokenId), eq(t.key, key))).limit(1);
  if (!row) return startIdempotent(tokenId, key, fingerprint); // purged between the two statements
  if (row.fingerprint !== fingerprint) return { kind: "mismatch" };
  if (row.status === "done") return { kind: "replay", status: row.responseStatus ?? 200, body: row.responseBody };
  return { kind: "running" };
}

export const finishIdempotent = (tokenId: string, key: string, status: number, body: unknown) =>
  db.update(t).set({ status: "done", responseStatus: status, responseBody: body as never }).where(and(eq(t.tokenId, tokenId), eq(t.key, key)));

export const abandonIdempotent = (tokenId: string, key: string) => db.delete(t).where(and(eq(t.tokenId, tokenId), eq(t.key, key)));
