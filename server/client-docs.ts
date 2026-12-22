/*
 * 7.6 AC-11: the collab side of a client's derived document (src/lib/client-doc.ts). A client connects to
 * "<pageId>:c:<theirUserId>", never to the page's own document; collab.ts refuses a client on the member document
 * (isClientUser) and refuses anyone but that client on theirs. The derived copy is read-only, never stored, and is
 * refreshed from the live member document whenever it is stored. Lives in the collab process: no "server-only" imports.
 */
import type postgres from "postgres";
import * as Y from "yjs";
import { deriveClientState, needsOf, parseClientDocName, type DeriveInput } from "../src/lib/client-doc";
import { accessNow } from "./access-recheck";

type Sql = ReturnType<typeof postgres>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A client is a guest of a client company (isClient in src/lib/access.ts). Unknown people count as clients: the safe side. */
export async function isClientUser(sql: Sql, userId: string): Promise<boolean> {
  if (!UUID.test(userId)) return true;
  const [u] = await sql<{ role: string; client_company_id: string | null }[]>`select role, client_company_id from users where id = ${userId}`;
  return !u || (u.role === "guest" && u.client_company_id !== null);
}

/** The pages (of `ids`) this client may open: a live share on exactly that page, for them or a group of theirs; never a table or a row. */
export async function openPagesOf(sql: Sql, userId: string, ids: string[]): Promise<Set<string>> {
  const list = ids.filter((i) => UUID.test(i));
  if (!list.length) return new Set();
  const rows = await sql<{ id: string }[]>`
    select p.id from pages p
    left join pages par on par.id = p.parent_id
    where p.id = any(${list}::uuid[]) and p.deleted_at is null and p.kind <> 'database' and (par.kind is null or par.kind <> 'database')
      and p.workspace_id = (select workspace_id from users where id = ${userId})
      and exists (select 1 from page_shares s where s.page_id = p.id and (s.expires_at is null or s.expires_at > now())
        and (s.user_id = ${userId} or s.team_id in (select tm.team_id from team_members tm where tm.user_id = ${userId})))`;
  return new Set(rows.map((r) => r.id));
}

async function inputFor(sql: Sql, state: Uint8Array | null, userId: string): Promise<DeriveInput> {
  const need = needsOf(state);
  const authors = [...need.authors].filter((a) => UUID.test(a));
  const [clients, open] = await Promise.all([
    authors.length ? sql<{ id: string }[]>`select id from users where id = any(${authors}::uuid[]) and role = 'guest' and client_company_id is not null` : [],
    openPagesOf(sql, userId, [...need.pageRefs]),
  ]);
  // A comment by someone who isn't a person (a "visitor:" name from a public link) is never a member's: treat it as a client's.
  const clientIds = new Set<string>([...clients.map((c) => c.id), ...[...need.authors].filter((a) => !UUID.test(a))]);
  return { viewerId: userId, clientIds, openPages: open };
}

/** Fills a freshly created client document from the page's stored state. */
export async function loadClientDoc(sql: Sql, name: string, document: Y.Doc): Promise<void> {
  const cd = parseClientDocName(name);
  if (!cd) throw new Error("Not allowed");
  const [row] = await sql<{ state: Buffer }[]>`select state from page_docs where page_id = ${cd.pageId}`;
  const state = row ? new Uint8Array(row.state) : null;
  Y.applyUpdate(document, deriveClientState(state, await inputFor(sql, state, cd.userId)));
}

/** True while the person still holds a live share on exactly this page and is still an active member of the organisation. */
export async function clientStillAllowed(sql: Sql, userId: string, pageId: string): Promise<boolean> {
  const now = await accessNow(sql, userId, pageId);
  return now.personOk && (await openPagesOf(sql, userId, [pageId])).has(pageId);
}

type Hp = { documents: Map<string, Y.Doc & { connections?: Map<unknown, unknown>; getConnectionsCount?: () => number }> };

/** The page's own document was stored: bring every open client copy of it up to date (new text arrives; a thread already hidden or shown stays so until they reopen). */
export async function refreshClientDocs(sql: Sql, hp: Hp, pageId: string, member: Y.Doc): Promise<void> {
  const open = [...hp.documents].filter(([name]) => parseClientDocName(name)?.pageId === pageId);
  if (!open.length) return;
  const state = Y.encodeStateAsUpdate(member);
  for (const [name, doc] of open) {
    try {
      const cd = parseClientDocName(name)!;
      Y.applyUpdate(doc, deriveClientState(state, await inputFor(sql, state, cd.userId)));
    } catch (e) {
      console.error("[client-docs] refresh", (e as Error).message);
    }
  }
}

type ConnLike = { context?: { userId?: string }; close(e?: { code: number; reason: string }): void };
type Hp2 = { documents: Map<string, { connections: Map<ConnLike, unknown> }> };

/** Every 60 s, and at once when the app announces a change for one person: close client connections whose share is gone. A database error keeps them. */
export function startClientRecheck(sql: Sql, hp: Hp2, every = 60_000) {
  let busy = false;
  const run = async (only?: string) => {
    if (busy && !only) return;
    busy = true;
    try {
      const seen = new Map<string, boolean>();
      for (const [name, doc] of hp.documents) {
        const cd = parseClientDocName(name);
        if (!cd || (only && cd.userId !== only)) continue;
        const key = `${cd.userId}:${cd.pageId}`;
        if (!seen.has(key)) seen.set(key, await clientStillAllowed(sql, cd.userId, cd.pageId).catch(() => true));
        if (!seen.get(key)) for (const conn of doc.connections.keys()) conn.close({ code: 4403, reason: "Your access to this page was removed." });
      }
    } catch (e) {
      console.error("[client-recheck]", (e as Error).message);
    } finally {
      busy = false;
    }
  };
  void sql.listen("pbs_access_changed", (id) => void run(UUID.test(id) ? id : undefined)).catch((e) => console.error("[client-recheck] listen", (e as Error).message));
  return setInterval(() => void run(), every).unref();
}
