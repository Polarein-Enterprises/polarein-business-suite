/*
 * Teamspace roles, Notion's set. Pure rules shared by the server (src/server/member-actions.ts) and the UI.
 * ponytail: Guest is stored and shown, but sees the whole teamspace like a Member until page shares land (7.6).
 */
export const TEAMSPACE_ROLES = ["owner", "member", "viewer", "guest"] as const;
export type TeamspaceRole = (typeof TEAMSPACE_ROLES)[number];

export const ROLE_LABEL: Record<TeamspaceRole, string> = { owner: "Owner", member: "Member", viewer: "Viewer", guest: "Guest" };
export const ROLE_HINT: Record<TeamspaceRole, string> = {
  owner: "Full control: manages members and settings.",
  member: "Can edit pages in this teamspace.",
  viewer: "Can read pages, can't edit.",
  guest: "Only pages shared with them.",
};

/** Viewers read only; everyone else may edit pages and teamspace content. */
export const canEdit = (role: TeamspaceRole | null | undefined) => role != null && role !== "viewer";

export const PROJECT_TITLE_MAX = 60;

/**
 * Why a change to someone's membership is refused, or null when it's allowed.
 * `ownerCount` is the teamspace's owners before the change.
 */
export function memberChangeError(c: { actor: TeamspaceRole | null; target: TeamspaceRole | null; self: boolean; role?: TeamspaceRole; title?: boolean; ownerCount: number }): string | null {
  if (!c.actor) return "You're not in this teamspace.";
  if (!c.target) return "That person isn't in this teamspace.";
  if (c.role !== undefined && c.role !== c.target) {
    if (c.actor !== "owner") return "Only owners can change roles.";
    if (c.target === "owner" && c.ownerCount <= 1) return "A teamspace needs at least one owner. Make someone else owner first.";
  }
  if (c.title && !c.self && !canEdit(c.actor)) return "Viewers can't change project titles.";
  return null;
}

/** Why removing someone is refused, or null. Anyone may leave; editors remove others; only owners remove owners. */
export function removeMemberError(c: { actor: TeamspaceRole | null; target: TeamspaceRole | null; self: boolean; ownerCount: number }): string | null {
  if (!c.actor) return "You're not in this teamspace.";
  if (!c.target) return null;
  if (c.target === "owner" && c.ownerCount <= 1) return "A teamspace needs at least one owner.";
  if (c.self) return null;
  if (!canEdit(c.actor)) return "Viewers can't remove people.";
  if (c.target === "owner" && c.actor !== "owner") return "Only owners can remove an owner.";
  return null;
}
