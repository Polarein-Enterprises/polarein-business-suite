/** Profile photo: users.settings["avatarUrl"], an uploaded "/api/files/<id>" (per organisation). */
import { isFileUrl } from "./teamspace-icon";

export const AVATAR_KEY = "avatarUrl";

export function avatarOf(
  settings: Record<string, unknown> | null | undefined,
): string | undefined {
  const v = settings?.[AVATAR_KEY];
  return typeof v === "string" && isFileUrl(v) ? v : undefined;
}

export const initialsOf = (name: string) =>
  name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0] ?? "")
    .join("")
    .toUpperCase();
