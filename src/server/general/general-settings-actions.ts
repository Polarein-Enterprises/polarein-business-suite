"use server";
/*
 * 7.8 GP-11, GP-12: the settings the new screens save. A person's own keys go to users.settings, the organisation's to
 * workspaces.settings, the upload limit to platform_settings (one value, 7.7). Every save is a merge of the keys sent, so
 * it never wipes another key, and what was picked is stored even when it equals the built-in (format.ts prints it;
 * nothing stored keeps each screen's own output). null removes a key. Name and logo stay with saveOrgGeneral.
 */
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { allSettingsSchema } from "@/lib/appearance";
import { MAX_UPLOAD_CEILING_MB } from "@/lib/files";
import { canSetGeneralSetting, FORMAT_KEYS, generalSettingsSchema, PERSON_GENERAL_KEYS, readGeneralSettings, WORKSPACE_GENERAL_KEYS, type GeneralKey } from "@/lib/general-settings";
import { emailDomain } from "@/lib/setup/domain";
import { db, schema } from "@/server/db";
import { audit, requireAdmin, run, type OrgResult } from "@/server/org-run";
import { AppError } from "@/server/pages";
import { updatePlatformSettings } from "@/server/platform-settings";
import { getBaseUser, getCurrentUser } from "@/server/session";
import { TRASH_GRACE_DAYS } from "../../../server/trash-retention";
import { dropPublicBranding } from "./public-branding";
import { uploadLimit } from "./upload-limit";

const { users, workspaces, teamspaces } = schema;
type Values = Record<string, unknown>;

/** The keys of `shape`, each optional and nullable (null removes it). Unknown keys are refused. */
const patchOf = (shape: Record<string, z.ZodType>) => z.strictObject(Object.fromEntries(Object.entries(shape).map(([k, v]) => [k, v.nullable().optional()])));
/** The stored-value schema of a key, without its "optional". */
const required = (s: z.ZodType) => (s instanceof z.ZodOptional ? (s.unwrap() as z.ZodType) : s);
const general = generalSettingsSchema.shape as unknown as Record<string, z.ZodType>;
const appearance = allSettingsSchema.shape as unknown as Record<string, z.ZodType>;
const shapeOf = (keys: readonly string[], from: Record<string, z.ZodType>) => Object.fromEntries(keys.map((k) => [k, required(from[k])]));

const personFormats = [...FORMAT_KEYS.filter((k) => k !== "workspace.timezone"), "general.timezone"] as const;
const PERSON_KEYS = [...PERSON_GENERAL_KEYS, ...personFormats] as const;
const personSchema = patchOf({ ...shapeOf(PERSON_GENERAL_KEYS, general), ...shapeOf(personFormats, appearance) });
const WORKSPACE_KEYS = [...WORKSPACE_GENERAL_KEYS, ...FORMAT_KEYS] as const;
const workspaceSchema = patchOf({
  ...shapeOf(WORKSPACE_GENERAL_KEYS, general),
  ...shapeOf(FORMAT_KEYS, appearance),
  "workspace.maxUploadMb": z.number().int().min(1).max(MAX_UPLOAD_CEILING_MB, `The largest upload is at most ${MAX_UPLOAD_CEILING_MB} MB.`),
});

const only = (stored: Values | null | undefined, keys: readonly string[]) => Object.fromEntries(keys.filter((k) => stored?.[k] !== undefined).map((k) => [k, stored![k]]));

/** `settings - removed || set` in one statement, so a save of other keys at the same moment is never undone. */
function merged(column: typeof users.settings | typeof workspaces.settings, set: Values, removed: string[]) {
  const drop = removed.length ? sql`(coalesce(${column}, '{}'::jsonb) - array[${sql.join(removed.map((k) => sql`${k}`), sql`, `)}]::text[])` : sql`coalesce(${column}, '{}'::jsonb)`;
  return sql`${drop} || ${JSON.stringify(set)}::jsonb`;
}

const split = (patch: Values) => ({
  set: Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== null && v !== undefined && v !== "")),
  removed: Object.entries(patch)
    .filter(([, v]) => v === null || v === "")
    .map(([k]) => k),
});

/** My account: what I chose (absent = not chosen) and what the organisation chose. Always the signed-in person. */
export async function getMyGeneralSettings() {
  const user = (await getBaseUser()) ?? (await getCurrentUser()); // never a "View as" person
  const [ws] = await db.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, user.workspaceId));
  return { role: user.role, mine: only(user.settings, PERSON_KEYS), firm: only(ws?.settings, ["workspace.language", "workspace.languagesOff", "welcome.enabled", ...FORMAT_KEYS]) };
}

export async function saveMyGeneralSettings(patch: unknown): Promise<OrgResult> {
  return run(async () => {
    const user = (await getBaseUser()) ?? (await getCurrentUser()); // never a "View as" person
    const v = personSchema.parse(patch) as Values;
    for (const k of PERSON_GENERAL_KEYS) if (k in v && !canSetGeneralSetting(user.role, k)) throw new AppError("FORBIDDEN", "Guests don't have welcome tips.");
    const { set, removed } = split(v);
    if (!Object.keys(v).length) return;
    await db.update(users).set({ settings: merged(users.settings, set, removed) }).where(eq(users.id, user.id));
  });
}

/** The organisation's stored choices, for owners and admins. `trashFrom`: nothing is removed from Trash before it. */
export async function getWorkspaceGeneralSettings() {
  const user = await requireAdmin();
  const [ws] = await db.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, user.workspaceId));
  return {
    stored: only(ws?.settings, WORKSPACE_KEYS),
    general: readGeneralSettings(ws?.settings),
    maxUploadMb: (await uploadLimit(user.workspaceId)).mb,
    trashFrom: (ws?.settings?.["workspace.trashFrom"] as string | undefined) ?? null,
  };
}

/**
 * Save some of the organisation's settings. A new Google domain needs it typed again in `confirmDomain`. Choosing a
 * Trash period deletes nothing at once: the first removal is at least TRASH_GRACE_DAYS later.
 */
export async function saveWorkspaceGeneralSettings(patch: unknown, confirmDomain?: string): Promise<OrgResult> {
  return run(async () => {
    const user = await requireAdmin();
    const v = workspaceSchema.parse(patch) as Values;
    const { "workspace.maxUploadMb": maxUploadMb, ...rest } = v;
    for (const k of Object.keys(rest)) if ((WORKSPACE_GENERAL_KEYS as string[]).includes(k) && !canSetGeneralSetting(user.role, k as GeneralKey)) throw new AppError("FORBIDDEN", "Only organisation owners and admins can change this.");
    const { set, removed } = split(rest);
    const teamspaceIds = [...new Set((set["invites.teamspaceIds"] as string[] | undefined) ?? [])];
    if (teamspaceIds.length) {
      const found = await db.select({ id: teamspaces.id }).from(teamspaces).where(and(eq(teamspaces.workspaceId, user.workspaceId), inArray(teamspaces.id, teamspaceIds), isNull(teamspaces.archivedAt)));
      if (found.length !== teamspaceIds.length) throw new AppError("VALIDATION", "Pick teamspaces of this organisation that aren't archived.");
      set["invites.teamspaceIds"] = teamspaceIds;
    }

    let message: string | undefined;
    if (Object.keys(rest).length) {
      await db.transaction(async (tx) => {
        const [ws] = await tx.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, user.workspaceId)).for("update");
        if (!ws) throw new AppError("NOT_FOUND", "This organisation doesn't exist any more.");
        const before = (ws.settings ?? {}) as Values;
        const changes = Object.fromEntries(
          [...Object.keys(set), ...removed].filter((k) => JSON.stringify(before[k]) !== JSON.stringify(set[k])).map((k) => [k, { from: before[k] ?? null, to: set[k] ?? null }]),
        );
        if (!Object.keys(changes).length) return;

        const domain = changes["workspace.googleDomain"];
        if (domain?.to) {
          const typed = (confirmDomain ?? "").trim().toLowerCase().replace(/^@/, "");
          if (typed !== domain.to) throw new AppError("VALIDATION", "Type the new domain again to confirm it.");
          const people = await tx.select({ email: users.email, role: users.role }).from(users).where(and(eq(users.workspaceId, user.workspaceId), eq(users.active, true), isNull(users.removedAt)));
          const outside = people.filter((p) => p.role !== "guest" && emailDomain(p.email) !== domain.to).length;
          if (outside) message = `Saved. ${outside} ${outside === 1 ? "person has" : "people have"} an address outside ${domain.to}. They keep their accounts.`;
        }

        const extra: Values = {};
        const gone = [...removed];
        const trash = changes["workspace.trashDays"];
        // Stored 0 and nothing stored are both Never.
        if (trash && (trash.to || trash.from)) {
          if (trash.to) extra["workspace.trashFrom"] = new Date(Date.now() + TRASH_GRACE_DAYS * 86_400_000).toISOString();
          else gone.push("workspace.trashFrom");
        }
        await tx.update(workspaces).set({ settings: merged(workspaces.settings, { ...set, ...extra }, gone) }).where(eq(workspaces.id, user.workspaceId));
        if (domain) await audit(user, "workspace.domain_changed", domain, tx);
        await audit(user, "workspace.settings", { changes }, tx);
      });
      dropPublicBranding(); // login message and language show on /login
    }
    // Its own transaction and audit line (platform.updated), where 7.7 keeps the value.
    if (maxUploadMb !== undefined) await updatePlatformSettings(user, { maxUploadMb: (maxUploadMb as number | null) ?? 25 });
    return message;
  });
}
