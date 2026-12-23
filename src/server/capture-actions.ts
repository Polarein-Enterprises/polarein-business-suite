"use server";
/*
 * WS-17 quick capture: a line of text, a photo or a voice note goes to a page (appended to its body)
 * or a table (as a new row whose body holds the photo or note). The file is uploaded first through
 * /api/files; this only places it. Page bodies change through the collab server (collab-append.ts).
 */
import { z } from "zod";
import { fileIdOf, isFileUrl } from "@/lib/teamspace-icon";
import { addRow } from "./database-actions";
import { updatePageMeta } from "./actions";
import { appendBlocks, type AppendBlock } from "./collab-append";
import { requireFile } from "./files";
import { AppError, requirePage, requireUnlocked } from "./pages";
import { getCurrentUser } from "./session";

const input = z.object({
  destId: z.uuid("Choose where to save it."),
  text: z.string().max(20_000).default(""),
  fileUrl: z.string().refine(isFileUrl).optional(),
  /** What the person captured; a voice note recorded as WebM is sniffed as video/webm, so this picks the audio block. */
  kind: z.enum(["image", "audio"]).optional(),
  /** Row title when there's no text, e.g. "Photo 14 Dec, 19:05", made in the person's own time zone. */
  label: z.string().trim().max(200).default("Capture"),
});

function mediaBlock(mime: string, kind: "image" | "audio" | undefined): "image" | "audio" | "video" | "file" {
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("audio/") || (kind === "audio" && mime.startsWith("video/"))) return "audio";
  if (mime.startsWith("video/")) return "video";
  return "file";
}

export async function capture(raw: z.input<typeof input>): Promise<{ ok: true; data: { pageId: string; title: string } } | { ok: false; error: string }> {
  try {
    const user = await getCurrentUser();
    const v = input.parse(raw);
    const dest = await requirePage(user, v.destId);
    if (dest.deletedAt) throw new AppError("CONFLICT", "That page is in Trash. Choose another.");
    if (dest.kind !== "database") requireUnlocked(dest); // a table takes a new row, which has its own body
    const lines = v.text.split("\n").map((l) => l.trimEnd()).filter(Boolean);
    const blocks: AppendBlock[] = lines.map((text) => ({ type: "paragraph", text }));
    if (v.fileUrl) {
      const file = await requireFile(user, fileIdOf(v.fileUrl));
      blocks.push({ type: mediaBlock(file.mime, v.kind), url: v.fileUrl, name: file.name });
    }
    if (!blocks.length) throw new AppError("VALIDATION", "Type something, or add a photo or voice note.");

    let target = { pageId: dest.id, title: dest.title || "Untitled" };
    if (dest.kind === "database") {
      const title = (lines[0] ?? v.label).slice(0, 500);
      const row = await addRow(dest.id);
      if (!row.ok) return row;
      const named = await updatePageMeta(row.data, { title });
      if (!named.ok) return named;
      target = { pageId: row.data, title };
      blocks.splice(0, lines.length ? 1 : 0); // the first line became the title
    }
    if (blocks.length) await appendBlocks(target.pageId, blocks);
    return { ok: true, data: target };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.message };
    if (e instanceof z.ZodError) return { ok: false, error: e.issues[0]?.message ?? "Check the values and try again." };
    if (e instanceof Error && e.message.startsWith("The page couldn't be reached")) return { ok: false, error: e.message };
    throw e;
  }
}
