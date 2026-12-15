/*
 * Settings ▸ Organisation ▸ People ▸ Invite (docs/org-settings-spec.md §2.4). Pure, shared by the dialog and the server.
 */
import { z } from "zod";

export const MAX_INVITES = 50;

/** The textarea's emails: split on commas, semicolons, spaces and new lines; lower-cased (as normalizeEmail); duplicates dropped. */
export const parseInviteEmails = (text: string) => [...new Set(text.toLowerCase().split(/[\s,;]+/).filter(Boolean))];

export const isInviteEmail = (s: string) => s.length <= 254 && z.email().safeParse(s).success;

/** One line of the invite result. "deactivated": they're in the organisation but switched off; an admin reactivates them. */
export type InviteStatus = "invited" | "member" | "invalid" | "deactivated";
export const INVITE_STATUS_LABEL: Record<InviteStatus, string> = {
  invited: "invited",
  member: "already a member",
  invalid: "not a valid email",
  deactivated: "deactivated; an admin can reactivate them",
};
export type InviteResult = { email: string; status: InviteStatus; note?: string };
