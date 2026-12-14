/*
 * Workspace defaults (Settings ▸ Workspace): the middle layer of docs/workspace-plan.md §4.6. Stored as flat
 * keys in workspaces.settings, next to its other keys ("email", src/server/mailer.ts), which are left alone.
 * Pure: shared by the settings action, the settings page and the tests.
 */
import { allSettingsSchema, WORKSPACE_DEFS, type SettingKey } from "./appearance";

export const WORKSPACE_KEYS = WORKSPACE_DEFS.map((d) => d.key);

/** Strict: only the keys a workspace can default; unknown keys and bad values are errors. */
export const workspaceSettingsSchema = allSettingsSchema.pick(Object.fromEntries(WORKSPACE_KEYS.map((k) => [k, true])) as Record<SettingKey, true>).strict();

