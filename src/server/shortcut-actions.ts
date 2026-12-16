"use server";
/* Keyboard shortcuts the person changed (src/lib/shortcuts.ts): users.settings["keys.shortcuts"], one jsonb statement so the other keys stay. */
import { eq, sql } from "drizzle-orm";
import { cleanOverrides, SHORTCUTS_KEY } from "@/lib/shortcuts";
import { db, schema } from "./db";
import { getCurrentUser } from "./session";

export async function getShortcuts(): Promise<Record<string, string>> {
  const user = await getCurrentUser();
  return cleanOverrides(user.settings?.[SHORTCUTS_KEY]);
}

/** Replaces my overrides; anything invalid, uneditable or clashing with another shortcut is refused outright. */
export async function saveShortcuts(input: unknown): Promise<{ ok: true; data: Record<string, string> } | { ok: false; error: string }> {
  const clean = cleanOverrides(input);
  const given = input && typeof input === "object" ? Object.keys(input as object).length : 0;
  if (given !== Object.keys(clean).length) return { ok: false, error: "One of those shortcuts is already taken or can't be used." };
  const user = await getCurrentUser();
  const u = schema.users;
  await db
    .update(u)
    .set({ settings: Object.keys(clean).length ? sql`${u.settings} || jsonb_build_object(${SHORTCUTS_KEY}::text, ${JSON.stringify(clean)}::jsonb)` : sql`${u.settings} - ${SHORTCUTS_KEY}::text` })
    .where(eq(u.id, user.id));
  return { ok: true, data: clean };
}
