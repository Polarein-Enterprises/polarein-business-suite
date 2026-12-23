"use server";
/*
 * Settings (src/lib/appearance.ts): the person's own (users.settings) and the workspace defaults
 * (workspaces.settings, src/lib/workspace-settings.ts). Kept out of actions.ts so it stays one small file.
 */
import { and, eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { DEFAULTS, normalize, readWorkspaceSettings, resolveSettings, settingsSchema, type Settings } from "@/lib/appearance";
import { WORKSPACE_KEYS, workspaceSettingsSchema } from "@/lib/workspace-settings";
import { LAYOUT_KEY } from "@/lib/home-layout";
import { builtinChoicesToKeep, FORMAT_KEYS, PERSON_GENERAL_KEYS } from "@/lib/general-settings";
import { canManageOrg } from "@/lib/org";
import { AppError } from "./pages";
import { requireNewFile } from "./files";
import { db, schema } from "./db";
import { z } from "zod";
import { audit } from "./org-run";
import { getBaseUser, getCurrentUser } from "./session";
import { endSession, sessionEmail } from "./auth";
import { fileIdOf, isFileUrl } from "@/lib/teamspace-icon";
import { AVATAR_KEY } from "@/lib/avatar";
import { SHORTCUTS_KEY } from "@/lib/shortcuts";
import { RECENT_KEY, SECTIONS_KEY } from "@/lib/sidebar-prefs";
import { asSystem } from "./db/tenant";

const AVATAR_TYPES = ["image/png", "image/jpeg", "image/webp"];
const AVATAR_MAX = 2 * 1024 * 1024;

type Saved = { ok: true } | { ok: false; error: string };
const firstError = (e: { issues: { message: string }[] }) => e.issues[0]?.message ?? "Check the values and try again.";

/** The current workspace's defaults (only those: workspaces.settings also holds the email setup). */
export async function getWorkspaceDefaults(): Promise<Settings> {
  const user = await getCurrentUser();
  const [ws] = await db.select({ settings: schema.workspaces.settings }).from(schema.workspaces).where(eq(schema.workspaces.id, user.workspaceId));
  return readWorkspaceSettings(ws?.settings);
}

/** Store a person's settings, dropping the ones equal to what they'd inherit (built-in + workspace). */
async function store(userId: string, next: Settings, cleared: string[] = []) {
  const inherited = resolveSettings(DEFAULTS, await getWorkspaceDefaults(), null);
  const u = schema.users;
  // "home.layout" (the Workspace home, src/server/home-actions.ts) and the photo live in the same column and are kept as they are.
  // 7.8: so are the language and tips keys, and a built-in date or number choice this screen can't send back.
  const keep = sql.join(
    [
      ...PERSON_GENERAL_KEYS.map((k) => sql`${k}::text, ${u.settings} -> ${k}::text`),
      ...builtinChoicesToKeep(next, inherited, cleared).filter(([k]) => k !== "workspace.timezone").map(([k, d]) => sql`${k}::text, case when ${u.settings} ->> ${k}::text = ${d}::text then ${u.settings} -> ${k}::text end`),
    ],
    sql`, `,
  );
  await db
    .update(u)
    .set({
      settings: sql`${JSON.stringify(normalize(next, inherited))}::jsonb || jsonb_strip_nulls(jsonb_build_object(${keep})) || jsonb_strip_nulls(jsonb_build_object(${LAYOUT_KEY}::text, ${u.settings} -> ${LAYOUT_KEY}::text, ${AVATAR_KEY}::text, ${u.settings} -> ${AVATAR_KEY}::text, ${SHORTCUTS_KEY}::text, ${u.settings} -> ${SHORTCUTS_KEY}::text, ${RECENT_KEY}::text, ${u.settings} -> ${RECENT_KEY}::text, ${SECTIONS_KEY}::text, ${u.settings} -> ${SECTIONS_KEY}::text))`,
    })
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
  const changed = [r.data.name !== me.name && "name", r.data.jobTitle !== (me.jobTitle ?? "") && "jobTitle"].filter(Boolean);
  await db.transaction(async (tx) => {
    await tx.update(schema.users).set({ name: r.data.name, jobTitle: r.data.jobTitle || null }).where(eq(schema.users.id, me.id));
    if (changed.length) await audit(me, "account.profile", { fields: changed }, tx);
  });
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
  delete next[AVATAR_KEY];
  delete next[SHORTCUTS_KEY];
  delete next[RECENT_KEY]; // the sidebar's own (src/server/sidebar-actions.ts); store() keeps them
  delete next[SECTIONS_KEY];
  for (const k of PERSON_GENERAL_KEYS) delete next[k]; // 7.8, saved by general/general-settings-actions.ts; store() keeps them
  for (const [k, v] of Object.entries(patch ?? {})) {
    if (v === null) delete next[k];
    else next[k] = v;
  }
  const r = settingsSchema.safeParse(next);
  if (!r.success) return { ok: false, error: firstError(r.error) };
  await store(user.id, r.data, FORMAT_KEYS.filter((k) => patch?.[k] === null));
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
  if (!canManageOrg(user.role))
    return {
      ok: false,
      error: "Only organisation owners and admins can change workspace defaults.",
    };
  const next = normalize(r.data);
  const ws = schema.workspaces;
  const drop = [...WORKSPACE_KEYS, "pages.fullWidth"];
  // 7.8: a built-in date or number choice made on the new settings screen stays; `next` can't carry it.
  const keep = sql.join(
    builtinChoicesToKeep(r.data, DEFAULTS).map(([k, d]) => sql`${k}::text, case when ${ws.settings} ->> ${k}::text = ${d}::text then ${ws.settings} -> ${k}::text end`).concat(sql`'_', null`),
    sql`, `,
  );
  await db.transaction(async (tx) => {
    await tx
      .update(ws)
      .set({
        settings: sql`(${ws.settings} - ${sql.raw(`array[${drop.map((k) => `'${k}'`).join(",")}]::text[]`)}) || jsonb_strip_nulls(jsonb_build_object(${keep})) || ${JSON.stringify(next)}::jsonb`,
      })
      .where(eq(ws.id, user.workspaceId));
    await tx.insert(schema.auditLog).values({
      workspaceId: user.workspaceId,
      actorId: user.id,
      action: "workspace.settings",
      detail: next,
    });
  });
  revalidatePath("/", "layout");
  return { ok: true };
}

/**
 * My account ▸ Photo: an uploaded PNG, JPEG or WebP up to 2 MB in this organisation, or null to remove it. Saved on
 * the signed-in person's users row for this organisation (never a "View as" one).
 */
export async function setAvatar(url: string | null): Promise<Saved> {
  const me = (await getBaseUser()) ?? (await getCurrentUser());
  const u = schema.users;
  if (url !== null) {
    if (typeof url !== "string" || !isFileUrl(url)) return { ok: false, error: "Upload the photo here." };
    const [f] = await db
      .select({ mime: schema.files.mime, size: schema.files.size })
      .from(schema.files)
      .where(and(eq(schema.files.id, fileIdOf(url)), eq(schema.files.workspaceId, me.workspaceId)));
    if (!f || !AVATAR_TYPES.includes(f.mime)) return { ok: false, error: "Use a PNG, JPEG or WebP image." };
    if (f.size > AVATAR_MAX) return { ok: false, error: "Photos can be up to 2 MB." };
    try {
      await requireNewFile(me, url, (me.settings as Record<string, unknown> | null)?.[AVATAR_KEY] as string | undefined);
    } catch (e) {
      if (e instanceof AppError) return { ok: false, error: e.message };
      throw e;
    }
  }
  const set = url
    ? sql`coalesce(${u.settings}, '{}'::jsonb) || jsonb_build_object(${AVATAR_KEY}::text, ${url}::text)`
    : sql`${u.settings} - ${AVATAR_KEY}::text`;
  await db.transaction(async (tx) => {
    await tx.update(u).set({ settings: set }).where(eq(u.id, me.id));
    await audit(me, "account.photo", { removed: url === null }, tx);
  });
  revalidatePath("/", "layout");
  return { ok: true };
}

/** My account ▸ Log out of all devices: every session for this email, this browser's too; then the sign-in page. */
export async function logOutEverywhere(): Promise<void> {
  const email = await sessionEmail();
  if (email) await asSystem(() => db.delete(schema.sessions).where(eq(schema.sessions.email, email)));
  await endSession();
  redirect("/login");
}
