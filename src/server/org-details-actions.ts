"use server";
/*
 * Settings ▸ Organisation ▸ General, Company details and Billing details (docs/org-settings-spec.md §2.4, §4).
 * The pages save one field at a time, so each action takes a patch: a key that is present is set, or dropped
 * when blank; keys not sent stay as stored. Owners and admins only. Errors come back as { ok: false, error }.
 */
import { eq } from "drizzle-orm";
import { z } from "zod";
import { allSettingsSchema } from "@/lib/appearance";
import { billingSchema, COMPANY_KEYS, companyIssues, companySchema, CURRENCIES, ORG_DEFAULTS, orgDetailsSchema, orgMark } from "@/lib/org";
import { db, schema } from "./db";
import { checkIconFile, requireNewFile } from "./files";
import { dropPublicBranding } from "./general/public-branding";
import { audit, requireAdmin, run } from "./org-run";
import { AppError } from "./pages";
import type { CurrentUser } from "./session";

const { workspaces } = schema;
type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? { ...(v as Obj) } : {});

/** Sets each sent key on `target` (blank → removed); returns the keys whose value changed. */
function merge(target: Obj, sent: string[], values: Obj): string[] {
  const changed: string[] = [];
  for (const k of sent) {
    const before = JSON.stringify(target[k]);
    if (values[k] === undefined) delete target[k];
    else target[k] = values[k];
    if (JSON.stringify(target[k]) !== before) changed.push(k);
  }
  return changed;
}

/**
 * Read-modify-write of workspaces.settings under a row lock, so two saves at once (or another page's save of
 * other keys) never undo each other. `edit` changes the copy and returns the changed key names for the audit row
 * (names only, never values); nothing changed → nothing written.
 */
async function editSettings(user: CurrentUser, action: string, edit: (s: Obj) => string[], name?: string) {
  await db.transaction(async (tx) => {
    const [ws] = await tx.select({ name: workspaces.name, settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, user.workspaceId)).for("update");
    if (!ws) throw new AppError("NOT_FOUND", "This organisation doesn't exist any more.");
    const s = obj(ws.settings);
    const keys = edit(s);
    if (name !== undefined && name !== ws.name) keys.unshift("name");
    if (!keys.length) return;
    await tx.update(workspaces).set({ settings: s, ...(name !== undefined ? { name } : {}) }).where(eq(workspaces.id, user.workspaceId));
    await audit(user, action, { keys }, tx);
  });
  dropPublicBranding(); // name and logo show on /login
}

const d = orgDetailsSchema.shape;
const generalPatch = z
  .object({
    name: z.string().trim().min(1, "Give the organisation a name.").max(80, "Keep the name to 80 characters.").optional(),
    /** Blank: the built-in time zone. */
    timezone: z.union([z.literal(""), allSettingsSchema.shape["workspace.timezone"].unwrap()]).optional(),
    /** Blank: the built-in currency. */
    currency: z.union([z.literal(""), z.enum(CURRENCIES.map((c) => c[0]) as [string, ...string[]])]).optional(),
    details: z
      .object({
        icon: d.icon,
        logoUrl: d.logoUrl,
        description: d.description,
        website: d.website,
        email: d.email,
        phone: d.phone,
        fyStartMonth: d.fyStartMonth,
        workingDays: d.workingDays,
        workStart: d.workStart,
        workEnd: d.workEnd,
      })
      .strict()
      .optional(),
  })
  .strict();

/** General: the name (workspaces.name, so the switcher, sidebar and titles follow), time zone, currency and the General keys of settings.org. */
export async function saveOrgGeneral(input: z.input<typeof generalPatch>) {
  return run(async () => {
    const user = await requireAdmin();
    const v = generalPatch.parse(input);
    if (v.details?.logoUrl) {
      await checkIconFile(user.workspaceId, v.details.logoUrl);
      const [ws] = await db.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, user.workspaceId));
      await requireNewFile(user, v.details.logoUrl, orgMark(ws?.settings).logoUrl);
    }
    await editSettings(
      user,
      "org.general",
      (s) => {
        const keys: string[] = [];
        if (v.timezone !== undefined) keys.push(...merge(s, ["workspace.timezone"], { "workspace.timezone": v.timezone || undefined }));
        if (v.currency !== undefined) keys.push(...merge(s, ["tables.currency"], { "tables.currency": v.currency || undefined }));
        if (v.details) {
          const org = obj(s.org);
          keys.push(...merge(org, Object.keys(input.details ?? {}), v.details));
          const start = (org.workStart as string | undefined) ?? ORG_DEFAULTS.workStart;
          const end = (org.workEnd as string | undefined) ?? ORG_DEFAULTS.workEnd;
          if (start >= end) throw new AppError("VALIDATION", "Working hours must end after they start.");
          s.org = org;
        }
        return keys;
      },
      v.name,
    );
  });
}

/** Company details: legal name, entity type, Indian identifiers and the registered address (spec §4). */
export async function saveOrgCompany(input: z.input<typeof companySchema>) {
  return run(async () => {
    const user = await requireAdmin();
    const v = companySchema.parse(input);
    const sent = Object.keys(input).filter((k) => (COMPANY_KEYS as readonly string[]).includes(k));
    await editSettings(user, "org.company", (s) => {
      const org = obj(s.org);
      const keys = merge(org, sent, v);
      // A date of incorporation replaces the old foundedYear.
      if (v.incorporatedOn && "foundedYear" in org) {
        delete org.foundedYear;
        keys.push("foundedYear");
      }
      // The GSTIN↔PAN check runs on the stored pair, so changing one can't leave them disagreeing.
      const clash = (sent.includes("taxId") || sent.includes("pan")) && companyIssues(org).errors.taxId;
      if (clash) throw new AppError("VALIDATION", clash);
      s.org = org;
      return keys;
    });
  });
}

/** Billing details: billing name, email, "same as registered address", billing address and GSTIN. */
export async function saveOrgBilling(input: z.input<typeof billingSchema>) {
  return run(async () => {
    const user = await requireAdmin();
    const v = billingSchema.parse(input);
    await editSettings(user, "org.billing", (s) => {
      const b = obj(s["org.billing"]);
      const keys = merge(b, Object.keys(input), v);
      s["org.billing"] = b;
      return keys;
    });
  });
}
