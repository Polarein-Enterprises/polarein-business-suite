/*
 * GET /s/[token]/f/[id]: an uploaded file shown on a public link page (images, covers, attachments), only
 * while the link is live and only for files placed on that page. Same inline rules as /api/files/[id].
 */
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { contentDisposition, isInline } from "@/lib/files";
import { db, schema } from "@/server/db";
import { setWorkspace } from "@/server/db/tenant";
import { openFile } from "@/server/files";
import { ipAllowed, linkAllowed, liveLink } from "@/server/public-share";

const notFound = () => new Response("Not found", { status: 404, headers: { "X-Robots-Tag": "noindex, nofollow", "Cache-Control": "private, no-store" } });

export async function GET(_request: Request, ctx: RouteContext<"/s/[token]/f/[id]">) {
  const { token, id } = await ctx.params;
  if (!(await ipAllowed("file"))) return notFound();
  const link = await liveLink(null, /^[A-Za-z0-9_-]{16,64}$/.test(token) ? token : "");
  if (!link || !z.uuid().safeParse(id).success || !(await linkAllowed(link.id, "file"))) return notFound();
  setWorkspace(link.workspaceId);
  const [file] = await db.select().from(schema.files).where(and(eq(schema.files.id, id), eq(schema.files.pageId, link.pageId)));
  if (file?.storage === "drive") return notFound(); // a public link has no signed-in Google token: never Drive bytes (7.5)
  const stored = file ? await openFile(file.storageKey) : null;
  if (!file || !stored) return notFound();
  return new Response(stored.stream(), {
    headers: {
      "Content-Type": isInline(file.mime) ? file.mime : "application/octet-stream",
      "Content-Disposition": contentDisposition(file.mime, file.name),
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex, nofollow",
      "Cache-Control": "private, no-store",
    },
  });
}
