import "server-only";
/*
 * WS-18 proofing reads. An asset is created the first time someone opens proofing on a file; access
 * follows the asset's page (or the workspace, for files with no page), like files do.
 */
import { and, asc, eq, inArray } from "drizzle-orm";
import { proofKind } from "@/lib/proof";
import { db, schema } from "./db";
import { requireFile } from "./files";
import { AppError, requirePage } from "./pages";
import type { CurrentUser } from "./session";

const { proofAssets, proofVersions, proofPins, proofComments, files, users } = schema;

export async function requireAsset(user: CurrentUser, assetId: string, need: "view" | "edit") {
  const [asset] = await db.select().from(proofAssets).where(and(eq(proofAssets.id, assetId), eq(proofAssets.workspaceId, user.workspaceId)));
  if (!asset) throw new AppError("NOT_FOUND", "This proof doesn't exist or you can't open it.");
  if (asset.pageId) await requirePage(user, asset.pageId, need);
  return asset;
}

/** The asset a file belongs to, made (with the file as version 1) if it has none yet. */
export async function openProof(user: CurrentUser, fileId: string) {
  const file = await requireFile(user, fileId);
  if (!proofKind(file.mime)) throw new AppError("VALIDATION", "Proofing works on images, PDFs and videos.");
  const find = () => db.select({ assetId: proofVersions.assetId }).from(proofVersions).where(eq(proofVersions.fileId, file.id));
  let [found] = await find();
  if (!found) {
    const failed = await db
      .transaction(async (tx) => {
        const [asset] = await tx.insert(proofAssets).values({ workspaceId: user.workspaceId, pageId: file.pageId, title: file.name, createdBy: user.id }).returning();
        const made = await tx.insert(proofVersions).values({ assetId: asset.id, number: 1, fileId: file.id, createdBy: user.id }).onConflictDoNothing().returning();
        if (!made.length) tx.rollback(); // someone else opened it first; use theirs
      })
      .then(() => null, (e: unknown) => e);
    [found] = await find();
    if (!found) throw failed;
  }
  return getProof(user, found.assetId);
}

/** Everything the proof view shows: versions oldest first, each with its pins and their threads. */
export async function getProof(user: CurrentUser, assetId: string) {
  const asset = await requireAsset(user, assetId, "view");
  const versions = await db
    .select({ id: proofVersions.id, number: proofVersions.number, createdAt: proofVersions.createdAt, fileId: files.id, name: files.name, mime: files.mime })
    .from(proofVersions)
    .innerJoin(files, eq(files.id, proofVersions.fileId))
    .where(eq(proofVersions.assetId, asset.id))
    .orderBy(asc(proofVersions.number));
  const pins = versions.length
    ? await db.select().from(proofPins).where(inArray(proofPins.versionId, versions.map((v) => v.id))).orderBy(asc(proofPins.number))
    : [];
  const comments = pins.length
    ? await db
        .select({ id: proofComments.id, pinId: proofComments.pinId, body: proofComments.body, createdAt: proofComments.createdAt, author: users.name })
        .from(proofComments)
        .innerJoin(users, eq(users.id, proofComments.createdBy))
        .where(inArray(proofComments.pinId, pins.map((p) => p.id)))
        .orderBy(asc(proofComments.createdAt))
    : [];
  return {
    asset: { id: asset.id, title: asset.title, pageId: asset.pageId },
    versions: versions.map((v) => ({
      id: v.id,
      number: v.number,
      createdAt: v.createdAt.toISOString(),
      fileId: v.fileId,
      name: v.name,
      kind: proofKind(v.mime)!,
      url: `/api/files/${v.fileId}`,
      pins: pins
        .filter((p) => p.versionId === v.id)
        .map((p) => ({
          id: p.id,
          number: p.number,
          x: p.x,
          y: p.y,
          timeMs: p.timeMs,
          page: p.page,
          resolved: Boolean(p.resolvedAt),
          comments: comments.filter((c) => c.pinId === p.id).map((c) => ({ id: c.id, body: c.body, author: c.author, createdAt: c.createdAt.toISOString() })),
        })),
    })),
  };
}
export type Proof = Awaited<ReturnType<typeof getProof>>;
