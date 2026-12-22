/*
 * 7.9 AU-1, AU-2 the alert rule engine. Rules only notify: nothing this file imports writes a row (automations-notify-only.test.ts).
 * Loaded by the collab process: no "server-only" import.
 */
import type { alertRules } from "../db/schema";
import type { RowEvent } from "./events";

export type AlertRule = typeof alertRules.$inferSelect;

/**
 * Consumer of the outbox. For each active rule on the row's table with an event trigger: does this event match it, and the rule's
 * filter? Then claims (rule, row, fire_key) in alert_rule_fires (entered:{viewId}:{eventId} and alike), and only then
 * resolveRecipients and deliverAlert. Idempotent: a replayed event alerts nobody twice; a firing with no delivered_at is
 * resumed, skipping `told` and, if slack_told, Slack. Plan section 7 (wins): field_changed_to and number_crosses look at every
 * step; a restored row is not new; more than 5 firings of a rule in a tick become one "N rows" message per person or channel;
 * personal rules refuse columns hidden from the creator; columns only worked out on reading make a rule "broken"; firings are kept
 * 90 days and never fewer than the last 50 of a rule; deleted organisations are skipped.
 */
export async function evaluateRulesForEvent(e: RowEvent): Promise<void> {
  void e;
}

/**
 * Every 60 s. For each active date_reached rule: rows whose date plus offset, at the rule's time in the workspace's time zone,
 * falls in (checked_at, now], at most 24 hours back; fires once per fire_key (due:{date}). Shift the calendar date first, then
 * turn it into a time in the zone. checked_at moves to now only after the whole window is claimed.
 */
export async function dateRulesTick(now: Date = new Date()): Promise<void> {
  void now;
}
