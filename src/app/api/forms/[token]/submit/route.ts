/*
 * POST /api/forms/[token]/submit: unauthenticated public form submission endpoint (PBS-7.2.11).
 * Order matters: rate limit (Postgres, per IP when TRUST_PROXY says the header is ours, and per form), body
 * read through a byte cap, honeypot, fields validated (a chosen file counts as present) before any file is
 * written, then files saved under "forms/" and the row written in one transaction. If anything after saving
 * fails, the saved files are deleted. Inbox notifications go only to people who can open the table.
 */
import { createHash, randomUUID } from "node:crypto";
import { and, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import { generateKeyBetween } from "fractional-indexing";
import { atLeast } from "@/lib/access";
import { cleanName, MAX_UPLOAD_BYTES, resolveMime } from "@/lib/files";
import {
  buildFormRowPayload,
  capStream,
  checkFormRateLimit,
  clientIp,
  isAllowedFormUpload,
  isFormEligibleProp,
  isHoneypotTripped,
  TooLargeError,
  type FormFieldConfig,
} from "@/lib/forms";
import type { Prop } from "@/lib/props/types";
import { db, schema } from "@/server/db";
import { getProps } from "@/server/databases";
import { deleteFiles, saveFileBytes, sweepFormUploads } from "@/server/files";
import { normalizeImage } from "@/server/heic";
import { pageAccess } from "@/server/pages";
import { rowWritten } from "@/server/table-engine";

const { auditLog, databaseForms, files, formRateLimits, notifications, pageShares, pages, teamspaceMembers, users } = schema;

const fail = (status: number, error: string) => Response.json({ error }, { status });
const MAX_BODY = MAX_UPLOAD_BYTES + 256 * 1024;
const PLACEHOLDER_URL = "/api/files/00000000-0000-4000-8000-000000000000";

function kolkataToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

/** One more hit on a rate-limit bucket for this window; returns the count. Old windows are dropped first. */
async function hit(bucket: string, windowStart: Date) {
  const [r] = await db
    .insert(formRateLimits)
    .values({ bucket, windowStart, hits: 1 })
    .onConflictDoUpdate({ target: [formRateLimits.bucket, formRateLimits.windowStart], set: { hits: sql`${formRateLimits.hits} + 1` } })
    .returning({ hits: formRateLimits.hits });
  return r.hits;
}

export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!/^[A-Za-z0-9_-]{16,80}$/.test(token)) return fail(404, "This form link isn't valid.");
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY) return fail(413, `Submission exceeds ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.`);

  const [row] = await db
    .select({ form: databaseForms, table: pages })
    .from(databaseForms)
    .innerJoin(pages, eq(pages.id, databaseForms.databasePageId))
    .where(and(eq(databaseForms.token, token), eq(databaseForms.enabled, true), isNull(pages.deletedAt)));
  if (!row || row.table.kind !== "database") return fail(404, "This form is closed or no longer exists.");
  // Rows are added as the form's creator: once they can no longer edit the table, the form is closed.
  const [creator] = await db.select().from(users).where(eq(users.id, row.form.createdBy));
  if (!creator?.active || !atLeast((await pageAccess(creator, row.table.id))?.level ?? null, "edit")) return fail(404, "This form is closed or no longer exists.");

  const ip = clientIp(req.headers);
  const ipHash = ip ? createHash("sha256").update(`${process.env.APP_SECRET ?? ""}:${ip}`).digest("hex").slice(0, 32) : null;
  await db.delete(formRateLimits).where(lt(formRateLimits.windowStart, new Date(Date.now() - 5 * 60_000)));
  if (!(await checkFormRateLimit({ ipHash, formId: row.form.id }, hit))) return fail(429, "Too many submissions. Please wait a minute and try again.");
  void sweepFormUploads().catch(() => {});

  if (!req.body) return fail(400, "Invalid form payload.");
  let formData: FormData;
  try {
    formData = await new Response(capStream(req.body, MAX_BODY), { headers: { "content-type": req.headers.get("content-type") ?? "" } }).formData();
  } catch (e) {
    if (e instanceof TooLargeError || (e as { cause?: unknown })?.cause instanceof TooLargeError) return fail(413, `Submission exceeds ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.`);
    return fail(400, "Invalid form payload.");
  }

  // Honeypot field: silently pretend success so bots don't retry with different vectors.
  if (isHoneypotTripped(formData.get("_hp"))) return Response.json({ ok: true, thankYou: row.form.thankYou });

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
  const fields = ((row.form.fields as unknown as FormFieldConfig[]) ?? []).filter((f) => {
    const p = props.find((x) => x.id === f.propId);
    return p && isFormEligibleProp(p);
  });

  // Read and check every upload before writing anything.
  const pendingFiles: { propId: string; bytes: Uint8Array; name: string; mime: string }[] = [];
  let totalBytes = 0;
  for (const f of fields) {
    const p = props.find((x) => x.id === f.propId);
    if (f.hidden || p?.type !== "files") continue;
    const entries = formData.getAll(`file:${f.propId}`).filter((x): x is File => x instanceof File && x.size > 0);
    for (const file of entries.slice(0, p.config?.files?.max ?? 10)) {
      totalBytes += file.size;
      if (totalBytes > MAX_UPLOAD_BYTES) return fail(413, `Uploaded files exceed ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.`);
      const bytes = new Uint8Array(await file.arrayBuffer());
      const name = cleanName(file.name);
      const mime = resolveMime(bytes, file.type);
      if (!isAllowedFormUpload(name, mime, bytes)) return fail(400, `${name}: this file type can't be uploaded. Use an image, PDF, office document, text, CSV or zip file.`);
      pendingFiles.push({ propId: f.propId, bytes, name, mime });
    }
  }

  const base = { fields, props, submitted, todayISO: kolkataToday() };
  const placeholders: Record<string, { name: string; url: string }[]> = {};
  for (const pf of pendingFiles) (placeholders[pf.propId] ??= []).push({ name: pf.name, url: PLACEHOLDER_URL });
  const precheck = buildFormRowPayload({ ...base, uploadedFiles: placeholders });
  if (!precheck.ok) return fail(400, precheck.error);

  // Recipients who can open the table (pageAccess), so the Inbox never shows a title to someone without access.
  let recipients: string[] = [];
  if (row.form.notifyOwners) {
    const ids = new Set<string>([row.table.createdBy, row.form.createdBy]);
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
    const people = await db.select().from(users).where(and(inArray(users.id, [...ids]), eq(users.workspaceId, row.table.workspaceId), eq(users.active, true)));
    const levels = await Promise.all(people.map((u) => pageAccess(u, row.table.id)));
    recipients = people.filter((_, i) => levels[i]?.level).map((u) => u.id);
  }

  const savedIds: string[] = [];
  try {
    const uploadedFiles: Record<string, { name: string; url: string }[]> = {};
    for (const pf of pendingFiles) {
      const norm = await normalizeImage({ bytes: pf.bytes, name: pf.name, mime: pf.mime }).catch(() => null);
      if (!norm) throw new Error(`Could not read ${pf.name}.`, { cause: "user" });
      const stored = await saveFileBytes(row.table.workspaceId, row.form.createdBy, { ...norm, pageId: null }, "forms/");
      savedIds.push(stored.id);
      (uploadedFiles[pf.propId] ??= []).push({ name: stored.name, url: `/api/files/${stored.id}` });
    }
    const cleaned = buildFormRowPayload({ ...base, uploadedFiles });
    if (!cleaned.ok) throw new Error(cleaned.error, { cause: "user" });

    const now = new Date();
    const createdId = await db.transaction(async (tx) => {
      // Lock the table row so concurrent submissions take positions one after another.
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
          teamspaceId: row.table.teamspaceId,
          ownerId: row.table.ownerId,
          parentId: row.table.id,
          title: cleaned.title || "Form response",
          props: cleaned.cells,
          position: pos,
          createdBy: row.form.createdBy,
          lastEditedBy: row.form.createdBy,
          lastEditedAt: now,
          updatedAt: now,
        })
        .returning({ id: pages.id });

      if (savedIds.length) await tx.update(files).set({ pageId: created.id }).where(inArray(files.id, savedIds));
      await rowWritten(tx, created.id);
      await tx.insert(auditLog).values({
        workspaceId: row.table.workspaceId,
        actorId: null,
        pageId: created.id,
        action: "form.submit",
        detail: { formId: row.form.id, databasePageId: row.table.id, formTitle: row.form.title, ipHash, userAgent: (req.headers.get("user-agent") ?? "").slice(0, 300) },
      });
      if (recipients.length) {
        await tx.insert(notifications).values(
          recipients.map((uid) => ({
            workspaceId: row.table.workspaceId,
            userId: uid,
            actorId: null,
            pageId: created.id,
            kind: "sent_to_you" as const,
            sourceId: `form:${created.id}:${randomUUID()}`,
            detail: { subject: row.form.title, label: `Form submission on ‘${row.table.title || "Untitled"}’`, message: cleaned.title || "New submission" },
          })),
        );
      }
      return created.id;
    });
    return Response.json({ ok: true, id: createdId, thankYou: row.form.thankYou }, { status: 201 });
  } catch (e) {
    await deleteFiles(savedIds).catch(() => {});
    if (e instanceof Error && e.cause === "user") return fail(400, e.message);
    throw e;
  }
}
