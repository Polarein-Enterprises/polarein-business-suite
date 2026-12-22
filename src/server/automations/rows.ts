/* 7.9 the one row writer (docs/spec/7.9-build-plan.md section 4), used by webhooks, connectors and workflows. Loaded by the collab process: no "server-only" import. */
import type { db } from "../db";
import type { ChangeSource } from "./events";

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** `message` is a plain sentence that may be shown and logged: no values, no secrets. */
export class RowWriteError extends Error {
  override name = "RowWriteError";
}

export type WriteRowInput = {
  workspaceId: string;
  tableId: string;
  /** The person it is written as: must be active with edit on the table (accessNow), and only fields they may see are written. */
  actorId: string;
  source: ChangeSource;
  /** Absent: a new row. */
  rowId?: string;
  title?: string;
  /** Property id to cell value, checked with cleanValue. Absent ids are left alone. */
  values: Record<string, unknown>;
  /**
   * Without rowId: write to the live row of the table whose cell `propId` (or "title") equals `value`, else make one. Looked up
   * inside the transaction under pg_advisory_xact_lock on table and key, so two calls with a new key make one row.
   */
  key?: { propId: string; value: unknown };
  /**
   * Runs in the same transaction, after the write: save the step's result and queue the next, record the replay id, write the
   * connector log line (logEvent(line, tx)). A crash then repeats neither the row nor the record; a throw undoes both.
   */
  also?: (tx: Tx, result: { rowId: string; created: boolean }) => Promise<void>;
};

/**
 * One transaction. First lockRows (table-engine: the rule is the order page tree, rows, organisation, row), then
 * `select 1 from workspaces where id = … for key share`: `also` inserts rows that have a key to the organisation, and without
 * it they could deadlock with the Trash purge. Then access, hidden fields, cleanValue, set_config('pbs.change_source', JSON.stringify(source), true), the props
 * update, the row number of a new row, recompute, `also`. Throws RowWriteError; nothing is written then. A connector checks
 * connections.reach for the table before calling this.
 */
export async function writeRow(input: WriteRowInput): Promise<{ rowId: string; created: boolean }> {
  void input;
  throw new Error("not built");
}

/** The id of a live row of the table (in this organisation) whose cell `propId` (or "title") equals `value`, or null. Several: the oldest. To write by key, pass `key` to writeRow instead. */
export async function findRowByKey(workspaceId: string, tableId: string, propId: string, value: unknown): Promise<string | null> {
  void [workspaceId, tableId, propId, value];
  throw new Error("not built");
}
