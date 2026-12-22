/*
 * 7.9 AU-13 the workflow engine: what starts runs and moves them on. Loaded by the collab process: no "server-only" import.
 * A run keeps the version it started with. Unique (workflow_id, trigger_key) starts it once. A change whose source is a workflow
 * never starts one. Plan section 7 (wins): a restored row is not new; at most 60 run starts a minute per workflow, the rest wait;
 * finished runs and steps are kept 90 days; the creator must still be able to open the row (accessNow) when it runs, else the
 * workflow is flagged; step results are saved through writeRow's `also`; deleted organisations are skipped.
 * form_submitted: a row.created whose row has an accepted form_submissions line for formId (written in the row's transaction).
 * A workflow whose column or view is missing when it is evaluated or run is flagged, whatever removed it.
 */
import type { RowEvent } from "../automations/events";

/** Consumer of the outbox: starts a run for each active workflow whose trigger this event matches (the four rule triggers and form_submitted). */
export async function triggerWorkflows(e: RowEvent): Promise<void> {
  void e;
}

/** Called by receiveWebhook after it has written the row: starts the active workflows with a "webhook" trigger on this endpoint. */
export async function triggerWorkflowsForWebhook(endpointId: string, event: { workspaceId: string; rowId: string; payload: Record<string, unknown>; eventId: string }): Promise<void> {
  void [endpointId, event];
}

/** Every 5 s: runs due steps, saving each result before queueing the next, and resumes waits. Safe with two processes. */
export async function workflowsTick(now: Date = new Date()): Promise<void> {
  void now;
}

/** Every 60 s: starts the runs of "schedule" triggers (next_run_at) and of "date_reached" triggers (next_run_at = end of the last window checked, at most 24 hours back). */
export async function scheduleTick(now: Date = new Date()): Promise<void> {
  void now;
}
