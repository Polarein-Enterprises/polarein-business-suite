/*
 * GET /api/meetings/<id>/notes?format=md (text, for Copy) | file (Markdown download) | doc: the meeting's notes page (its own body) as Markdown, or as an HTML file Word opens.
 * Who may: whoever may open the notes page itself (bodyShown), unless Settings ▸ Security limits export.
 */
import { eq } from "drizzle-orm";
import { db, schema } from "@/server/db";
import { stateToHTML, stateToMarkdown } from "@/server/blocknote";
import { meetingAccess } from "@/server/meetings/core";
import { EXPORT_OFF, exportAllowed } from "@/server/org-security";
import { getCurrentUser } from "@/server/session";
import { bodyFor } from "@/server/reader-body";
import { escapeHtml } from "@/lib/html-export";
import { fileName } from "@/lib/md-tree";
import { bodyShown } from "@/lib/meetings/access";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await getCurrentUser();
  const a = await meetingAccess(user, id);
  if (!a || a.deletedAt || !bodyShown(a.scope, a.reveal, user.role === "guest")) return Response.json({ error: "Not found" }, { status: 404 });
  const format = new URL(request.url).searchParams.get("format");
  if (!(await exportAllowed(user))) return Response.json({ error: EXPORT_OFF }, { status: 403 });
  const [doc] = await db.select({ state: schema.pageDocs.state }).from(schema.pageDocs).where(eq(schema.pageDocs.pageId, id));
  const forReader = await bodyFor(user, doc?.state);
  const name = fileName(a.title || "Meeting notes");
  const send = (text: string, ext: string, type: string, inline = false) =>
    new Response(text, { headers: { "content-type": type, "cache-control": "no-store", ...(inline ? {} : { "content-disposition": `attachment; filename="${name.replace(/[^\x20-\x7e]|"/g, "_")}.${ext}"; filename*=UTF-8''${encodeURIComponent(`${name}.${ext}`)}` }) } });
  // The body has no title of its own (one written before 24 Dec 2026 starts with it): the file gets the meeting's.
  const title = (a.title || "Meeting notes").replace(/\s+/g, " ").trim();
  if (format === "doc") {
    const html = await stateToHTML(forReader);
    const h1 = /^\s*<h1/.test(html) ? "" : `<h1>${escapeHtml(title)}</h1>`;
    return send(`<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word"><head><meta charset="utf-8"><title>${escapeHtml(name)}</title></head><body>${h1}${html}</body></html>`, "doc", "application/msword");
  }
  const body = await stateToMarkdown(forReader);
  const md = /^# /.test(body) ? body : `# ${title}\n\n${body}`;
  return format === "md" ? send(md, "md", "text/markdown; charset=utf-8", true) : send(md, "md", "text/markdown; charset=utf-8");
}
