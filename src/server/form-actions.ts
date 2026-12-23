"use server";

/*
 * 7.2.11 Table forms (TB-11): CRUD actions for form builders + unauthenticated loader for `/f/[token]`.
 * Anything that changes a form (create, edit, open/close, new link, delete) needs Full access on the table,
 * so a restricted table can't be opened to the public by an editor, and writes an audit_log row.
 */
import { randomBytes } from "node:crypto";
import { and, asc, eq, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { atLeast } from "@/lib/access";
import { FORM_CLOSED, formIsOpen, formUpdateSchema, isFormEligibleProp, type FormAccess, type FormFieldConfig, formUploadLimit } from "@/lib/forms";
import type { Prop } from "@/lib/props/types";
import { db, schema } from "./db";
import { getProps, getVisibleProps } from "./databases";
import { hiddenPropIds } from "./hidden-props";
import { uploadLimit } from "./general/upload-limit";
import { findForm, FORMS_OFF, orgSecurity } from "./org-security";
import { AppError, pageAccess, requirePage } from "./pages";
import { getCurrentUser, getSignedInUser, type CurrentUser } from "./session";
import { withWorkspace } from "./db/tenant";

const { auditLog, databaseForms, rowTemplates, users } = schema;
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
  name: string;
  access: FormAccess;
  chosenUserIds: string[];
  opensAt: string | null;
  opensRepeat: "daily" | "weekly" | "monthly" | null;
  status: "draft" | "open" | "closed";
  submitLabel: string;
  redirectUrl: string | null;
  acceptUntil: string | null;
  maxSubmissions: number | null;
  submissionsCount: number;
  rowTemplateId: string | null;
  notifyUserIds: string[];
};

const toForm = (r: typeof databaseForms.$inferSelect, showToken: boolean): DatabaseForm => ({
  id: r.id,
  databasePageId: r.databasePageId,
  token: showToken ? r.token : "",
  title: r.title,
  description: r.description,
  fields: (r.fields as unknown as FormFieldConfig[]) ?? [],
  thankYou: r.thankYou,
  enabled: r.status === "open",
  notifyOwners: r.notifyOwners,
  name: r.name,
  access: r.access,
  chosenUserIds: r.chosenUserIds,
  opensAt: r.opensAt?.toISOString() ?? null,
  opensRepeat: r.opensRepeat,
  status: r.status,
  submitLabel: r.submitLabel,
  redirectUrl: r.redirectUrl,
  acceptUntil: r.acceptUntil?.toISOString() ?? null,
  maxSubmissions: r.maxSubmissions,
  submissionsCount: r.submissionsCount,
  rowTemplateId: r.rowTemplateId,
  notifyUserIds: r.notifyUserIds,
});

async function requireFormTable(user: CurrentUser, databaseId: string) {
  const page = await requirePage(user, databaseId, "full");
  if (page.kind !== "database" || page.deletedAt) throw new AppError("NOT_FOUND", "Table not found.");
  return page;
}

async function requireForm(user: CurrentUser, formId: string) {
  const [form] = await db.select().from(databaseForms).where(and(eq(databaseForms.id, uuid.parse(formId)), isNull(databaseForms.deletedAt)));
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
    const rows = await db.select().from(databaseForms).where(and(eq(databaseForms.databasePageId, a.page.id), isNull(databaseForms.deletedAt))).orderBy(asc(databaseForms.createdAt));
    const showToken = atLeast(a.level, "edit");
    const hidden = await hiddenPropIds(user, a.page.id); // 7.6 AC-25: not its label, its help or what it is prefilled with
    const seen = (r: (typeof rows)[number]) => (hidden.size ? { ...r, fields: (r.fields as unknown as FormFieldConfig[]).filter((f) => !hidden.has(f.propId)) as unknown as typeof r.fields } : r);
    return { forms: rows.map((r) => toForm(seen(r), showToken)), canManage: atLeast(a.level, "full"), restricted: a.page.accessRestricted };
  }, false);
}

/** Creates a new form seeded with all eligible fields of the table. */
export async function createDatabaseForm(databaseId: string, title?: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const page = await requireFormTable(user, uuid.parse(databaseId));
    await requirePublicForms(user);
    const props = await getVisibleProps(user, page.id); // 7.6 AC-25
    const defaultFields: FormFieldConfig[] = props.filter((p) => isFormEligibleProp(p, "members")).map((p) => ({ propId: p.id, required: p.type === "title" }));
    const [row] = await db
      .insert(databaseForms)
      .values({ databasePageId: page.id, token: newToken(), name: title?.trim().slice(0, 80) || `${page.title || "Table"} form`.slice(0, 80), title: title?.trim().slice(0, 120) || `${page.title || "Table"} form`.slice(0, 120), fields: defaultFields, status: "draft", enabled: false, access: "members", createdBy: user.id })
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
    const status = parsed.status ?? (parsed.enabled === undefined ? form.status : parsed.enabled ? "open" : "closed");
    const access = parsed.access ?? form.access;
    if ((status === "open" && form.status !== "open") || (access === "public" && form.access !== "public")) await requirePublicForms(user);
    if (parsed.rowTemplateId) {
      const [t] = await db.select({ id: rowTemplates.id }).from(rowTemplates).where(and(eq(rowTemplates.id, parsed.rowTemplateId), eq(rowTemplates.databasePageId, form.databasePageId)));
      if (!t) throw new AppError("VALIDATION", "That template isn't on this table.");
    }
    const picked = [...(parsed.notifyUserIds ?? []), ...(parsed.chosenUserIds ?? [])];
    if (picked.length) {
      const found = await db.select({ id: users.id }).from(users).where(and(eq(users.workspaceId, user.workspaceId), eq(users.active, true)));
      const ok = new Set(found.map((u) => u.id));
      if (picked.some((id) => !ok.has(id))) throw new AppError("VALIDATION", "Pick people from this workspace.");
    }
    if (parsed.opensAt && parsed.opensAt !== form.opensAt?.toISOString() && new Date(parsed.opensAt) <= new Date()) throw new AppError("VALIDATION", "Pick an opening time in the future.");
    if (parsed.opensRepeat && !(parsed.opensAt ?? form.opensAt)) throw new AppError("VALIDATION", "Set an opening time to repeat.");
    // A new field must be a column of this table. One already on the form (its column since deleted, say) is kept as before.
    // 7.6 AC-25: a column hidden from the person saving is refused by id too; questions already on the form for one stay.
    const hidden = await hiddenPropIds(user, form.databasePageId);
    const had = (form.fields as unknown as FormFieldConfig[]) ?? [];
    if (parsed.fields.some((f) => hidden.has(f.propId))) throw new AppError("NOT_FOUND", "That column no longer exists.");
    const known = new Set([...had.map((f) => f.propId), ...(await getProps(form.databasePageId)).map((p) => p.id)]);
    const fields = [...parsed.fields.filter((f) => known.has(f.propId)), ...had.filter((f) => hidden.has(f.propId))];
    await db
      .update(databaseForms)
      .set({
        ...(parsed.name !== undefined ? { name: parsed.name } : {}),
        title: parsed.title,
        description: parsed.description ?? null,
        thankYou: parsed.thankYou,
        fields,
        status,
        enabled: status === "open",
        access,
        ...(parsed.notifyOwners !== undefined ? { notifyOwners: parsed.notifyOwners } : {}),
        ...(parsed.submitLabel !== undefined ? { submitLabel: parsed.submitLabel } : {}),
        ...(parsed.redirectUrl !== undefined ? { redirectUrl: parsed.redirectUrl || null } : {}),
        ...(parsed.acceptUntil !== undefined ? { acceptUntil: parsed.acceptUntil ? new Date(parsed.acceptUntil) : null } : {}),
        ...(parsed.maxSubmissions !== undefined ? { maxSubmissions: parsed.maxSubmissions } : {}),
        ...(parsed.rowTemplateId !== undefined ? { rowTemplateId: parsed.rowTemplateId } : {}),
        ...(parsed.notifyUserIds !== undefined ? { notifyUserIds: parsed.notifyUserIds } : {}),
        ...(parsed.chosenUserIds !== undefined ? { chosenUserIds: parsed.chosenUserIds } : {}),
        ...(parsed.opensAt !== undefined ? { opensAt: parsed.opensAt ? new Date(parsed.opensAt) : null, ...(parsed.opensAt ? {} : { opensRepeat: null }) } : {}),
        ...(parsed.opensRepeat !== undefined && parsed.opensAt !== null ? { opensRepeat: parsed.opensRepeat } : {}),
        updatedAt: new Date(),
      })
      .where(eq(databaseForms.id, form.id));
    await audit(user, form.databasePageId, "form.update", {
      formId: form.id,
      title: parsed.title,
      fields: fields.length,
      ...(status !== form.status ? { status } : {}),
      ...(parsed.notifyOwners !== undefined && parsed.notifyOwners !== form.notifyOwners ? { notifyOwners: parsed.notifyOwners } : {}),
    });
    if (access !== form.access) await audit(user, form.databasePageId, access === "public" ? "form.public_enabled" : "form.public_disabled", { formId: form.id });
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
    await db.update(databaseForms).set({ deletedAt: new Date(), updatedAt: new Date() }).where(eq(databaseForms.id, form.id));
    await audit(user, form.databasePageId, "form.delete", { formId: form.id, title: form.title });
  });
}

/** The people a form can tell, and the table's row templates (builder only; Full access). */
export async function formChoices(databaseId: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const page = await requireFormTable(user, uuid.parse(databaseId));
    const people = await db.select({ id: users.id, name: users.name }).from(users).where(and(eq(users.workspaceId, user.workspaceId), eq(users.active, true))).orderBy(asc(users.name));
    const templates = await db.select({ id: rowTemplates.id, name: rowTemplates.name }).from(rowTemplates).where(eq(rowTemplates.databasePageId, page.id)).orderBy(asc(rowTemplates.createdAt));
    return { people, templates };
  }, false);
}

export type PublicFormResult =
  | { state: "missing" }
  | { state: "closed"; message: string }
  | { state: "signin" }
  | {
      state: "open";
      /** The most one answer may upload (7.8 GP-12). */
      maxUploadMb: number;
      token: string;
      title: string;
      description: string | null;
      thankYou: string;
      submitLabel: string;
      redirectUrl: string | null;
      tableTitle: string;
      access: FormAccess;
      people: { id: string; name: string }[];
      fields: { config: FormFieldConfig; prop: Prop }[];
    };

/**
 * Loader for `/f/[token]` (no sign-in for public forms): only the form's own questions with their labels, options
 * and limits, never other table data. Unknown or regenerated token: "missing" (404). Draft, closed, past its date,
 * full, deleted table or in Trash: "closed" with the standard message.
 */
export async function loadPublicForm(token: string): Promise<PublicFormResult> {
  if (!/^[A-Za-z0-9_-]{16,80}$/.test(token)) return { state: "missing" };
  const row = await findForm(token); // null too while Settings ▸ Security "Allow public forms" is off
  if (!row) return { state: "missing" };
  const closed: PublicFormResult = { state: "closed", message: FORM_CLOSED };
  if (!formIsOpen(row.form, { tableDeleted: Boolean(row.table.deletedAt) })) return closed;
  // 7.8 GP-1: the visitor is found first; the rest reads the form's organisation, whoever is looking.
  const viewer = row.form.access === "public" ? null : await getSignedInUser();
  return withWorkspace(row.table.workspaceId, () => openForm(row, viewer));
}

async function openForm(row: NonNullable<Awaited<ReturnType<typeof findForm>>>, viewer: CurrentUser | null): Promise<PublicFormResult> {
  const closed: PublicFormResult = { state: "closed", message: FORM_CLOSED };
  if (row.form.access !== "public") {
    if (!viewer) return { state: "signin" };
    if (viewer.workspaceId !== row.table.workspaceId) return { state: "missing" };
    // Chosen people were picked by someone with Full access, so they need no access to the table itself.
    if (row.form.access === "chosen" ? !row.form.chosenUserIds.includes(viewer.id) : !(await pageAccess(viewer, row.table.id))?.level) return { state: "missing" };
  } else {
    // Same rule as the submit route: rows go in as the form's creator, so the form closes when they can't edit.
    const [creator] = await db.select().from(users).where(eq(users.id, row.form.createdBy));
    if (!creator?.active || !atLeast((await pageAccess(creator, row.form.databasePageId))?.level ?? null, "edit")) return closed;
  }
  const props = (await getProps(row.form.databasePageId)) as Prop[];
  const byId = new Map(props.map((p) => [p.id, p]));
  const fields = ((row.form.fields as unknown as FormFieldConfig[]) ?? [])
    .filter((f) => !f.hidden)
    .map((f) => ({ config: f, prop: byId.get(f.propId) }))
    .filter((x): x is { config: FormFieldConfig; prop: Prop } => Boolean(x.prop) && isFormEligibleProp(x.prop!, row.form.access));
  const people = viewer && fields.some((f) => f.prop.type === "person")
    ? await db.select({ id: users.id, name: users.name }).from(users).where(and(eq(users.workspaceId, viewer.workspaceId), eq(users.active, true))).orderBy(asc(users.name))
    : [];

  return {
    state: "open",
    maxUploadMb: formUploadLimit(row.form.access, await uploadLimit(row.table.workspaceId)).mb,
    token: row.form.token,
    title: row.form.title,
    description: row.form.description,
    thankYou: row.form.thankYou,
    submitLabel: row.form.submitLabel,
    redirectUrl: row.form.redirectUrl,
    // The table's name only for someone who can open the table.
    tableTitle: viewer && (await pageAccess(viewer, row.table.id))?.level ? row.table.title : "",
    access: row.form.access,
    people,
    fields,
  };
}
