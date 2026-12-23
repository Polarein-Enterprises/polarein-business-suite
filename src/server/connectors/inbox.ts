/*
 * 7.9 AU-10, AU-11: the inbox of incoming calls and messages. Each is stored (sealed) on its connector_events line before the
 * provider is answered, and worked on by the collab loop (inbox-run.ts) with a claim and retries, so a restart or an outage
 * loses nothing. The stored event is cleared as soon as it is done. No "server-only" import.
 */
import { and, eq, isNotNull, lt, lte, ne, sql } from "drizzle-orm";
import { translator } from "../../i18n/translator";
import { db, schema } from "../db";
import { asSystem } from "../db/tenant";
import { open, seal } from "../secret-box";
import { cut, tellAdmins, type Connection } from "./connections";

const { connectorEvents: ev } = schema;
const say = translator(undefined, "connectors");

/** Waits after the 1st, 2nd… failed try; the try after the last wait is the final one. */
const BACKOFF = [60_000, 300_000, 900_000, 3_600_000, 21_600_000];
/** A claimed line comes back after this long if the process working on it died. */
const LEASE_MS = 15 * 60_000;
/** A given-up event is kept this long, then only its log line stays. */
const KEEP_FAILED_MS = 7 * 86_400_000;

/**
 * A plain sentence for the log. `final`: no later try can help. `quiet`: nothing is wrong (a call with no recording), so the
 * last try ends without a notice.
 */
export class Stop extends Error {
  constructor(message: string, readonly how: { final?: boolean; quiet?: boolean } = {}) {
    super(message);
  }
}

export type Line = { id: string; workspaceId: string; connectionId: string; key: string; attempts: number; rowIds: string[]; work: unknown };

/** "duplicate": this call or message is waiting or done already. `at` orders the work (a message's own time). */
export async function enqueue(connection: Connection, key: string, summary: string, work: object, at = new Date()): Promise<"new" | "duplicate"> {
  const now = Date.now();
  const added = await db
    .insert(ev)
    .values({ workspaceId: connection.workspaceId, connectionId: connection.id, direction: "in", status: "ok", summary: cut(summary), externalEventId: key, work: seal(JSON.stringify(work)), nextAt: new Date(Math.min(now, at.getTime())) })
    .onConflictDoNothing()
    .returning({ id: ev.id });
  return added.length ? "new" : "duplicate";
}

export type Due = { id: string; workspaceId: string; connectionId: string; key: string; kind: string };

/**
 * Lines due now, of every organisation (the loop takes each one inside its own): the oldest few of each connection, so one
 * with a long queue never hides the others. Messages are cheap and come in bursts, so more of them.
 */
export async function dueLines(): Promise<Due[]> {
  const rows = await asSystem(() =>
    db.execute<Due>(sql`
      select id, "workspaceId", "connectionId", key, kind from (
        select e.id, e.workspace_id as "workspaceId", e.connection_id as "connectionId", e.external_event_id as key, c.connector_key as kind, e.next_at,
          row_number() over (partition by e.connection_id order by e.next_at, e.id) as n
        from connector_events e join connections c on c.id = e.connection_id
        where e.work is not null and e.next_at <= now()
      ) due
      where n <= case when kind = 'whatsapp' then 50 else 5 end
      order by n, next_at, id
      limit 1000`),
  );
  return [...rows];
}

/** Takes the line for this process, or null when another has it. Counts the try at once, so a crash counts too. */
export async function claimLine(id: string): Promise<Line | null> {
  const [row] = await db
    .update(ev)
    .set({ attempts: sql`${ev.attempts} + 1`, nextAt: new Date(Date.now() + LEASE_MS) })
    .where(and(eq(ev.id, id), isNotNull(ev.work), lte(ev.nextAt, new Date())))
    .returning();
  if (!row) return null;
  // Each try of this one took the process down with it: stop, or it would come back for ever.
  if (row.attempts > BACKOFF.length + 1) {
    await db.update(ev).set({ status: "failed", summary: say("error.gaveUp"), nextAt: null }).where(eq(ev.id, id));
    return null;
  }
  let work: unknown = null;
  try {
    work = JSON.parse(open(row.work!));
  } catch {
    await finish(id, say("error.secretsUnreadable"), [], "failed");
    return null;
  }
  return { id, workspaceId: row.workspaceId, connectionId: row.connectionId!, key: row.externalEventId!, attempts: row.attempts, rowIds: row.rowIds, work };
}

/** Noted as soon as something is made for a line, so a later try can find and replace it. */
export async function noteRows(id: string, rowIds: string[]) {
  await db.update(ev).set({ rowIds }).where(eq(ev.id, id));
}

export async function finish(id: string, summary: string, rowIds?: string[], status: "ok" | "refused" | "failed" = "ok") {
  await db.update(ev).set({ status, summary: cut(summary), work: null, nextAt: null, ...(rowIds ? { rowIds } : {}) }).where(eq(ev.id, id));
}

/** A try failed: later again, or after the last one the line turns "failed" and the owners and admins are told. */
export async function failTry(connection: Connection, line: Line, error: Stop) {
  const wait = error.how.final ? undefined : BACKOFF[line.attempts - 1];
  if (wait !== undefined) return void (await db.update(ev).set({ summary: cut(error.message), nextAt: new Date(Date.now() + wait) }).where(eq(ev.id, line.id)));
  if (error.how.quiet) return finish(line.id, error.message, undefined, "refused");
  await db.transaction(async (tx) => {
    // The sealed event stays a week. A "failed" line no longer counts as seen, so the provider may send it again.
    await tx.update(ev).set({ status: "failed", summary: cut(error.message), nextAt: null, at: new Date() }).where(eq(ev.id, line.id));
    await tellAdmins(tx, line.workspaceId, `connector:${connection.id}:gave-up:${new Date().toISOString().slice(0, 10)}`, {
      subject: say("notice.connectorSubject", { name: connection.name }),
      message: cut(say("notice.gaveUp", { problem: error.message })),
      label: say("notice.connectorLabel"),
    });
  });
}

/** Clears given-up events a week old. */
export async function forgetOld() {
  await asSystem(() => db.update(ev).set({ work: null }).where(and(isNotNull(ev.work), ne(ev.status, "ok"), lt(ev.at, new Date(Date.now() - KEEP_FAILED_MS)))));
}
