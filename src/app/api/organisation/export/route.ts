/*
 * GET /api/organisation/export (spec gap 27): Export all content, owners and admins only. A .zip with one folder
 * per teamspace, each page as Markdown (Page.md, Page/Child.md …) and each table as CSV (its first view, raw
 * values, through /api/databases/<id>/export so the same rules and audit apply). Only pages the exporter can
 * open; private My pages and restricted pages stay out. One audit_log row "org.export".
 */
import { and, asc, eq, inArray, isNull, isNotNull, sql } from "drizzle-orm";
import { fileName, pageMarkdown, treePaths } from "@/lib/md-tree";
import { makeZip, type ZipEntry } from "@/lib/zip";
import { GET as exportTable } from "@/app/api/databases/[id]/export/route";
import { stateToMarkdown } from "@/server/blocknote";
import { hasCapability } from "@/server/capabilities";
import { db, schema } from "@/server/db";
import { atLeast } from "@/lib/access";
import { pageLevels } from "@/server/pages";
import { getCurrentUser, getWorkspace } from "@/server/session";

const { pages, pageDocs, teamspaces, auditLog } = schema;

export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!(await hasCapability(user, "export"))) return Response.json({ error: "You don't have permission to export everything." }, { status: 403 });
  const [ws, spaces, rows] = await Promise.all([
    getWorkspace(user.workspaceId),
    db.select({ id: teamspaces.id, name: teamspaces.name }).from(teamspaces).where(and(eq(teamspaces.workspaceId, user.workspaceId), isNull(teamspaces.archivedAt))).orderBy(asc(teamspaces.name)),
    db
      .select({ id: pages.id, parentId: pages.parentId, teamspaceId: pages.teamspaceId, ownerId: pages.ownerId, kind: pages.kind, accessRestricted: pages.accessRestricted, title: pages.title })
      .from(pages)
      .where(and(eq(pages.workspaceId, user.workspaceId), isNotNull(pages.teamspaceId), isNull(pages.deletedAt)))
      .orderBy(sql`${pages.position} collate "C"`),
  ]);
  const levels = await pageLevels(user, rows);
  const live = new Set(spaces.map((s) => s.id));
  const byId = new Map(rows.map((r) => [r.id, r]));
  // A page or table the exporter can view, in a live teamspace, whose parents are all exported too (rows' subpages stay out).
  // Restricted pages (salary tables and the like) and everything under them stay out of the bulk export.
  const ok = (r: (typeof rows)[number]): boolean =>
    (r.kind === "page" || r.kind === "database") && !r.accessRestricted && live.has(r.teamspaceId!) && atLeast(levels.get(r.id), "view") && (!r.parentId || (byId.has(r.parentId) && ok(byId.get(r.parentId)!)));
  const chosen = rows.filter(ok);

  const tree = treePaths([
    ...spaces.map((s) => ({ key: `ts:${s.id}`, parent: null, title: s.name, kind: "teamspace" })),
    ...chosen.map((r) => ({ key: r.id, parent: r.parentId ?? `ts:${r.teamspaceId}`, title: r.title, kind: r.kind })),
  ]);
  const ids = chosen.filter((r) => r.kind === "page").map((r) => r.id);
  const docs = ids.length ? await db.select().from(pageDocs).where(inArray(pageDocs.pageId, ids)) : [];
  const state = new Map(docs.map((d) => [d.pageId, d.state]));

  const files: ZipEntry[] = [];
  const enc = new TextEncoder();
  for (const p of tree) {
    if (p.kind === "page") files.push({ name: `${p.path}.md`, data: enc.encode(pageMarkdown(p.title, await stateToMarkdown(state.get(p.key) ?? null))) });
    if (p.kind === "database") {
      const res = await exportTable(new Request(new URL(`/api/databases/${p.key}/export`, request.url)), { params: Promise.resolve({ id: p.key }) });
      if (res.ok) files.push({ name: `${p.path}.csv`, data: new Uint8Array(await res.arrayBuffer()) });
    }
  }
  await db.insert(auditLog).values({ workspaceId: user.workspaceId, actorId: user.id, action: "org.export", detail: { pages: ids.length, tables: files.length - ids.length } });
  const name = `${fileName(ws?.name ?? "Organisation")} export.zip`;
  return new Response(new Blob([makeZip(files) as BlobPart]), {
    headers: {
      "content-type": "application/zip",
      "content-disposition": `attachment; filename="${name.replace(/[^\x20-\x7e]|"/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      "cache-control": "no-store",
    },
  });
}
