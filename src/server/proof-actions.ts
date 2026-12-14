"use server";
/*
 * WS-18 proofing changes: pins (with their first comment), replies, resolve/reopen, new versions.
 * Writing needs edit access to the asset's page, like editing the page does.
 * ponytail: pin and version numbers are max+1 inside the insert; two people pinning in the same instant
 * can share a number. Add a unique index (version_id, number) and retry if that ever shows up.
 */
import { eq, sql } from "drizzle-orm";
import { refresh } from "next/cache";
import { z } from "zod";
import { proofKind } from "@/lib/proof";
import { fileIdOf, isFileUrl } from "@/lib/teamspace-icon";
import { db, schema } from "./db";
import { requireFile } from "./files";
import { AppError } from "./pages";
import { requireAsset } from "./proof";
import { getCurrentUser, type CurrentUser } from "./session";

const { proofVersions, proofPins, proofComments } = schema;
type Result<T = unknown> = { ok: true; data: T } | { ok: false; error: string };

async function run<T>(fn: (user: CurrentUser) => Promise<T>): Promise<Result<T>> {
  try {
    const data = await fn(await getCurrentUser());
    refresh();
    return { ok: true, data };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.message };
    if (e instanceof z.ZodError) return { ok: false, error: e.issues[0]?.message ?? "Check the values and try again." };
    throw e;
  }
}

const uuid = z.uuid();
const body = z.string().trim().min(1, "Write a comment.").max(10_000);
const bp = z.number().int().min(0).max(10000);

async function requireVersion(user: CurrentUser, versionId: string) {
  const [v] = await db.select().from(proofVersions).where(eq(proofVersions.id, uuid.parse(versionId)));
  if (!v) throw new AppError("NOT_FOUND", "That version no longer exists.");
  await requireAsset(user, v.assetId, "edit");
  return v;
}

async function requirePin(user: CurrentUser, pinId: string) {
  const [pin] = await db.select().from(proofPins).where(eq(proofPins.id, uuid.parse(pinId)));
  if (!pin) throw new AppError("NOT_FOUND", "That pin no longer exists.");
  await requireVersion(user, pin.versionId);
  return pin;
}

/** A new numbered pin with its first comment. x, y in hundredths of a percent; timeMs for video, page for PDF. */
export async function addPin(versionId: string, input: { x: number; y: number; timeMs?: number | null; page?: number | null; body: string }) {
  return run(async (user) => {
    const v = await requireVersion(user, versionId);
    const p = z.object({ x: bp, y: bp, timeMs: z.number().int().min(0).nullish(), page: z.number().int().min(1).max(100_000).nullish(), body }).parse(input);
    return db.transaction(async (tx) => {
      const [pin] = await tx
        .insert(proofPins)
        .values({
          versionId: v.id,
          number: sql`(select coalesce(max(${proofPins.number}), 0) + 1 from ${proofPins} where ${proofPins.versionId} = ${v.id})`,
          x: p.x,
          y: p.y,
          timeMs: p.timeMs ?? null,
          page: p.page ?? null,
          createdBy: user.id,
        })
        .returning({ id: proofPins.id, number: proofPins.number });
      await tx.insert(proofComments).values({ pinId: pin.id, body: p.body, createdBy: user.id });
      return pin;
    });
  });
}

export async function addProofComment(pinId: string, text: string) {
  return run(async (user) => {
    const pin = await requirePin(user, pinId);
    await db.insert(proofComments).values({ pinId: pin.id, body: body.parse(text), createdBy: user.id });
  });
}

export async function setPinResolved(pinId: string, resolved: boolean) {
  return run(async (user) => {
    const pin = await requirePin(user, pinId);
    await db
      .update(proofPins)
      .set(resolved ? { resolvedAt: new Date(), resolvedBy: user.id } : { resolvedAt: null, resolvedBy: null })
      .where(eq(proofPins.id, pin.id));
  });
}

/** Adds an uploaded file ("/api/files/<id>") as the asset's next version. Returns its number. */
export async function addProofVersion(assetId: string, fileUrl: string) {
  return run(async (user) => {
    const asset = await requireAsset(user, uuid.parse(assetId), "edit");
    if (!isFileUrl(fileUrl)) throw new AppError("VALIDATION", "Upload the new version here.");
    const file = await requireFile(user, fileIdOf(fileUrl));
    if (!proofKind(file.mime)) throw new AppError("VALIDATION", "A version must be an image, PDF or video.");
    const [v] = await db
      .insert(proofVersions)
      .values({
        assetId: asset.id,
        number: sql`(select coalesce(max(${proofVersions.number}), 0) + 1 from ${proofVersions} where ${proofVersions.assetId} = ${asset.id})`,
        fileId: file.id,
        createdBy: user.id,
      })
      .onConflictDoNothing()
      .returning({ number: proofVersions.number });
    if (!v) throw new AppError("CONFLICT", "That file is already a version of a proof.");
    return v.number;
  });
}
