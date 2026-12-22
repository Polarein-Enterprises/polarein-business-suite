/*
 * 7.9 the outbox (docs/spec/7.9-build-plan.md sections 3 and 4). The pages_outbox trigger writes outbox_events; this turns them
 * into RowEvents for the consumers. Loaded by the collab process: no "server-only" import.
 */
import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import type * as Y from "yjs";
import type { RowMeta } from "../../lib/props/types";
import { db, schema } from "../db";
import { asSystem, withWorkspace } from "../db/tenant";

const { outboxEvents } = schema;
type Stored = typeof outboxEvents.$inferSelect;

/** A row's events wait this long from the first of them, so a row filled cell by cell is judged once, when it is filled. */
const HOLD_MS = 10_000;
/** A claimed batch is left alone this long: two processes never hand it out at once, and a crash only delays it. */
const LEASE_MS = 5 * 60_000;
const MAX_ATTEMPTS = 5;
const RETRY_MS = 30_000;
const PER_ORG = 100;
const PER_TICK = 500;
const KEEP_MS = 24 * 3600_000;

/** `meta`: row number, created and edited by and at, so a filter on them is judged as in the view screens, in the
 * workspace's time zone (readWorkspaceSettings(settings)["workspace.timezone"] ?? DEFAULTS, lib/appearance, as views.ts). */
export type RowSnapshot = { title: string; props: Record<string, unknown>; computed: Record<string, unknown>; meta: RowMeta };
/** Who, besides a person, is writing. Set as pbs.change_source for the transaction by the row writer (rows.ts). `id` is the connection, endpoint or workflow. */
export type ChangeSource = { kind: "connector" | "webhook" | "workflow"; id: string; label: string };
export type RowEventKind = "row.created" | "row.updated" | "row.deleted" | "comment.created";
export type RowEvent = {
  /** outbox_events.batch_id: the same on every retry, so fire keys, delivery ids and trigger keys made from it repeat nothing. */
  id: string;
  workspaceId: string;
  tableId: string;
  rowId: string;
  kind: RowEventKind;
  /** Null for a created row (a restored or moved-in one too) and for a comment. */
  before: RowSnapshot | null;
  /** Null for a deleted row (a moved-out one too) and for a comment. */
  after: RowSnapshot | null;
  /** Property ids whose cell or calculation differs between before and after, and "title". */
  changed: string[];
  /**
   * Every state the row passed through, in order, ending with `after`: a field_changed_to rule or trigger looks at each step, not
   * only at before and after. Of neighbouring events with equal `at` (one save: the trigger writes the new cells with the old
   * calculation first) only the last state is kept. Empty when after is null.
   */
  steps: RowSnapshot[];
  /** A row.created that is a restore: rules and workflows don't treat it as a new row; webhooks send it. */
  restored: boolean;
  /** Null when only a calculation changed, and for a move. */
  actorId: string | null;
  source: ChangeSource | null;
  commentId: string | null;
  at: Date;
};
export type RowEventConsumer = (e: RowEvent) => Promise<void>;

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);
const calcOnly = (e: Stored) => e.kind === "row.updated" && same(e.before?.title, e.after?.title) && same(e.before?.props, e.after?.props);

/** The events of one row, oldest first, that are judged together: the first and what may join it (see outboxTick). */
function group(list: Stored[]): Stored[] {
  const [first] = list;
  const out = [first];
  if (first.kind !== "row.created" && first.kind !== "row.updated") return out;
  for (const e of list.slice(1)) {
    if (e.tableId !== first.tableId || e.batchId) break;
    if (!calcOnly(e) && (e.kind !== "row.updated" || e.actorId !== first.actorId || !same(e.source, first.source))) break;
    out.push(e);
  }
  return out;
}

function toEvent(id: string, batch: Stored[]): RowEvent {
  const first = batch[0];
  const last = batch[batch.length - 1];
  const kind = first.kind;
  const comment = kind === "comment.created";
  const before = comment || kind === "row.created" ? null : (first.before as RowSnapshot | null);
  const after = comment || kind === "row.deleted" ? null : (last.after as RowSnapshot | null);
  // Of neighbouring states saved at the same moment only the last: the first of them still has the old calculation.
  const states = after ? batch.filter((e) => e.after) : [];
  const steps = states.filter((e, i) => e.at.getTime() !== states[i + 1]?.at.getTime()).map((e) => e.after as RowSnapshot);
  const changed = new Set<string>();
  if (!comment) {
    for (const part of ["props", "computed"] as const)
      for (const k of Object.keys({ ...before?.[part], ...after?.[part] })) if (!same(before?.[part][k], after?.[part][k])) changed.add(k);
    if ((before?.title ?? "") !== (after?.title ?? "")) changed.add("title");
  }
  return { id, workspaceId: first.workspaceId, tableId: first.tableId, rowId: first.rowId, kind, before, after, changed: [...changed], steps, restored: first.restored, actorId: first.actorId, source: first.source, commentId: first.commentId, at: first.at };
}

/** Stamps the row's next batch and leases it, in one short transaction. Null: nothing to do for this row now. */
function claim(rowId: string, now: Date): Promise<{ id: string; event: RowEvent; attempts: number } | null> {
  return db.transaction(async (tx) => {
    const [lock] = await tx.execute<{ ok: boolean }>(sql`select pg_try_advisory_xact_lock(hashtextextended('outbox:' || ${rowId}::text, 0)) as ok`);
    if (!lock.ok) return null;
    const list = await tx.select().from(outboxEvents).where(and(eq(outboxEvents.rowId, rowId), isNull(outboxEvents.doneAt))).orderBy(asc(outboxEvents.id));
    const [head] = list;
    if (!head || (head.nextAt && head.nextAt > now)) return null;
    if (!head.batchId && head.at.getTime() > now.getTime() - HOLD_MS) return null;
    const batch = head.batchId ? list.filter((e) => e.batchId === head.batchId) : group(list);
    const ids = batch.map((e) => e.id);
    // Taken five times and never finished (the process died under it): set aside, so the row's later events go on.
    if (head.attempts >= MAX_ATTEMPTS) {
      await tx.update(outboxEvents).set({ doneAt: now, error: head.error ?? "The event could not be processed." }).where(inArray(outboxEvents.id, ids));
      return null;
    }
    const id = head.batchId ?? randomUUID();
    await tx.update(outboxEvents).set({ batchId: id, attempts: head.attempts + 1, nextAt: new Date(now.getTime() + LEASE_MS) }).where(inArray(outboxEvents.id, ids));
    return { id, event: toEvent(id, batch), attempts: head.attempts + 1 };
  });
}

/** What is stored of a failure: no query text or values. */
function reason(e: unknown) {
  const err = e as { message?: string; name?: string; cause?: { message?: string; code?: string } };
  const text = err.cause?.message ?? (err.message?.startsWith("Failed query") ? (err.name ?? "Error") : (err.message ?? String(e)));
  return `${err.cause?.code ? `${err.cause.code}: ` : ""}${text.split("\n")[0]}`.slice(0, 200);
}

async function deliver(rowId: string, now: Date, consumers: RowEventConsumer[]) {
  const got = await claim(rowId, now);
  if (!got) return;
  const failed: string[] = [];
  for (const consumer of consumers) {
    try {
      await consumer(got.event);
    } catch (e) {
      failed.push(reason(e));
      console.error("[outbox]", consumer.name, reason(e));
    }
  }
  const set = !failed.length
    ? { doneAt: now, error: null }
    : got.attempts >= MAX_ATTEMPTS
      ? { doneAt: now, error: failed.join("; ").slice(0, 500) }
      : { nextAt: new Date(now.getTime() + got.attempts * RETRY_MS), error: failed.join("; ").slice(0, 500) };
  await db.update(outboxEvents).set(set).where(eq(outboxEvents.batchId, got.id));
}

async function defaultConsumers(): Promise<RowEventConsumer[]> {
  const [rules, hooks, flows] = await Promise.all([import("./rules"), import("../connectors/webhooks-out"), import("../workflows/engine")]);
  return [rules.evaluateRulesForEvent, hooks.enqueueWebhooks, flows.triggerWorkflows];
}

/**
 * Takes each row's due events (the group's first is at least 10 seconds old), stamps them with one batch_id in a short
 * transaction, hands the RowEvent to every consumer (default: evaluateRulesForEvent, enqueueWebhooks, triggerWorkflows), then sets
 * done_at. Rules (plan section 7, which wins):
 * - order and group by id, never at. Only row.created + row.updated and row.updated + row.updated of the same table_id merge,
 *   neighbours with the same actor and source; row.deleted, a second row.created and comment.created stand alone;
 * - a calculation-only event (row.updated whose title and props are equal in before and after, whatever its actor or source)
 *   joins the group before it and does not change the group's actor or source;
 * - a retry takes exactly its batch; later events of the row wait for it; no claim transaction is held during outside calls;
 * - one consumer failing does not stop the others; after 5 failures the event gets done_at and error. Consumers are idempotent;
 * - organisations take turns with a cap per tick; deleted organisations are skipped; safe with two processes. Each event is
 *   handled inside withWorkspace. Done events are purged here.
 */
export async function outboxTick(now: Date = new Date(), consumers?: RowEventConsumer[]): Promise<void> {
  const at = now.toISOString();
  const held = new Date(now.getTime() - HOLD_MS).toISOString();
  const due = await asSystem(async () => {
    await db.execute(sql`delete from outbox_events where done_at < ${new Date(now.getTime() - KEEP_MS).toISOString()}::timestamptz`);
    // The head of each row's queue, organisations taking turns. A table still being converted or recalculated waits.
    return db.execute<{ row_id: string; workspace_id: string }>(sql`
      select row_id, workspace_id from (
        select h.row_id, h.workspace_id, h.id, row_number() over (partition by h.workspace_id order by h.id) as turn
        from (select distinct on (row_id) row_id, workspace_id, table_id, id, at, next_at, batch_id from outbox_events where done_at is null order by row_id, id) h
        join workspaces w on w.id = h.workspace_id and w.deleted_at is null
        left join pages t on t.id = h.table_id
        where (h.next_at is null or h.next_at <= ${at}::timestamptz) and (h.batch_id is not null or h.at <= ${held}::timestamptz)
          and coalesce(jsonb_array_length(t.page_options -> 'pending'), 0) = 0
      ) x where turn <= ${PER_ORG} order by turn, id limit ${PER_TICK}`);
  });
  if (!due.length) return;
  const to = consumers ?? (await defaultConsumers());
  for (const r of due) await withWorkspace(r.workspace_id, () => deliver(r.row_id, now, to)).catch((e) => console.error("[outbox]", reason(e)));
}

/**
 * Called by the collab store hook beside notifyComments: inserts one comment.created outbox event per new comment of a row's page,
 * when something watches its table. Unique (row_id, comment_id) makes storing again harmless; old comments are not news.
 */
export async function recordComments(pageId: string, doc: Y.Doc): Promise<void> {
  const { readThreads, RECENT_MS } = await import("../../../server/notify-comments");
  const now = Date.now();
  const fresh = readThreads(doc)
    .flatMap((t) => t.comments)
    .filter((c) => c.id && !c.deleted && c.createdAt > 0 && now - c.createdAt <= RECENT_MS);
  if (!fresh.length) return;
  const [row] = await asSystem(() =>
    db.execute<{ workspace_id: string; table_id: string }>(sql`
      select p.workspace_id, p.parent_id as table_id from pages p join pages t on t.id = p.parent_id and t.kind = 'database'
      where p.id = ${pageId} and p.deleted_at is null and pbs_table_watched(p.parent_id, p.workspace_id)`),
  );
  if (!row) return;
  await withWorkspace(row.workspace_id, async () => {
    const authors = fresh.map((c) => c.userId).filter((u) => /^[0-9a-f-]{36}$/i.test(u));
    const people = new Set(
      authors.length ? (await db.select({ id: schema.users.id }).from(schema.users).where(and(inArray(schema.users.id, authors), eq(schema.users.workspaceId, row.workspace_id)))).map((u) => u.id) : [],
    );
    await db
      .insert(outboxEvents)
      .values(fresh.map((c) => ({ workspaceId: row.workspace_id, tableId: row.table_id, rowId: pageId, kind: "comment.created" as const, commentId: c.id, actorId: people.has(c.userId) ? c.userId : null })))
      .onConflictDoNothing();
  });
}
