/*
 * POST /api/forms/[token]/submit: unauthenticated public form submission endpoint (PBS-7.2.11).
 * Protects against abuse via sliding-window rate limit, honeypot, strict field cleaning via buildFormRowPayload,
 * size-bounded file uploads through src/server/files.ts, audit logging and owner Inbox notifications.
 */
import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { generateKeyBetween } from "fractional-indexing";
import { cleanName, MAX_UPLOAD_BYTES, resolveMime } from "@/lib/files";
import { buildFormRowPayload, checkFormRateLimit, isHoneypotTripped, type FormFieldConfig } from "@/lib/forms";
import type { Prop } from "@/lib/props/types";
import { db, schema } from "@/server/db";
import { getProps } from "@/server/databases";
import { saveFileBytes } from "@/server/files";
import { normalizeImage } from "@/server/heic";
import { lastSiblingPosition } from "@/server/pages";
import { rowWritten } from "@/server/table-engine";

const { auditLog, databaseForms, files, notifications, pageShares, pages, teamspaceMembers } = schema;

function clientIp(req: Request): string {
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0].trim() || "unknown";
  return req.headers.get("x-real-ip") ?? "local";
}

function kolkataToday(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!/^[A-Za-z0-9_-]{16,80}$/.test(token)) {
    return Response.json({ error: "This form link isn't valid." }, { status: 404 });
  }

  const contentLength = Number(req.headers.get("content-length") ?? 0);
  if (contentLength > MAX_UPLOAD_BYTES + 256 * 1024) {
    return Response.json({ error: `Submission exceeds ${MAX_UPLOAD_BYTES / 1024 / 1024} MB limit.` }, { status: 413 });
  }

  if (!checkFormRateLimit(`${clientIp(req)}:${token}`)) {
    return Response.json({ error: "Too many submissions. Please wait a minute and try again." }, { status: 429 });
  }

  const [row] = await db
    .select({ form: databaseForms, table: pages })
    .from(databaseForms)
    .innerJoin(pages, eq(pages.id, databaseForms.databasePageId))
    .where(and(eq(databaseForms.token, token), eq(databaseForms.enabled, true), isNull(pages.deletedAt)));

  if (!row || row.table.kind !== "database") {
    return Response.json({ error: "This form is closed or no longer exists." }, { status: 404 });
  }

  const formData = await req.formData().catch(() => null);
  if (!formData) {
    return Response.json({ error: "Invalid form payload." }, { status: 400 });
  }

  // Honeypot field: silently pretend success so bots don't retry with different vectors.
  if (isHoneypotTripped(formData.get("_hp"))) {
    return Response.json({ ok: true, thankYou: row.form.thankYou });
  }

  const payloadJson = formData.get("payload");
  let submitted: Record<string, unknown> = {};
  if (typeof payloadJson === "string" && payloadJson.length <= 200_000) {
    try {
      const p = JSON.parse(payloadJson);
      if (p && typeof p === "object" && !Array.isArray(p)) submitted = p as Record<string, unknown>;
    } catch {
      return Response.json({ error: "Malformed submission data." }, { status: 400 });
    }
  }

  const props = (await getProps(row.table.id)) as Prop[];
  const fields = (row.form.fields as unknown as FormFieldConfig[]) ?? [];

  // Process file uploads referenced by `file:<propId>` entries (max 5 files total, bounded bytes).
  const uploadedFiles: Record<string, { name: string; url: string }[]> = {};
  const savedFileIds: string[] = [];
  let totalBytes = 0;

  for (const f of fields) {
    if (f.hidden) continue;
    const p = props.find((x) => x.id === f.propId);
    if (!p || p.type !== "files") continue;
    const entries = formData.getAll(`file:${f.propId}`).filter((x): x is File => x instanceof File && x.size > 0);
    const maxCount = p.config?.files?.max ?? 10;
    for (const file of entries.slice(0, maxCount)) {
      totalBytes += file.size;
      if (totalBytes > MAX_UPLOAD_BYTES) {
        return Response.json({ error: `Uploaded files exceed ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.` }, { status: 413 });
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      const norm = await normalizeImage({ bytes, name: cleanName(file.name), mime: resolveMime(bytes, file.type) }).catch(() => null);
      if (!norm) return Response.json({ error: `Could not read ${file.name}.` }, { status: 400 });
      const stored = await saveFileBytes(row.table.workspaceId, row.form.createdBy, { ...norm, pageId: null });
      savedFileIds.push(stored.id);
      uploadedFiles[f.propId] = [...(uploadedFiles[f.propId] ?? []), { name: stored.name, url: `/api/files/${stored.id}` }];
    }
  }

  const cleaned = buildFormRowPayload({
    fields,
    props,
    submitted,
    uploadedFiles,
    todayISO: kolkataToday(),
  });
  if (!cleaned.ok) {
    return Response.json({ error: cleaned.error }, { status: 400 });
  }

  const now = new Date();
  const createdId = await db.transaction(async (tx) => {
    const pos = generateKeyBetween(await lastSiblingPosition(row.table, row.table.id), null);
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

    if (savedFileIds.length) {
      await tx.update(files).set({ pageId: created.id }).where(inArray(files.id, savedFileIds));
    }

    await rowWritten(tx, created.id);

    await tx.insert(auditLog).values({
      workspaceId: row.table.workspaceId,
      actorId: null,
      pageId: created.id,
      action: "form.submit",
      detail: { formId: row.form.id, databasePageId: row.table.id, formTitle: row.form.title },
    });

    if (row.form.notifyOwners) {
      const ownerIds = new Set<string>([row.table.createdBy, row.form.createdBy]);
      if (row.table.ownerId) ownerIds.add(row.table.ownerId);
      if (row.table.teamspaceId && !row.table.accessRestricted) {
        const tsOwners = await tx
          .select({ userId: teamspaceMembers.userId })
          .from(teamspaceMembers)
          .where(and(eq(teamspaceMembers.teamspaceId, row.table.teamspaceId), eq(teamspaceMembers.role, "owner")));
        for (const o of tsOwners) ownerIds.add(o.userId);
      }
      const fullShares = await tx
        .select({ userId: pageShares.userId })
        .from(pageShares)
        .where(and(eq(pageShares.pageId, row.table.id), sql`${pageShares.userId} is not null`, eq(pageShares.level, "full")));
      for (const s of fullShares) if (s.userId) ownerIds.add(s.userId);

      const list = [...ownerIds];
      if (list.length) {
        await tx.insert(notifications).values(
          list.map((uid) => ({
            workspaceId: row.table.workspaceId,
            userId: uid,
            actorId: null,
            pageId: created.id,
            kind: "sent_to_you" as const,
            sourceId: `form:${created.id}:${randomUUID()}`,
            detail: {
              subject: row.form.title,
              label: `Form submission on ‘${row.table.title || "Untitled"}’`,
              message: cleaned.title || "New submission",
            },
          })),
        );
      }
    }

    return created.id;
  });

  return Response.json({ ok: true, id: createdId, thankYou: row.form.thankYou }, { status: 201 });
}
