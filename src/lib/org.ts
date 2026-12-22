/*
 * Organisation settings (docs/organisation.md): a workspace is an organisation. Pure: the settings pages,
 * src/server/org-actions.ts, src/server/org-details-actions.ts and the tests share these schemas and rules.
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

/**
 * 7.6 AC-19/20: the six powers a custom role can add to a Member (docs/spec/7.6.md). One list: the gates, the Roles page and
 * the database CHECK (org_roles_capabilities_check) all use these names.
 */
export const ORG_CAPABILITIES = ["invite", "create_teamspaces", "view_audit", "export", "manage_teams", "manage_teamspace_settings"] as const;
export type OrgCapability = (typeof ORG_CAPABILITIES)[number];
export const CAPABILITY_LABEL: Record<OrgCapability, string> = {
  invite: "Invite people",
  create_teamspaces: "Create teamspaces",
  view_audit: "View the audit log",
  export: "Export all content",
  manage_teams: "Manage teams",
  manage_teamspace_settings: "Manage teamspace settings",
};
/** true = always, false = never, "setting" = when Security allows members, "own" = only in teamspaces they own. */
export type RuleCell = boolean | "setting" | "own";
/**
 * What each built-in role can do today, per capability. The gates read it (src/server/capabilities.ts) and the Roles page
 * prints it; a test walks every cell. A custom role never changes a cell: it only adds to a Member.
 */
export const ROLE_RULES: Record<OrgRole, Record<OrgCapability, RuleCell>> = {
  owner: { invite: true, create_teamspaces: true, view_audit: true, export: true, manage_teams: true, manage_teamspace_settings: true },
  admin: { invite: true, create_teamspaces: true, view_audit: true, export: true, manage_teams: true, manage_teamspace_settings: true },
  member: { invite: "setting", create_teamspaces: "setting", view_audit: false, export: false, manage_teams: false, manage_teamspace_settings: "own" },
  guest: { invite: false, create_teamspaces: false, view_audit: false, export: false, manage_teams: false, manage_teamspace_settings: false },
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
    // Company page keys (companySchema validates on save); loose here so odd stored data still reads.
    tradeName: z.string().optional(),
    entityType: z.string().optional(),
    pan: z.string().optional(),
    tan: z.string().optional(),
    llpin: z.string().optional(),
    udyam: z.string().optional(),
    incorporatedOn: z.string().optional(),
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

/* ---- Company details for an Indian company (docs/org-settings-spec.md §4) ---- */

/** The 36 states and union territories with their GST state codes. */
export const INDIAN_STATES = [
  ["01", "Jammu and Kashmir"],
  ["02", "Himachal Pradesh"],
  ["03", "Punjab"],
  ["04", "Chandigarh"],
  ["05", "Uttarakhand"],
  ["06", "Haryana"],
  ["07", "Delhi"],
  ["08", "Rajasthan"],
  ["09", "Uttar Pradesh"],
  ["10", "Bihar"],
  ["11", "Sikkim"],
  ["12", "Arunachal Pradesh"],
  ["13", "Nagaland"],
  ["14", "Manipur"],
  ["15", "Mizoram"],
  ["16", "Tripura"],
  ["17", "Meghalaya"],
  ["18", "Assam"],
  ["19", "West Bengal"],
  ["20", "Jharkhand"],
  ["21", "Odisha"],
  ["22", "Chhattisgarh"],
  ["23", "Madhya Pradesh"],
  ["24", "Gujarat"],
  ["26", "Dadra and Nagar Haveli and Daman and Diu"],
  ["27", "Maharashtra"],
  ["29", "Karnataka"],
  ["30", "Goa"],
  ["31", "Lakshadweep"],
  ["32", "Kerala"],
  ["33", "Tamil Nadu"],
  ["34", "Puducherry"],
  ["35", "Andaman and Nicobar Islands"],
  ["36", "Telangana"],
  ["37", "Andhra Pradesh"],
  ["38", "Ladakh"],
] as const;
const STATE_BY_CODE = new Map<string, string>(INDIAN_STATES);
/** GSTIN state codes: the states plus 97 (Other Territory). */
const GST_CODES = new Set<string>([...STATE_BY_CODE.keys(), "97"]);

export const ENTITY_TYPES = [
  ["private_limited", "Private Limited"],
  ["public_limited", "Public Limited"],
  ["opc", "One Person Company"],
  ["llp", "LLP"],
  ["partnership", "Partnership firm"],
  ["sole_proprietorship", "Sole proprietorship"],
  ["other", "Other"],
] as const;
export type EntityType = (typeof ENTITY_TYPES)[number][0];
/** Companies have a CIN. */
export const isCompanyEntity = (t: string | null | undefined) => t === "private_limited" || t === "public_limited" || t === "opc";
export const isLlp = (t: string | null | undefined) => t === "llp";

/** Uppercase with whitespace stripped, as identifiers are stored and checked. */
export const normId = (v: string | null | undefined) => (v ?? "").replace(/\s+/g, "").toUpperCase();
const isIndia = (country: string | null | undefined) => !country?.trim() || country.trim().toLowerCase() === "india";

const B36 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
/** The GSTIN check character for its first 14 characters (mod-36, weights 1,2,1,2…). */
export function gstinCheckChar(first14: string): string {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const p = B36.indexOf(first14[i]) * (i % 2 ? 2 : 1);
    sum += Math.floor(p / 36) + (p % 36);
  }
  return B36[(36 - (sum % 36)) % 36];
}

const fmt = (re: RegExp, msg: string) => (v: string | null | undefined) => {
  const s = normId(v);
  return !s || re.test(s) ? null : msg;
};
export function gstinError(v: string | null | undefined): string | null {
  const s = normId(v);
  if (!s) return null;
  if (!/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(s)) return "A GSTIN is 15 characters, like 29ABCDE1234F1Z5.";
  if (!GST_CODES.has(s.slice(0, 2))) return `${s.slice(0, 2)} isn't a GST state code.`;
  if (gstinCheckChar(s) !== s[14]) return "This GSTIN's last character doesn't match. Check for a typo.";
  return null;
}
export const panError = fmt(/^[A-Z]{5}[0-9]{4}[A-Z]$/, "A PAN is 10 characters, like ABCDE1234F.");
export const tanError = fmt(/^[A-Z]{4}[0-9]{5}[A-Z]$/, "A TAN is 10 characters, like BLRA12345B.");
export const cinError = fmt(/^[LU][0-9]{5}[A-Z]{2}[0-9]{4}(PLC|PTC|OPC|FLC|FTC|GOI|SGC|NPL|ULL|ULT|GAP|GAT)[0-9]{6}$/, "A CIN is 21 characters, like U72900KA2019PTC123456.");
export const llpinError = fmt(/^[A-Z]{3}-[0-9]{4}$/, "An LLPIN looks like AAB-1234.");
export const udyamError = fmt(/^UDYAM-[A-Z]{2}-[0-9]{2}-[0-9]{7}$/, "A Udyam number looks like UDYAM-KA-03-0012345.");
/** PIN codes are checked only for India (country blank or "India"). */
export const pinError = (v: string | null | undefined, country?: string | null) =>
  !isIndia(country) ? null : fmt(/^[1-9][0-9]{5}$/, "A PIN code is 6 digits and doesn't start with 0.")(v);
/** ISO yyyy-mm-dd, a real date, not in the future. */
export function incorporatedOnError(v: string | null | undefined): string | null {
  if (!v) return null;
  const d = new Date(`${v}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || isNaN(+d) || d.toISOString().slice(0, 10) !== v) return "Use a date like 2019-04-01.";
  // ponytail: "future" means past today anywhere on earth (UTC+14), so a server in UTC never refuses today in India.
  return v > new Date(Date.now() + 14 * 3600e3).toISOString().slice(0, 10) ? "The date of incorporation can't be in the future." : null;
}

const PAN_HOLDER: Partial<Record<EntityType, [string, string]>> = {
  private_limited: ["C", "a company"],
  public_limited: ["C", "a company"],
  opc: ["C", "a company"],
  llp: ["F", "an LLP or firm"],
  partnership: ["F", "an LLP or firm"],
  sole_proprietorship: ["P", "a person"],
};
type CompanyLike = { taxId?: string | null; pan?: string | null; entityType?: string | null; address?: { state?: string | null; country?: string | null } | null };
/** Cross-checks between fields. Errors block saving; warnings are shown but don't. */
export function companyIssues(d: CompanyLike): { errors: Record<string, string>; warnings: Record<string, string> } {
  const errors: Record<string, string> = {};
  const warnings: Record<string, string> = {};
  const gstin = normId(d.taxId);
  const pan = normId(d.pan);
  const gstOk = gstin && !gstinError(gstin);
  if (gstOk && pan && !panError(pan) && gstin.slice(2, 12) !== pan) errors.taxId = "GSTIN doesn't contain this PAN.";
  const state = d.address?.state?.trim();
  const gstState = gstOk ? STATE_BY_CODE.get(gstin.slice(0, 2)) : undefined;
  if (gstState && state && isIndia(d.address?.country) && state !== gstState) warnings["address.state"] = `This GSTIN is registered in ${gstState} (${gstin.slice(0, 2)}), not ${state}.`;
  const holder = PAN_HOLDER[d.entityType as EntityType];
  if (holder && pan && !panError(pan) && pan[3] !== holder[0]) warnings.pan = `The 4th character of a PAN for ${holder[1]} is usually ${holder[0]}.`;
  return { errors, warnings };
}

/** An optional identifier: spaces stripped, uppercased, blank → undefined, checked by `check`. */
const idField = (check: (v: string) => string | null) =>
  z
    .string()
    .transform((s) => normId(s) || undefined)
    .superRefine((s, ctx) => {
      const e = s && check(s);
      if (e) ctx.addIssue({ code: "custom", message: e });
    })
    .optional();
const stateNames = new Set<string>(INDIAN_STATES.map((s) => s[1]));
const companyAddress = z
  .object({
    line1: opt(200, "the address line"),
    line2: opt(200, "the address line"),
    city: opt(100, "the city"),
    state: opt(100, "the state"),
    postalCode: opt(20, "the postal code"),
    country: opt(100, "the country").transform((c) => c ?? "India"),
  })
  .strict()
  .transform((a) => (isIndia(a.country) && a.postalCode ? { ...a, postalCode: a.postalCode.replace(/\s+/g, "") } : a))
  .superRefine((a, ctx) => {
    if (isIndia(a.country)) {
      if (a.state && !stateNames.has(a.state)) ctx.addIssue({ code: "custom", message: "Pick a state or union territory from the list.", path: ["state"] });
      const e = pinError(a.postalCode, a.country);
      if (e) ctx.addIssue({ code: "custom", message: e, path: ["postalCode"] });
    } else if (a.postalCode && !/^[A-Za-z0-9 -]+$/.test(a.postalCode)) {
      ctx.addIssue({ code: "custom", message: "Postal codes use letters, digits, spaces and hyphens.", path: ["postalCode"] });
    }
  });

/** Settings ▸ Organisation ▸ Company details. Blocking errors only; show companyIssues(...).warnings beside the fields. */
export const companySchema = z
  .object({
    legalName: opt(200, "the legal name"),
    tradeName: opt(200, "the trade name"),
    entityType: z
      .enum(ENTITY_TYPES.map((e) => e[0]) as [EntityType, ...EntityType[]])
      .or(z.literal("").transform(() => undefined))
      .optional(),
    taxId: idField(gstinError),
    pan: idField(panError),
    tan: idField(tanError),
    cin: idField(cinError),
    llpin: idField(llpinError),
    udyam: idField(udyamError),
    incorporatedOn: z
      .string()
      .trim()
      .transform((s) => s || undefined)
      .superRefine((s, ctx) => {
        const e = incorporatedOnError(s);
        if (e) ctx.addIssue({ code: "custom", message: e });
      })
      .optional(),
    address: companyAddress.optional(),
  })
  .strict()
  .superRefine((o, ctx) => {
    for (const [k, message] of Object.entries(companyIssues(o).errors)) ctx.addIssue({ code: "custom", message, path: [k] });
  });
export type CompanyDetails = z.infer<typeof companySchema>;
/** The keys of settings.org owned by the Company page (foundedYear is the old key incorporatedOn replaces). */
export const COMPANY_KEYS = ["legalName", "tradeName", "entityType", "taxId", "pan", "tan", "cin", "llpin", "udyam", "incorporatedOn", "address", "foundedYear"] as const;

/** "FY 2026–27" for the financial year containing `date` (calendar year when it starts in January). */
export function fyLabel(date: Date, fyStartMonth = 4): string {
  const y = date.getFullYear() - (date.getMonth() + 1 < fyStartMonth ? 1 : 0);
  return fyStartMonth === 1 ? `FY ${y}` : `FY ${y}–${String(y + 1).slice(2)}`;
}

export const billingSchema = z
  .object({
    name: opt(200, "the billing name"),
    email,
    /** Bill to the registered address (Company details); on unless stored false. */
    sameAddress: z.boolean().optional(),
    address: companyAddress.optional(),
    /** GSTIN for billing, e.g. a branch in another state; blank means the company GSTIN. */
    taxId: idField(gstinError),
  })
  .strict();
export type Billing = z.infer<typeof billingSchema>;

/** Lenient read of a stored object, field by field: a bad stored value shows as empty and the rest still read. */
const readEach = (shape: Record<string, z.ZodType>, raw: unknown): Record<string, unknown> => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    const r = shape[k]?.safeParse(v);
    if (r?.success && r.data !== undefined) out[k] = r.data;
  }
  return out;
};
export const readOrg = (settings: Record<string, unknown> | null | undefined): OrgDetails => readEach(orgDetailsSchema.shape, settings?.org) as OrgDetails;
export const readBilling = (settings: Record<string, unknown> | null | undefined): Billing => readEach(billingSchema.shape, settings?.["org.billing"]) as Billing;

/** The organisation's mark for the switcher and sidebar header: its logo, else its icon (else the UI shows its initial). */
export function orgMark(settings: Record<string, unknown> | null | undefined): { logoUrl?: string; icon?: string } {
  const o = readOrg(settings);
  return { logoUrl: o.logoUrl, icon: o.icon };
}
