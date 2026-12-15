"use server";

/*
 * 7.2.11 Table forms (TB-11): CRUD actions for form builders + unauthenticated loader for `/f/[token]`.
 * Anything that changes a form (create, edit, open/close, new link, delete) needs Full access on the table,
 * so a restricted table can't be opened to the public by an editor, and writes an audit_log row.
 */
import { randomBytes } from "node:crypto";
import { asc, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { atLeast } from "@/lib/access";
import { formUpdateSchema, isFormEligibleProp, type FormFieldConfig } from "@/lib/forms";
import type { Prop } from "@/lib/props/types";
import { db, schema } from "./db";
import { getProps } from "./databases";
import { FORMS_OFF, liveForm, orgSecurity } from "./org-security";
import { AppError, pageAccess, requirePage } from "./pages";
import { getCurrentUser, type CurrentUser } from "./session";

const { auditLog, databaseForms } = schema;
const uuid = z.uuid();

type Result<T> = { ok: true; data: T } | { ok: false; error: string };

async function run<T>(fn: () => Promise<T>, refresh = true): Promise<Result<T>> {
  try {
    const data = await fn();
    if (refresh) revalidatePath("/", "layout");
    return { ok: true, data };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.message };
    if (e instanceof z.ZodError) return { ok: false, error: e.issues[0]?.message ?? "Check the form fields and try again." };
    throw e;
  }
}

const audit = (user: CurrentUser, pageId: string, action: string, detail: Record<string, unknown>) =>
  db.insert(auditLog).values({ workspaceId: user.workspaceId, actorId: user.id, pageId, action, detail });

const requirePublicForms = async (user: CurrentUser) => {
  if (!(await orgSecurity(user.workspaceId)).publicForms) throw new AppError("FORBIDDEN", FORMS_OFF);
};

const newToken = () => randomBytes(24).toString("base64url");

export type DatabaseForm = {
  id: string;
  databasePageId: string;
  /** Empty for people below Can edit: they can see a table has forms, not the public link. */
  token: string;
  title: string;
  description: string | null;
  fields: FormFieldConfig[];
  thankYou: string;
  enabled: boolean;
  notifyOwners: boolean;
};

const toForm = (r: typeof databaseForms.$inferSelect, showToken: boolean): DatabaseForm => ({
  id: r.id,
  databasePageId: r.databasePageId,
  token: showToken ? r.token : "",
  title: r.title,
  description: r.description,
  fields: (r.fields as unknown as FormFieldConfig[]) ?? [],
  thankYou: r.thankYou,
  enabled: r.enabled,
  notifyOwners: r.notifyOwners,
});

async function requireFormTable(user: CurrentUser, databaseId: string) {
  const page = await requirePage(user, databaseId, "full");
  if (page.kind !== "database" || page.deletedAt) throw new AppError("NOT_FOUND", "Table not found.");
  return page;
}

async function requireForm(user: CurrentUser, formId: string) {
  const [form] = await db.select().from(databaseForms).where(eq(databaseForms.id, uuid.parse(formId)));
  if (!form) throw new AppError("NOT_FOUND", "Form no longer exists.");
  await requireFormTable(user, form.databasePageId);
  return form;
}

/** Forms on a table (view access). Links only for Can edit and up; `canManage` = Full access. */
export async function listDatabaseForms(databaseId: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const a = await pageAccess(user, uuid.parse(databaseId));
    if (!a?.level) throw new AppError("NOT_FOUND", "This page doesn't exist or you can't open it.");
    if (a.page.kind !== "database" || a.page.deletedAt) throw new AppError("NOT_FOUND", "Table not found.");
    const rows = await db.select().from(databaseForms).where(eq(databaseForms.databasePageId, a.page.id)).orderBy(asc(databaseForms.createdAt));
    const showToken = atLeast(a.level, "edit");
    return { forms: rows.map((r) => toForm(r, showToken)), canManage: atLeast(a.level, "full"), restricted: a.page.accessRestricted };
  }, false);
}

/** Creates a new form seeded with all eligible fields of the table. */
export async function createDatabaseForm(databaseId: string, title?: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const page = await requireFormTable(user, uuid.parse(databaseId));
    await requirePublicForms(user);
    const props = await getProps(page.id);
    const defaultFields: FormFieldConfig[] = props.filter(isFormEligibleProp).map((p) => ({ propId: p.id, required: p.type === "title" }));
    const [row] = await db
      .insert(databaseForms)
      .values({ databasePageId: page.id, token: newToken(), title: title?.trim().slice(0, 120) || `${page.title || "Table"} form`.slice(0, 120), fields: defaultFields, createdBy: user.id })
      .returning();
    await audit(user, page.id, "form.create", { formId: row.id, title: row.title });
    return toForm(row, true);
  });
}

/** Updates form settings, fields, required toggles and hidden pre-fills. */
export async function updateDatabaseForm(formId: string, patch: z.input<typeof formUpdateSchema>) {
  return run(async () => {
    const user = await getCurrentUser();
    const parsed = formUpdateSchema.parse(patch);
    const form = await requireForm(user, formId);
    if (parsed.enabled && !form.enabled) await requirePublicForms(user);
    await db
      .update(databaseForms)
      .set({
        title: parsed.title,
        description: parsed.description ?? null,
        thankYou: parsed.thankYou,
        fields: parsed.fields,
        ...(parsed.enabled !== undefined ? { enabled: parsed.enabled } : {}),
        ...(parsed.notifyOwners !== undefined ? { notifyOwners: parsed.notifyOwners } : {}),
        updatedAt: new Date(),
      })
      .where(eq(databaseForms.id, form.id));
    await audit(user, form.databasePageId, "form.update", {
      formId: form.id,
      title: parsed.title,
      fields: parsed.fields.length,
      ...(parsed.enabled !== undefined && parsed.enabled !== form.enabled ? { enabled: parsed.enabled } : {}),
      ...(parsed.notifyOwners !== undefined && parsed.notifyOwners !== form.notifyOwners ? { notifyOwners: parsed.notifyOwners } : {}),
    });
  });
}

/** New public link; the old one stops working at once. */
export async function regenerateFormToken(formId: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const form = await requireForm(user, formId);
    const token = newToken();
    await db.update(databaseForms).set({ token, updatedAt: new Date() }).where(eq(databaseForms.id, form.id));
    await audit(user, form.databasePageId, "form.update", { formId: form.id, regenerated: true });
    return token;
  });
}

export async function deleteDatabaseForm(formId: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const form = await requireForm(user, formId);
    await db.delete(databaseForms).where(eq(databaseForms.id, form.id));
    await audit(user, form.databasePageId, "form.delete", { formId: form.id, title: form.title });
  });
}

/** Unauthenticated loader for `/f/[token]`: exposes only enabled form metadata & visible configured fields. */
export async function loadPublicForm(token: string) {
  if (!/^[A-Za-z0-9_-]{16,80}$/.test(token)) return null;
  // Also null while Settings ▸ Security "Allow public forms" is off (not deleted; on again restores them).
  const row = await liveForm(token);
  if (!row) return null;
  // Same rule as the submit route: rows go in as the form's creator, so the form closes when they can't edit.
  const [creator] = await db.select().from(schema.users).where(eq(schema.users.id, row.form.createdBy));
  if (!creator?.active || !atLeast((await pageAccess(creator, row.form.databasePageId))?.level ?? null, "edit")) return null;
  const props = (await getProps(row.form.databasePageId)) as Prop[];
  const byId = new Map(props.map((p) => [p.id, p]));
  const fields = ((row.form.fields as unknown as FormFieldConfig[]) ?? [])
    .filter((f) => !f.hidden)
    .map((f) => ({ config: f, prop: byId.get(f.propId) }))
    .filter((x): x is { config: FormFieldConfig; prop: Prop } => Boolean(x.prop) && isFormEligibleProp(x.prop!));

  return {
    token: row.form.token,
    title: row.form.title,
    description: row.form.description,
    thankYou: row.form.thankYou,
    tableTitle: row.table.title,
    fields,
  };
}
