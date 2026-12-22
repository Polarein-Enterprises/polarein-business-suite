/*
 * 7.8 GP-11, GP-12: the settings keys 7.8 adds, as flat keys beside the others in workspaces.settings and users.settings.
 * Absent means today's behaviour. Older keys (time zone, date and time format) stay in appearance.ts. Pure.
 */
import { z } from "zod";
import { canManageOrg, type OrgRole } from "./org";

/** "" = follow the level above. "en", "hi", "en-XA". */
const language = z.string().regex(/^([a-z]{2,3}(-[A-Z]{2})?)?$/, "Use a language code like en or hi.");
const domain = z
  .string()
  .trim()
  .toLowerCase()
  .transform((v) => v.replace(/^@/, ""))
  .pipe(z.string().max(253).regex(/^(([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,})?$/, "Use a domain like example.com."));
const line = (max: number) => z.string().trim().max(max, `Use ${max} characters or fewer.`);

/** Owners and admins set these. */
const workspaceShape = {
  "workspace.language": language,
  "workspace.languagesOff": z.array(language.min(2)).max(50),
  /** "" = no domain limit. */
  "workspace.googleDomain": domain,
  /** 0 = never empty the Trash. */
  "workspace.trashDays": z.literal([0, 7, 30, 90, 365]),
  "workspace.maxUploadMb": z.number().int().min(1).max(100),
  "invites.expiryDays": z.literal([7, 14, 30]),
  "invites.teamspaceIds": z.array(z.guid()).max(20),
  "welcome.enabled": z.boolean(),
  "login.message": line(280),
  "support.contact": line(120),
};
/** A person sets these for themselves. */
const personShape = {
  "general.language": language,
  "general.hideTips": z.boolean(),
};

/** For user input: strict, every key optional. */
export const generalSettingsSchema = z.object({ ...workspaceShape, ...personShape }).partial().strict();
export type GeneralSettings = Required<z.infer<typeof generalSettingsSchema>>;
export type GeneralKey = keyof GeneralSettings;

export const GENERAL_DEFAULTS: Readonly<GeneralSettings> = {
  "workspace.language": "en",
  "workspace.languagesOff": [],
  "workspace.googleDomain": "",
  "workspace.trashDays": 0,
  "workspace.maxUploadMb": 25,
  "invites.expiryDays": 14,
  "invites.teamspaceIds": [],
  "welcome.enabled": true,
  "login.message": "",
  "support.contact": "",
  "general.language": "",
  "general.hideTips": false,
};

export const WORKSPACE_GENERAL_KEYS = Object.keys(workspaceShape) as (keyof typeof workspaceShape)[];
export const PERSON_GENERAL_KEYS = Object.keys(personShape) as (keyof typeof personShape)[];

/** Guests have no welcome tips (GP-11). */
export function canSetGeneralSetting(role: OrgRole, key: GeneralKey): boolean {
  if (key in workspaceShape) return canManageOrg(role);
  return key !== "general.hideTips" || role !== "guest";
}

/** Lenient read of stored settings: every key is set; a missing or malformed value is its default. Never throws. */
export function readGeneralSettings(raw: unknown): GeneralSettings {
  const stored = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const shape: Record<string, z.ZodType> = { ...workspaceShape, ...personShape };
  return Object.fromEntries(
    Object.entries(GENERAL_DEFAULTS).map(([k, fallback]) => {
      const r = shape[k].safeParse(stored[k]);
      return [k, r.success ? r.data : structuredClone(fallback)];
    }),
  ) as GeneralSettings;
}
