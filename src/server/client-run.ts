import "server-only";
/* 7.6: shared by the client actions: run one change, map refusals to { ok: false, error }, refresh the app shell. */
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { AppError } from "./pages";

export type ClientResult<T = unknown> = { ok: true; data: T } | { ok: false; error: string };

export async function runClient<T>(fn: () => Promise<T>): Promise<ClientResult<T>> {
  try {
    const data = await fn();
    revalidatePath("/", "layout");
    return { ok: true, data };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.message };
    if (e instanceof z.ZodError) return { ok: false, error: e.issues[0]?.message ?? "Check the values and try again." };
    throw e;
  }
}

/** A company or client name: plain text, one line, no control characters. */
export const plainName = (max: number, empty: string) =>
  z
    .string()
    .transform((s) => s.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim())
    .pipe(z.string().min(1, empty).max(max, `Keep it to ${max} characters.`));
