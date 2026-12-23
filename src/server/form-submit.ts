/*
 * Submitting a form (PRD 7.2 TB-11), shared by POST /api/forms/[token]/submit and the db tests (the route only
 * works out who is signed in). Order: form found (unknown or regenerated token: 404), open? (status, close date,
 * answer limit, table in Trash: "no longer taking answers"), who may answer (members forms: signed in with view
 * access), public abuse limits (per minute and per day, per daily-salted ip hash), body read through a byte cap (public
 * forms: at most the 25 MB default, and counted against one allowance for all public bodies held at once),
 * spam check (honeypot, or sooner than 3 s after the page loaded: counted as spam_blocked, thank-you, no row),
 * fields validated before any file is written, then files saved under "forms/" and the row, its origin, the
 * count and the form_submissions row written in one transaction. If anything after saving fails, the saved
 * files are deleted. Alerts to the "Tell these people" list (and table owners) never quote the answers.
 */
import { createHash } from "node:crypto";
import { and, eq, gte, inArray, isNull, lt, sql } from "drizzle-orm";
import { generateKeyBetween } from "fractional-indexing";
import { atLeast } from "@/lib/access";
import { cleanName, resolveMime } from "@/lib/files";
import {
  buildFormRowPayload,
  BusyError,
  byteBudget,
  capStream,
  checkFormDaily,
  checkFormRateLimit,
  clientIp,
  FORM_CLOSED,
  FORM_DAILY_PER_IP,
  FORM_MAX_FILES,
  formIsOpen,
  formUploadLimit,
  isAllowedFormUpload,
  isFormEligibleProp,
  isSpamAnswer,
  TooLargeError,
  type FormFieldConfig,
} from "@/lib/forms";
import type { Prop } from "@/lib/props/types";
import { dateIn } from "@/lib/views/apply";
import { resolveDefaults } from "@/lib/row-templates";
import { db, schema } from "./db";
import { asSystem, setWorkspace } from "./db/tenant";
import { notify } from "./notify";
import { getProps } from "./databases";
import { deleteFiles, saveFileBytes, sweepFormUploads } from "./files";
import { copyFileRows, linkedFiles, relinkDoc } from "./file-rows";
import { normalizeImage } from "./heic";
import { ParseBusy } from "./parse-worker";
import { AppError } from "./app-error";
import { uploadLimit } from "./general/upload-limit";
import { findForm } from "./org-security";
import { pageAccess } from "./pages";
import { hit } from "./rate-limit";
import type { CurrentUser } from "./session";
import { workspaceTimeZone } from "./views";
import { lockRows, rowWritten } from "./table-engine";
import { homeUnder } from "./page-tree";

const { auditLog, files, formRateLimits, formSubmissions, databaseForms, notifications, pageDocs, pageOrigins, pageShares, pages, rowTemplates, teamspaceMembers, users } = schema;

const fail = (status: number, error: string) => Response.json({ error }, { status });
const PLACEHOLDER_URL = "/api/files/00000000-0000-4000-8000-000000000000";

/** sha256 of the address plus a salt that changes every day (UTC); the address itself is never stored. */
export const dailyIpHash = (ip: string, secret: string, now = new Date()) =>
  createHash("sha256").update(`${secret}:${now.toISOString().slice(0, 10)}:${ip}`).digest("hex").slice(0, 32);

class ClosedError extends Error {}

export const FORM_READING_BUDGET = 250 * 1024 * 1024;
/** ponytail: per process (byteBudget); a proxy-level limit if PBS ever runs several web servers. */
export const formReading = byteBudget(FORM_READING_BUDGET);

export async function submitForm(req: Request, token: string, user: CurrentUser | null, opts: { now?: Date } = {}): Promise<Response> {
  const share = formReading(); // held until the answer is handled, since the body stays in memory until then
  try {
    return await submit(req, token, user, opts, share.take);
  } finally {
    share.release();
  }
}

/** SN-14 form.submitted: the fixed sentence with the form's name, never an answer. Unread ones for the same form fold. */
async function tellOfAnswer(userId: string, row: { table: { id: string; workspaceId: string }; form: { id: string; name: string } }, rowId: string) {
  await notify(db.$client, { workspaceId: row.table.workspaceId, userId, event: "form.submitted", sourceId: `form:${rowId}`, actorLabel: row.form.name, pageId: row.table.id, title: row.form.name, targetId: rowId, groupKey: `form:${row.form.id}` });
}

async function submit(req: Request, token: string, user: CurrentUser | null, opts: { now?: Date }, take: (bytes: number) => boolean): Promise<Response> {
  const now = opts.now ?? new Date();
  if (!/^[A-Za-z0-9_-]{16,80}$/.test(token)) return fail(404, "This form link isn't valid.");
  const row = await findForm(token); // null too while Settings ▸ Security "Allow public forms" is off
  if (!row) return fail(404, "This form link isn't valid.");
  setWorkspace(row.table.workspaceId); // 7.8 GP-1: the answer goes into the form's organisation
  const timeZone = await workspaceTimeZone(row.table.workspaceId); // "today" for this organisation
  const limit = formUploadLimit(row.form.access, await uploadLimit(row.table.workspaceId)); // known before any of the body is read
  const MAX_BODY = limit.bytes + 256 * 1024;
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY) return fail(413, `Submission exceeds ${limit.mb} MB.`);
  const isMembers = row.form.access !== "public";
  if (!formIsOpen(row.form, { now, tableDeleted: Boolean(row.table.deletedAt) })) return fail(403, FORM_CLOSED);

  let submitter: CurrentUser | null = null;
  if (isMembers) {
    if (!user) return fail(401, "Sign in to answer this form.");
    // A chosen-people form answers only the people picked on it (no table access needed); members forms need access to the table.
    const allowed = row.form.access === "chosen" ? row.form.chosenUserIds.includes(user.id) : Boolean((await pageAccess(user, row.table.id))?.level);
    if (user.workspaceId !== row.table.workspaceId || !allowed) return fail(403, "You can't open this form.");
    submitter = user;
  } else {
    // Rows from public forms are added as the form's creator: once they can no longer edit the table, the form is closed.
    const [creator] = await db.select().from(users).where(eq(users.id, row.form.createdBy));
    if (!creator?.active || !atLeast((await pageAccess(creator, row.table.id))?.level ?? null, "edit")) return fail(403, FORM_CLOSED);
  }

  let ipHash: string | null = null;
  if (!isMembers) {
    const ip = clientIp(req.headers);
    ipHash = ip ? dailyIpHash(ip, process.env.APP_SECRET ?? "", now) : null;
    await db.delete(formRateLimits).where(lt(formRateLimits.windowStart, new Date(now.getTime() - 5 * 60_000)));
    if (!(await checkFormRateLimit({ ipHash, formId: row.form.id }, hit, now.getTime()))) return fail(429, "Too many submissions. Please wait a minute and try again.");
    // Per form, so it holds when the address is unknown (no TRUST_PROXY) and against many addresses.
    if (!(await checkFormDaily("rows", row.form.id, 0, hit, now.getTime()))) return fail(429, "This form has had too many answers today. Please try again tomorrow.");
    if (ipHash) {
      const dayStart = new Date(`${now.toISOString().slice(0, 10)}T00:00:00Z`);
      const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(formSubmissions).where(and(eq(formSubmissions.ipHash, ipHash), gte(formSubmissions.createdAt, dayStart)));
      if (n >= FORM_DAILY_PER_IP) return fail(429, "Too many submissions today. Please try again tomorrow.");
    }
    void asSystem(() => sweepFormUploads()).catch(() => {}); // leftovers of every organisation's forms
  }

  if (!req.body) return fail(400, "Invalid form payload.");
  let formData: FormData;
  try {
    formData = await new Response(capStream(req.body, MAX_BODY, isMembers ? undefined : take), { headers: { "content-type": req.headers.get("content-type") ?? "" } }).formData();
  } catch (e) {
    if (e instanceof BusyError || (e as { cause?: unknown })?.cause instanceof BusyError) return fail(503, "Too many answers are being sent right now. Please try again in a minute.");
    if (e instanceof TooLargeError || (e as { cause?: unknown })?.cause instanceof TooLargeError) return fail(413, `Submission exceeds ${limit.mb} MB.`);
    return fail(400, "Invalid form payload.");
  }

  const done = (extra: Record<string, unknown> = {}, status = 200) =>
    Response.json({ ok: true, thankYou: row.form.thankYou, redirectUrl: row.form.redirectUrl, ...extra }, { status });

  // Bots: thank-you page, no row, counted as spam_blocked (public forms only: members are known people).
  if (!isMembers && isSpamAnswer(formData.get("_hp"), Number(formData.get("_t")), now.getTime())) {
    await db.insert(formSubmissions).values({ formId: row.form.id, ipHash, outcome: "spam_blocked" });
    return done();
  }

  const payloadJson = formData.get("payload");
  let submitted: Record<string, unknown> = {};
  if (typeof payloadJson === "string" && payloadJson.length <= 200_000) {
    try {
      const p = JSON.parse(payloadJson);
      if (p && typeof p === "object" && !Array.isArray(p)) submitted = p as Record<string, unknown>;
    } catch {
      return fail(400, "Malformed submission data.");
    }
  }

  const props = (await getProps(row.table.id)) as Prop[];
  // Fields not on the form are ignored; fields whose column was deleted or can't be asked here drop out.
  const fields = ((row.form.fields as unknown as FormFieldConfig[]) ?? []).filter((f) => {
    const p = props.find((x) => x.id === f.propId);
    return p && isFormEligibleProp(p, row.form.access);
  });

  // Read and check every upload before writing anything.
  const pendingFiles: { propId: string; bytes: Uint8Array; name: string; mime: string }[] = [];
  let totalBytes = 0;
  for (const f of fields) {
    const p = props.find((x) => x.id === f.propId);
    if (f.hidden || p?.type !== "files") continue;
    const entries = formData.getAll(`file:${f.propId}`).filter((x): x is File => x instanceof File && x.size > 0);
    const cap = Math.min(p.config?.files?.max ?? FORM_MAX_FILES, FORM_MAX_FILES);
    if (entries.length > cap) return fail(400, `${f.label || p.name}: attach up to ${cap} files.`);
    for (const file of entries) {
      totalBytes += file.size;
      if (totalBytes > limit.bytes) return fail(413, `Uploaded files exceed ${limit.mb} MB.`);
      const bytes = new Uint8Array(await file.arrayBuffer());
      const name = cleanName(file.name);
      const mime = resolveMime(bytes, file.type);
      if (!isAllowedFormUpload(name, mime, bytes)) return fail(400, `${name}: this file type can't be uploaded. Use an image, PDF, office document, text, CSV or zip file.`);
      pendingFiles.push({ propId: f.propId, bytes, name, mime });
    }
  }

  if (!isMembers && totalBytes > 0 && !(await checkFormDaily("bytes", row.form.id, totalBytes, hit, now.getTime()))) return fail(429, "This form has had too many uploads today. Please try again tomorrow.");

  const base = { fields, props, submitted, todayISO: dateIn(now, timeZone), access: row.form.access };
  const placeholders: Record<string, { name: string; url: string }[]> = {};
  for (const pf of pendingFiles) (placeholders[pf.propId] ??= []).push({ name: pf.name, url: PLACEHOLDER_URL });
  const precheck = buildFormRowPayload({ ...base, uploadedFiles: placeholders });
  if (!precheck.ok) return fail(400, precheck.error);

  // Who is told: the "Tell these people" list and (while on) the table's owners, only people who can open the table.
  const ids = new Set<string>(row.form.notifyUserIds);
  if (row.form.notifyOwners) {
    ids.add(row.table.createdBy);
    ids.add(row.form.createdBy);
    if (row.table.ownerId) ids.add(row.table.ownerId);
    if (row.table.teamspaceId) {
      const tsOwners = await db
        .select({ userId: teamspaceMembers.userId })
        .from(teamspaceMembers)
        .where(and(eq(teamspaceMembers.teamspaceId, row.table.teamspaceId), eq(teamspaceMembers.role, "owner")));
      for (const o of tsOwners) ids.add(o.userId);
    }
    const fullShares = await db
      .select({ userId: pageShares.userId })
      .from(pageShares)
      .where(and(eq(pageShares.pageId, row.table.id), sql`${pageShares.userId} is not null`, eq(pageShares.level, "full")));
    for (const s of fullShares) if (s.userId) ids.add(s.userId);
  }
  let recipients: string[] = [];
  if (ids.size) {
    const people = await db.select().from(users).where(and(inArray(users.id, [...ids]), eq(users.workspaceId, row.table.workspaceId), eq(users.active, true)));
    const levels = await Promise.all(people.map((u) => pageAccess(u, row.table.id)));
    recipients = people.filter((_, i) => levels[i]?.level).map((u) => u.id);
  }

  const [template] = row.form.rowTemplateId ? await db.select().from(rowTemplates).where(and(eq(rowTemplates.id, row.form.rowTemplateId), eq(rowTemplates.databasePageId, row.table.id))) : [];
  const creatorId = submitter?.id ?? row.form.createdBy;

  const savedIds: string[] = [];
  try {
    const uploadedFiles: Record<string, { name: string; url: string }[]> = {};
    for (const pf of pendingFiles) {
      // Counted apart from the members' own uploads (parse-worker.ts).
      const norm = await normalizeImage({ bytes: pf.bytes, name: pf.name, mime: pf.mime }, { org: row.table.workspaceId, form: true }).catch((e) => {
        if (e instanceof ParseBusy) throw new Error(e.message, { cause: "user" });
        return null;
      });
      if (!norm) throw new Error(`Could not read ${pf.name}.`, { cause: "user" });
      const stored = await saveFileBytes(row.table.workspaceId, row.form.createdBy, { ...norm, pageId: null }, "forms/");
      savedIds.push(stored.id);
      (uploadedFiles[pf.propId] ??= []).push({ name: stored.name, url: `/api/files/${stored.id}` });
    }
    const cleaned = buildFormRowPayload({ ...base, uploadedFiles });
    if (!cleaned.ok) throw new Error(cleaned.error, { cause: "user" });
    // The template's defaults first, then what the form collected on top.
    const cells = { ...(template ? resolveDefaults(template.defaults, props, { me: creatorId, now, timeZone }) : {}), ...cleaned.cells };

    const createdId = await db.transaction(async (tx) => {
      await lockRows(tx, row.table.workspaceId);
      // Lock the form (limits can't be overrun by two answers at once) and the table row (positions are taken one after another).
      const [locked] = await tx.select().from(databaseForms).where(eq(databaseForms.id, row.form.id)).for("update");
      if (!locked || !formIsOpen(locked, { now })) throw new ClosedError();
      await tx.execute(sql`select 1 from pages where id = ${row.table.id} for update`);
      const last = await tx
        .select({ position: pages.position })
        .from(pages)
        .where(and(eq(pages.parentId, row.table.id), isNull(pages.deletedAt)))
        .orderBy(sql`${pages.position} collate "C" desc`)
        .limit(20);
      let pos = generateKeyBetween(null, null);
      for (const l of last) {
        try {
          pos = generateKeyBetween(l.position, null);
          break;
        } catch {
          // skip keys fractional-indexing can't extend
        }
      }
      const [created] = await tx
        .insert(pages)
        .values({
          workspaceId: row.table.workspaceId,
          ...(await homeUnder(tx, row.table.id)),
          parentId: row.table.id,
          title: cleaned.title || "Form response",
          props: cells,
          position: pos,
          createdBy: creatorId,
          lastEditedBy: creatorId,
          lastEditedAt: now,
          updatedAt: now,
        })
        .returning({ id: pages.id });

      if (template?.contentPageId) {
        const [doc] = await tx.select({ state: pageDocs.state }).from(pageDocs).where(eq(pageDocs.pageId, template.contentPageId));
        if (doc?.state) {
          // R34-6: the new row gets its own rows for the files the template's page holds.
          const own = await copyFileRows(tx, row.form.createdBy, row.table.workspaceId, linkedFiles(doc.state), new Map([[template.contentPageId, created.id]]));
          await own.add();
          await tx.insert(pageDocs).values({ pageId: created.id, state: relinkDoc(doc.state, own.map) });
        }
      }
      if (savedIds.length) await tx.update(files).set({ pageId: created.id }).where(inArray(files.id, savedIds));
      await rowWritten(tx, created.id);
      await tx.insert(pageOrigins).values({ pageId: created.id, source: "form", sourceId: row.form.id, createdOn: dateIn(now, timeZone) });
      await tx.update(databaseForms).set({ submissionsCount: sql`${databaseForms.submissionsCount} + 1` }).where(eq(databaseForms.id, row.form.id));
      await tx.insert(formSubmissions).values({ formId: row.form.id, rowId: created.id, submittedBy: submitter?.id ?? null, ipHash, outcome: "accepted" });
      await tx.insert(auditLog).values({
        workspaceId: row.table.workspaceId,
        actorId: submitter?.id ?? null,
        pageId: created.id,
        action: "form.submit",
        detail: { formId: row.form.id, databasePageId: row.table.id, formTitle: row.form.name, ipHash, userAgent: (req.headers.get("user-agent") ?? "").slice(0, 300) },
      });
      return created.id;
    });
    // SN-14: one fixed sentence, and answers to one form fold. After the commit, so a failed alert never loses the answer.
    for (const userId of recipients) await tellOfAnswer(userId, row, createdId).catch((e) => console.error("[form-submit] alert", e instanceof Error ? e.message : e));
    return done({ id: createdId }, 201);
  } catch (e) {
    await deleteFiles(savedIds).catch(() => {});
    if (e instanceof ClosedError) return fail(403, FORM_CLOSED);
    // A full table takes no more answers; the person who made the form hears it once (one notice per form, ever).
    if (e instanceof AppError && e.code === "LIMIT") {
      await notify(db.$client, { workspaceId: row.table.workspaceId, userId: row.form.createdBy, event: "form.submitted", sourceId: `form-full:${row.form.id}`, actorLabel: row.form.name, pageId: row.table.id, title: row.form.name, outcome: "full" }).catch((x) => console.error("[form-submit] full", x instanceof Error ? x.message : x));
      return fail(403, FORM_CLOSED);
    }
    if (e instanceof Error && e.cause === "user") return fail(400, e.message);
    throw e;
  }
}
