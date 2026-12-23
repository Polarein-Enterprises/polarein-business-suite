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
 * has left. Editors are the people (user ids from the signed token) whose connections changed the doc since the last
 * snapshot. Restores come in as ordinary changes from src/server/live-doc.ts.
 * Versions older than the workspace's "workspace.historyDays" are deleted at each snapshot (0 keeps all).
 * ponytail: pruned per page when it is next snapshotted, so an idle page keeps its old versions; a daily
 * sweep over page_versions if that matters. No thinning (hourly, then daily) yet.
 */
import "./sentry";
import { Server } from "@hocuspocus/server";
import postgres from "postgres";
import * as Y from "yjs";
import { readWorkspaceSettings } from "../src/lib/appearance";
import { parseClientDocName } from "../src/lib/client-doc";
import { verifyCollabToken } from "../src/lib/collab-token";
import { assertStrongSecret } from "../src/lib/secret-check";
import { assertProductionConfig } from "../src/lib/startup-check";
import { assertRowSecurity } from "../src/server/db/rls-check";
import { STAT_SQL, statParams } from "../src/lib/page-events";
import { isClientUser, loadClientDoc, refreshClientDocs } from "./client-docs";
import { syncActionDone } from "./meeting-actions-sync";
import { notifyMentions } from "./notify-mentions";
import { notifyComments } from "./notify-comments";
import { recordComments } from "../src/server/automations/events";

const sql = postgres(process.env.DATABASE_URL ?? "postgres://localhost:5432/pbs", { max: 5 });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SNAPSHOT_EVERY = Number(process.env.PBS_SNAPSHOT_EVERY_MS ?? 5 * 60_000);
assertProductionConfig();
const SECRET = assertStrongSecret("COLLAB_SECRET", process.env.COLLAB_SECRET); // collab refuses every connection without it
const MAX_MESSAGE_BYTES = Number(process.env.COLLAB_MAX_MESSAGE_MB ?? 16) * 1024 * 1024; // one websocket message, enforced before sign-in

type Track = { lastSnapshot: number; dirty: boolean; /** user ids of the editors since the last snapshot */ editors: Set<string>; /** user ids with edits not yet counted in page_stats (7.4) */ uids: Set<string>; state?: Buffer; timer?: ReturnType<typeof setTimeout> };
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
  const ids = [...t.editors];
  t.dirty = false;
  t.editors.clear();
  t.lastSnapshot = Date.now();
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

const server = new Server({
  address: process.env.COLLAB_HOST ?? "127.0.0.1", // 0.0.0.0 to reach it from other devices on the network
  port: Number(process.env.COLLAB_PORT ?? 1234),
  debounce: 2000,
  maxDebounce: 10000,
  quiet: true,
  websocketOptions: { maxPayload: MAX_MESSAGE_BYTES },
  async onAuthenticate({ documentName, token, connectionConfig }) {
    // 7.6 AC-11: a client's own copy is "<page>:c:<client>"; clients never get the page's own document (the comments inside it are internal).
    const copy = parseClientDocName(documentName);
    if (!UUID.test(documentName) && !copy) throw new Error("Unknown page");
    const pageId = copy?.pageId ?? documentName;
    const claims = verifyCollabToken(token, SECRET);
    if (!claims || claims.p !== pageId) throw new Error("Not allowed");
    if (copy) {
      if (claims.c !== true || claims.svc || claims.u !== copy.userId || !(await isClientUser(sql, claims.u))) throw new Error("Not allowed");
      connectionConfig.readOnly = true; // a client never writes a document: comments go through the server (src/server/client-comments.ts)
    } else if (!claims.svc && (claims.c === true || (await isClientUser(sql, claims.u)))) throw new Error("Not allowed");
    else if (claims.l === "view" || claims.l === "comment") connectionConfig.readOnly = true;
    const [page] = await sql`select deleted_at from pages where id = ${pageId}`;
    if (!page) throw new Error("Unknown page");
    if (page.deleted_at) throw new Error("Page is in Trash");
    return { userId: claims.u, level: claims.l, service: claims.svc ?? null, client: claims.c === true, session: claims.s };
  },
  async onLoadDocument({ documentName, document }) {
    if (parseClientDocName(documentName)) return void (await loadClientDoc(sql, documentName, document)); // derived copy: never stored, never snapshotted
    const [row] = await sql`select state from page_docs where page_id = ${documentName}`;
    if (row) Y.applyUpdate(document, new Uint8Array(row.state));
    const [last] = await sql`select max(created_at) as at from page_versions where page_id = ${documentName}`;
    track(documentName).lastSnapshot = last?.at ? new Date(last.at).getTime() : 0;
    return document;
  },
  async onChange({ documentName, context }) {
    if (parseClientDocName(documentName)) return;
    const t = track(documentName);
    t.dirty = true;
    // 7.4 analytics: who edited. Service clients (comments, restores) record their own event in the app.
    const c = context as { userId?: string; service?: string | null } | undefined;
    if (c?.userId && !c.service && UUID.test(c.userId)) {
      t.uids.add(c.userId);
      t.editors.add(c.userId); // from the signed token, never from awareness, which any client can set to any name
    }
  },
  async onStoreDocument({ documentName, document }) {
    if (parseClientDocName(documentName)) return;
    const state = Buffer.from(Y.encodeStateAsUpdate(document));
    await sql`
      insert into page_docs (page_id, state, updated_at) values (${documentName}, ${state}, now())
      on conflict (page_id) do update set state = excluded.state, updated_at = now()`;
    const t = track(documentName);
    t.state = state;
    const editor = [...t.editors][0] ?? null;
    await sql`update pages set last_edited_at = now(), updated_at = now(), last_edited_by = coalesce(${editor}::uuid, last_edited_by) where id = ${documentName}`;
    // 7.4 page analytics: one counted edit per person per 5-minute stretch (src/lib/page-events.ts). Never fails the save.
    const uids = [...t.uids];
    t.uids.clear();
    for (const u of uids) await sql.unsafe(STAT_SQL.edit, statParams(documentName, u, "edit")).catch((e) => console.error("[analytics]", e));
    // WS-7 mention notifications (server/notify-mentions.ts). A failed notice must never fail the save.
    await notifyMentions(sql, documentName, document).catch((e) => console.error("[mentions]", e));
    // 7.7 comment alerts: new threads and replies notify the people they concern (server/notify-comments.ts).
    await notifyComments(sql, documentName, document).catch((e) => console.error("[comments]", e));
    // 7.9 comments on rows of watched tables become events (webhooks send them).
    await recordComments(documentName, document).catch((e) => console.error("[outbox-comments]", e));
    // 7.3 a ticked action item on a meeting's notes page is done in its Action items tab (server/meeting-actions-sync.ts).
    await syncActionDone(sql, documentName, document).catch((e) => console.error("[actions]", e));
    await refreshClientDocs(sql, server.hocuspocus as never, documentName, document); // 7.6: open client copies follow the page
    // Everyone has left: the session is idle, keep what they did. Otherwise throttle.
    if (document.getConnectionsCount() === 0) await snapshot(documentName);
    else await scheduleSnapshot(documentName);
  },
  // The last person left with no store pending (their edits were already stored): take the idle snapshot now.
  async onDisconnect({ documentName, document, instance }) {
    if (parseClientDocName(documentName)) return;
    const id = `onStoreDocument-${documentName}`;
    if (document.getConnectionsCount() === 0 && !instance.debouncer.isDebounced(id) && !instance.debouncer.isCurrentlyExecuting(id)) await snapshot(documentName);
  },
  async afterUnloadDocument({ documentName }) {
    if (parseClientDocName(documentName)) return;
    const t = tracks.get(documentName);
    if (t && !t.timer) tracks.delete(documentName);
  },
});

await assertRowSecurity(sql); // 7.8 GP-1: only with PBS_RLS=1
await server.listen();
console.log(`collab listening on ws://${process.env.COLLAB_HOST ?? "127.0.0.1"}:${server.address.port}`);
(await import("./reminders")).startReminders(sql); // 4C: @remind and date reminders, every 60 s (server/reminders.ts)
(await import("./recurrence")).startRecurrence(); // 7.2.18: recurring rows, every 60 s (server/recurrence.ts)
(await import("./forms-opening")).startFormOpening(sql); // PRD forms: scheduled opening + notification, every 60 s (server/forms-opening.ts)
(await import("./meetings-worker")).startMeetingsWorker(); // 7.3: meeting jobs (summaries, audio, uploads), server/meetings-worker.ts
(await import("./stt/bot-stt")).startBotStt(); // 7.3 MT-23: speech door for the Polarein Notetaker bot service (off without NOTETAKER_STT_TOKEN)
(await import("./realtime")).startRealtime(); // 7.3: live meeting audio gateway on REALTIME_PORT (server/realtime.ts)
// Live transcript only: keep the Whisper model loaded from the start, so the first live words are not delayed by loading it. Otherwise it starts when a meeting is transcribed.
if (process.env.MEETINGS_LIVE_TRANSCRIPT === "1") void import("./stt/whisper-server").then(async (w) => (await import("./stt/whisper")).whisperAvailable() && w.serverPossible() && w.ensureServer().then(() => console.log("whisper-server ready"), (e) => console.warn("[whisper] not started:", String(e.message).slice(0, 160))));
(await import("./calendar-sync")).startCalendarSync(); // 7.4: Google events in, every few minutes (server/calendar-sync.ts)
(await import("./calendar-push")).startCalendarPush(); // 7.4: table dates out to shared Google calendars (server/calendar-push.ts)
(await import("./google-sweep")).startGoogleSweep(); // 7.5 GW-2: daily Google purge (03:00) and connection sweep (03:30), server/google-sweep.ts
(await import("./drive-moves")).startDriveMoves(); // 7.5 GW-13: Move to Drive / Copy to app jobs (server/drive-moves.ts)
(await import("./access-recheck")).startAccessRecheck(sql, server.hocuspocus); // 7.6 AC-15: open connections re-checked every 60 s and on removal (server/access-recheck.ts)
(await import("./access-sweep")).startAccessSweep(sql); // 7.6: nightly sweep of old shares, link redemptions, rate-limit rows (server/access-sweep.ts)
(await import("./client-docs")).startClientRecheck(sql, server.hocuspocus as never); // 7.6 AC-11: clients' derived copies are closed when their share is gone (server/client-docs.ts)
// 7.7: search index, notify loops, push, email, digests, API purge. Each start is isolated: one failing never stops collab or the others.
const start = (name: string, fn: () => unknown) => void Promise.resolve().then(fn).catch((e) => console.error(`[${name}] not started:`, e));
start("search-index", async () => (await import("./search-index")).startSearchIndex()); // phase 3: search index passes and nightly sweep (server/search-index.ts)
start("notify-events", async () => (await import("./notify-events")).startNotifyEvents(sql)); // phase 5: assignments, delivery evaluator, purge (server/notify-events.ts)
start("push-send", async () => (await import("./push-send")).startPushSend(sql)); // phase 7: web push (server/push-send.ts)
start("email-send", async () => (await import("./email-send")).startEmailSend(sql)); // phase 8: alert emails (needs APP_URL, APP_SECRET)
start("digests", async () => (await import("./email-send")).startDigests(sql)); // phase 8: daily digests
start("api-purge", async () => (await import("./api-purge")).startApiPurge(sql)); // phase 9a: old API call log and idempotency rows (server/api-purge.ts)
// 7.8: the server checks' heartbeat, invitation expiry, workspace exports, purge of deleted organisations (off without PBS_PURGE=1), Trash retention (default Never)
start("heartbeat", async () => (await import("./heartbeat")).startHeartbeat(sql));
start("invitation-expiry", async () => (await import("./invitation-expiry")).startInvitationExpiry());
start("export-jobs", async () => (await import("./export-jobs")).startExportJobs(sql));
start("workspace-purge", async () => (await import("./export-jobs")).startWorkspacePurge(sql));
start("view-indexes", async () => (await import("./view-indexes")).startViewIndexes(sql)); // 7.2: indexes for large tables' filtered and sorted fields (server/view-indexes.ts)
start("table-work", async () => (await import("./table-work")).startTableWork()); // 7.2: finishes cut-off work on big tables (server/table-work.ts)
start("automations", async () => (await import("./automations")).startAutomations()); // 7.9: row events, alerts, webhooks, workflows
start("removed-voices", async () => {
  const { dropRemovedVoices } = await import("../src/server/meetings/voice-removed");
  // 7.3 MT-21: also people removed before removal deleted the profile; then daily, for any that failed.
  await dropRemovedVoices();
  setInterval(() => void dropRemovedVoices().catch((e) => console.error("[voice-removed]", (e as Error).name)), 86_400_000).unref();
});
start("connector-inbox", async () => (await import("./connector-inbox")).startConnectorInbox()); // 7.9: incoming calls and WhatsApp messages (server/connector-inbox.ts)
start("whatsapp-token", async () => (await import("../src/server/connectors/whatsapp")).dropStoredAccessTokens()); // 7.9: access tokens saved earlier are removed
start("trash-retention", async () => (await import("./trash-retention")).startTrashRetention());
