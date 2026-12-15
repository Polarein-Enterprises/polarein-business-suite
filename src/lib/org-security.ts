/*
 * Settings ▸ Organisation ▸ Security (docs/org-settings-spec.md §2.4): workspaces.settings["org.security"].
 * Pure, so the server checks, the page and the tests share the rules.
 */
import { z } from "zod";
import { canManageOrg, type OrgRole } from "./org";

export const securitySchema = z
  .object({
    /** "admins": owners and admins; "members": everyone except guests. */
    invite: z.enum(["admins", "members"]).default("admins"),
    createTeamspaces: z.enum(["admins", "members"]).default("members"),
    allowGuests: z.boolean().default(true),
    publicLinks: z.boolean().default(true),
    publicForms: z.boolean().default(true),
    /** Off: only owners and admins can export pages and tables. */
    pageExport: z.boolean().default(true),
    /** The highest level any guest (client) can be given on a page or meeting (7.6 client_max_level). */
    clientMaxLevel: z.enum(["view", "comment", "edit"]).default("comment"),
    /** Off: only owners and admins can share with a guest (7.6 members_can_share_with_clients). */
    membersShareWithClients: z.boolean().default(true),
  })
  .strict();
export type Security = z.infer<typeof securitySchema>;
export const SECURITY_DEFAULTS: Security = securitySchema.parse({});

/** Lenient read: a missing or broken value is the defaults. */
export function readSecurity(settings: Record<string, unknown> | null | undefined): Security {
  const r = securitySchema.safeParse(settings?.["org.security"] ?? {});
  return r.success ? r.data : SECURITY_DEFAULTS;
}

const byRule = (rule: "admins" | "members", role: OrgRole) => canManageOrg(role) || (rule === "members" && role === "member");

export const canInvite = (s: Security, role: OrgRole) => byRule(s.invite, role);
export const canCreateTeamspace = (s: Security, role: OrgRole) => byRule(s.createTeamspaces, role);
export const canExport = (s: Security, role: OrgRole) => s.pageExport || canManageOrg(role);

/** May this person share with a guest (client)? Owners and admins always; members when the organisation allows it. Guests never. */
export const canShareWithClients = (s: Security, role: OrgRole) => s.allowGuests && role !== "guest" && (canManageOrg(role) || s.membersShareWithClients);
