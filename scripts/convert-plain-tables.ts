/*
 * One-off: every table is a database (Notion's model). Turns each remaining plain BlockNote table block in a page
 * body into an inline database with the same data: first row = column names, first column = Title, columns typed
 * from their cells (seedTypes). The block keeps its place and id.
 *
 *   tsx --env-file=.env scripts/convert-plain-tables.ts           dry run: lists what would change
 *   tsx --env-file=.env scripts/convert-plain-tables.ts --apply   converts
 *
 * Idempotent: a converted block is no longer a table, so a second run finds nothing. Pages in the Vareeka or Polyvion
 * workspaces, or whose title or any ancestor's title mentions salary/salaries (or Vareeka/Polyvion), and pages in Trash, are skipped and listed.
 * Bodies are changed through the collab server (as one more editor), which must be running; a page whose write fails
 * is rolled back (no database is left behind) and reported.
 */
import { ServerBlockNoteEditor } from "@blocknote/server-util";
import { HocuspocusProvider } from "@hocuspocus/provider";
import { eq } from "drizzle-orm";
import * as Y from "yjs";
import { serviceToken } from "../src/lib/collab-token";
import { tableSeed, type SimpleTableContent } from "../src/lib/simple-table";
import { db, schema } from "../src/server/db";
import { insertInlineDatabase } from "../src/server/inline-table";

const { pages, pageDocs, workspaces } = schema;
const apply = process.argv.includes("--apply");
const SKIP_WORKSPACE = /vareeka|polyvion/i;
const SKIP_TITLE = /salar(y|ies)/i;
// Pages named after those clients, even when they sit in another workspace: left for the owner to decide.
const SKIP_CLIENT = /vareeka|polyvion/i;

type Found = { blockId: string; seed: ReturnType<typeof tableSeed> };

/** Plain table blocks anywhere in a body (columns and nested blocks included) with their text. */
function findTables(doc: Y.Doc): Found[] {
  const blocks = ServerBlockNoteEditor.create().yDocToBlocks(doc, "document-store") as { id: string; type: string; content?: unknown; children?: unknown[] }[];
  const out: Found[] = [];
  const walk = (list: typeof blocks) =>
    list.forEach((b) => {
      if (b.type === "table") out.push({ blockId: b.id, seed: tableSeed(b.content as SimpleTableContent) });
      if (b.children?.length) walk(b.children as typeof blocks);
    });
  walk(blocks);
  return out;
}

/** The table element of blockContainer `id` becomes an inlineTable pointing at the new database. */
function swap(doc: Y.Doc, id: string, props: { databaseId: string; viewId: string }) {
  doc.transact(() => {
    for (const node of doc.getXmlFragment("document-store").createTreeWalker((n) => n instanceof Y.XmlElement && n.nodeName === "blockContainer" && n.getAttribute("id") === id)) {
      const box = node as Y.XmlElement;
      const at = box.toArray().findIndex((c) => c instanceof Y.XmlElement && c.nodeName === "table");
      if (at < 0) continue;
      const el = new Y.XmlElement("inlineTable");
      el.setAttribute("databaseId", props.databaseId);
      el.setAttribute("viewId", props.viewId);
      el.setAttribute("seed", "");
      el.setAttribute("hostBlock", id);
      box.delete(at, 1);
      box.insert(at, [el]);
    }
  });
}

/** Connects to the collab server as one more editor, runs `edit` on the page's doc and waits until the server has it. */
async function editBody(pageId: string, edit: (doc: Y.Doc) => void) {
  const doc = new Y.Doc();
  const provider = new HocuspocusProvider({ url: process.env.NEXT_PUBLIC_COLLAB_URL ?? "ws://127.0.0.1:1234", name: pageId, document: doc, token: serviceToken(pageId, "capture") });
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("collab server not reachable")), 15_000);
      let done = false;
      const finish = () => {
        if (provider.unsyncedChanges > 0) return;
        clearTimeout(timer);
        resolve();
      };
      provider.on("synced", () => {
        if (done) return;
        done = true;
        edit(doc);
        provider.on("unsyncedChanges", finish);
        finish();
      });
    });
  } finally {
    provider.destroy();
    doc.destroy();
  }
}

async function main() {
  const all = await db
    .select({ id: pages.id, title: pages.title, parentId: pages.parentId, deletedAt: pages.deletedAt, workspace: workspaces.name, createdBy: pages.createdBy, lastEditedBy: pages.lastEditedBy, workspaceId: pages.workspaceId, teamspaceId: pages.teamspaceId, ownerId: pages.ownerId })
    .from(pages)
    .innerJoin(workspaces, eq(workspaces.id, pages.workspaceId));
  const byId = new Map(all.map((p) => [p.id, p]));
  const chain = (id: string) => {
    const out: string[] = [];
    for (let p = byId.get(id), n = 0; p && n < 100; p = p.parentId ? byId.get(p.parentId) : undefined, n++) out.push(p.title ?? "");
    return out;
  };
  const docs = await db.select({ pageId: pageDocs.pageId, state: pageDocs.state }).from(pageDocs);
  const done: string[] = [], skipped: string[] = [], failed: string[] = [];
  let tables = 0;
  for (const d of docs) {
    const page = byId.get(d.pageId);
    if (!page) continue;
    const doc = new Y.Doc();
    Y.applyUpdate(doc, d.state);
    const found = findTables(doc);
    doc.destroy();
    if (!found.length) continue;
    const label = `${page.workspace} / ${chain(page.id).reverse().join(" / ") || "Untitled"} (${page.id}): ${found.length} table(s)`;
    const why = SKIP_WORKSPACE.test(page.workspace) ? "workspace" : chain(page.id).some((t) => SKIP_TITLE.test(t)) ? "salary" : chain(page.id).some((t) => SKIP_CLIENT.test(t)) ? "Vareeka/Polyvion page" : page.deletedAt ? "in Trash" : null;
    if (why) {
      skipped.push(`${label} [skipped: ${why}]`);
      continue;
    }
    if (!apply) {
      done.push(`${label}: ${found.map((f) => `${f.seed.columns.length} cols x ${f.seed.rows.length} rows`).join(", ")}`);
      tables += found.length;
      continue;
    }
    try {
      await db.transaction(async (tx) => {
        const made: Record<string, { databaseId: string; viewId: string }> = {};
        for (const f of found) made[f.blockId] = await insertInlineDatabase(tx, { host: page, userId: page.lastEditedBy ?? page.createdBy, blockId: f.blockId, seed: f.seed });
        await editBody(page.id, (live) => {
          for (const f of found) swap(live, f.blockId, made[f.blockId]);
        }); // throws before commit when collab can't be reached
      });
      done.push(label);
      tables += found.length;
    } catch (e) {
      failed.push(`${label}: ${(e as Error).message}`);
    }
  }
  console.log(`${apply ? "Converted" : "Would convert"} ${tables} table(s) on ${done.length} page(s):`);
  done.forEach((l) => console.log("  " + l));
  console.log(`Skipped ${skipped.length} page(s):`);
  skipped.forEach((l) => console.log("  " + l));
  if (failed.length) {
    console.log(`Failed ${failed.length}:`);
    failed.forEach((l) => console.log("  " + l));
  }
  if (!apply) console.log("Dry run. Re-run with --apply to convert.");
  process.exit(failed.length ? 1 : 0);
}
void main();
