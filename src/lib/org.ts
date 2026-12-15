/*
 * Organisation settings (docs/organisation.md): a workspace is an organisation. Pure: the settings pages,
 * src/server/org-actions.ts and the tests share these schemas and rules.
 * Stored in workspaces.settings: "org" (General) and "org.billing" (Billing details). The time zone and default
 * currency are the existing workspace keys "workspace.timezone" and "tables.currency" (src/lib/appearance.ts).
 */
import { z } from "zod";
import { CHOICES } from "./appearance";
import { isFileUrl, isIconEmojiValue } from "./teamspace-icon";

export const ORG_ROLES = ["owner", "admin", "member", "guest"] as const;
export type OrgRole = (typeof ORG_ROLES)[number];
export const ORG_ROLE_LABEL: Record<OrgRole, string> = { owner: "Owner", admin: "Admin", member: "Member", guest: "Guest" };
export const ORG_ROLE_HINT: Record<OrgRole, string> = {
  owner: "Everything, including owners and admins.",
  admin: "Edits the organisation, its members, teams and teamspaces.",
  member: "Uses the organisation; views its settings.",
  guest: "Invited from outside the organisation.",
};

/** Owners and admins manage the organisation. */
export const canManageOrg = (role: OrgRole | null | undefined) => role === "owner" || role === "admin";

/**
 * Why a change to a member is refused, or null. `owners` counts the organisation's active owners before the change.
 * change: a new role, or "deactivate" / "remove" (both take them out of the owner count).
 */
export function orgMemberError(c: { actor: OrgRole; target: OrgRole; self: boolean; change: OrgRole | "deactivate" | "remove" | "activate"; owners: number }): string | null {
  if (!canManageOrg(c.actor)) return "Only organisation owners and admins can manage members.";
  if (c.change === "activate") return c.target === "owner" && c.actor !== "owner" ? "Only owners can change owners." : null;
  if (c.actor !== "owner" && (c.target === "owner" || c.change === "owner")) return "Only owners can change owners or make someone owner.";
  if (c.target === "owner" && c.change !== "owner" && c.owners <= 1) return "An organisation needs at least one owner. Make someone else owner first.";
  if (c.self && (c.change === "deactivate" || c.change === "remove")) return "You can't deactivate or remove yourself.";
  return null;
}

export const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"] as const;
export const WEEKDAYS = [
  ["mon", "Mon"],
  ["tue", "Tue"],
  ["wed", "Wed"],
  ["thu", "Thu"],
  ["fri", "Fri"],
  ["sat", "Sat"],
  ["sun", "Sun"],
] as const;
export type Weekday = (typeof WEEKDAYS)[number][0];
export const CURRENCIES = CHOICES["tables.currency"];

export const TEAM_COLORS = ["gray", "blue", "green", "amber", "red", "purple", "pink", "teal"] as const;
export type TeamColor = (typeof TEAM_COLORS)[number];

/** Blank becomes undefined, so an emptied field drops its key. */
const opt = (max: number, label: string) =>
  z
    .string()
    .trim()
    .max(max, `Keep ${label} to ${max} characters.`)
    .transform((s) => s || undefined)
    .optional();
const optMatch = (max: number, label: string, re: RegExp, msg: string) => opt(max, label).refine((s) => !s || re.test(s), msg);
const email = opt(254, "the email").refine((s) => !s || z.email().safeParse(s).success, "Enter a valid email address.");
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time like 09:30.");

const address = z
  .object({
    line1: opt(200, "the address line"),
    line2: opt(200, "the address line"),
    city: opt(100, "the city"),
    state: opt(100, "the state"),
    postalCode: optMatch(20, "the postal code", /^[A-Za-z0-9 -]+$/, "Postal codes use letters, digits, spaces and hyphens."),
    country: opt(100, "the country"),
  })
  .strict();
export type OrgAddress = z.infer<typeof address>;

/** Settings ▸ Organisation ▸ General (without name, time zone and currency, which live elsewhere). */
export const orgDetailsSchema = z
  .object({
    /** An emoji or "icon:<name>" (src/lib/teamspace-icon.ts). */
    icon: z.string().refine(isIconEmojiValue, "Pick an emoji or one of the icons.").optional().nullable().transform((v) => v || undefined),
    /** An uploaded image, "/api/files/<uuid>"; wins over icon. */
    logoUrl: z.string().refine(isFileUrl, "Upload the logo here; links to other sites can't be logos.").optional().nullable().transform((v) => v || undefined),
    legalName: opt(200, "the legal name"),
    description: opt(500, "the description"),
    industry: opt(100, "the industry"),
    website: opt(200, "the website").refine((s) => !s || /^https?:\/\/[^\s]+\.[^\s]+$/i.test(s), "Use a full web address, like https://example.com."),
    email,
    phone: optMatch(30, "the phone number", /^\+?[0-9 ()-]{5,}$/, "Use digits, spaces, brackets, hyphens and an optional leading +."),
    address: address.optional(),
    taxId: optMatch(20, "the GSTIN / tax ID", /^[A-Za-z0-9-]+$/, "GSTIN / tax ID uses letters, digits and hyphens."),
    cin: optMatch(25, "the CIN", /^[A-Za-z0-9-]+$/, "CIN uses letters and digits."),
    foundedYear: z
      .number()
      .int("Founded year is a whole year.")
      .min(1800, "Founded year is from 1800.")
      .max(new Date().getFullYear() + 1, "Founded year can't be in the future.")
      .optional()
      .nullable()
      .transform((v) => v ?? undefined),
    /** 1–12. */
    fyStartMonth: z.number().int().min(1).max(12).optional(),
    workingDays: z.array(z.enum(WEEKDAYS.map((d) => d[0]) as [Weekday, ...Weekday[]])).max(7).optional(),
    workStart: time.optional(),
    workEnd: time.optional(),
  })
  .strict()
  .refine((o) => !o.workStart || !o.workEnd || o.workStart < o.workEnd, { message: "Working hours must end after they start.", path: ["workEnd"] });
export type OrgDetails = z.infer<typeof orgDetailsSchema>;

export const ORG_DEFAULTS = { fyStartMonth: 4, workingDays: ["mon", "tue", "wed", "thu", "fri"] as Weekday[], workStart: "09:30", workEnd: "18:30" };

export const billingSchema = z
  .object({ name: opt(200, "the billing name"), email, address: address.optional(), taxId: optMatch(20, "the tax ID", /^[A-Za-z0-9-]+$/, "Tax ID uses letters, digits and hyphens.") })
  .strict();
export type Billing = z.infer<typeof billingSchema>;

/** Lenient read of a stored object: invalid stored data shows as empty rather than breaking the page. */
const readWith = <T>(schema: z.ZodType<T>, raw: unknown): T | Record<string, never> => {
  const r = schema.safeParse(raw ?? {});
  return r.success ? r.data : {};
};
export const readOrg = (settings: Record<string, unknown> | null | undefined): OrgDetails => readWith(orgDetailsSchema, settings?.org) as OrgDetails;
export const readBilling = (settings: Record<string, unknown> | null | undefined): Billing => readWith(billingSchema, settings?.["org.billing"]) as Billing;

/** The organisation's mark for the switcher and sidebar header: its logo, else its icon (else the UI shows its initial). */
export function orgMark(settings: Record<string, unknown> | null | undefined): { logoUrl?: string; icon?: string } {
  const o = readOrg(settings);
  return { logoUrl: o.logoUrl, icon: o.icon };
}
