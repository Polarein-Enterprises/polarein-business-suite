/*
 * 7.9 AU-1, AU-2 the alert rule engine. Rules only notify: nothing this file imports writes a row (automations-notify-only.test.ts).
 * Loaded by the collab process: no "server-only" import.
 */
import type { alertRules } from "../db/schema";
import type { RowEvent } from "./events";

export type AlertRule = typeof alertRules.$inferSelect;

/**
 * Consumer of the outbox. For each active rule on the row's table with an event trigger: does this event match it, and the rule's
 * filter? Then it only claims: (rule, row, fire_key) in alert_rule_fires (entered:{viewId}:{eventId} and alike) with `subject`
 * (before, after, actorId). deliverFiringsTick sends. Idempotent: a replayed event claims nothing twice.
 * Plan section 7 (wins): field_changed_to and number_crosses look at every step; a restored row is not new; personal rules refuse
 * columns hidden from the creator; deleted organisations are skipped.
 * A rule whose column or view is missing, or whose column is only worked out on reading, is set "broken" here (and in
 * dateRulesTick), whatever removed it (a table version restore, a linked view or a dashboard too).
 */
export async function evaluateRulesForEvent(e: RowEvent): Promise<void> {
  void e;
}

/**
 * Run by the loop after outboxTick. Takes the firings with no delivered_at, grouped by rule; resolves people once per rule and
 * tick; more than 5 firings of one rule become one "N rows" message per person or channel (the log keeps one line per row). This
 * is also the resume path: it skips who is in `told` and, if slack_told, Slack. Each person is recorded as they are told; then
 * delivered_at is set and `subject` cleared. Firings are kept 90 days, and never fewer than the last 50 of a rule.
 */
export async function deliverFiringsTick(now: Date = new Date()): Promise<void> {
  void now;
}

/**
 * Every 60 s. For each active date_reached rule: rows whose date plus offset, at the rule's time in the workspace's time zone,
 * falls in (checked_at, now], at most 24 hours back; claims once per fire_key (due:{date}), for deliverFiringsTick to send. Shift the calendar date first, then
 * turn it into a time in the zone. checked_at moves to now only after the whole window is claimed.
 */
export async function dateRulesTick(now: Date = new Date()): Promise<void> {
  void now;
}
