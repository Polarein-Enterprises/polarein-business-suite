/*
 * GET /api/files/[id]: the file's bytes, if the person can see its page. A file with no page is the uploader's,
 * or visible to others only where something shows it: the organisation logo, a person's avatar, a teamspace icon or
 * cover they can see, or the cover of a page they can open (src/server/files.ts requireFile). Only content-checked images, video, audio and PDF are inline; the rest download, so an
 * uploaded SVG or HTML file can't run script on the app's origin. Supports a single byte Range.
 */
import { z } from "zod";
import { contentDisposition, isInline, parseRange } from "@/lib/files";
import { openFile, orgLogoFile, requireFile } from "@/server/files";
import { resolveDriveLinks } from "@/server/google/drive-links";
import { serveDriveContent } from "@/server/google/drive-preview";
import { AppError } from "@/server/pages";
import { getCurrentUser, getSignedInEmail } from "@/server/session";

const notFound = () => Response.json({ error: "This file doesn't exist or you can't open it." }, { status: 404 });

export async function GET(request: Request, ctx: RouteContext<"/api/files/[id]">) {
  const { id } = await ctx.params;
  if (!z.uuid().safeParse(id).success) return notFound();
  let file;
  const user = await getCurrentUser();
  try {
    file = await requireFile(user, id);
  } catch (e) {
    if (!(e instanceof AppError)) throw e;
    // The workspace switcher shows the logos of my other organisations too.
    file = await orgLogoFile(await getSignedInEmail(), id);
    if (!file) return notFound();
  }
  if (file.storage === "drive") {
    // Saved to Drive (7.5 GW-3): no bytes here. Google decides, with this viewer's own token, and says nothing it did not confirm.
    if (!file.driveLinkId) return notFound();
    if (file.mime.startsWith("image/")) return serveDriveContent(user, file.driveLinkId, "full", file.pageId ?? "");
    const [card] = await resolveDriveLinks(user, [file.driveLinkId], { pageId: file.pageId ?? "" });
    const to = card?.state === "open" ? card.open?.openUrl : null;
    return to ? Response.redirect(to, 302) : Response.json({ state: card?.state ?? "not_found" }, { status: 403, headers: { "Cache-Control": "private, no-store" } });
  }
  const stored = await openFile(file.storageKey);
  if (!stored) return notFound();

  const headers = new Headers({
    // Only inline types keep their own type; anything else is bytes to save, so no browser tries to render it.
    "Content-Type": isInline(file.mime) ? file.mime : "application/octet-stream",
    "Content-Disposition": contentDisposition(file.mime, file.name),
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, max-age=3600",
    "Accept-Ranges": "bytes",
  });
  const range = parseRange(request.headers.get("range"), stored.size);
  if (range === "unsatisfiable") {
    headers.set("Content-Range", `bytes */${stored.size}`);
    return new Response(null, { status: 416, headers });
  }
  if (range) {
    headers.set("Content-Range", `bytes ${range.start}-${range.end}/${stored.size}`);
    headers.set("Content-Length", String(range.end - range.start + 1));
    return new Response(stored.stream(range), { status: 206, headers });
  }
  // Next 16 drops Content-Length from route handler responses (send-response.js FORBIDDEN_HEADERS) and sends
  // chunked; kept here so it's right if that changes. Content-Range above still gives video players the total.
  headers.set("Content-Length", String(stored.size));
  return new Response(stored.stream(), { headers });
}
