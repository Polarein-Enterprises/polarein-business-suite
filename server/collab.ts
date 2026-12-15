/*
 * Co-editing server (Hocuspocus). Each page body is one Yjs document named by its page id and
 * stored in page_docs (v2 spec: Yjs is the source of truth from day one, DR-3).
 * Auth (7.6): every connection carries a short-lived token the Next app signs after its access check
 * (src/lib/collab-token.ts, secret COLLAB_SECRET). View and comment connections are read-only: comment-level
 * people write threads through a server action (src/server/share-actions.ts commentOp), which joins as a
 * service client. Access is checked when a connection opens; a share removed later applies on reconnect.
 *
 * Page history (WS-10): each store may also snapshot the state into page_versions, at most once per
 * 5 minutes per page (the last edits of a burst land when the 5 minutes are up) plus once when everyone
 * has left. Editors are the people (awareness user names) whose connections changed the doc since the last
 * snapshot. Restores come in as ordinary changes from src/server/live-doc.ts.
 * Versions older than the workspace's "workspace.historyDays" are deleted at each snapshot (0 keeps all).
 * ponytail: pruned per page when it is next snapshotted, so an idle page keeps its old versions; a daily
 * sweep over page_versions if that matters. No thinning (hourly, then daily) yet.
 * ponytail: editors are matched to users by name, because connections carry no user id until sign-in (7.6).
 */
import { Server, type Connection, type Document } from "@hocuspocus/server";
import postgres from "postgres";
import * as Y from "yjs";
import { readWorkspaceSettings } from "../src/lib/appearance";
import { verifyCollabToken } from "../src/lib/collab-token";
import { EVENT_UPSERT_SQL, eventParams } from "../src/lib/page-events";
import { notifyMentions } from "./notify-mentions";

const sql = postgres(process.env.DATABASE_URL ?? "postgres://localhost:5432/pbs", { max: 5 });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SNAPSHOT_EVERY = Number(process.env.PBS_SNAPSHOT_EVERY_MS ?? 5 * 60_000);
const SECRET = process.env.COLLAB_SECRET ?? "";
if (SECRET.length < 32 || SECRET.startsWith("change-me")) throw new Error("Set COLLAB_SECRET in .env (openssl rand -hex 32); collab refuses every connection without it.");

type Track = { lastSnapshot: number; dirty: boolean; editors: Set<string>; /** user ids with edits not yet written to page_events (7.4) */ uids: Set<string>; /** comment ids already seen in the doc (7.4) */ comments?: Set<string>; state?: Buffer; timer?: ReturnType<typeof setTimeout> };
const tracks = new Map<string, Track>();
const track = (name: string) => {
  let t = tracks.get(name);
  if (!t) tracks.set(name, (t = { lastSnapshot: 0, dirty: false, editors: new Set(), uids: new Set() }));
  return t;
};

async function snapshot(name: string) {
  const t = track(name);
  clearTimeout(t.timer);
  t.timer = undefined;
  if (!t.dirty || !t.state) return;
  const names = [...t.editors];
  t.dirty = false;
  t.editors.clear();
  t.lastSnapshot = Date.now();
  const ids = names.length ? (await sql`select id from users where name = any(${names})`).map((r) => r.id as string) : [];
  await sql`insert into page_versions (page_id, state, editor_ids) values (${name}, ${t.state}, ${ids}::uuid[])`;
  // Retention (5A): Settings ▸ Workspace ▸ Page history, 0 keeps all. Read at every snapshot, so a new value applies at the next one.
  const [ws] = await sql`select w.settings from workspaces w join pages p on p.workspace_id = w.id where p.id = ${name}`;
  const days = Number(readWorkspaceSettings(ws?.settings)["workspace.historyDays"] ?? 0);
  if (days > 0) await sql`delete from page_versions where page_id = ${name} and created_at < now() - make_interval(days => ${days}::int)`;
}

/** Throttled snapshot: now if 5 minutes have passed since the last one, else once they have. */
function scheduleSnapshot(name: string) {
  const t = track(name);
  const wait = t.lastSnapshot + SNAPSHOT_EVERY - Date.now();
  if (wait <= 0) return snapshot(name);
  t.timer ??= setTimeout(() => void snapshot(name).catch((e) => console.error("[snapshot]", e)), wait);
}

/** Every comment in the page's threads: its id and author (BlockNote's YjsThreadStore layout). */
function commentsIn(document: Document): { id: string; userId: unknown }[] {
  const out: { id: string; userId: unknown }[] = [];
  document.getMap<any>("threads").forEach((thread: any) => thread?.get?.("comments")?.forEach?.((c: any) => out.push({ id: String(c.get("id")), userId: c.get("userId") })));
  return out;
}

/** Names of the people behind the connection that made a change (its awareness states). */
function editorNames(document: Document, connection: Connection | undefined): string[] {
  const states = document.awareness.getStates();
  return [...(connection ? (document.connections.get(connection)?.clients ?? []) : [])].flatMap((id) => {
    const name = (states.get(id) as { user?: { name?: unknown } } | undefined)?.user?.name;
    return typeof name === "string" && name ? [name] : [];
  });
}

const server = new Server({
  address: process.env.COLLAB_HOST ?? "127.0.0.1", // 0.0.0.0 to reach it from other devices on the network
  port: Number(process.env.COLLAB_PORT ?? 1234),
  debounce: 2000,
  maxDebounce: 10000,
  quiet: true,
  async onAuthenticate({ documentName, token, connectionConfig }) {
    if (!UUID.test(documentName)) throw new Error("Unknown page");
    const claims = verifyCollabToken(token, SECRET);
    if (!claims || claims.p !== documentName) throw new Error("Not allowed");
    if (claims.l === "view" || claims.l === "comment") connectionConfig.readOnly = true;
    const [page] = await sql`select deleted_at from pages where id = ${documentName}`;
    if (!page) throw new Error("Unknown page");
    if (page.deleted_at) throw new Error("Page is in Trash");
    return { userId: claims.u, level: claims.l, service: claims.svc ?? null };
  },
  async onLoadDocument({ documentName, document }) {
    const [row] = await sql`select state from page_docs where page_id = ${documentName}`;
    if (row) Y.applyUpdate(document, new Uint8Array(row.state));
    const [last] = await sql`select max(created_at) as at from page_versions where page_id = ${documentName}`;
    track(documentName).comments = new Set(commentsIn(document).map((c) => c.id));
    track(documentName).lastSnapshot = last?.at ? new Date(last.at).getTime() : 0;
    return document;
  },
  async onChange({ documentName, document, connection, context }) {
    const t = track(documentName);
    t.dirty = true;
    // 7.4 analytics: who edited. Service clients (comments, restores) record their own event in the app.
    const c = context as { userId?: string; service?: string | null } | undefined;
    if (c?.userId && !c.service && UUID.test(c.userId)) t.uids.add(c.userId);
    for (const n of editorNames(document, connection)) t.editors.add(n);
  },
  async onStoreDocument({ documentName, document }) {
    const state = Buffer.from(Y.encodeStateAsUpdate(document));
    await sql`
      insert into page_docs (page_id, state, updated_at) values (${documentName}, ${state}, now())
      on conflict (page_id) do update set state = excluded.state, updated_at = now()`;
    const t = track(documentName);
    t.state = state;
    const [editor] = t.editors.size ? await sql`select id from users where name = any(${[...t.editors]}) limit 1` : [];
    await sql`update pages set last_edited_at = now(), updated_at = now(), last_edited_by = coalesce(${editor?.id ?? null}::uuid, last_edited_by) where id = ${documentName}`;
    // 7.4 page analytics: one edit row per person, folded while they keep editing (src/lib/page-events.ts). Never fails the save.
    const uids = [...t.uids];
    t.uids.clear();
    for (const u of uids) await sql.unsafe(EVENT_UPSERT_SQL, eventParams(documentName, u, "edit", { body: true })).catch((e) => console.error("[analytics]", e));
    // 7.4: comments added since the last store, by whoever wrote them (editors write the doc directly, others through the app).
    if (t.comments) {
      for (const c of commentsIn(document)) {
        if (t.comments.has(c.id)) continue;
        t.comments.add(c.id);
        if (typeof c.userId === "string" && UUID.test(c.userId)) await sql`insert into page_events (page_id, user_id, kind) values (${documentName}, ${c.userId}, 'comment')`.catch((e) => console.error("[analytics]", e));
      }
    }
    // WS-7 mention notifications (server/notify-mentions.ts). A failed notice must never fail the save.
    await notifyMentions(sql, documentName, document).catch((e) => console.error("[mentions]", e));
    // Everyone has left: the session is idle, keep what they did. Otherwise throttle.
    if (document.getConnectionsCount() === 0) await snapshot(documentName);
    else await scheduleSnapshot(documentName);
  },
  // The last person left with no store pending (their edits were already stored): take the idle snapshot now.
  async onDisconnect({ documentName, document, instance }) {
    const id = `onStoreDocument-${documentName}`;
    if (document.getConnectionsCount() === 0 && !instance.debouncer.isDebounced(id) && !instance.debouncer.isCurrentlyExecuting(id)) await snapshot(documentName);
  },
  async afterUnloadDocument({ documentName }) {
    const t = tracks.get(documentName);
    if (t && !t.timer) tracks.delete(documentName);
  },
});

await server.listen();
console.log(`collab listening on ws://${process.env.COLLAB_HOST ?? "127.0.0.1"}:${server.address.port}`);
(await import("./reminders")).startReminders(sql); // 4C: @remind and date reminders, every 60 s (server/reminders.ts)
(await import("./recurrence")).startRecurrence(); // 7.2.18: recurring rows, every 60 s (server/recurrence.ts)
(await import("./meetings-worker")).startMeetingsWorker(); // 7.3: meeting jobs (summaries, audio, uploads), server/meetings-worker.ts
(await import("./realtime")).startRealtime(); // 7.3: live meeting audio gateway on REALTIME_PORT (server/realtime.ts)
