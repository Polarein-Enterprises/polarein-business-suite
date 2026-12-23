/*
 * 7.9 AU-10, AU-11: works the connector inbox (started by server/connector-inbox.ts in the collab process). One recording at a
 * time for an organisation and a few in all; messages one batch at a time for an organisation, never behind a recording.
 * No "server-only" import: the 7.3 upload pipeline is handed in.
 */
import { rm } from "node:fs/promises";
import { eq } from "drizzle-orm";
import { translator } from "../../i18n/translator";
import { db, schema } from "../db";
import { withWorkspace } from "../db/tenant";
import { claimLine, dueLines, finish, type Line } from "./inbox";
import { alreadyMade, incomingDir, processCall, type Uploads } from "./phone";
import { processMessages } from "./whatsapp";

const say = translator(undefined, "connectors");
const CALLS_AT_ONCE = 3;
const busy = new Set<string>();
const running = new Set<Promise<void>>();
let calls = 0;
/** When each organisation last got a call place. */
const served = new Map<string, number>();
let turn = 0;

/** What a killed process left of a download. Only this loop writes there, so at its start everything there is stray. */
export const clearIncoming = () => rm(incomingDir(), { recursive: true, force: true });

async function work(workspaceId: string, ids: string[], uploads: Uploads) {
  await withWorkspace(workspaceId, async () => {
    const lines: Line[] = [];
    for (const id of ids) {
      const line = await claimLine(id);
      if (line) lines.push(line);
    }
    if (!lines.length) return;
    const [connection] = await db.select().from(schema.connections).where(eq(schema.connections.id, lines[0]!.connectionId));
    if (!connection || connection.status === "disconnected") {
      for (const l of lines) {
      if (l.rowIds[0]) await alreadyMade(l.rowIds[0]); // only a call has one: pieces a killed process left are removed
      await finish(l.id, say("log.disconnected"), undefined, "refused");
    }
      return;
    }
    if (connection.connectorKey === "whatsapp") await processMessages(connection, lines);
    else for (const l of lines) await processCall(connection, l, uploads);
  });
}

/** Starts what is due and has room, without waiting for it. True when it started something. `finished`: a place came free. */
export async function tick(uploads: Uploads, finished?: () => void): Promise<boolean> {
  const due = await dueLines();
  if (!due.length) return false;
  let started = false;
  const start = (slot: string, workspaceId: string, ids: string[], isCall: boolean) => {
    busy.add(slot);
    if (isCall) calls++;
    started = true;
    const job = work(workspaceId, ids, uploads)
      // Names only: an error here can quote a phone number.
      .catch((e) => console.error("[connector-inbox]", (e as Error).name))
      .finally(() => {
        busy.delete(slot);
        if (isCall) calls--;
        running.delete(job);
        finished?.();
      });
    running.add(job);
  };
  const batches = new Map<string, { workspaceId: string; ids: string[] }>();
  // Organisations take turns: whoever waited longest for a place goes first.
  for (const d of [...due].sort((x, y) => (served.get(x.workspaceId) ?? 0) - (served.get(y.workspaceId) ?? 0))) {
    if (d.kind === "whatsapp") {
      const b = batches.get(d.connectionId) ?? { workspaceId: d.workspaceId, ids: [] };
      b.ids.push(d.id);
      batches.set(d.connectionId, b);
    } else if (calls < CALLS_AT_ONCE && !busy.has(`call:${d.workspaceId}`)) (served.set(d.workspaceId, ++turn), start(`call:${d.workspaceId}`, d.workspaceId, [d.id], true));
  }
  for (const b of batches.values()) if (!busy.has(`message:${b.workspaceId}`)) start(`message:${b.workspaceId}`, b.workspaceId, b.ids, false);
  return started;
}

/** Everything due, to the end (tests and one-off runs). */
export async function runDue(uploads: Uploads) {
  do {
    while (await tick(uploads));
    await Promise.all(running);
  } while (await tick(uploads));
  await Promise.all(running);
}
