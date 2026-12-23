/*
 * R32-1: the name of a page the reader can't open never leaves with a body: export, version preview, template preview, MCP.
 * Workspaces "ZZ search A/B" (test-world), removed at the end. Run alone: pnpm exec tsx --env-file=.env --test src/server/closed-titles.db.test.ts
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { after, test } from "node:test";
import * as Y from "yjs";
import { readZip } from "@/lib/zip";
import { generateToken, MCP_TOKEN_PREFIX } from "@/lib/api/token";
import { mcpGrants, mcpOauthClients, pageVersions, platformSettings } from "./db/schema";
import { as, load, makeWorld } from "./search/test-world";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;
process.env.APP_URL = "https://pbs.example";

/** One block per entry: [node name, attributes, inline children]. */
function body(blocks: [string, Record<string, string>, (string | [string, Record<string, string>])[]?][]) {
  const doc = new Y.Doc();
  const el = (name: string, attrs: Record<string, string>) => {
    const e = new Y.XmlElement(name);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    return e;
  };
  const group = el("blockGroup", {});
  doc.getXmlFragment("document-store").insert(0, [group]);
  for (const [name, attrs, inline = []] of blocks) {
    const c = el("blockContainer", { id: randomUUID() });
    const node = el(name, attrs);
    group.push([c]);
    c.insert(0, [node]);
    for (const i of inline) {
      if (typeof i === "string") {
        const t = new Y.XmlText();
        node.push([t]);
        t.insert(0, i);
      } else node.push([el(i[0], i[1])]);
    }
  }
  return Y.encodeStateAsUpdate(doc);
}

test("a closed page's title stays out of everything a body leaves through", { skip, timeout: 240_000 }, async () => {
  const w = await makeWorld();
  const { db, owner, member } = w;
  const clientId = `mcpc_zz${Date.now()}`;
  try {
    const closed = await w.mk({ title: "ZZ TOPSECRET", teamspaceId: null, ownerId: owner.id });
    const open = await w.mk({ title: "ZZ open page" });
    const state = body([
      ["paragraph", {}, ["see ", ["mention", { kind: "page", id: closed.id, label: "ZZ TOPSECRET" }], " and ", ["mention", { kind: "page", id: open.id, label: "ZZ open page" }]]],
      ["paragraph", {}, ["chip ", ["linkMention", { url: `https://pbs.example/p/${closed.id}`, title: "ZZ TOPSECRET" }]]],
      ["linkToPage", { pageId: closed.id, title: "ZZ TOPSECRET" }],
      ["meetingLink", { meetingId: closed.id, title: "ZZ TOPSECRET" }],
    ]);
    const host = await w.mk({ title: "ZZ host", body: state });
    const table = await w.mk({ title: "ZZ table", kind: "database" });
    await w.prop(table.id, "Name", "title");
    const row = await w.mk({ title: "ZZ row", parentId: table.id, body: state, rowNumber: 1 });
    const [version] = await db.insert(pageVersions).values({ pageId: host.id, state: state as never, editorIds: [owner.id] }).returning();

    const route = load<typeof import("../app/api/pages/[id]/export/route")>("../app/api/pages/[id]/export/route");
    const tools = load<typeof import("./page-tools")>("page-tools");
    const mcp = load<typeof import("../app/mcp/route")>("../app/mcp/route");
    await db.insert(mcpOauthClients).values({ clientId, clientName: "ZZ client", redirectUris: ["https://claude.example/cb"] });
    await db.insert(platformSettings).values({ workspaceId: w.A.id, mcpEnabled: true, mcpAllowWrite: false });
    const tokenFor = async (userId: string) => {
      const t = generateToken(MCP_TOKEN_PREFIX);
      await db.insert(mcpGrants).values({ workspaceId: w.A.id, userId, clientId, scopes: ["read"], status: "active", accessHash: t.hash, accessExpiresAt: new Date(Date.now() + 3_600_000) });
      return t.token;
    };
    const tool = async (token: string, name: string, args: unknown) => {
      const r = await mcp.POST(new Request("https://pbs.example/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) }));
      return JSON.parse(((await r.json()) as { result: { content: { text: string }[] } }).result.content[0].text) as { markdown: string };
    };
    const exits = async (user: typeof owner) => {
      as(user);
      const out: Record<string, string> = {};
      for (const format of ["markdown", "html"]) {
        const r = await route.GET(new Request(`https://pbs.example/api/pages/${host.id}/export?format=${format}`), { params: Promise.resolve({ id: host.id }) });
        assert.equal(r.status, 200);
        // A one-page Markdown export is the file itself; the HTML one is a zip.
        const bytes = new Uint8Array(await r.arrayBuffer());
        out[`export ${format}`] = (format === "html" ? readZip(bytes).map((f) => f.data) : [bytes]).map((d) => Buffer.from(d).toString("utf8")).join("\n");
      }
      const p = await tools.previewPageVersion(version.id);
      out.preview = p.ok ? p.data.html : p.error;
      const token = await tokenFor(user.id);
      out["mcp get_page"] = (await tool(token, "get_page", { page_id: host.id })).markdown;
      out["mcp get_row"] = (await tool(token, "get_row", { row_id: row.id })).markdown;
      return out;
    };

    for (const [name, text] of Object.entries(await exits(member))) {
      assert.equal(text.includes("TOPSECRET"), false, `${name} names the closed page`);
      assert.ok(text.includes("ZZ open page"), `${name} keeps the page the reader can open`);
      assert.ok(text.includes("Not shared with you"), `${name} says why`);
    }
    for (const [name, text] of Object.entries(await exits(owner))) assert.ok(text.includes("TOPSECRET"), `${name}: the owner still reads the title`);
  } finally {
    await db.delete(mcpGrants);
    await db.delete(mcpOauthClients);
    await w.cleanup();
  }
});

/** One way out: every place in the app that turns a stored body into text blanks it for its reader first. */
test("every body that leaves goes through the one helper", () => {
  const root = new URL("..", import.meta.url).pathname;
  // Who reads decides, not the body: these have no single reader to blank for, or hold no page names.
  const ALLOWED: Record<string, string> = {
    "app/api/organisation/export/route.ts": "the organisation's own full export",
    "server/blocknote.ts": "defines the converters",
  };
  const bad: string[] = [];
  for (const f of readdirSync(root, { recursive: true }) as string[]) {
    if (!/\.tsx?$/.test(f) || /\.test\.|test-support/.test(f) || f in ALLOWED) continue;
    for (const line of readFileSync(root + f, "utf8").split("\n")) {
      if (/\b(stateTo(HTML|Markdown|BlocksHTML)|bodyToMarkdown)\((?!state: )/.test(line) && !/(bodyFor|publicBody)\(|BUILTIN|blocksToState|\(forReader\)/.test(line)) bad.push(`${f}: ${line.trim().slice(0, 100)}`);
    }
  }
  assert.deepEqual(bad, []);
});
