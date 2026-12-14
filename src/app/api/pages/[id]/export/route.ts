/*
 * GET /api/pages/<id>/export: the page as Markdown (WS-12). A page with live subpages comes as a .zip
 * (Page.md, Page/Child.md, …); a leaf page as one .md. Tables and their rows are left out.
 */
import { fileName, treeToFiles } from "@/lib/md-tree";
import { makeZip } from "@/lib/zip";
import { stateToMarkdown } from "@/server/blocknote";
import { pageSubtree } from "@/server/page-data";
import { AppError, requirePage } from "@/server/pages";
import { getCurrentUser } from "@/server/session";

const download = (body: Uint8Array | string, name: string, type: string) =>
  new Response(typeof body === "string" ? body : new Blob([body as BlobPart]), {
    headers: { "content-type": type, "content-disposition": `attachment; filename="${name.replace(/[^\x20-\x7e]|"/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`, "cache-control": "no-store" },
  });

export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const user = await getCurrentUser();
    const page = await requirePage(user, id, "view");
    if (page.deletedAt) throw new AppError("CONFLICT", "Restore this page from Trash to export it.");
    const tree = await pageSubtree(page.id);
    const md = await Promise.all(tree.map(async (p) => ({ key: p.id, parent: p.id === page.id ? null : p.parentId, title: p.title, markdown: await stateToMarkdown(p.state) })));
    const files = treeToFiles(md);
    if (files.length === 1) return download(files[0].text, `${fileName(page.title)}.md`, "text/markdown; charset=utf-8");
    return download(makeZip(files.map((f) => ({ name: f.name, data: new TextEncoder().encode(f.text) }))), `${fileName(page.title)}.zip`, "application/zip");
  } catch (e) {
    if (e instanceof AppError || /^[0-9a-f-]{36}$/.test(id) === false) return Response.json({ error: e instanceof AppError ? e.message : "Not found" }, { status: 404 });
    throw e;
  }
}
