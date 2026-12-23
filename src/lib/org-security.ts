/*
 * Settings ▸ Organisation ▸ Security (docs/org-settings-spec.md §2.4): workspaces.settings["org.security"].
 * Pure, so the server checks, the page and the tests share the rules.
 */
import { z } from "zod";
import { canManageOrg, type OrgRole } from "./org";

export const CREATE_ORG_RULES = ["owners", "admins", "members"] as const;
export type CreateOrgRule = (typeof CREATE_ORG_RULES)[number];
/** Words for "Your organisation only lets <who> create new organisations." and the Security select. */
export const CREATE_ORG_WHO: Record<CreateOrgRule, string> = { owners: "owners", admins: "owners and admins", members: "members and above" };

export const securitySchema = z
  .object({
    /** "admins": owners and admins; "members": everyone except guests. */
    invite: z.enum(["admins", "members"]).default("admins"),
    createTeamspaces: z.enum(["admins", "members"]).default("members"),
    /** Who may start a new organisation (7.0 follow-up, like Notion's workspace-creation limit). Guests never. A person in several organisations needs every one of them to allow it. */
    createOrganisations: z.enum(CREATE_ORG_RULES).default("admins"),
    allowGuests: z.boolean().default(true),
    publicLinks: z.boolean().default(true),
    publicForms: z.boolean().default(true),
    /** Off: only owners and admins can export pages and tables. */
    pageExport: z.boolean().default(true),
    /** The highest level any guest (client) can be given on a page or meeting (7.6 client_max_level). */
    clientMaxLevel: z.enum(["view", "comment", "edit"]).default("comment"),
    /** Off: only owners and admins can share with a guest (7.6 members_can_share_with_clients). */
    membersShareWithClients: z.boolean().default(true),
    /** 7.6 AC-16: days unused before a session ends, and the longest it lasts. Clients are guests. */
    memberIdleDays: z.number().int().min(1).max(60).default(14),
    memberMaxDays: z.number().int().min(1).max(365).default(90),
    clientIdleDays: z.number().int().min(1).max(30).default(7),
    clientMaxDays: z.number().int().min(1).max(90).default(30),
  })
  .strict();
export type Security = z.infer<typeof securitySchema>;
export const SECURITY_DEFAULTS: Security = securitySchema.parse({});

export const SESSION_FIELDS = { memberIdleDays: [1, 60], memberMaxDays: [1, 365], clientIdleDays: [1, 30], clientMaxDays: [1, 90] } as const;

/** One session covers every organisation of an email, so the strictest of them applies. */
export function sessionLimits(of: { role: string; security: Security }[]): { idleDays: number; maxDays: number } {
  const all = (of.length ? of : [{ role: "member", security: SECURITY_DEFAULTS }]).map(({ role, security: s }) => (role === "guest" ? [s.clientIdleDays, s.clientMaxDays] : [s.memberIdleDays, s.memberMaxDays]));
  return { idleDays: Math.min(...all.map((a) => a[0])), maxDays: Math.min(...all.map((a) => a[1])) };
}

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

/** May this role start a new organisation, under one organisation's rule? Guests never. */
export const canCreateOrganisation = (s: Pick<Security, "createOrganisations">, role: OrgRole) =>
  role === "owner" || (role === "admin" && s.createOrganisations !== "owners") || (role === "member" && s.createOrganisations === "members");
