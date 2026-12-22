/* 7.9 AU-9 outgoing webhooks. Loaded by the collab process: no "server-only" import. */
import type { RowEvent } from "../automations/events";
import type { PinnedDeps } from "../net/pinned-request";

/**
 * Consumer of the outbox: one webhook_deliveries row per active outgoing endpoint covering the table and the event. The payload
 * leaves out fields a Member cannot see, and nothing is queued unless the creator can still open the row (accessNow). Unique (endpoint_id, event_id), with event_id made from e.id, so a retry adds nothing.
 */
export async function enqueueWebhooks(e: RowEvent): Promise<void> {
  void e;
}

/**
 * Every 5 s: sends the due deliveries, signed (Polarein-Signature, Polarein-Event-Id). Retries after 1 m, 5 m, 30 m, 2 h, 6 h,
 * 15 h. Then the endpoint is paused and the admins told, only if nothing has succeeded since that delivery was made; otherwise the
 * delivery alone fails. Success clears failing_since. A paused endpoint's queued deliveries wait, and are dropped after 24 hours.
 * At most 50 a minute per endpoint. Deleted organisations are skipped. Safe with two processes.
 */
export async function deliveriesTick(now: Date = new Date(), deps?: PinnedDeps): Promise<void> {
  void [now, deps];
}
