/*
 * 7.8 GP-11, GP-12: the settings keys 7.8 adds, as flat keys beside the others in workspaces.settings and users.settings.
 * Absent means today's behaviour. The upload limit is not here: it is platform_settings.max_upload_mb (7.7). Older keys (time zone, date and time format) stay in appearance.ts. Pure.
 */
import { z } from "zod";
import { DEFAULTS, type SettingKey } from "./appearance";
import { canManageOrg, type OrgRole } from "./org";
import { cleanDomain } from "./setup/domain";

/**
 * Date, time and number choices (appearance.ts) where picking the built-in value is a real choice: format.ts prints it,
 * while nothing stored keeps each screen's own output. The older screens drop such a value, so their saves keep it.
 */
export const FORMAT_KEYS = ["tables.dateFormat", "tables.timeFormat", "tables.weekStart", "tables.numberLocale", "tables.currency", "workspace.timezone"] as const satisfies readonly SettingKey[];

/**
 * The stored built-in choices an older screen's save must not lose: those it sent nothing (or the built-in) for, where
 * it couldn't have meant "go back to the inherited value" because that is the built-in too.
 */
export function builtinChoicesToKeep(sent: Record<string, unknown>, inherited: Record<string, unknown>, cleared: readonly string[] = []) {
  return FORMAT_KEYS.filter((k) => !cleared.includes(k) && inherited[k] === DEFAULTS[k] && (sent[k] === undefined || sent[k] === DEFAULTS[k])).map((k) => [k, DEFAULTS[k] as string] as const);
}

/** "" = follow the level above. "en", "hi", "en-XA". */
const language = z.string().regex(/^([a-z]{2,3}(-[A-Z]{2})?)?$/, "Use a language code like en or hi.");
/** "" or what cleanDomain accepts: the same rule the setup wizard and the invite check use. */
const domain = z
  .string()
  .trim()
  .transform((v, ctx) => {
    const bare = v.replace(/^@/, "");
    const clean = bare && cleanDomain(bare);
    if (clean !== null) return clean;
    ctx.addIssue({ code: "custom", message: "Use a domain like example.com." });
    return z.NEVER;
  });
const line = (max: number) => z.string().trim().max(max, `Use ${max} characters or fewer.`);

/** Owners and admins set these. */
const workspaceShape = {
  "workspace.language": language,
  "workspace.languagesOff": z.array(language.min(2)).max(50),
  /** "" = no domain limit. */
  "workspace.googleDomain": domain,
  /** 0 = never empty the Trash. */
  "workspace.trashDays": z.literal([0, 7, 30, 90, 365]),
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
      if (r.success) return [k, r.data];
      // A domain limit that can't be read must not switch itself off: kept as it is, it allows nobody (inviteDomainAllows).
      if (k === "workspace.googleDomain" && stored[k] != null) return [k, typeof stored[k] === "string" ? stored[k] : JSON.stringify(stored[k])];
      return [k, structuredClone(fallback)];
    }),
  ) as GeneralSettings;
}
