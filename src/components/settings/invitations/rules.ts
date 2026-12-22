/* 7.8 GP-6: which buttons a row gets, and what the search box matches. Pure. The server re-checks every action. */
import type { InvitationStatus } from "@/lib/invitations/state";
import type { OrgRole } from "@/lib/org";

export type RowAction = "edit" | "resend" | "copy" | "cancel" | "again";

const BY_STATE: Record<InvitationStatus, RowAction[]> = {
  pending: ["edit", "resend", "copy", "cancel"],
  expired: ["resend", "again"],
  revoked: ["again"],
  accepted: [],
};

/** Only an owner touches an owner's invitation. */
export const rowActions = (row: { state: InvitationStatus; role: OrgRole }, me: OrgRole): RowAction[] => (row.role === "owner" && me !== "owner" ? [] : BY_STATE[row.state]);

export const matches = (row: { email: string; name: string | null; invitedBy: string | null; teamspaces: { name: string }[] }, query: string) => {
  const q = query.trim().toLowerCase();
  return !q || [row.email, row.name, row.invitedBy, ...row.teamspaces.map((t) => t.name)].some((s) => s?.toLowerCase().includes(q));
};
