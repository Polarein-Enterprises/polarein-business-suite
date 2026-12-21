/*
 * Test import: loads a Notion export (one folder per teamspace, one .md file per page with front
 * matter) into PBS as teamspaces, nested pages and page bodies (Yjs, the same format the editor saves).
 *
 *   pnpm import:notion <export dir> [--reset] [--only=hq,internal]
 *
 * --reset first deletes PBS teamspaces with the same names, so the import can be re-run.
 * ponytail: databases become a page holding a Markdown table of their rows (a quick test copy). For real
 * tables with typed columns, row pages and relations see scripts/build-internal.ts (pnpm build:internal).
 */
import { ServerBlockNoteEditor } from "@blocknote/server-util";
import { getDocument } from "@blocknote/server-util/dom";
import { generateKeyBetween } from "fractional-indexing";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import postgres from "postgres";
import * as Y from "yjs";
import { notionToMarkdown, parseExportFile, type ExportPage } from "../src/lib/notion-import";
import { devUserEmail } from "./dev-user";

const TEAMSPACES: Record<string, { name: string; icon: string; visibility: "open" | "closed" | "private" }> = {
  hq: { name: "Polarein's Workspace HQ", icon: "🧭", visibility: "open" },
  internal: { name: "Polarein Internal", icon: "🏢", visibility: "closed" },
  "polarein-website": { name: "Polarein Website", icon: "🌐", visibility: "closed" },
  "avenue-dkd": { name: "Avenue-DKD", icon: "🛣️", visibility: "private" },
  "mukesh-mathur": { name: "Mukesh Mathur", icon: "🤝", visibility: "private" },
  vareeka: { name: "Vareeka", icon: "📦", visibility: "private" },
};

/** Left out on purpose: applicants' and enquirers' personal details don't belong in a test copy. */
const SKIP = new Set(["41f3fad0b55c8175b64bd8f7d8858be6" /* Job Applications */, "d88db11cab51483783ed9da219cd177f" /* Website Enquiries */]);

const [dir, ...flags] = process.argv.slice(2);
const only = flags.find((f) => f.startsWith("--only="))?.slice(7).split(",");
if (!dir) throw new Error("Usage: pnpm import:notion <export dir> [--reset]");
const sql = postgres(process.env.DATABASE_URL ?? "postgres://localhost:5432/pbs", { max: 1 });
const editor = ServerBlockNoteEditor.create(undefined, getDocument());

const [user] = await sql`select id, workspace_id from users where email = ${devUserEmail()}`;
if (!user) throw new Error("Run pnpm db:seed first.");

// Read every teamspace folder first, so links between teamspaces resolve too.
const folders = readdirSync(dir).filter((f) => statSync(join(dir, f)).isDirectory() && TEAMSPACES[f] && (!only || only.includes(f)));
const all: { folder: string; pages: ExportPage[] }[] = folders.map((folder) => ({
  folder,
  pages: readdirSync(join(dir, folder))
    .filter((f) => f.endsWith(".md"))
    .map((f) => parseExportFile(readFileSync(join(dir, folder, f), "utf8")))
    .filter((p): p is ExportPage => Boolean(p) && !SKIP.has(p!.id)),
}));
const newId = new Map<string, string>(); // notion id without dashes -> PBS id
for (const { pages } of all) for (const p of pages) newId.set(p.id, crypto.randomUUID());

const stats = { teamspaces: 0, pages: 0, bodies: 0, failed: [] as string[] };

for (const { folder, pages } of all) {
  const ts = TEAMSPACES[folder];
  await sql.begin(async (tx) => {
    if (flags.includes("--reset")) {
      const old = await tx`select id from teamspaces where workspace_id = ${user.workspace_id} and name = ${ts.name}`;
      for (const o of old) {
        await tx`delete from pages where teamspace_id = ${o.id}`;
        await tx`delete from teamspaces where id = ${o.id}`;
      }
    }
    const [{ max }] = await tx`select max(sidebar_position collate "C") as max from teamspace_members where user_id = ${user.id}`;
    const [t] = await tx`insert into teamspaces (workspace_id, name, icon_emoji, visibility, created_by)
      values (${user.workspace_id}, ${ts.name}, ${ts.icon}, ${ts.visibility}, ${user.id}) returning id`;
    await tx`insert into teamspace_members (teamspace_id, user_id, role, sidebar_position)
      values (${t.id}, ${user.id}, 'owner', ${generateKeyBetween(max ?? null, null)})`;
    stats.teamspaces++;

    // Parents before children; siblings in the order the parent's body lists them.
    const byId = new Map(pages.map((p) => [p.id, p]));
    const parentOf = (p: ExportPage) => (p.parent && byId.has(p.parent) ? p.parent : null);
    const kids = new Map<string | null, ExportPage[]>();
    for (const p of pages) kids.set(parentOf(p), [...(kids.get(parentOf(p)) ?? []), p]);
    const ordered: ExportPage[] = [];
    const walk = (parent: string | null) => {
      const body = parent ? byId.get(parent)!.body.replace(/-/g, "") : "";
      const list = (kids.get(parent) ?? []).sort((a, b) => {
        const ia = body.indexOf(a.id), ib = body.indexOf(b.id);
        return (ia < 0 ? 1e9 : ia) - (ib < 0 ? 1e9 : ib) || a.title.localeCompare(b.title);
      });
      let pos: string | null = null;
      for (const p of list) {
        pos = generateKeyBetween(pos, null);
        ordered.push({ ...p, position: pos });
        walk(p.id);
      }
    };
    walk(null);

    for (const p of ordered) {
      const id = newId.get(p.id)!;
      const parent = parentOf(p);
      await tx`insert into pages (id, workspace_id, teamspace_id, parent_id, title, icon_emoji, position, created_by, last_edited_by, last_edited_at)
        values (${id}, ${user.workspace_id}, ${t.id}, ${parent ? newId.get(parent)! : null}, ${p.title}, ${p.icon || null}, ${p.position!}, ${user.id}, ${user.id}, now())`;
      stats.pages++;
      try {
        const blocks = await editor.tryParseMarkdownToBlocks(notionToMarkdown(p.body, (nid) => (newId.has(nid) ? `/p/${newId.get(nid)}` : null)));
        if (!blocks.length) continue;
        const state = Buffer.from(Y.encodeStateAsUpdate(editor.blocksToYDoc(blocks, "document-store")));
        await tx`insert into page_docs (page_id, state) values (${id}, ${state})`;
        stats.bodies++;
      } catch (e) {
        stats.failed.push(`${ts.name} / ${p.title}: ${(e as Error).message}`);
      }
    }
  });
}

console.log(JSON.stringify(stats, null, 2));
await sql.end();
