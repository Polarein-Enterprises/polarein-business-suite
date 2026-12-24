/*
 * GET /api/meetings/<id>/notes?format=md (text, for Copy) | file (Markdown download) | doc: the meeting's notes page (its own body) as Markdown, or as an HTML file Word opens.
 * &transcript=1 adds the transcript to a file, when the person may read it (they chose it: Settings ▸ Meetings). Copy never has it.
 * POST: "Email the notes" (src/server/meetings/notes-mail.ts): multipart `to` (a JSON list), `subject`, and `picture` + `alt` pairs.
 * Who may: whoever may open the notes page itself (bodyShown), unless Settings ▸ Security limits export.
 */
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "@/server/db";
import { stateToHTML, stateToMarkdown } from "@/server/blocknote";
import { meetingAccess } from "@/server/meetings/core";
import { EXPORT_OFF, exportAllowed } from "@/server/org-security";
import { getCurrentUser } from "@/server/session";
import { bodyFor } from "@/server/reader-body";
import { escapeHtml } from "@/lib/html-export";
import { fileName } from "@/lib/md-tree";
import { bodyShown } from "@/lib/meetings/access";
import { transcriptHTML, transcriptMarkdown } from "@/lib/meetings/export";
import { cappedForm, isTooLarge } from "@/lib/capped-body";
import { assertSameOrigin } from "@/server/assert-origin";
import { deliver, emailConfig, emailReady, sentLastHour } from "@/server/mailer";
import { MeetingError } from "@/server/meetings/core";
import { meetingExport } from "@/server/meetings/export";
import { emailNotes, MAX_NOTES_MAIL, rawMail } from "@/server/meetings/notes-mail";
import { gmailSender } from "@/server/meetings/platforms";
import { limited } from "@/server/meetings/ratelimit";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await getCurrentUser();
  const a = await meetingAccess(user, id);
  if (!a || a.deletedAt || !bodyShown(a.scope, a.reveal, user.role === "guest")) return Response.json({ error: "Not found" }, { status: 404 });
  const query = new URL(request.url).searchParams;
  const format = query.get("format");
  if (!(await exportAllowed(user))) return Response.json({ error: EXPORT_OFF }, { status: 403 });
  const [doc] = await db.select({ state: schema.pageDocs.state }).from(schema.pageDocs).where(eq(schema.pageDocs.pageId, id));
  const forReader = await bodyFor(user, doc?.state);
  const name = fileName(a.title || "Meeting notes");
  const send = (text: string, ext: string, type: string, inline = false) =>
    new Response(text, { headers: { "content-type": type, "cache-control": "no-store", ...(inline ? {} : { "content-disposition": `attachment; filename="${name.replace(/[^\x20-\x7e]|"/g, "_")}.${ext}"; filename*=UTF-8''${encodeURIComponent(`${name}.${ext}`)}` }) } });
  // The body has no title of its own (one written before 24 Dec 2026 starts with it): the file gets the meeting's.
  const title = (a.title || "Meeting notes").replace(/\s+/g, " ").trim();
  const lines = format !== "md" && query.get("transcript") === "1" ? ((await meetingExport(user, id, { transcript: true })).sections.find((s) => s.lines)?.lines ?? []) : [];
  if (format === "doc") {
    const html = await stateToHTML(forReader);
    const h1 = /^\s*<h1/.test(html) ? "" : `<h1>${escapeHtml(title)}</h1>`;
    return send(`<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word"><head><meta charset="utf-8"><title>${escapeHtml(name)}</title></head><body>${h1}${html}${transcriptHTML(lines)}</body></html>`, "doc", "application/msword");
  }
  const body = await stateToMarkdown(forReader);
  const md = `${/^# /.test(body) ? body : `# ${title}\n\n${body}`}${transcriptMarkdown(lines)}`;
  return format === "md" ? send(md, "md", "text/markdown; charset=utf-8", true) : send(md, "md", "text/markdown; charset=utf-8");
}

const TOO_BIG = "These notes are too long to email. Export them as PDF instead.";
const STATUS: Record<string, number> = { NOT_FOUND: 404, FORBIDDEN: 403, LIMIT: 429, CONFLICT: 409 };
const fail = (status: number, error: string) => Response.json({ error }, { status });

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const crossSite = assertSameOrigin(request);
  if (crossSite) return crossSite;
  const { id } = await params;
  const user = await getCurrentUser();
  if (!z.uuid().safeParse(id).success) return fail(404, "Not found");
  if (await limited(`email:${user.id}`, 5)) return fail(429, "You're doing that too often. Wait a minute and try again.");
  try {
    const form = await cappedForm(request, MAX_NOTES_MAIL);
    const alts = form.getAll("alt").map(String);
    const pictures = await Promise.all(form.getAll("picture").map(async (p, i) => ({ png: p instanceof File ? new Uint8Array(await p.arrayBuffer()) : null, alt: alts[i] ?? "" })));
    let to: unknown;
    try {
      to = JSON.parse(String(form.get("to")));
    } catch {
      to = null;
    }
    const data = await emailNotes(user, id, { to, subject: String(form.get("subject") ?? ""), pictures }, {
      baseUrl: process.env.APP_URL?.replace(/\/$/, "") || new URL(request.url).origin,
      exportAllowed: () => exportAllowed(user),
      sentLastHour: () => sentLastHour(user.id),
      text: async () => {
        const [doc] = await db.select({ state: schema.pageDocs.state }).from(schema.pageDocs).where(eq(schema.pageDocs.pageId, id));
        // Without the links to moments of the recording: they open only inside PBS.
        return (await stateToMarkdown(await bodyFor(user, doc?.state))).replace(/\s*\[[^\]]*\]\([^)]*\?seg=[^)]*\)/g, "");
      },
      send: async (mails, meta) => {
        const gmail = await gmailSender({ workspaceId: user.workspaceId, userId: user.id, email: user.email });
        const cfg = await emailConfig(user.workspaceId);
        if (!gmail && !emailReady(cfg)) throw new MeetingError("CONFLICT", "Connect Google first (Settings ▸ Connected apps). The mail goes out from your own Gmail.");
        if (!gmail) return deliver(cfg, mails, { ...meta, replyTo: { name: user.name, address: user.email } });
        return deliver(cfg, mails, meta, async (m) => gmail.send(await rawMail(m, { name: user.name, address: gmail.from })));
      },
    });
    return Response.json(data);
  } catch (e) {
    if (isTooLarge(e)) return fail(413, TOO_BIG);
    if (e instanceof MeetingError) return fail(STATUS[e.code] ?? 400, e.message);
    if (e instanceof z.ZodError) return fail(400, e.issues[0]?.message ?? "Check the values and try again.");
    console.error("[meetings] email notes:", e instanceof Error ? e.message : e);
    return fail(500, "The mail couldn't be sent. Try again.");
  }
}
