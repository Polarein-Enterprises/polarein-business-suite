"use server";
/*
 * Cover helpers (WS-15): an image link fetched into uploads, so no cover hotlinks another site, and the
 * teamspace header cover. Page covers themselves are setPageCover (page-tools.ts).
 * The link fetch uses the bookmark unfurl's SSRF guard: https only, every redirect hop re-checked, and
 * the DNS answer checked on the socket it connects to. 10 s, up to the organisation's upload limit, images only.
 */
import https from "node:https";
import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { cleanName, sniffMime } from "@/lib/files";
import { heroPosSchema, isCoverValue, type HeroPos } from "@/lib/page-options";
import { checkCoverLink } from "@/lib/ssrf";
import { fileIdOf, ICON_IMAGE_TYPES, isFileUrl } from "@/lib/teamspace-icon";
import { db, schema } from "./db";
import { saveFile, requireNewFile } from "./files";
import { uploadLimit } from "./general/upload-limit";
import { normalizeImage } from "./heic";
import { AppError, requireTeamspace } from "./pages";
import { ParseBusy } from "./parse-worker";
import { getCurrentUser } from "./session";
import { safeLookup } from "./unfurl";

type Result<T = unknown> = { ok: true; data: T } | { ok: false; error: string };
const fail = (error: string): Result<never> => ({ ok: false, error });
const COVER_TYPES = [...ICON_IMAGE_TYPES, "image/heic"];

function get(url: URL, signal: AbortSignal, max: number): Promise<{ status: number; location?: string; bytes?: Uint8Array }> {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { lookup: safeLookup, signal, headers: { "user-agent": "PBS-Cover/1.0", accept: "image/*" } }, (res) => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400) return res.resume(), resolve({ status, location: res.headers.location });
      if (status >= 400) return res.resume(), resolve({ status });
      if (Number(res.headers["content-length"]) > max) return res.destroy(), reject(new Error("TOO_BIG"));
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (c: Buffer) => {
        size += c.length;
        if (size > max) return res.destroy(), reject(new Error("TOO_BIG"));
        chunks.push(c);
      });
      res.on("end", () => resolve({ status, bytes: new Uint8Array(Buffer.concat(chunks)) }));
      res.on("error", reject);
    });
    req.on("error", reject);
  });
}

async function fetchImage(raw: string, limit: { mb: number; bytes: number }): Promise<{ bytes: Uint8Array; url: URL }> {
  const signal = AbortSignal.timeout(10_000);
  let target = raw;
  for (let hop = 0; hop <= 3; hop++) {
    const checked = checkCoverLink(target);
    if (!checked.ok) throw new AppError("VALIDATION", checked.reason);
    const res = await get(checked.url, signal, limit.bytes).catch((e: Error) => {
      throw new AppError("VALIDATION", e.message === "TOO_BIG" ? `Images can be up to ${limit.mb} MB.` : "Couldn't fetch that image. Check the link.");
    });
    if (res.location) {
      target = new URL(res.location, checked.url).href;
      continue;
    }
    if (!res.bytes) throw new AppError("VALIDATION", `The site answered ${res.status}.`);
    return { bytes: res.bytes, url: checked.url };
  }
  throw new AppError("VALIDATION", "Too many redirects.");
}

/** Fetches an https image link into uploads and returns its "/api/files/<id>" URL for setPageCover. */
export async function coverFromLink(link: string, pageId?: string | null): Promise<Result<string>> {
  try {
    const user = await getCurrentUser();
    const v = z.object({ link: z.string().max(2000), pageId: z.uuid().nullish() }).parse({ link, pageId });
    const { bytes, url } = await fetchImage(v.link, await uploadLimit(user.workspaceId));
    const mime = sniffMime(bytes);
    if (!mime || !COVER_TYPES.includes(mime)) return fail("That link isn't a PNG, JPEG, WebP or GIF image.");
    const name = cleanName(decodeURIComponent(url.pathname.split("/").pop() || "") || "cover");
    const upload = await normalizeImage({ bytes, name, mime }, { org: user.workspaceId }).catch((e) => {
      if (e instanceof ParseBusy) throw e;
      return null;
    });
    if (!upload) return fail("Couldn't read that image.");
    const row = await saveFile(user, { ...upload, pageId: v.pageId ?? null });
    return { ok: true, data: `/api/files/${row.id}` };
  } catch (e) {
    if (e instanceof AppError || e instanceof ParseBusy) return fail(e.message);
    if (e instanceof z.ZodError) return fail("Paste an image link.");
    throw e;
  }
}

/**
 * Teamspace header cover: same values and rules as a page cover; null removes it. `titlePos` places the logo,
 * name and meta line on the cover (null: below it). Members who can edit only.
 */
export async function setTeamspaceCover(teamspaceId: string, input: { coverUrl?: string | null; coverPosition?: number; titlePos?: HeroPos | null }): Promise<Result<null>> {
  try {
    const user = await getCurrentUser();
    const v = z
      .object({ id: z.uuid(), coverUrl: z.string().refine(isCoverValue, "Pick a cover from the gallery or upload an image.").nullable().optional(), coverPosition: z.number().min(0).max(100).optional(), titlePos: heroPosSchema.nullable().optional() })
      .parse({ id: teamspaceId, ...input });
    await requireTeamspace(user, v.id);
    if (v.coverUrl && isFileUrl(v.coverUrl)) {
      const [f] = await db.select({ mime: schema.files.mime, ws: schema.files.workspaceId }).from(schema.files).where(eq(schema.files.id, fileIdOf(v.coverUrl)));
      if (!f || f.ws !== user.workspaceId || !ICON_IMAGE_TYPES.includes(f.mime)) return fail("Use a PNG, JPEG, WebP or GIF image.");
      const [now] = await db.select({ coverUrl: schema.teamspaces.coverUrl }).from(schema.teamspaces).where(eq(schema.teamspaces.id, v.id));
      await requireNewFile(user, v.coverUrl, now?.coverUrl);
    }
    await db
      .update(schema.teamspaces)
      .set({ ...(v.coverUrl !== undefined ? { coverUrl: v.coverUrl, coverPosition: 50 } : {}), ...(v.coverPosition !== undefined ? { coverPosition: Math.round(v.coverPosition) } : {}), ...(v.titlePos !== undefined ? { coverTitlePos: v.titlePos } : {}), updatedAt: new Date() })
      .where(eq(schema.teamspaces.id, v.id));
    revalidatePath(`/t/${v.id}`);
    return { ok: true, data: null };
  } catch (e) {
    if (e instanceof AppError) return fail(e.message);
    if (e instanceof z.ZodError) return fail(e.issues[0]?.message ?? "Check the values and try again.");
    throw e;
  }
}
