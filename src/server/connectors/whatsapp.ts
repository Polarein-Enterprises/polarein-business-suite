/*
 * 7.9 AU-11 WhatsApp Business webhooks in Meta's format. A text from a client whose row has the number and the opt-in ticked is
 * added to a "WhatsApp" section of that client's page. Anything else is not stored: the log line has no number and no text.
 * Receive only: PBS sends no WhatsApp message. Media is never downloaded. No "server-only" import.
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import * as Y from "yjs";
import { translator } from "../../i18n/translator";
import { cappedBytes, isTooLarge } from "../../lib/capped-body";
import { appendToDoc, withDoc, type AppendBlock } from "../collab-append";
import { workspaceMeta } from "../meetings/core";
import { hit } from "../rate-count";
import { logEvent, markFailed, markOk, readSecrets, type Connection } from "./connections";
import { answer, atAddress, claim, clientByPhone, finishClaim, releaseClaim, runsAs } from "./inbound";

const say = translator(undefined, "connectors");

/** Meta batches up to 1000 updates; 3 MB holds them. */
const MAX_BODY = 3 * 1024 * 1024;
const PER_MINUTE = 600;
/** Lines about messages not stored, a minute: a stranger writing a lot does not fill the log. */
const DROPPED_PER_MINUTE = 10;
/** Meta retries for 7 days. */
const MAX_AGE_MS = 8 * 86_400_000;
export const GRAPH = "https://graph.facebook.com/v27.0";

export type WhatsappConfig = { tableId: string; phonePropId: string; optInPropId: string };

const minute = () => new Date(Math.floor(Date.now() / 60_000) * 60_000);
const equal = (a: string, b: string) => timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());

/** X-Hub-Signature-256 over the raw bytes, before anything is parsed. */
export function signedByMeta(appSecret: string, body: Uint8Array, header: string | null): boolean {
  if (!appSecret || !header?.startsWith("sha256=")) return false;
  return equal(header.slice(7), createHmac("sha256", appSecret).update(body).digest("hex"));
}

type Message = { id: string; from: string; at: Date; text: string };
const obj = (v: unknown) => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
const list = (v: unknown) => (Array.isArray(v) ? v.map(obj) : []);
const str = (v: unknown) => (typeof v === "string" ? v : "");
const KINDS = ["image", "audio", "video", "document", "sticker", "location", "contacts"] as const;

/** The incoming messages for this business number. Status updates, reactions and senders without a phone number are left out. */
export function messagesOf(payload: unknown, numberId: string): Message[] {
  const out: Message[] = [];
  if (obj(payload).object !== "whatsapp_business_account") return out;
  for (const change of list(obj(payload).entry).flatMap((e) => list(e.changes))) {
    const value = obj(change.value);
    if (change.field !== "messages" || str(obj(value.metadata).phone_number_id) !== numberId) continue;
    for (const m of list(value.messages)) {
      const id = str(m.id);
      const from = str(m.from);
      const type = str(m.type);
      const at = new Date(Number(m.timestamp) * 1000);
      if (!id || id.length > 200 || !from || Number.isNaN(at.getTime()) || type === "reaction" || type === "system") continue;
      const kind = KINDS.find((k) => k === type);
      const written = type === "text" ? str(obj(m.text).body) : type === "button" ? str(obj(m.button).text) : "";
      const caption = str(obj(m[type]).caption);
      const text = written || [say(`whatsapp.${kind ?? "other"}`), caption].filter(Boolean).join(" ");
      out.push({ id, from, at, text: Array.from(text.replace(/\s+/g, " ").trim()).slice(0, 4000).join("") });
    }
  }
  return out.sort((a, b) => a.at.getTime() - b.at.getTime());
}

const headingText = (block: Y.XmlElement) => {
  const node = block.get(0);
  return node instanceof Y.XmlElement && node.nodeName === "heading" ? node.toArray().map((t) => (t instanceof Y.XmlText ? t.toJSON() : "")).join("") : null;
};

/** Adds the lines at the end of the page's "WhatsApp" section, making the section at the end of the page if there is none. */
export function addToSection(doc: Y.Doc, lines: string[]) {
  const title = say("whatsapp.section");
  const blocks: AppendBlock[] = lines.map((text) => ({ type: "paragraph", text }));
  const group = doc.getXmlFragment("document-store").get(0);
  const all = group instanceof Y.XmlElement ? (group.toArray() as Y.XmlElement[]) : [];
  const start = all.findIndex((b) => headingText(b) === title);
  if (start < 0) return appendToDoc(doc, [{ type: "heading", text: title, level: 2 }, ...blocks]);
  const next = all.findIndex((b, i) => i > start && headingText(b) !== null);
  if (next < 0) return appendToDoc(doc, blocks);
  const made = new Y.Doc();
  appendToDoc(made, blocks);
  (group as Y.XmlElement).insert(next, (made.getXmlFragment("document-store").get(0) as Y.XmlElement).toArray().map((n) => (n as Y.XmlElement).clone()));
  made.destroy();
}

async function store(connection: Connection, messages: Message[]): Promise<Response> {
  const config = connection.config as WhatsappConfig;
  const user = await runsAs(connection, config.tableId);
  if (!user) {
    await markFailed(connection.id, say("log.noAccess"), { revoked: true });
    await logEvent({ connectionId: connection.id, direction: "in", status: "refused", summary: say("log.noAccess") });
    return answer(409, { ok: false, error: say("log.noAccess") });
  }
  const dropped = async (summary: string) => {
    if ((await hit(`whatsapp-dropped:${connection.id}`, minute())) <= DROPPED_PER_MINUTE) await logEvent({ connectionId: connection.id, direction: "in", status: "refused", summary });
  };

  // Grouped by client, so a batch opens each page once.
  const byRow = new Map<string, Message[]>();
  const senders = new Map<string, Awaited<ReturnType<typeof clientByPhone>>>();
  for (const m of messages) {
    if (Date.now() - m.at.getTime() > MAX_AGE_MS) continue;
    if (!senders.has(m.from)) senders.set(m.from, await clientByPhone(connection.workspaceId, config.tableId, config.phonePropId, m.from, config.optInPropId));
    const client = senders.get(m.from);
    if (!client) await dropped(say("log.noOptIn"));
    else if (client.locked) await dropped(say("log.pageLocked"));
    else byRow.set(client.id, [...(byRow.get(client.id) ?? []), m]);
  }

  const { timeZone } = await workspaceMeta(connection.workspaceId);
  const when = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone });
  let failed = false;
  for (const [rowId, all] of byRow) {
    const mine: Message[] = [];
    for (const m of all) {
      const state = await claim(connection.id, `msg:${m.id}`, say("log.receivingMessage"));
      if (state === "mine") mine.push(m);
      else if (state === "busy") failed = true;
    }
    if (!mine.length) continue;
    try {
      await withDoc(rowId, (doc) => addToSection(doc, mine.map((m) => say("whatsapp.line", { time: when.format(m.at), text: m.text }))));
      for (const m of mine) await finishClaim(connection.id, `msg:${m.id}`, say("log.messageAdded"), [rowId]);
      await markOk(connection.id);
    } catch (e) {
      failed = true;
      console.error("[whatsapp] page", (e as Error).name);
      for (const m of mine) await releaseClaim(connection.id, `msg:${m.id}`);
      await markFailed(connection.id, say("log.pageFailed"));
      await logEvent({ connectionId: connection.id, direction: "in", status: "failed", summary: say("log.pageFailed"), rowIds: [rowId] });
    }
  }
  // Meta sends the batch again; what was stored is claimed and not stored twice.
  return failed ? answer(500, { ok: false, error: say("log.failed") }) : answer(200, { ok: true });
}

/** GET /api/connectors/whatsapp/[token]: Meta's check of the address. */
export async function verifyWhatsapp(token: string, request: Request): Promise<Response> {
  const res = await atAddress(token, ["whatsapp"], async (connection) => {
    const q = new URL(request.url).searchParams;
    const secrets = await readSecrets(connection.id);
    if (!secrets?.verifyToken || q.get("hub.mode") !== "subscribe" || !equal(q.get("hub.verify_token") ?? "", secrets.verifyToken)) return null;
    return new Response((q.get("hub.challenge") ?? "").slice(0, 200), { headers: { "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff", "cache-control": "no-store" } });
  });
  return res ?? answer(403, { ok: false, error: say("error.notAccepted") });
}

/** POST /api/connectors/whatsapp/[token]. */
export async function receiveWhatsapp(token: string, request: Request): Promise<Response> {
  const unauthorised = () => answer(401, { ok: false, error: say("error.notAccepted") });
  const res = await atAddress(token, ["whatsapp"], async (connection) => {
    let body: Uint8Array;
    try {
      body = await cappedBytes(request, MAX_BODY);
    } catch (e) {
      return answer(isTooLarge(e) ? 413 : 400, { ok: false, error: say("error.unreadable") });
    }
    const secrets = await readSecrets(connection.id);
    if (!secrets || !signedByMeta(secrets.appSecret ?? "", body, request.headers.get("x-hub-signature-256"))) return unauthorised();
    if ((await hit(`whatsapp-in:${connection.id}`, minute())) > PER_MINUTE) return answer(429, { ok: false, error: say("error.tooMany") });
    let payload: unknown;
    try {
      payload = JSON.parse(new TextDecoder().decode(body));
    } catch {
      return answer(400, { ok: false, error: say("error.unreadable") });
    }
    const messages = messagesOf(payload, connection.externalId ?? "");
    return messages.length ? store(connection, messages) : answer(200, { ok: true });
  });
  return res ?? unauthorised();
}
