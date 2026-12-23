/*
 * GET /api/pages/<id>/export: the page as Markdown (WS-12). A page with live subpages comes as a .zip
 * (Page.md, Page/Child.md, …); a leaf page as one .md. Tables and their rows are left out.
 * ?format=html (5B): always a .zip of Page.html, Page/Child.html … plus assets/ with the uploaded files the
 * pages show (src/lib/html-export.ts), so it opens offline. Files the person can't open stay links.
 */
import { isClient } from "@/lib/access";
import { fileIdsIn, htmlTreeToFiles, type Asset } from "@/lib/html-export";
import { fileName, treeToFiles } from "@/lib/md-tree";
import { makeZip } from "@/lib/zip";
import { stateToHTML, stateToMarkdown } from "@/server/blocknote";
import { openFile, requireFile } from "@/server/files";
import { EXPORT_OFF, exportAllowed } from "@/server/org-security";
import { pageSubtree } from "@/server/page-data";
import { pruneToViewable } from "@/server/relations";
import { AppError, requireDownload } from "@/server/pages";
import { bodyFor } from "@/server/reader-body";
import { getCurrentUser } from "@/server/session";

const download = (body: Uint8Array | string, name: string, type: string) =>
  new Response(typeof body === "string" ? body : new Blob([body as BlobPart]), {
    headers: { "content-type": type, "content-disposition": `attachment; filename="${name.replace(/[^\x20-\x7e]|"/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`, "cache-control": "no-store" },
  });

/** ponytail: the whole zip is built in memory; past this many bytes of files the rest stay links to PBS. */
const MAX_ASSET_BYTES = 150 * 1024 * 1024;

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const user = await getCurrentUser();
    // 7.6: a client's page is a derived copy (src/lib/client-doc.ts); the stored document carries internal text, so clients can't export.
    if (isClient(user)) return Response.json({ error: "Clients can't export pages." }, { status: 403 });
    const page = await requireDownload(user, id);
    if (!(await exportAllowed(user))) return Response.json({ error: EXPORT_OFF }, { status: 403 });
    if (page.deletedAt) throw new AppError("CONFLICT", "Restore this page from Trash to export it.");
    // Only what this person can open: a subpage they can't read stays out, with everything under it.
    const all = await pageSubtree(page.id);
    const kept = await pruneToViewable(user, all.map((p) => ({ id: p.id, parentId: p.parentId })), page.id);
    const tree = all.filter((p) => kept.has(p.id));
    const format = new URL(request.url).searchParams.get("format") === "html" ? "html" : "markdown";
    if (new URL(request.url).searchParams.get("format") === "html") {
      const pages = await Promise.all(tree.map(async (p) => ({ key: p.id, parent: p.id === page.id ? null : p.parentId, title: p.title, icon: p.iconEmoji, cover: p.coverUrl, html: await stateToHTML(await bodyFor(user, p.state)) })));
      const assets: Asset[] = [];
      let total = 0;
      for (const fid of fileIdsIn(pages.map((p) => `${p.cover ?? ""} ${p.html}`).join(" "))) {
        const f = await requireFile(user, fid).catch(() => null);
        const stored = f && total + f.size <= MAX_ASSET_BYTES ? await openFile(f.storageKey) : null;
        if (!f || !stored) continue;
        total += f.size;
        assets.push({ id: f.id, name: f.name, data: new Uint8Array(await new Response(stored.stream()).arrayBuffer()) });
      }
      return download(makeZip(htmlTreeToFiles(pages, assets, new URL(request.url).origin)), `${fileName(page.title)}.zip`, "application/zip");
    }
    const md = await Promise.all(tree.map(async (p) => ({ key: p.id, parent: p.id === page.id ? null : p.parentId, title: p.title, markdown: await stateToMarkdown(await bodyFor(user, p.state)) })));
    const files = treeToFiles(md);
    if (files.length === 1) return download(files[0].text, `${fileName(page.title)}.md`, "text/markdown; charset=utf-8");
    return download(makeZip(files.map((f) => ({ name: f.name, data: new TextEncoder().encode(f.text) }))), `${fileName(page.title)}.zip`, "application/zip");
  } catch (e) {
    if (e instanceof AppError || /^[0-9a-f-]{36}$/.test(id) === false) return Response.json({ error: e instanceof AppError ? e.message : "Not found" }, { status: 404 });
    throw e;
  }
}
