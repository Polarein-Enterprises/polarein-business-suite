"use server";
/* 7.6 AC-16 and AC-22: the banner's and the Share row's reads. Logic and rules: access-summary.ts. */
import { z } from "zod";
import { isClient } from "@/lib/access";
import { AppError } from "./pages";
import { explainAccess as explain, getMoveAudience, getPageAudienceSummary as summary, type AudienceSummary } from "./access-summary";
import { requireFile } from "./files";
import { getCurrentUser } from "./session";

type Result<T> = { ok: true; data: T } | { ok: false; error: string };
async function run<T>(fn: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.message };
    if (e instanceof z.ZodError) return { ok: false, error: "Check the values and try again." };
    throw e;
  }
}
const uuid = z.uuid();

/** Null for a client, and when the person can't open the page. */
export async function getPageAudienceSummary(pageId: string): Promise<Result<AudienceSummary | null>> {
  return run(async () => summary(await getCurrentUser(), uuid.parse(pageId)));
}
export async function explainAccess(pageId: string, userId: string): Promise<Result<string>> {
  return run(async () => explain(await getCurrentUser(), uuid.parse(pageId), uuid.parse(userId)));
}

/** Who outside the firm sees the page an app file sits on (for "Move to Drive"). Null when the file has no page or the person is a client. */
export async function getFileAudience(fileId: string): Promise<Result<{ clients: number; publicLink: boolean } | null>> {
  return run(async () => {
    const user = await getCurrentUser();
    if (isClient(user)) return null;
    const f = await requireFile(user, uuid.parse(fileId));
    return f.pageId ? getMoveAudience(user, f.pageId) : null;
  });
}
