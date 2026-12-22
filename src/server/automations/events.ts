/*
 * 7.9 the outbox (docs/spec/7.9-build-plan.md sections 3 and 4). The pages_outbox trigger writes outbox_events; this turns them
 * into RowEvents for the consumers. Loaded by the collab process: no "server-only" import.
 */
import type * as Y from "yjs";
import type { RowMeta } from "../../lib/props/types";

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
  void now;
  void consumers;
}

/**
 * Called by the collab store hook beside notifyComments: inserts one comment.created outbox event per new comment of a row's page,
 * when something watches its table. Unique (row_id, comment_id) makes storing again harmless; old comments are not news.
 */
export async function recordComments(pageId: string, doc: Y.Doc): Promise<void> {
  void pageId;
  void doc;
}
