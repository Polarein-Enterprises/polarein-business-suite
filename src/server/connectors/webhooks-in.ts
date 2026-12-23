/*
 * 7.9 AU-9 incoming webhooks (docs/spec/7.9-build-plan.md sections 4, 5 and 7). The whole of POST
 * /api/connectors/webhook/[token]: the address is a 256-bit token stored hashed, the body is signed
 * (src/lib/automations/signature.ts) within five minutes, capped at 64 KB and checked before it is parsed, and a call is applied
 * once. The row is written by writeRow as the person who last saved the endpoint. No "server-only" import.
 */
import { translator } from "../../i18n/translator";
import { createHash } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { EVENT_ID_HEADER, SIGNATURE_HEADER, SIGNATURE_WINDOW_S, verifyWebhook } from "../../lib/automations/signature";
import { cappedBytes, isTooLarge } from "../../lib/capped-body";
import { RowWriteError, writeRow } from "../automations/rows";
import { db, schema } from "../db";
import { asSystem, withWorkspace } from "../db/tenant";
import { hit } from "../rate-count";
import { open } from "../secret-box";
import { triggerWorkflowsForWebhook } from "../workflows/engine";
import { cut, logEvent } from "./connections";

const say = translator(undefined, "connectors");

const { webhookEndpoints: E, connectorEvents: ev, workspaces, formRateLimits } = schema;

const MAX_BODY = 64 * 1024;
const PER_MINUTE = 120;
/** Refused calls written to the log in a minute: more are answered the same way but leave no line. */
const BAD_PER_MINUTE = 30;
const TOKEN = /^[A-Za-z0-9_-]{32,100}$/;

export const hashWebhookToken = (token: string) => createHash("sha256").update(token).digest("hex");

type Endpoint = typeof E.$inferSelect;
const answer = (status: number, body: Record<string, unknown>, headers: Record<string, string> = {}) => Response.json(body, { status, headers: { "cache-control": "no-store", ...headers } });
/** The same for an unknown address and a bad signature. */
/** Postgres takes no NUL character in text: such a call can never work, so it is not answered "send it again". */
const hasNul = (v: unknown): boolean => (typeof v === "string" ? v.includes("\0") : !!v && typeof v === "object" && Object.entries(v).some(([k, x]) => hasNul(k) || hasNul(x)));
const unauthorised = () => answer(401, { ok: false, error: say("error.notAccepted") });
const minute = () => new Date(Math.floor(Date.now() / 60_000) * 60_000);

class Replay extends Error {
  constructor(readonly sameId: boolean) {
    super("replay");
  }
}

/** A refused or failed call, on the record (a few a minute at most, so a flood can't fill the log). */
async function note(endpoint: Endpoint, status: "refused" | "failed", summary: string) {
  if ((await hit(`webhook-bad:${endpoint.id}`, minute())) > BAD_PER_MINUTE) return;
  await logEvent({ endpointId: endpoint.id, direction: "in", status, summary });
  await db.update(E).set({ lastError: cut(summary) }).where(eq(E.id, endpoint.id));
}

/** The row an earlier call with this id wrote, if there was one. */
async function seen(endpointId: string, externalId: string) {
  const [line] = await db.select({ rowIds: ev.rowIds }).from(ev).where(and(eq(ev.endpointId, endpointId), eq(ev.externalEventId, externalId), eq(ev.status, "ok")));
  return line ?? null;
}

export async function receiveWebhook(token: string, request: Request): Promise<Response> {
  if (!TOKEN.test(token)) return unauthorised();
  const [found] = await asSystem(() =>
    db.select({ e: E }).from(E).innerJoin(workspaces, and(eq(workspaces.id, E.workspaceId), isNull(workspaces.deletedAt))).where(and(eq(E.tokenHash, hashWebhookToken(token)), eq(E.direction, "in"))),
  );
  if (!found) return unauthorised();
  return withWorkspace(found.e.workspaceId, () => receive(found.e, request));
}

async function receive(endpoint: Endpoint, request: Request): Promise<Response> {
  let body: Uint8Array;
  try {
    body = await cappedBytes(request, MAX_BODY);
  } catch (e) {
    if (!isTooLarge(e)) return answer(400, { ok: false, error: say("error.unreadable") });
    await note(endpoint, "refused", say("log.tooLarge"));
    return answer(413, { ok: false, error: say("log.tooLarge") });
  }
  const signed = endpoint.sealedSecret ? verifyWebhook(open(endpoint.sealedSecret), body, request.headers.get(SIGNATURE_HEADER)) : null;
  if (!signed) {
    await note(endpoint, "refused", say("log.badSignature"));
    return unauthorised();
  }
  if ((await hit(`webhook-in:${endpoint.id}`, minute())) > PER_MINUTE) return answer(429, { ok: false, error: say("error.tooMany") }, { "retry-after": "60" });
  const refuse = async (status: number, summary: string) => {
    await note(endpoint, "refused", summary);
    return answer(status, { ok: false, error: summary });
  };
  if (endpoint.status !== "active") return refuse(409, say("log.paused"));

  let payload: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
    payload = parsed as Record<string, unknown>;
  } catch {
    return refuse(400, say("log.notJson"));
  }
  if (!endpoint.targetTableId) return refuse(422, say("log.noTable"));
  if (!endpoint.createdBy) return refuse(422, say("error.creatorNoAccess"));

  let title: string | undefined;
  const values: Record<string, unknown> = {};
  for (const [from, to] of Object.entries(endpoint.fieldMap)) {
    if (!Object.hasOwn(payload, from)) continue;
    const value = payload[from];
    if (to !== "title") values[to] = value;
    else if (typeof value === "string" || typeof value === "number") title = String(value);
    else return refuse(422, say("log.badTitle"));
  }
  let key: { propId: string; value: unknown } | undefined;
  if (endpoint.keyPropId) {
    const value = values[endpoint.keyPropId];
    if (value === undefined || value === null || value === "") return refuse(422, say("log.noKey"));
    key = { propId: endpoint.keyPropId, value };
  }
  if (title === undefined && !Object.keys(values).length) return refuse(422, say("log.nothingMapped"));
  if (hasNul(title) || hasNul(values)) return refuse(422, say("log.badCharacter"));

  // The sender's id for the event; without one, the signature stands for it.
  const sent = request.headers.get(EVENT_ID_HEADER)?.trim();
  if (sent && sent.length > 200) return refuse(400, say("log.badEventId"));
  const eventId = sent ? `id:${sent}` : `sig:${signed.mac}`;

  /** Applied already: nothing is written again, but the workflows are started (their own key makes that once). */
  const duplicate = async (sameId: boolean) => {
    const line = sameId ? await seen(endpoint.id, eventId) : null;
    if (line?.rowIds[0]) await triggerWorkflowsForWebhook(endpoint.id, { workspaceId: endpoint.workspaceId, rowId: line.rowIds[0], payload, eventId });
    return answer(200, { ok: true, duplicate: true });
  };
  if (await seen(endpoint.id, eventId)) return duplicate(true);

  let rowId: string;
  let created: boolean;
  try {
    ({ rowId, created } = await writeRow({
      workspaceId: endpoint.workspaceId,
      tableId: endpoint.targetTableId,
      actorId: endpoint.createdBy,
      source: { kind: "webhook", id: endpoint.id, label: endpoint.name },
      title,
      values,
      key,
      also: async (tx, r) => {
        const line = await logEvent({ endpointId: endpoint.id, direction: "in", status: "ok", summary: say(r.created ? "log.rowAdded" : "log.rowUpdated"), rowIds: [r.rowId], externalEventId: eventId }, tx);
        if (line === "duplicate") throw new Replay(true);
        // The same signed request with another event id: a signature is good for one call for as long as it is valid at all.
        const [first] = await tx
          .insert(formRateLimits)
          .values({ bucket: `webhook-sig:${endpoint.id}:${signed.mac}`, windowStart: new Date((signed.t + SIGNATURE_WINDOW_S) * 1000), hits: 1 })
          .onConflictDoNothing()
          .returning({ hits: formRateLimits.hits });
        if (!first) throw new Replay(false);
        await tx.update(E).set({ lastOkAt: new Date(), lastError: null, failingSince: null }).where(eq(E.id, endpoint.id));
      },
    }));
  } catch (e) {
    if (e instanceof Replay) return duplicate(e.sameId);
    if (e instanceof RowWriteError) {
      await note(endpoint, "failed", e.message);
      return answer(422, { ok: false, error: e.message });
    }
    console.error("[webhooks] receive", (e as Error).name);
    await note(endpoint, "failed", say("log.failed"));
    return answer(500, { ok: false, error: say("log.failed") });
  }
  try {
    await triggerWorkflowsForWebhook(endpoint.id, { workspaceId: endpoint.workspaceId, rowId, payload, eventId });
  } catch (e) {
    // The row is saved; the sender's retry is a duplicate, which starts the workflows.
    console.error("[webhooks] workflows", (e as Error).name);
    return answer(500, { ok: false, error: say("log.failed") });
  }
  return answer(200, { ok: true, rowId, created });
}
