/*
 * Beyond the PRD (24 Dec 2026): a meeting's notes as a Google Doc in the person's own Drive, through their own Google connection.
 * The content is `meetingExport` (already clipped to what this person may read, and audited), drawn as plain HTML that Drive
 * converts to a Doc. Rules:
 *  - The Doc is made blank first and filled second. Filling is a replace, so a retry of it can never make two documents.
 *    The create is never sent twice blindly: when its answer is lost we first look for our blank by the mark, then create.
 *  - Same meeting, same person, again: the same Doc is filled again, if it still exists, isn't trashed and they can edit it.
 *    If it was edited in Google since our last export it is left alone and a new Doc is made (outcome "copy").
 *  - How we find it, with no table of our own: a private mark on the Drive file (appProperties `pbsNotes`, as file moves do) and,
 *    because Drive's search can lag, the google_created_files row written at create. A file without the mark is never touched.
 *  - It ALWAYS goes to the person's own My Drive, never to a folder mapped for the page or teamspace: the export holds what
 *    this one person may read (their own notepad, perhaps the transcript), and a shared folder's readers may not read that.
 *  - A fill that Google may still be working on is marked (`pbsNotesFilling`), so its own late time stamp is not an "edit".
 *  - Sharing is never read or set: the file is as private as Drive makes it. Guests have no Drive.
 * Tried with a fake Google only. No "server-only": tests load it.
 */
import { and, desc, eq } from "drizzle-orm";
import { isDriveId } from "../../lib/drive";
import { escapeHtml } from "../../lib/html-export";
import { transcriptHTML, type ExportSection } from "../../lib/meetings/export";
import { db, schema } from "../db";
import { meetingAccess, MeetingError, type User } from "../meetings/core";
import { meetingExport } from "../meetings/export";
import { EXPORT_OFF, exportAllowed } from "../org-security";
import { DriveError, driveFailure, driveJson, type DriveDeps } from "./drive-client";
import { linkDriveItem } from "./drive-links";

const DOC_MIME = "application/vnd.google-apps.document";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3/files";
const MARK = "pbsNotes"; // value: "<meeting id>:<person id>", so one person's Doc is never taken for another's
const MARK_AT = "pbsNotesAt"; // the file's modifiedTime as we left it
const MARK_FILLING = "pbsNotesFilling"; // set with the content, cleared once the time is written down: when our fill began
const FIELDS = "id,name,mimeType,trashed,modifiedTime,driveId,appProperties,capabilities(canEdit)";
/** Google may stamp its own time a moment after ours; a real edit is later than this. */
const SAME_MS = 5000;
/** One try of the content write. Drive converts the HTML before it answers, and a long transcript takes a while. */
const FILL_TIMEOUT_MS = 120_000;
/** While the mark of an unfinished fill is on the file, a change this soon after the fill began is our own write (all tries and waits fit). */
const FILLING_MS = 10 * 60_000;
/** Drive takes at most 5 MB in one multipart request. */
const MAX_HTML = 4_500_000;

type Raw = { id: string; mimeType?: string; trashed?: boolean; modifiedTime?: string; driveId?: string; appProperties?: Record<string, string>; capabilities?: { canEdit?: boolean } };
export type NotesDoc = {
  url: string;
  /** "copy": the earlier Doc was edited in Google, so it was left as it is and this is a new one. */
  outcome: "created" | "updated" | "copy";
};
type Opts = { transcript?: boolean; /** The app's address, for the link back to the meeting; none when unknown. */ baseUrl?: string | null };

/**
 * Two clicks at once (or a retry while the first still runs) share one run, when they ask for the same thing. With another
 * transcript choice (a second tab) the call waits for the running one and then runs itself: never two at once, which could
 * make two Docs, and never "notes only" answered with a Doc that holds the transcript. One web process, as the Drive limiter.
 */
const running = new Map<string, { transcript: boolean; p: Promise<NotesDoc> }>();

export async function exportToGoogleDoc(user: User, meetingId: string, opts: Opts = {}, deps: DriveDeps = {}): Promise<NotesDoc> {
  const key = `${user.id}:${meetingId}`;
  const transcript = opts.transcript === true;
  for (let now = running.get(key); now; now = running.get(key)) {
    if (now.transcript === transcript) return now.p;
    await now.p.catch(() => null);
  }
  // No await between the last look and the set: nobody else can slip in.
  const p = run(user, meetingId, opts, deps).finally(() => running.delete(key));
  running.set(key, { transcript, p });
  return p;
}

async function run(user: User, meetingId: string, opts: Opts, deps: DriveDeps): Promise<NotesDoc> {
  if (user.role === "guest") throw new DriveError("FORBIDDEN", "Google Drive isn't available to guests.");
  // The meeting first: someone who can't open it (another organisation's person too) learns nothing about Drive.
  const a = await meetingAccess(user, meetingId);
  if (!a) throw new MeetingError("NOT_FOUND", "This meeting doesn't exist or you can't open it.");
  if (!(await exportAllowed(user))) throw new MeetingError("FORBIDDEN", EXPORT_OFF);
  const ctx = { workspaceId: user.workspaceId, userId: user.id, email: user.email };
  const mark = `${meetingId}:${user.id}`;

  // Before anything is read for the file: is Google connected, with saving allowed? (driveRequest refuses otherwise.)
  const earlier = await findEarlier(user, ctx, meetingId, mark, deps);
  const ex = await meetingExport(user, meetingId, { transcript: opts.transcript === true });
  const name = ex.title.replace(/\s+/g, " ").trim().slice(0, 200) || "Meeting notes";
  const html = notesHtml(ex, opts.baseUrl ? `${opts.baseUrl.replace(/\/$/, "")}/meetings/${meetingId}` : null);
  if (Buffer.byteLength(html) > MAX_HTML) throw new DriveError("LIMIT", "These notes are too long for one Google Doc. Export them without the transcript.");

  const edited = !!earlier && editedSince(earlier);
  if (earlier && !edited) {
    const r = await fill(ctx, earlier.id, name, html, deps);
    if (r === "ok") return { url: docUrl(earlier.id), outcome: "updated" };
    // Gone or locked between the look and the write: a new one.
  }
  const id = await create(user, ctx, meetingId, name, mark, deps);
  const r = await fill(ctx, id, name, html, deps);
  if (r !== "ok") throw new DriveError("GOOGLE_UNAVAILABLE", "Google didn't save the document. Try again.");
  return { url: docUrl(id), outcome: edited ? "copy" : "created" };
}

const docUrl = (id: string) => `https://docs.google.com/document/d/${encodeURIComponent(id)}/edit`;
const editedSince = (f: Raw) => {
  const at = Date.parse(f.appProperties?.[MARK_AT] ?? "");
  // No time of ours: we made it and never filled it (a run that stopped half way), so it is ours to fill.
  if (!Number.isFinite(at)) return false;
  const modified = Date.parse(f.modifiedTime ?? "");
  // A fill whose answer or time fix-up was lost: Google's own stamp, later than ours, is that fill and not a person.
  const filling = Date.parse(f.appProperties?.[MARK_FILLING] ?? "");
  if (Number.isFinite(filling) && modified <= filling + FILLING_MS) return false;
  return modified > at + SAME_MS;
};

/** This person's latest Doc for this meeting that can be written again: marked by us, not trashed, editable. */
async function findEarlier(user: User, ctx: { workspaceId: string; userId: string; email: string }, meetingId: string, mark: string, deps: DriveDeps): Promise<Raw | null> {
  const s = await driveJson<{ files?: Raw[] }>(ctx, "/files", { need: "save", query: { q: `appProperties has { key='${MARK}' and value='${mark}' } and trashed = false`, fields: `files(${FIELDS})`, pageSize: 20, corpora: "allDrives", includeItemsFromAllDrives: true } }, deps);
  if (s.status >= 300) throw driveFailure(s.status, s.body);
  const found = new Map((s.body.files ?? []).map((f) => [f.id, f]));
  // What PBS wrote down at create: Drive's search may not know a new file yet.
  const { googleCreatedFiles: made, driveFileLinks: links } = schema;
  const stored = await db.select({ id: links.driveFileId }).from(made).innerJoin(links, eq(links.id, made.linkId)).where(and(eq(made.workspaceId, user.workspaceId), eq(made.createdBy, user.id), eq(made.pageId, meetingId), eq(made.kind, "doc"))).orderBy(desc(made.createdAt)).limit(5);
  for (const { id } of stored) {
    if (found.has(id) || !isDriveId(id)) continue;
    const g = await driveJson<Raw>(ctx, `/files/${encodeURIComponent(id)}`, { need: "save", query: { fields: FIELDS } }, deps);
    if (g.status === 403 || g.status === 404) continue;
    if (g.status >= 300) throw driveFailure(g.status, g.body);
    found.set(id, g.body);
  }
  const when = (f: Raw) => Date.parse(f.appProperties?.[MARK_AT] ?? f.modifiedTime ?? "") || 0;
  const usable = [...found.values()].filter((f) => f.appProperties?.[MARK] === mark && !f.trashed && f.mimeType === DOC_MIME && f.capabilities?.canEdit !== false);
  return usable.sort((x, y) => when(y) - when(x))[0] ?? null;
}

/**
 * A blank Doc carrying our mark, in My Drive (no `parents`). The POST is not repeatable: Google may have made the file though
 * its answer never came. So no second try without a look: after a lost answer (or a Google that stayed busy) we search for a
 * blank of ours and take it; only when there is none do we create once more.
 */
async function create(user: User, ctx: { workspaceId: string; userId: string; email: string }, meetingId: string, name: string, mark: string, deps: DriveDeps): Promise<string> {
  const post = () => driveJson<Raw>(ctx, "/files", { method: "POST", need: "save", lost: "fail", json: { name, mimeType: DOC_MIME, appProperties: { [MARK]: mark } }, query: { fields: "id,driveId" } }, deps);
  const unanswered = (e: unknown) => (e instanceof DriveError && e.code === "GOOGLE_UNAVAILABLE" ? null : Promise.reject(e));
  let r = await post().catch(unanswered);
  if (!r) {
    const blank = await findBlank(ctx, mark, deps);
    r = blank ? { status: 200, body: blank } : await post();
  }
  if (r.status >= 300 || !isDriveId(r.body.id)) throw driveFailure(r.status, r.body);
  const id = r.body.id;
  try {
    const { linkId } = await linkDriveItem(user, id, deps);
    await db.insert(schema.googleCreatedFiles).values({ workspaceId: user.workspaceId, linkId, kind: "doc", name: name.slice(0, 255), parentFolderId: "root", parentFolderName: "My Drive", inSharedDrive: false, pageId: meetingId, createdBy: user.id }).onConflictDoNothing();
  } catch (e) {
    // Only our own memory of it: the mark on the file still finds it. The export goes on.
    console.error("[drive] notes doc record:", e instanceof Error ? e.message : e);
  }
  return id;
}

/** A Doc with our mark that was never filled (no time of ours on it): the one a create with a lost answer left behind. */
async function findBlank(ctx: { workspaceId: string; userId: string; email: string }, mark: string, deps: DriveDeps): Promise<Raw | null> {
  const s = await driveJson<{ files?: Raw[] }>(ctx, "/files", { need: "save", query: { q: `appProperties has { key='${MARK}' and value='${mark}' } and trashed = false`, fields: `files(${FIELDS})`, pageSize: 20 } }, deps);
  if (s.status >= 300) throw driveFailure(s.status, s.body);
  return (s.body.files ?? []).find((f) => isDriveId(f.id) && f.appProperties?.[MARK] === mark && !f.appProperties?.[MARK_AT] && !f.trashed && f.mimeType === DOC_MIME && f.capabilities?.canEdit !== false) ?? null;
}

/** Replaces the Doc's whole content and stamps the time we left it at. "gone": the file can't be written (any more). */
async function fill(ctx: { workspaceId: string; userId: string; email: string }, id: string, name: string, html: string, deps: DriveDeps): Promise<"ok" | "gone"> {
  const at = new Date().toISOString();
  const boundary = `pbs${crypto.randomUUID().replace(/-/g, "")}`;
  const part = (type: string, text: string) => `--${boundary}\r\nContent-Type: ${type}; charset=UTF-8\r\n\r\n${text}\r\n`;
  // The "filling" mark goes on in the same write as the content. If this run stops before the fix-up below (a lost answer, a
  // failed second write), the next export still knows the late time on the file is this fill's.
  const body = `${part("application/json", JSON.stringify({ name, modifiedTime: at, appProperties: { [MARK_AT]: at, [MARK_FILLING]: at } }))}${part("text/html", html)}--${boundary}--`;
  const r = await driveJson<Raw>(ctx, `${UPLOAD}/${encodeURIComponent(id)}`, { method: "PATCH", need: "save", timeoutMs: FILL_TIMEOUT_MS, query: { uploadType: "multipart", fields: "id,modifiedTime" }, headers: { "content-type": `multipart/related; boundary=${boundary}` }, body }, deps);
  if (r.status === 404 || (r.status === 403 && driveFailure(r.status, r.body).code === "FORBIDDEN")) return "gone";
  if (r.status >= 300) throw driveFailure(r.status, r.body);
  // Write down the time the file really has (Google may have kept its own instead of ours) and take the mark off, so the
  // next export doesn't take our write for an edit and a later real edit is seen. Its answer is read; one more try if it fails.
  const theirs = r.body.modifiedTime || at;
  const settle = () => driveJson(ctx, `/files/${encodeURIComponent(id)}`, { method: "PATCH", need: "save", json: { modifiedTime: theirs, appProperties: { [MARK_AT]: theirs, [MARK_FILLING]: null } }, query: { fields: "id" } }, deps).then((x) => x.status < 300, () => false);
  if (!(await settle()) && !(await settle())) console.error("[drive] notes doc time: not written down; the mark of the fill stays until the next export");
  return "ok";
}

/* The page -------------------------------------------------------------------------------------------------------- */

type Exported = { title: string; meta: string[]; sections: ExportSection[] };
/** Bullets as a list; a line that starts with a dash ("– detail") hangs under the line before it. */
function listHtml(bullets: string[]): string {
  const items: { text: string; sub: string[] }[] = [];
  for (const b of bullets) {
    const sub = /^[–-]\s+(.*)$/s.exec(b);
    if (sub && items.length) items[items.length - 1].sub.push(sub[1]);
    else items.push({ text: b, sub: [] });
  }
  return `<ul>${items.map((i) => `<li>${escapeHtml(i.text)}${i.sub.length ? `<ul>${i.sub.map((s) => `<li>${escapeHtml(s)}</li>`).join("")}</ul>` : ""}</li>`).join("")}</ul>`;
}
/** Everything from the meeting is text: escaped, never markup. `link` is ours. */
export function notesHtml(ex: Exported, link: string | null): string {
  const sections = ex.sections.map((s) => (s.lines ? transcriptHTML(s.lines) : `<h2>${escapeHtml(s.heading)}</h2>${(s.paragraphs ?? []).map((p) => `<p>${escapeHtml(p)}</p>`).join("")}${s.bullets?.length ? listHtml(s.bullets) : ""}`));
  const back = link ? `<p><a href="${escapeHtml(link)}">Open the meeting</a></p>` : "";
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(ex.title)}</title></head><body><h1>${escapeHtml(ex.title)}</h1>${ex.meta.length ? `<p>${ex.meta.map(escapeHtml).join(" · ")}</p>` : ""}${back}${sections.join("")}</body></html>`;
}
