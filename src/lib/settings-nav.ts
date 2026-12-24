/*
 * Settings' left nav (docs/org-settings-spec.md §2.1–2.2): which pages exist and who sees them. Pure, so the nav,
 * the pages' 404 gate (src/server/org-gate.ts) and the tests share one list.
 */
import { PERSON_DEFS, WORKSPACE_DEFS, type SettingDef } from "./appearance";
import { canManageOrg, type OrgRole } from "./org";

export const ACCOUNT_SECTIONS = [
  ["account", "Account details"],
  ["sessions", "Sessions and devices"],
  ["login-methods", "Password and login methods"],
  ["preferences", "Preferences"],
  ["notifications", "Notifications"],
  ["connected-apps", "Connected apps"],
  ["voice", "Voice profile"],
] as const;
export type AccountSection = (typeof ACCOUNT_SECTIONS)[number][0];
/** Account pages this role sees: a voice profile and Google and other connected apps are for members of the organisation, not guests. */
export const accountSections = (role: OrgRole) => ACCOUNT_SECTIONS.filter(([slug]) => (slug !== "voice" && slug !== "connected-apps") || role !== "guest");

/** [slug, label, who sees it]: "member" = every non-guest (read-only for members), "admin" = owners and admins, "owner" = owners. */
export const ORG_SECTIONS = [
  ["general", "General", "member"],
  ["company", "Company details", "member"],
  ["billing", "Billing details", "admin"],
  ["people", "People", "member"],
  ["invitations", "Invitations", "admin"],
  ["teamspaces", "Teamspaces", "member"],
  ["meetings", "Meetings", "member"],
  ["calendar", "Calendar", "admin"],
  ["security", "Security", "admin"],
  ["defaults", "Defaults", "admin"],
  ["email", "Email", "admin"],
  ["search", "Search and alerts", "admin"],
  ["keys", "Keys & connections", "admin"],
  ["api", "API and connections", "admin"],
  ["connectors", "Connectors", "admin"],
  ["workflows", "Workflows", "admin"],
  ["audit", "Audit log", "admin"],
  ["roles", "Roles", "admin"],
  ["data", "Data", "owner"],
  ["about", "About and health", "admin"],
] as const;
export type OrgSection = (typeof ORG_SECTIONS)[number][0];

/** Guests see only Account; members see the "member" pages; owners and admins see every page. */
export function canSeeOrgSection(role: OrgRole, slug: string): boolean {
  const s = ORG_SECTIONS.find((x) => x[0] === slug);
  if (!s || role === "guest") return false;
  return s[2] === "member" || (s[2] === "owner" ? role === "owner" : canManageOrg(role));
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

export type SettingsHit = { title: string; where: string; href: string };

/** 7.8 GP-10: words settings search also finds a page by, beside its title. */
const KEYWORDS: Partial<Record<AccountSection | OrgSection, string>> = {
  preferences: "language time zone tips welcome",
  general: "google domain invitations trash upload support sign-in message",
  invitations: "invite resend expiry",
  data: "export download archive backup",
  about: "version health checks",
  api: "tokens webhooks claude connector mcp",
  search: "rebuild index",
  workflows: "automation approval steps runs",
  connectors: "webhooks slack github tally whatsapp phone calls exotel knowlarity",
};

/** Where a person's own setting is changed. The meeting notes' ones sit on Organisation ▸ Meetings, which guests don't have. */
export function personHit(d: SettingDef, role: OrgRole): SettingsHit[] {
  if (d.section === "meetings") return canSeeOrgSection(role, "meetings") ? [{ title: d.title, where: "Meetings", href: "/settings/organisation/meetings" }] : [];
  if (d.section === "notifications") return [{ title: d.title, where: "Notifications", href: "/settings/notifications" }];
  return [{ title: d.title, where: "Preferences", href: "/settings/preferences" }];
}

/**
 * Search settings (spec gap 29): the nav labels this role sees, then the setting titles (PERSON_DEFS on
 * Preferences or Notifications; WORKSPACE_DEFS on Organisation ▸ Defaults for owners and admins). Up to 12.
 */
export function searchSettings(q: string, role: OrgRole): SettingsHit[] {
  const has = (s: string) => s.toLowerCase().includes(q);
  const out: SettingsHit[] = [];
  for (const [slug, title] of accountSections(role)) if (has(title) || has(KEYWORDS[slug] ?? "")) out.push({ title, where: "Account", href: `/settings/${slug}` });
  for (const [slug, title] of ORG_SECTIONS)
    // General's 7.8 words are settings only owners and admins see on it.
    if ((has(title) || ((slug !== "general" || canManageOrg(role)) && has(KEYWORDS[slug] ?? ""))) && canSeeOrgSection(role, slug))
      out.push({
        title,
        where: "Organisation",
        href: `/settings/organisation/${slug}`,
      });
  for (const d of PERSON_DEFS)
    if (has(d.title) || has(d.description))
      out.push(...personHit(d, role));
  if (canSeeOrgSection(role, "defaults"))
    for (const d of WORKSPACE_DEFS)
      if (has(d.title))
        out.push({
          title: d.title,
          where: "Organisation ▸ Defaults",
          href: "/settings/organisation/defaults",
        });
  return out.slice(0, 12);
}

/** The page title for a settings path, for the shell's heading. */
export function settingsTitle(path: string): string {
  const [, , a, b] = path.split("/");
  if (!a || a === "account") return "Account details";
  if (a === "organisation") return ORG_SECTIONS.find((s) => s[0] === b)?.[1] ?? "Organisation";
  if (a === "view-as") return "View as";
  return ACCOUNT_SECTIONS.find((s) => s[0] === a)?.[1] ?? "Settings";
}
