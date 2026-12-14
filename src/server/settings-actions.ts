"use server";
/* Per-person settings (src/lib/appearance.ts). Kept out of actions.ts so it stays one small file. */
import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { normalize, settingsSchema } from "@/lib/appearance";
import { db, schema } from "./db";
import { getCurrentUser } from "./session";

/** Replace the current person's settings. The whole object is sent, so a reset is just a smaller object. */
export async function saveSettings(input: unknown): Promise<{ ok: true } | { ok: false; error: string }> {
  const r = settingsSchema.safeParse(input);
  if (!r.success) return { ok: false, error: r.error.issues[0]?.message ?? "Check the values and try again." };
  const user = await getCurrentUser();
  await db.update(schema.users).set({ settings: normalize(r.data) }).where(eq(schema.users.id, user.id));
  revalidatePath("/", "layout");
  return { ok: true };
}
