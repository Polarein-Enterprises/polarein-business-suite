/*
 * Leave, transfer ownership and delete an organisation (docs/org-settings-spec.md §2.6): the pure rules, shared by
 * src/server/org-lifecycle-actions.ts, the danger zone and the tests.
 */
import type { OrgRole } from "./org";

/** Days between Delete organisation and the purge; any owner can cancel until then. */
export const DELETE_GRACE_DAYS = 7;
export const LAST_OWNER_HINT = "Make someone else an owner first.";

/** Why I can't leave, or null. `activeOwners` counts me when I'm an active owner. */
export const leaveError = (c: { role: OrgRole; activeOwners: number }): string | null => (c.role === "owner" && c.activeOwners <= 1 ? LAST_OWNER_HINT : null);

/** Why ownership can't go to this person, or null: an owner hands it to an active member or admin, not to themselves. */
export function transferError(c: { actor: OrgRole; self: boolean; target: { role: OrgRole; active: boolean; removed: boolean } | null }): string | null {
  if (c.actor !== "owner") return "Only organisation owners can change this.";
  if (!c.target || c.target.removed) return "That person isn't in this organisation.";
  if (c.self) return "Pick someone else.";
  if (!c.target.active) return "Reactivate them first.";
  if (c.target.role === "owner") return "They're already an owner.";
  if (c.target.role === "guest") return "Make them a member first; guests can't be owners.";
  return null;
}

/** Delete's typed confirmation: the exact name after trimming, case-sensitive. */
export const deleteNameMatches = (input: string, name: string) => input.trim() === name.trim() && name.trim() !== "";

/** When a deleted organisation goes for good, "22 December 2026" (en-IN). */
export function deletesOn(deletedAt: Date | string, timeZone = "Asia/Kolkata"): string {
  const d = new Date(new Date(deletedAt).getTime() + DELETE_GRACE_DAYS * 86400_000);
  return new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "long", year: "numeric", timeZone }).format(d);
}
