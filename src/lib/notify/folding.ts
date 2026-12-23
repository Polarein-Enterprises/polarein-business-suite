/*
 * Grouped bulk alerts (7.7 SN-14). Twelve rows assigned in one edit make one item "assigned you 12 tasks". The first alert shows
 * at once; only push and email wait. Pure: the server loads the open item and asks here whether the new alert folds into it.
 */

/** An item folds only while it was changed under 60 seconds ago and created under 10 minutes ago. */
export const FOLD_UPDATE_WINDOW_MS = 60_000;
export const FOLD_MAX_AGE_MS = 10 * 60_000;
export const MAX_TARGET_IDS = 50;
/** Push for items that can fold waits this long from the first alert. */
export const FOLD_PUSH_HOLD_MS = 30_000;

/** Group key builders. Anything else (mentions, reminders, system) never folds. */
export const groupKeys = {
  assign: (actorId: string, tableId: string) => `assign:${actorId}:${tableId}`,
  review: (actorId: string) => `review:${actorId}`,
  form: (formId: string) => `form:${formId}`,
  comment: (threadId: string, authorId: string) => `comment:${threadId}:${authorId}`,
  view: (viewId: string) => `view:${viewId}`,
  alert: (ruleId: string) => `alert:${ruleId}`,
};

const FOLDING_PREFIXES = ["assign:", "review:", "form:", "comment:", "view:", "alert:"];
/** Can an alert with this key fold (and so hold its push)? */
export const canFold = (groupKey: string | null | undefined): boolean => !!groupKey && FOLDING_PREFIXES.some((p) => groupKey.startsWith(p));

export type OpenItem = {
  groupKey: string | null;
  readAt: Date | null;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

/** Does a new alert with `groupKey` fold into this item at `now`? */
export function shouldFold(item: OpenItem | null | undefined, groupKey: string | null | undefined, now: Date): boolean {
  if (!item || !groupKey || !canFold(groupKey) || item.groupKey !== groupKey) return false;
  if (item.readAt || item.archivedAt) return false;
  const t = now.getTime();
  return t - item.updatedAt.getTime() < FOLD_UPDATE_WINDOW_MS && t - item.createdAt.getTime() < FOLD_MAX_AGE_MS;
}

/** The folded item's new counters: count plus one, the target appended once (the first 50 are kept). */
export function foldInto(
  item: { groupCount: number; params: { target_ids?: string[] } & Record<string, unknown> },
  targetId: string | null | undefined,
): { groupCount: number; params: { target_ids: string[] } & Record<string, unknown> } {
  const ids = Array.isArray(item.params.target_ids) ? item.params.target_ids : [];
  const next = targetId && !ids.includes(targetId) ? [...ids, targetId] : ids;
  return { groupCount: item.groupCount + 1, params: { ...item.params, target_ids: next.slice(0, MAX_TARGET_IDS) } };
}
