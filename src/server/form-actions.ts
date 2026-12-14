"use server";

/*
 * 7.2.11 Table forms (TB-11): CRUD actions for form builders + unauthenticated loader for `/f/[token]`.
 */
import { randomBytes } from "node:crypto";
import { and, asc, eq, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { formUpdateSchema, isFormEligibleProp, type FormFieldConfig } from "@/lib/forms";
import type { Prop } from "@/lib/props/types";
import { db, schema } from "./db";
import { getProps } from "./databases";
import { AppError, requirePage } from "./pages";
import { getCurrentUser } from "./session";

const { databaseForms, pages } = schema;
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

export type DatabaseForm = {
  id: string;
  databasePageId: string;
  token: string;
  title: string;
  description: string | null;
  fields: FormFieldConfig[];
  thankYou: string;
  enabled: boolean;
  notifyOwners: boolean;
};

/** Lists all forms configured on a table (requires view access). */
export async function listDatabaseForms(databaseId: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const page = await requirePage(user, uuid.parse(databaseId), "view");
    if (page.kind !== "database" || page.deletedAt) throw new AppError("NOT_FOUND", "Table not found.");
    const rows = await db
      .select()
      .from(databaseForms)
      .where(eq(databaseForms.databasePageId, page.id))
      .orderBy(asc(databaseForms.createdAt));
    return rows.map((r) => ({
      id: r.id,
      databasePageId: r.databasePageId,
      token: r.token,
      title: r.title,
      description: r.description,
      fields: (r.fields as unknown as FormFieldConfig[]) ?? [],
      thankYou: r.thankYou,
      enabled: r.enabled,
      notifyOwners: r.notifyOwners,
    }));
  }, false);
}

/** Creates a new form seeded with all eligible fields of the table. */
export async function createDatabaseForm(databaseId: string, title?: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const page = await requirePage(user, uuid.parse(databaseId), "edit");
    if (page.kind !== "database" || page.deletedAt) throw new AppError("NOT_FOUND", "Table not found.");
    const props = await getProps(page.id);
    const defaultFields: FormFieldConfig[] = props.filter(isFormEligibleProp).map((p) => ({
      propId: p.id,
      required: p.type === "title",
    }));
    const token = randomBytes(24).toString("base64url");
    const [row] = await db
      .insert(databaseForms)
      .values({
        databasePageId: page.id,
        token,
        title: title?.trim() || `${page.title || "Table"} form`,
        fields: defaultFields,
        createdBy: user.id,
      })
      .returning();
    return {
      id: row.id,
      databasePageId: row.databasePageId,
      token: row.token,
      title: row.title,
      description: row.description,
      fields: defaultFields,
      thankYou: row.thankYou,
      enabled: row.enabled,
      notifyOwners: row.notifyOwners,
    } satisfies DatabaseForm;
  });
}

/** Updates form settings, fields, required toggles and hidden pre-fills. */
export async function updateDatabaseForm(formId: string, patch: z.input<typeof formUpdateSchema>) {
  return run(async () => {
    const user = await getCurrentUser();
    const parsed = formUpdateSchema.parse(patch);
    const [form] = await db.select().from(databaseForms).where(eq(databaseForms.id, uuid.parse(formId)));
    if (!form) throw new AppError("NOT_FOUND", "Form no longer exists.");
    await requirePage(user, form.databasePageId, "edit");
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
  });
}

export async function deleteDatabaseForm(formId: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const [form] = await db.select().from(databaseForms).where(eq(databaseForms.id, uuid.parse(formId)));
    if (!form) throw new AppError("NOT_FOUND", "Form no longer exists.");
    await requirePage(user, form.databasePageId, "edit");
    await db.delete(databaseForms).where(eq(databaseForms.id, form.id));
  });
}

/** Unauthenticated loader for `/f/[token]`: exposes only enabled form metadata & visible configured fields. */
export async function loadPublicForm(token: string) {
  if (!/^[A-Za-z0-9_-]{16,80}$/.test(token)) return null;
  const [row] = await db
    .select({
      form: databaseForms,
      tableDeleted: pages.deletedAt,
      tableKind: pages.kind,
      tableTitle: pages.title,
    })
    .from(databaseForms)
    .innerJoin(pages, eq(pages.id, databaseForms.databasePageId))
    .where(and(eq(databaseForms.token, token), eq(databaseForms.enabled, true), isNull(pages.deletedAt)));
  if (!row || row.tableKind !== "database") return null;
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
    tableTitle: row.tableTitle,
    fields,
  };
}
