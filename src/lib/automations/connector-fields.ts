/* 7.9 what the connector screens and their actions both need. Pure. */

export const TALLY_KINDS = ["ledgers", "bills", "receipts"] as const;
export type TallyKind = (typeof TALLY_KINDS)[number];
/** What each kind brings, and the column types each value may go into. */
export const TALLY_FIELDS: Record<TallyKind, Record<string, string[]>> = {
  ledgers: { group: ["text"], balance: ["number"] },
  bills: { party: ["text"], ref: ["text"], date: ["date"], dueDate: ["date"], amount: ["number"] },
  receipts: { party: ["text"], number: ["text"], date: ["date"], amount: ["number"] },
};
export const DEFAULT_GROUPS = ["Sundry Debtors", "Sundry Creditors"];

/** Columns a webhook call can't write. */
export const NOT_WRITABLE = ["formula", "rollup", "created_time", "created_by", "edited_time", "edited_by", "unique_id", "button", "subtable", "status_history", "sla"];

export const WEBHOOK_EVENTS = ["row.created", "row.updated", "row.deleted", "comment.created"] as const;

/**
 * Ledgers, parties and bills that read like salaries or staff are never taken from Tally (whole words, so "Swagelok" is a
 * customer). connectors/tally-agent/agent.mjs holds the same rule; a test compares them.
 */
export const STAFF = /(?<![a-z0-9])(salar(y|ies)|wages?|payroll|pay[\s_-]?slips?|stipends?|remunerations?|bonus(es)?|provident|labou?r|epf|esic|(e\.?s\.?i|p\.?f)\.?[\s_-]+(payable|contribution|fund)|staff|employees?|imprest|drawings?)(?![a-z0-9])/i;
