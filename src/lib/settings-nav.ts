/*
 * Settings' left nav (docs/org-settings-spec.md §2.1–2.2): which pages exist and who sees them. Pure, so the nav,
 * the pages' 404 gate (src/server/org-gate.ts) and the tests share one list.
 */
import { canManageOrg, type OrgRole } from "./org";

export const ACCOUNT_SECTIONS = [
  ["account", "My account"],
  ["preferences", "Preferences"],
  ["notifications", "Notifications"],
] as const;
export type AccountSection = (typeof ACCOUNT_SECTIONS)[number][0];

/** [slug, label, who sees it]: "member" = every non-guest (read-only for members), "admin" = owners and admins. */
export const ORG_SECTIONS = [
  ["general", "General", "member"],
  ["company", "Company details", "member"],
  ["billing", "Billing details", "admin"],
  ["people", "People", "member"],
  ["teamspaces", "Teamspaces", "member"],
  ["security", "Security", "admin"],
  ["defaults", "Defaults", "admin"],
  ["email", "Email", "admin"],
  ["audit", "Audit log", "admin"],
] as const;
export type OrgSection = (typeof ORG_SECTIONS)[number][0];

/** Guests see only Account; members see the "member" pages; owners and admins see every page. */
export function canSeeOrgSection(role: OrgRole, slug: string): boolean {
  const s = ORG_SECTIONS.find((x) => x[0] === slug);
  if (!s || role === "guest") return false;
  return s[2] === "member" || canManageOrg(role);
}

/** Old links (`/settings#profile`, the account menu's) and where they live now. */
export const HASH_REDIRECTS: Record<string, string> = {
  profile: "/settings/account",
  notifications: "/settings/notifications",
  appearance: "/settings/preferences",
  workspace: "/settings/organisation/defaults",
  email: "/settings/organisation/email",
  "sent-mail": "/settings/organisation/email",
};

/** The page title for a settings path, for the shell's heading. */
export function settingsTitle(path: string): string {
  const [, , a, b] = path.split("/");
  if (!a || a === "account") return "My account";
  if (a === "organisation") return ORG_SECTIONS.find((s) => s[0] === b)?.[1] ?? "Organisation";
  if (a === "view-as") return "View as";
  return ACCOUNT_SECTIONS.find((s) => s[0] === a)?.[1] ?? "Settings";
}
