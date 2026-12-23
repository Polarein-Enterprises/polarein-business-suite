/*
 * 7.9 AU-11 WhatsApp Business webhooks in Meta's format. A text from a client whose row has the number and the opt-in ticked is
 * added to a "WhatsApp" section of that client's page. Anything else is not stored: the log line has no number and no text.
 * Receive only: PBS sends no WhatsApp message. Media is never downloaded. No "server-only" import.
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import * as Y from "yjs";
import { translator } from "../../i18n/translator";
import { cappedBytes, isTooLarge } from "../../lib/capped-body";
import { appendToDoc, withDoc, type AppendBlock } from "../collab-append";
import { db, schema } from "../db";
import { asSystem, withWorkspace } from "../db/tenant";
import { workspaceMeta } from "../meetings/core";
import { hit } from "../rate-count";
import { logEvent, markFailed, markOk, readSecrets, writeSecrets, type Connection } from "./connections";
import { answer, atAddress, clientByPhone, runsAs } from "./inbound";
import { enqueue, failTry, finish, Stop, type Line } from "./inbox";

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

/** Keys saved while PBS still kept the access token are sealed again without it. Run by the collab process at start. */
export async function dropStoredAccessTokens(): Promise<void> {
  const { connections } = schema;
  const rows = await asSystem(() => db.select({ id: connections.id, workspaceId: connections.workspaceId }).from(connections).where(eq(connections.connectorKey, "whatsapp")));
  for (const row of rows)
    await withWorkspace(row.workspaceId, async () => {
      const secrets = await readSecrets(row.id);
      if (!secrets?.accessToken) return;
      const { accessToken: _, ...kept } = secrets;
      await db.transaction((tx) => writeSecrets(tx, row, kept));
    }).catch((e) => console.error("[whatsapp-token]", (e as Error).name));
}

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
      // Meta sends the whole number, country code first, without the +.
      out.push({ id, from: `+${from.replace(/^\+/, "")}`, at, text: Array.from(text.replace(/\s+/g, " ").trim()).slice(0, 4000).join("") });
    }
  }
  return out.sort((a, b) => a.at.getTime() - b.at.getTime());
}

const headingText = (block: Y.XmlElement) => {
  const node = block.get(0);
  return node instanceof Y.XmlElement && node.nodeName === "heading" ? node.toArray().map((t) => (t instanceof Y.XmlText ? t.toJSON() : "")).join("") : null;
};

/** Adds the lines at the end of the page's "WhatsApp" section, making the section at the end of the page if there is none. */
export function addToSection(doc: Y.Doc, lines: { id: string; text: string }[]) {
  const title = say("whatsapp.section");
  const group = doc.getXmlFragment("document-store").get(0);
  // A block's id comes from its message: one already on the page (the answer to an earlier write was lost) is left out.
  const there = new Set<string>();
  if (group instanceof Y.XmlElement) for (const node of group.createTreeWalker((n) => n instanceof Y.XmlElement && n.nodeName === "blockContainer")) there.add((node as Y.XmlElement).getAttribute("id") ?? "");
  const blocks = lines.filter((l) => !there.has(l.id)).map((l) => ({ type: "paragraph", id: l.id, text: l.text }) as AppendBlock);
  if (!blocks.length) return;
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

type Stored = { rowId: string; from: string; at: string; text: string };

/**
 * Keeps only what may be kept: a message from a number no single opted-in row has is not stored at all, not even to wait.
 * The rest waits in the inbox for the collab loop.
 */
async function store(connection: Connection, messages: Message[]): Promise<Response> {
  const config = connection.config as WhatsappConfig;
  const dropped = async (summary: string) => {
    if ((await hit(`whatsapp-dropped:${connection.id}`, minute())) <= DROPPED_PER_MINUTE) await logEvent({ connectionId: connection.id, direction: "in", status: "refused", summary });
  };
  const senders = new Map<string, Awaited<ReturnType<typeof clientByPhone>>>();
  for (const m of messages) {
    if (Date.now() - m.at.getTime() > MAX_AGE_MS) continue;
    if (!senders.has(m.from)) senders.set(m.from, await clientByPhone(connection.workspaceId, config.tableId, config.phonePropId, m.from, config.optInPropId));
    const client = senders.get(m.from);
    if (client === "several") await dropped(say("log.messageManyRows"));
    else if (!client) await dropped(say("log.noOptIn"));
    else if (client.locked) await dropped(say("log.pageLocked"));
    else await enqueue(connection, `msg:${m.id}`, say("log.receivingMessage"), { rowId: client.id, from: m.from, at: m.at.toISOString(), text: m.text } satisfies Stored, m.at);
  }
  return answer(200, { ok: true });
}

/** Stored messages of one connection, run by the inbox loop: access and opt-in are asked again, one page write a client. */
export async function processMessages(connection: Connection, lines: Line[]): Promise<void> {
  const config = connection.config as WhatsappConfig;
  const fail = async (line: Line, message: string) => failTry(connection, line, new Stop(message));
  const user = await runsAs(connection, config.tableId);
  if (!user) {
    await markFailed(connection.id, say("log.noAccess"), { revoked: true });
    for (const l of lines) await fail(l, say("log.noAccess"));
    return;
  }
  const byRow = new Map<string, { line: Line; message: Stored }[]>();
  for (const line of lines) {
    const message = line.work as Stored;
    const client = await clientByPhone(connection.workspaceId, config.tableId, config.phonePropId, message.from, config.optInPropId);
    if (!client || client === "several" || client.id !== message.rowId) await finish(line.id, say(client === "several" ? "log.messageManyRows" : "log.noOptIn"), undefined, "refused");
    else if (client.locked) await finish(line.id, say("log.pageLocked"), undefined, "refused");
    else byRow.set(client.id, [...(byRow.get(client.id) ?? []), { line, message }]);
  }

  const { timeZone } = await workspaceMeta(connection.workspaceId);
  const when = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone });
  for (const [rowId, mine] of byRow) {
    mine.sort((a, b) => a.message.at.localeCompare(b.message.at));
    try {
      await withDoc(rowId, (doc) => addToSection(doc, mine.map(({ line, message: m }) => ({ id: `wa-${createHash("sha256").update(line.key).digest("hex").slice(0, 32)}`, text: say("whatsapp.line", { time: when.format(new Date(m.at)), text: m.text }) }))));
      for (const { line } of mine) await finish(line.id, say("log.messageAdded"), [rowId]);
      await markOk(connection.id);
    } catch (e) {
      console.error("[whatsapp] page", (e as Error).name);
      await markFailed(connection.id, say("log.pageFailed"));
      for (const { line } of mine) await fail(line, say("log.pageFailed"));
    }
  }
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
