/*
 * 7.9 AU-5 connections, their sealed secrets and their log (docs/spec/7.9-build-plan.md section 4). Loaded by the collab process:
 * no "server-only" import, so not src/server/audit.ts either (write auditLog rows with the transaction here).
 * Callers have already checked who is asking; every query is scoped to the organisation.
 */
import type { Tx } from "../automations/rows";
import type { connections } from "../db/schema";
import type { ConnectorKey } from "./registry";

export type Connection = typeof connections.$inferSelect;

export type NewConnection = {
  workspaceId: string;
  key: ConnectorKey;
  name: string;
  createdBy: string;
  /** Sealed as one JSON object into connection_secrets. */
  secrets?: Record<string, string>;
  externalId?: string | null;
  tokenHash?: string | null;
  scopes?: string[];
  reach?: Record<string, unknown>;
  config?: Record<string, unknown>;
};

/** Inserts the connection and its secrets together, and writes the audit line. */
export async function createConnection(input: NewConnection): Promise<Connection> {
  void input;
  throw new Error("not built");
}

/** The opened secrets, or null when there are none (disconnected). Never put the result in a response, log or error. */
export async function readSecrets<T extends Record<string, string> = Record<string, string>>(connectionId: string): Promise<T | null> {
  void connectionId;
  throw new Error("not built");
}

/** A call worked: last_ok_at, and needs_attention goes back to active. Does nothing to a disconnected one. */
export async function markOk(connectionId: string): Promise<void> {
  void connectionId;
  throw new Error("not built");
}

/** A call failed: last_error (a plain sentence, no content or secrets). `revoked`: the service refused the token, so needs_attention at once. */
export async function markFailed(connectionId: string, sentence: string, options?: { revoked?: boolean }): Promise<void> {
  void [connectionId, sentence, options];
  throw new Error("not built");
}

export type LogEvent = ({ connectionId: string; endpointId?: never } | { endpointId: string; connectionId?: never }) & {
  direction: "in" | "out";
  status: "ok" | "refused" | "failed";
  /** Cut to 300 characters. Never content or secrets. */
  summary: string;
  rowIds?: string[];
  externalEventId?: string;
};

/**
 * One line in connector_events (workspace_id read from the parent). Pass the transaction of the write (writeRow's `also`) so an
 * "ok" line commits with its row. Only "ok" lines count as seen: "duplicate" means this externalEventId has one, and nothing was
 * written; a refused or failed call can be sent again.
 */
export async function logEvent(event: LogEvent, tx?: Tx): Promise<"new" | "duplicate"> {
  void [event, tx];
  throw new Error("not built");
}

/**
 * Calls CONNECTORS[key].revoke (a failure is logged, not fatal), then deletes the secrets and sets "disconnected" in one
 * transaction with the audit line. Another organisation's id is refused like a missing one.
 */
export async function disconnect(user: { id: string; workspaceId: string }, connectionId: string): Promise<void> {
  void [user, connectionId];
  throw new Error("not built");
}

/** The organisation's connection of this kind that is not disconnected (the newest), or null. */
export async function activeConnection(workspaceId: string, key: ConnectorKey): Promise<Connection | null> {
  void [workspaceId, key];
  throw new Error("not built");
}
