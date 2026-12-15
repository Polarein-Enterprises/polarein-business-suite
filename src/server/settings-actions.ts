"use server";
/*
 * Settings (src/lib/appearance.ts): the person's own (users.settings) and the workspace defaults
 * (workspaces.settings, src/lib/workspace-settings.ts). Kept out of actions.ts so it stays one small file.
 */
import { eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { DEFAULTS, normalize, readWorkspaceSettings, resolveSettings, settingsSchema, type Settings } from "@/lib/appearance";
import { WORKSPACE_KEYS, workspaceSettingsSchema } from "@/lib/workspace-settings";
import { LAYOUT_KEY } from "@/lib/home-layout";
import { canManageOrg } from "@/lib/org";
import { db, schema } from "./db";
import { z } from "zod";
import { getBaseUser, getCurrentUser } from "./session";

type Saved = { ok: true } | { ok: false; error: string };
const firstError = (e: { issues: { message: string }[] }) => e.issues[0]?.message ?? "Check the values and try again.";

/** The current workspace's defaults (only those: workspaces.settings also holds the email setup). */
export async function getWorkspaceDefaults(): Promise<Settings> {
  const user = await getCurrentUser();
  const [ws] = await db.select({ settings: schema.workspaces.settings }).from(schema.workspaces).where(eq(schema.workspaces.id, user.workspaceId));
  return readWorkspaceSettings(ws?.settings);
}

/** Store a person's settings, dropping the ones equal to what they'd inherit (built-in + workspace). */
async function store(userId: string, next: Settings) {
  const inherited = resolveSettings(DEFAULTS, await getWorkspaceDefaults(), null);
  const u = schema.users;
  // "home.layout" (the Workspace home, src/server/home-actions.ts) lives in the same column and is kept as it is.
  await db
    .update(u)
    .set({ settings: sql`${JSON.stringify(normalize(next, inherited))}::jsonb || jsonb_strip_nulls(jsonb_build_object(${LAYOUT_KEY}::text, ${u.settings} -> ${LAYOUT_KEY}::text))` })
    .where(eq(u.id, userId));
  revalidatePath("/", "layout");
}

const profileSchema = z.object({
  name: z.string().trim().min(1, "Enter your name.").max(80, "Use up to 80 characters for your name."),
  jobTitle: z.string().trim().max(80, "Use up to 80 characters for the job title."),
});

/** Settings ▸ Profile: my name and job title in this workspace. Always the signed-in person, never a "View as" one. */
export async function updateProfile(input: unknown): Promise<Saved> {
  const r = profileSchema.safeParse(input);
  if (!r.success) return { ok: false, error: firstError(r.error) };
  const me = (await getBaseUser()) ?? (await getCurrentUser());
  await db.update(schema.users).set({ name: r.data.name, jobTitle: r.data.jobTitle || null }).where(eq(schema.users.id, me.id));
  revalidatePath("/", "layout");
  return { ok: true };
}

/** Replace the current person's settings. The whole object is sent, so a reset is just a smaller object. */
export async function saveSettings(input: unknown): Promise<Saved> {
  const r = settingsSchema.safeParse(input);
  if (!r.success) return { ok: false, error: firstError(r.error) };
  const user = await getCurrentUser();
  await store(user.id, r.data);
  return { ok: true };
}

/** Change some of the current person's settings (e.g. the command palette's density command). null clears a key. */
export async function updateSettings(patch: Record<string, unknown>): Promise<Saved> {
  const user = await getCurrentUser();
  const next: Record<string, unknown> = { ...(user.settings ?? {}) };
  delete next["pages.fullWidth"]; // old key, read as pages.width
  delete next[LAYOUT_KEY]; // not a setting; store() keeps it
  for (const [k, v] of Object.entries(patch ?? {})) {
    if (v === null) delete next[k];
    else next[k] = v;
  }
  const r = settingsSchema.safeParse(next);
  if (!r.success) return { ok: false, error: firstError(r.error) };
  await store(user.id, r.data);
  return { ok: true };
}

/**
 * Replace the workspace defaults. Other keys in workspaces.settings (the email setup) are kept: one
 * statement removes the default keys and adds the new ones.
 * Organisation owners and admins only (src/lib/org.ts).
 */
export async function saveWorkspaceSettings(input: unknown): Promise<Saved> {
  const r = workspaceSettingsSchema.safeParse(input);
  if (!r.success) return { ok: false, error: firstError(r.error) };
  const user = await getCurrentUser();
  if (!canManageOrg(user.role)) return { ok: false, error: "Only organisation owners and admins can change workspace defaults." };
  const next = normalize(r.data);
  const ws = schema.workspaces;
  const drop = [...WORKSPACE_KEYS, "pages.fullWidth"];
  await db.transaction(async (tx) => {
    await tx
      .update(ws)
      .set({ settings: sql`(${ws.settings} - ${sql.raw(`array[${drop.map((k) => `'${k}'`).join(",")}]::text[]`)}) || ${JSON.stringify(next)}::jsonb` })
      .where(eq(ws.id, user.workspaceId));
    await tx.insert(schema.auditLog).values({ workspaceId: user.workspaceId, actorId: user.id, action: "workspace.settings", detail: next });
  });
  revalidatePath("/", "layout");
  return { ok: true };
}
